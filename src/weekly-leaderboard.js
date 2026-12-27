const SUPABASE_URL = "https://suocpjzqtzkjukifmfya.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_EmafvcF9ELv9UuS_TJbtrQ_WpQ4MKar";

export function currentUtcWeekStart(now = new Date()) {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const weekday = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() - ((weekday + 6) % 7));
  return date.toISOString().slice(0, 10);
}

export async function fetchWeeklyLeaderboard(limit = 10) {
  const weekStart = currentUtcWeekStart();
  const url = new URL("/rest/v1/weekly_scores", SUPABASE_URL);
  url.searchParams.set("select", "player_id,player_name,score,distance,relics,updated_at");
  url.searchParams.set("week_start", `eq.${weekStart}`);
  url.searchParams.set("order", "score.desc,distance.desc,relics.desc,updated_at.asc");
  url.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 100)));

  const response = await fetch(url, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    },
  });
  if (!response.ok) {
    const error = await response.text().catch(() => "");
    throw new Error(`Weekly leaderboard request failed (${response.status}): ${error.slice(0, 160)}`);
  }
  const rows = await response.json();
  return rows.map((entry, index) => ({
    rank: index + 1,
    player_id: entry.player_id,
    name: entry.player_name,
    score: entry.score,
    distance: entry.distance,
    relics: entry.relics,
  }));
}
