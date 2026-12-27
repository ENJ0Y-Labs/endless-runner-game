CREATE TABLE IF NOT EXISTS players (
  startng_player_id BIGINT PRIMARY KEY,
  display_name TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  best_score BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS player_roles (
  startng_player_id BIGINT PRIMARY KEY REFERENCES players(startng_player_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  granted_by BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS leaderboard_archives (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  entries JSONB NOT NULL,
  entry_count INTEGER NOT NULL,
  deleted_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('archived', 'completed', 'partial', 'failed'))
);

CREATE INDEX IF NOT EXISTS players_last_seen_idx ON players(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS leaderboard_archives_created_idx ON leaderboard_archives(created_at DESC);
