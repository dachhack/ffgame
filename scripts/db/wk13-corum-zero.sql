-- Week 13, Blake Corum scored 0 in Kickoff League (issue #1446: "how did i
-- get zero points out of Corum Thursday night?"; the ask: "Let's check the
-- scores. Looks like data flow issues"). ESPN's box score for KC at LAR on
-- Thursday Dec 3 (event 401873096, LAR 17-10) has him at 19-107 rushing and
-- 2-3 receiving, about 13 PPR. Drip's own parser, run on that summary with
-- today's Sleeper directory, resolves him to blake-corum and credits all 21
-- touches, so the question is what was STORED and what the matchup SCORED.
-- Read only. Seats, not names; NFL players only.
\pset pager off
set search_path = public;

\echo '── 0. worker heartbeat: last weekly-sync write, newest feed row'
select max(synced_at) as last_lineup_sync from sleeper_lineup;
select max(ingested_at) as newest_live_play, max(week) as newest_week from live_play;

\echo '── 1. week 13 feed rows per game (is any game missing or short?)'
select game_id, count(*) as n, count(distinct player_slug) as players, min(ingested_at) as first_in, max(ingested_at) as last_in
  from live_play where week = 13 group by 1 order by 1;

\echo '── 2. KC at LAR (401873096): rows per player'
select player_slug, count(*) as n,
       sum(case when k = 'rush' then y else 0 end) as rush_y,
       sum(case when k = 'rec' then 1 else 0 end) as rec
  from live_play where game_id = '401873096' group by 1 order by 2 desc;

\echo '── 3. blake-corum: every feed row, weeks 12-13'
select week, game_id, c, pid, k, y, td, ingested_at
  from live_play where player_slug = 'blake-corum' and week in (12, 13) order by week, c, pid;

\echo '── 4. Kickoff League: scoring catalog and mode'
select settings_json -> 'scoring' as scoring, settings_json ->> 'ppr' as ppr, kind, provider, settings_json ->> 'game_mode' as game_mode
  from league where id = '5ae08e35-c852-42a6-b944-69779cb012d0';

\echo '── 5. Kickoff League week 13: slot rows published for blake-corum'
select m.id as matchup, s.game_window, e ->> 'side' as side, e ->> 'slot' as slot, e ->> 'metric' as metric,
       e ->> 'score' as score, e ->> 'raw' as raw, e ->> 'play' as play
  from matchup m join matchup_state s on s.matchup_id = m.id
  cross join lateral jsonb_array_elements(coalesce(s.slot_scores, '[]'::jsonb)) e
 where m.league_id = '5ae08e35-c852-42a6-b944-69779cb012d0' and m.week = 13 and e ->> 'slug' = 'blake-corum'
 order by 1, 2, 3;

\echo '── 6. Kickoff League week 13: matchup states (is anything scoring at all?)'
select m.id as matchup, s.game_window, jsonb_array_length(coalesce(s.slot_scores, '[]'::jsonb)) as slot_rows,
       (select sum((e ->> 'score')::numeric) from jsonb_array_elements(coalesce(s.slot_scores, '[]'::jsonb)) e) as total
  from matchup m join matchup_state s on s.matchup_id = m.id
 where m.league_id = '5ae08e35-c852-42a6-b944-69779cb012d0' and m.week = 13
 order by 1, 2;
