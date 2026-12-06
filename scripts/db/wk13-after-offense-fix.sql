-- Week 13 after the offense fix (v0.741.1, issue #1446). ESPN had refused the
-- Fly worker since Dec 1, so week 13 never locked or stored a play; the relay
-- went live 2026-12-06 17:57 UTC. Read only: did Thursday's game (KC at LAR,
-- 401873096) land, does Blake Corum have his 19-107 rushing / 2-3 receiving,
-- are Sunday's games feeding, did matchups lock, and what did Kickoff League
-- publish for him. Seats, not names; NFL only.
\pset pager off
set search_path = public;

\echo '── 1. week 13 ESPN feed rows per game'
select game_id, count(*) as n, count(distinct player_slug) as players, max(ingested_at) as last_in
  from live_play where week = 13 and game_id ~ '^[0-9]+$' group by 1 order by 1;

\echo '── 2. blake-corum, week 13, by play kind'
select k, count(*) as n, sum(y) as y, sum(td) as td
  from live_play where week = 13 and player_slug = 'blake-corum' group by 1 order by 1;

\echo '── 3. game_feed week 13'
select game_id, key, state, jsonb_array_length(plays) as plays, updated_at
  from game_feed where week = 13 order by updated_at desc limit 20;

\echo '── 4. matchups week 13 by status (native leagues)'
select m.status, count(*) as n
  from matchup m join league l on l.id = m.league_id and l.provider = 'native'
 where m.week = 13 group by 1 order by 1;

\echo '── 5. Kickoff League week 13: slot rows for blake-corum'
select m.id as matchup, s.game_window, e ->> 'side' as side, e ->> 'slot' as slot, e ->> 'metric' as metric,
       e ->> 'score' as score, e ->> 'raw' as raw
  from matchup m join matchup_state s on s.matchup_id = m.id
  cross join lateral jsonb_array_elements(coalesce(s.slot_scores, '[]'::jsonb)) e
 where m.league_id = '5ae08e35-c852-42a6-b944-69779cb012d0' and m.week = 13 and e ->> 'slug' = 'blake-corum'
 order by 1, 2, 3;
