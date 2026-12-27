import express from "express";
import helmet from "helmet";
import cors from "cors";
import pg from "pg";

const { Pool } = pg;
const required = ["DATABASE_URL", "OWNER_PLAYER_ID", "GAME_ORIGIN"];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
}

const OWNER_PLAYER_ID = Number(process.env.OWNER_PLAYER_ID);
if (!Number.isSafeInteger(OWNER_PLAYER_ID) || OWNER_PLAYER_ID <= 0) {
  throw new Error("OWNER_PLAYER_ID must be a positive Start.ng player ID.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
});
const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin: process.env.GAME_ORIGIN.split(",").map((value) => value.trim()),
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
}));
app.use(express.json({ limit: "16kb" }));

const API = "https://api.start.ng";
const GAME = process.env.STARTNG_GAME_SLUG || "relic-rush-3d";

async function identifySession(req, res, next) {
  const authorization = req.get("authorization") || "";
  const session = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!session || session.length > 4096) {
    return res.status(401).json({ error: "Sign in with Start.ng to continue." });
  }

  try {
    const response = await fetch(`${API}/games/${GAME}/player`, {
      headers: { Authorization: `Bearer ${session}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return res.status(response.status === 401 ? 401 : 502).json({
        error: response.status === 401 ? "Your Start.ng session expired. Sign in again." : "Could not verify your Start.ng session.",
      });
    }
    const player = await response.json();
    if (!Number.isSafeInteger(Number(player.id)) || !player.name) {
      return res.status(502).json({ error: "Start.ng returned an invalid player profile." });
    }
    req.player = { id: Number(player.id), name: String(player.name).slice(0, 80) };
    req.startngSession = session;
    next();
  } catch {
    return res.status(502).json({ error: "Start.ng identity verification is temporarily unavailable." });
  }
}

async function recordPlayer(player) {
  await pool.query(
    `INSERT INTO players (startng_player_id, display_name)
     VALUES ($1, $2)
     ON CONFLICT (startng_player_id)
     DO UPDATE SET display_name = EXCLUDED.display_name, last_seen_at = NOW()`,
    [player.id, player.name],
  );
}

async function requireAdmin(req, res, next) {
  try {
    await recordPlayer(req.player);
    if (req.player.id === OWNER_PLAYER_ID) return next();
    const result = await pool.query(
      "SELECT 1 FROM player_roles WHERE startng_player_id = $1 AND role = 'admin'",
      [req.player.id],
    );
    if (!result.rowCount) return res.status(403).json({ error: "Administrator access required." });
    next();
  } catch (error) {
    next(error);
  }
}

app.get("/health", (_req, res) => res.json({ ok: true }));
app.post("/api/weekly-scores", identifySession, async (req, res, next) => {
  try {
    // Never trust the score or player identity supplied by the browser. Re-read
    // the player's saved score from Start.ng after verifying their session.
    const response = await fetch(`${API}/games/${GAME}/leaderboard?limit=100`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return res.status(502).json({ error: "Could not verify the saved Start.ng score." });
    }
    const board = await response.json();
    const entries = Array.isArray(board) ? board : board.entries;
    const saved = Array.isArray(entries)
      ? entries.find((entry) => String(entry.player_id) === String(req.player.id))
      : null;
    if (!saved) {
      return res.status(409).json({ error: "Your saved score is not in the Start.ng leaderboard yet. Submit a score there first." });
    }

    const score = Number(saved.stats?.score ?? saved.score);
    const distance = Number(saved.stats?.distance ?? saved.distance ?? 0);
    const relics = Number(saved.stats?.relics ?? saved.relics ?? 0);
    if (![score, distance, relics].every(Number.isSafeInteger) ||
        score < 0 || distance < 0 || relics < 0) {
      return res.status(502).json({ error: "Start.ng returned invalid score statistics." });
    }

    // On the first verified run of a new UTC week, archive all completed
    // weeks before accepting the current week's score.
    await pool.query(
      `WITH ranked AS (
         SELECT week_start, player_id, player_name, score, distance, relics,
                row_number() OVER (
                  PARTITION BY week_start
                  ORDER BY score DESC, distance DESC, relics DESC, updated_at ASC
                ) AS final_rank
         FROM weekly_scores
         WHERE week_start < (date_trunc('week', timezone('UTC', now())))::date
       )
       INSERT INTO weekly_archives
         (week_start, week_end, player_id, player_name, score, distance, relics, final_rank)
       SELECT week_start, week_start + 6, player_id, player_name, score, distance, relics, final_rank
       FROM ranked
       ON CONFLICT (week_start, player_id) DO NOTHING`,
    );
    await pool.query(
      "DELETE FROM weekly_scores WHERE week_start < (date_trunc('week', timezone('UTC', now())))::date",
    );

    const result = await pool.query(
      `INSERT INTO weekly_scores
         (week_start, player_id, player_name, score, distance, relics)
       VALUES (
         (date_trunc('week', timezone('UTC', now())))::date,
         $1, $2, $3, $4, $5
       )
       ON CONFLICT (week_start, player_id)
       DO UPDATE SET
         player_name = EXCLUDED.player_name,
         score = GREATEST(weekly_scores.score, EXCLUDED.score),
         distance = CASE
           WHEN EXCLUDED.score > weekly_scores.score THEN EXCLUDED.distance
           WHEN EXCLUDED.score = weekly_scores.score THEN GREATEST(weekly_scores.distance, EXCLUDED.distance)
           ELSE weekly_scores.distance
         END,
         relics = CASE
           WHEN EXCLUDED.score > weekly_scores.score THEN EXCLUDED.relics
           WHEN EXCLUDED.score = weekly_scores.score THEN GREATEST(weekly_scores.relics, EXCLUDED.relics)
           ELSE weekly_scores.relics
         END,
         updated_at = NOW()
       RETURNING week_start, player_id, player_name, score, distance, relics`,
      [String(req.player.id), req.player.name, score, distance, relics],
    );
    await recordPlayer(req.player);
    res.status(200).json({ ok: true, entry: result.rows[0] });
  } catch (error) { next(error); }
});

app.post("/api/players/sync", identifySession, async (req, res, next) => {
  try {
    await recordPlayer(req.player);
    res.json({ player: req.player, isOwner: req.player.id === OWNER_PLAYER_ID });
  } catch (error) { next(error); }
});

app.get("/api/admin/players", identifySession, requireAdmin, async (_req, res, next) => {
  try {
    const [players, leaderboardResponse] = await Promise.all([
      pool.query(`
        SELECT p.startng_player_id AS id, p.display_name AS name,
               p.first_seen_at, p.last_seen_at,
               (r.role = 'admin') AS is_admin
        FROM players p
        LEFT JOIN player_roles r ON r.startng_player_id = p.startng_player_id
        ORDER BY p.last_seen_at DESC
      `),
      fetch(`${API}/games/${GAME}/leaderboard?limit=50`, { signal: AbortSignal.timeout(8000) }),
    ]);
    let scores = [];
    if (leaderboardResponse.ok) {
      const board = await leaderboardResponse.json();
      scores = Array.isArray(board) ? board : [];
    }
    const scoreById = new Map(scores.map((entry) => [Number(entry.player_id), Number(entry.score || entry.stats?.score || 0)]));
    const rows = players.rows.map((player) => ({
      ...player,
      high_score: scoreById.get(Number(player.id)) ?? null,
      is_owner: Number(player.id) === OWNER_PLAYER_ID,
    }));
    res.json({ players: rows, leaderboard_limit: 50, note: "Directory contains players recorded by this game since admin tracking was enabled. Start.ng does not expose a complete account directory." });
  } catch (error) { next(error); }
});

app.post("/api/admin/players/:id/admin", identifySession, requireAdmin, async (req, res, next) => {
  const targetId = Number(req.params.id);
  const enabled = req.body?.enabled;
  if (!Number.isSafeInteger(targetId) || targetId <= 0 || typeof enabled !== "boolean") {
    return res.status(400).json({ error: "A valid player ID and boolean enabled value are required." });
  }
  if (targetId === OWNER_PLAYER_ID) {
    return res.status(400).json({ error: "The owner account cannot be demoted." });
  }
  try {
    const exists = await pool.query("SELECT 1 FROM players WHERE startng_player_id = $1", [targetId]);
    if (!exists.rowCount) return res.status(404).json({ error: "Player not found. They must first sign in to this game." });
    if (enabled) {
      await pool.query(
        `INSERT INTO player_roles (startng_player_id, role, granted_by)
         VALUES ($1, 'admin', $2)
         ON CONFLICT (startng_player_id)
         DO UPDATE SET role = 'admin', granted_at = NOW(), granted_by = EXCLUDED.granted_by`,
        [targetId, req.player.id],
      );
    } else {
      await pool.query("DELETE FROM player_roles WHERE startng_player_id = $1", [targetId]);
    }
    res.json({ id: targetId, is_admin: enabled });
  } catch (error) { next(error); }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: "The admin service encountered an unexpected error." });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Relic Rush admin API listening on ${port}`));
