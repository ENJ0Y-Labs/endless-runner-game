-- Weekly competition storage. The existing Start.ng leaderboard remains the all-time source.
create table public.weekly_scores (
  id bigint generated always as identity primary key,
  week_start date not null,
  player_id text not null,
  player_name text not null default 'Player',
  score bigint not null check (score >= 0),
  distance bigint not null default 0 check (distance >= 0),
  relics integer not null default 0 check (relics >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint weekly_scores_week_player_unique unique (week_start, player_id)
);
create index weekly_scores_week_rank_idx
  on public.weekly_scores (week_start, score desc, distance desc, relics desc, updated_at asc);

create table public.weekly_archives (
  id bigint generated always as identity primary key,
  week_start date not null,
  week_end date not null,
  player_id text not null,
  player_name text not null default 'Player',
  score bigint not null check (score >= 0),
  distance bigint not null default 0 check (distance >= 0),
  relics integer not null default 0 check (relics >= 0),
  final_rank integer not null check (final_rank > 0),
  archived_at timestamptz not null default now(),
  constraint weekly_archives_week_player_unique unique (week_start, player_id),
  constraint weekly_archives_week_range_check check (week_end = week_start + 6)
);
create index weekly_archives_week_rank_idx
  on public.weekly_archives (week_start desc, final_rank asc);

alter table public.weekly_scores enable row level security;
alter table public.weekly_archives enable row level security;
grant select on public.weekly_scores to anon, authenticated;
grant select on public.weekly_archives to anon, authenticated;
create policy "Anyone can read weekly leaderboard"
  on public.weekly_scores for select to anon, authenticated using (true);
create policy "Anyone can read archived weekly leaderboards"
  on public.weekly_archives for select to anon, authenticated using (true);
revoke insert, update, delete on public.weekly_scores from anon, authenticated;
revoke insert, update, delete on public.weekly_archives from anon, authenticated;
