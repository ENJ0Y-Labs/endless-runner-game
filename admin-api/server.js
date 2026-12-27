import express from "express";
import helmet from "helmet";
import cors from "cors";
import pg from "pg";
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const required = ["DATABASE_URL", "GAME_ORIGIN", "ADMIN_PASSWORD_HASH", "ADMIN_SESSION_SECRET", "STARTNG_OWNER_TOKEN"];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);
if (process.env.ADMIN_SESSION_SECRET.length < 32) throw new Error("ADMIN_SESSION_SECRET must contain at least 32 characters.");

const GAME = process.env.STARTNG_GAME_SLUG || "relic-rush-3d";
const ORIGINS = process.env.GAME_ORIGIN.split(",").map((value) => value.trim()).filter(Boolean);
const COOKIE = "relic_rush_admin";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false } });
const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || ORIGINS.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed."));
  },
  credentials: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type"],
}));
app.use(express.json({ limit: "16kb" }));

const loginAttempts = new Map();
function verifyPassword(password) {
  const parts = process.env.ADMIN_PASSWORD_HASH.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  try {
    const expected = Buffer.from(parts[2], "hex");
    const actual = scryptSync(password, Buffer.from(parts[1], "hex"), expected.length);
    return expected.length > 0 && timingSafeEqual(actual, expected);
  } catch { return false; }
}
function sign(value) {
  return createHmac("sha256", process.env.ADMIN_SESSION_SECRET).update(value).digest("base64url");
}
function makeSession() {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS, nonce: randomBytes(16).toString("hex") })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function validSession(req) {
  const raw = req.headers.cookie || "";
  const token = raw.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!token) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;
  const expected = Buffer.from(sign(payload));
  const supplied = Buffer.from(signature);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number.isInteger(data.exp) && data.exp > Math.floor(Date.now() / 1000);
  } catch { return false; }
}
function setSessionCookie(res, token) {
  res.setHeader("Set-Cookie", `${COOKIE}=${token}; Path=/api/admin; HttpOnly; Secure; SameSite=None; Max-Age=${SESSION_TTL_SECONDS}`);
}
function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/api/admin; HttpOnly; Secure; SameSite=None; Max-Age=0`);
}
function requireSameOrigin(req, res, next) {
  if (!req.get("origin") || !ORIGINS.includes(req.get("origin"))) return res.status(403).json({ error: "Request origin is not allowed." });
  next();
}
function requireAdmin(req, res, next) {
  if (!validSession(req)) return res.status(401).json({ error: "Admin session expired. Sign in again." });
  next();
}
function startNgHeaders() { return { Authorization: `Bearer ${process.env.STARTNG_OWNER_TOKEN}` }; }
async function readLeaderboard() {
  const response = await fetch(`https://api.start.ng/games/${GAME}/leaderboard?limit=50`, { headers: startNgHeaders(), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Start.ng leaderboard request failed (${response.status}).`);
  const entries = await response.json();
  if (!Array.isArray(entries)) throw new Error("Start.ng returned an unexpected leaderboard response.");
  return entries;
}

app.get("/health", (_req, res) => res.json({ ok: true }));
app.post("/api/admin/login", requireSameOrigin, (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const record = loginAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > record.resetAt) { record.count = 0; record.resetAt = now + 15 * 60 * 1000; }
  if (record.count >= 8) return res.status(429).json({ error: "Too many login attempts. Try again in 15 minutes." });
  record.count += 1;
  loginAttempts.set(ip, record);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!password || password.length > 1024 || !verifyPassword(password)) return res.status(401).json({ error: "Incorrect admin password." });
  loginAttempts.delete(ip);
  setSessionCookie(res, makeSession());
  res.json({ ok: true, expires_in: SESSION_TTL_SECONDS });
});
app.post("/api/admin/logout", requireSameOrigin, (_req, res) => { clearSessionCookie(res); res.json({ ok: true }); });
app.get("/api/admin/session", requireAdmin, (_req, res) => res.json({ authenticated: true }));
app.get("/api/admin/leaderboard", requireAdmin, async (_req, res, next) => {
  try { const entries = await readLeaderboard(); res.json({ entries, total: entries.length, limit: 50 }); }
  catch (error) { next(error); }
});
app.get("/api/admin/leaderboard/archive", requireAdmin, async (_req, res, next) => {
  try {
    const result = await pool.query("SELECT id, created_at, entry_count, deleted_count, status FROM leaderboard_archives ORDER BY created_at DESC LIMIT 100");
    res.json({ archives: result.rows });
  } catch (error) { next(error); }
});
app.get("/api/admin/leaderboard/archive/:id", requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid archive ID." });
    const result = await pool.query("SELECT id, created_at, entries, entry_count, deleted_count, status FROM leaderboard_archives WHERE id = $1", [id]);
    if (!result.rowCount) return res.status(404).json({ error: "Archive not found." });
    res.json(result.rows[0]);
  } catch (error) { next(error); }
});
app.post("/api/admin/leaderboard/reset", requireSameOrigin, requireAdmin, async (_req, res, next) => {
  const client = await pool.connect();
  let locked = false;
  let archiveId;
  try {
    const lock = await client.query("SELECT pg_try_advisory_lock(731904221) AS locked");
    locked = lock.rows[0].locked;
    if (!locked) return res.status(409).json({ error: "A leaderboard reset is already in progress." });

    const firstBatch = await readLeaderboard();
    if (!firstBatch.length) return res.json({ ok: true, archived: 0, deleted: 0, message: "The leaderboard is already empty." });

    const inserted = await client.query(
      "INSERT INTO leaderboard_archives (entries, entry_count, deleted_count, status) VALUES ('[]'::jsonb, 0, 0, 'archived') RETURNING id",
    );
    archiveId = inserted.rows[0].id;
    let archived = 0;
    let deleted = 0;

    // Read, archive, then delete each top-50 batch. Re-reading exposes the next
    // page because Start.ng's public leaderboard endpoint is capped at 50 rows.
    for (let page = 0; page < 1000; page += 1) {
      const batch = page === 0 ? firstBatch : await readLeaderboard();
      if (!batch.length) break;
      await client.query(
        "UPDATE leaderboard_archives SET entries = entries || $1::jsonb, entry_count = entry_count + $2 WHERE id = $3",
        [JSON.stringify(batch), batch.length, archiveId],
      );
      archived += batch.length;
      let removedThisBatch = 0;
      for (const entry of batch) {
        const playerId = Number(entry.player_id);
        if (!Number.isSafeInteger(playerId) || playerId <= 0) throw new Error("Start.ng returned a leaderboard row without a valid player ID; reset stopped.");
        const response = await fetch(`https://api.start.ng/games/${GAME}/scores/${playerId}`, {
          method: "DELETE", headers: startNgHeaders(), signal: AbortSignal.timeout(10000),
        });
        if (!response.ok && response.status !== 404) throw new Error(`Start.ng refused to delete player ${playerId}'s score (${response.status}).`);
        deleted += 1;
        removedThisBatch += 1;
        await client.query("UPDATE leaderboard_archives SET deleted_count = $1 WHERE id = $2", [deleted, archiveId]);
      }
      if (!removedThisBatch) break;
    }
    const remaining = await readLeaderboard();
    const complete = remaining.length === 0;
    await client.query("UPDATE leaderboard_archives SET status = $1 WHERE id = $2", [complete ? "completed" : "partial", archiveId]);
    res.json({
      ok: complete, archive_id: archiveId, archived, deleted, remaining: remaining.length,
      message: complete ? "Leaderboard reset completed. Previous scores are archived." : "Reset partially completed. Review the archive and Start.ng owner credentials.",
    });
  } catch (error) {
    if (archiveId) await client.query("UPDATE leaderboard_archives SET status = 'failed' WHERE id = $1", [archiveId]).catch(() => {});
    next(error);
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(731904221)").catch(() => {});
    client.release();
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(502).json({ error: error.message || "The admin service encountered an unexpected error." });
});
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Relic Rush admin API listening on ${port}`));
