-- #1482 follow-up, READ ONLY: Gridiron Gang's week-16 semifinal (matchup
-- 95e6836d, seats 11 v 6). Its stored final reads 51.90–106.70 while the
-- engine re-resolves it now at 72.30–146.10. Per window: the stored totals,
-- when they were last written, and every stored spot score — to set beside
-- today's diff-week run of the same matchup. Seats and players, no members.
\pset pager off
set search_path = public;
select m.week, m.status, m.home_roster_id, m.away_roster_id, m.home_final, m.away_final, m.lock_at, m.is_playoff, m.playoff_label
  from matchup m where m.id::text like '95e6836d%' and m.week = 16;
select ms.game_window, ms.home_score, ms.away_score, ms.updated_at,
       jsonb_array_length(coalesce(ms.slot_scores, '[]'::jsonb)) spots
  from matchup_state ms join matchup m on m.id = ms.matchup_id
 where m.id::text like '95e6836d%' and m.week = 16 order by ms.game_window;
select ms.game_window, s->>'side' side, s->>'win' win, s->>'slot' slot, s->>'slug' player, s->>'metric' metric, s->>'score' score
  from matchup_state ms join matchup m on m.id = ms.matchup_id, jsonb_array_elements(coalesce(ms.slot_scores, '[]'::jsonb)) s
 where m.id::text like '95e6836d%' and m.week = 16 order by s->>'side', s->>'win', (s->>'slot');
-- the newest play the store holds for week 16, and when it arrived
select max(lp.ingested_at) newest_ingest, max(lp.c) filter (where lp.game_id = '401873155') snf_last_clock,
       max(lp.ingested_at) filter (where lp.game_id = '401873155') snf_last_ingest
  from live_play lp where lp.week = 16;
