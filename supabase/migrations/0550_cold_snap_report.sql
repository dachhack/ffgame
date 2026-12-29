-- 0550: read only. Issue #1482 — a Gridiron Gang member fired two Cold Snaps
-- on Dec 28 (~01:48 UTC Dec 29) and the opponent kept scoring. For every Cold
-- Snap recorded in that league's weeks 15–18: the clock it was recorded at,
-- the target, the game clock the feed had reached when it was recorded, and
-- whether the target scored inside the 10 frozen minutes. Seats, not names.
-- Changes nothing.
do $$
declare
  r record; e record; pk record;
  lg constant uuid := '798acff0-e0bb-4e11-9e1b-4a3bb29525bd';
  opp uuid; gid text; feed_c int; n_in int; n_after int; ev int;
begin
  for r in
    select a.matchup_id, a.app_user_id, a.week, a.updated_at, a.payload_json->'targeted'->'coldSnap' cs,
           m.status, m.home_roster_id, m.away_roster_id
      from applied_state a join matchup m on m.id = a.matchup_id
     where m.league_id = lg and m.week between 15 and 18
       and jsonb_typeof(a.payload_json->'targeted'->'coldSnap') = 'object'
  loop
    raise notice '0550: matchup % · week % · status % · seats %v% · state saved %',
      left(r.matchup_id::text, 8), r.week, r.status, r.home_roster_id, r.away_roster_id, r.updated_at;
    select sp.app_user_id into opp from sealed_pick sp
      where sp.matchup_id = r.matchup_id and sp.app_user_id <> r.app_user_id limit 1;
    for e in select key, value::numeric clock from jsonb_each_text(r.cs) loop
      select * into pk from sealed_pick sp where sp.matchup_id = r.matchup_id and sp.app_user_id = opp
        and sp.game_window || '|' || sp.roster_slot = e.key;
      gid := (select lp.game_id from live_play lp where lp.week = r.week and lp.player_slug = pk.player_slug limit 1);
      feed_c := (select max(lp.c) from live_play lp where lp.week = r.week and lp.game_id = gid and lp.ingested_at <= r.updated_at);
      n_in := (select count(*) from live_play lp where lp.week = r.week and lp.player_slug = pk.player_slug and lp.c >= e.clock and lp.c < e.clock + 600);
      n_after := (select count(*) from live_play lp where lp.week = r.week and lp.player_slug = pk.player_slug and lp.ingested_at > r.updated_at and lp.ingested_at < r.updated_at + interval '30 minutes');
      ev := (select count(*) from matchup_state ms, jsonb_array_elements(ms.events_json) x
              where ms.matchup_id = r.matchup_id and x::text ilike '%cold snap%');
      raise notice '0550:   cold snap on % → target % (game %) · recorded clock % · feed clock when saved % · target plays inside clock window % · target plays ingested in the 30 min after save % · frozen events on the board %',
        e.key, coalesce(pk.player_slug, '(none)'), coalesce(gid, '?'), e.clock, coalesce(feed_c::text, 'none'), n_in, n_after, ev;
    end loop;
  end loop;
end $$;
