-- Week 13, where the worker stalls (follows ops 100, issue #1446). Ops 100
-- found no ESPN feed rows for week 13 at all: the Thursday game (KC at LAR,
-- 401873096) never reached live_play, and Kickoff League has no matchup_state
-- for the week. The worker code has not changed since the Nov 18 deploy and
-- week 12 fed normally, so this reads how far each stage of a week-13 tick got:
-- the slate, the scoreboard feed, matchups and their locks, the per-week rows
-- the tick writes, and the last feed rows of week 12. Read only; seats, not
-- names; NFL only.
\pset pager off
set search_path = public;

\echo '── 1. nfl_slate, weeks 12-14: does week 13 exist, with game ids?'
select week, count(*) as games, count(game_id) as with_game_id, min(kickoff) as first_kick, max(kickoff) as last_kick, max(updated_at) as last_write
  from nfl_slate where season = '2026' and week between 12 and 14 group by 1 order by 1;

\echo '── 2. game_feed, weeks 12-14 (written by every live tick from the scoreboard)'
select week, game_id, key, state, jsonb_array_length(plays) as plays, updated_at
  from game_feed where week between 12 and 14 and game_id not like 'SIM:%' order by week, updated_at desc limit 40;

\echo '── 3. matchups by week and status, weeks 12-14 (all native leagues)'
select m.week, m.status, count(*) as n, min(m.lock_at) as first_lock, count(*) filter (where s.matchup_id is not null) as with_state
  from matchup m join league l on l.id = m.league_id and l.provider = 'native'
  left join lateral (select matchup_id from matchup_state where matchup_id = m.id limit 1) s on true
 where m.week between 12 and 14 group by 1, 2 order by 1, 2;

\echo '── 4. Kickoff League week 13 matchups'
select id, status, lock_at, home_final, away_final, created_at
  from matchup where league_id = '5ae08e35-c852-42a6-b944-69779cb012d0' and week = 13 order by created_at;

\echo '── 5. last ESPN feed rows written, by week (live_play, ESPN ids only)'
select week, max(ingested_at) as last_in, count(distinct game_id) as games
  from live_play where game_id ~ '^[0-9]+$' and week between 11 and 14 group by 1 order by 1;

\echo '── 6. newest writes anywhere the tick touches every 25s'
select 'game_feed' as t, max(updated_at) as newest from game_feed
union all select 'matchup_state', max(updated_at) from matchup_state
union all select 'nfl_slate', max(updated_at) from nfl_slate
union all select 'sealed_pick', max(updated_at) from sealed_pick;
