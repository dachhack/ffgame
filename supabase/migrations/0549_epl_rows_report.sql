-- 0549: read only. Is the EPL (and MLS) data arriving from Stathead's new
-- address since the v0.749.6 switch (worker booted 2026-12-27 16:34 UTC)?
-- Counts and newest write stamps; no names. Changes nothing.
do $$
declare r record;
begin
  for r in select sport, game_date, count(*) games, count(*) filter (where status = 'final') finals,
                  count(*) filter (where status = 'live') live, max(updated_at) latest
             from sport_game where sport in ('epl', 'mls') and game_date between date '2026-12-25' and date '2026-12-28'
            group by sport, game_date order by sport, game_date loop
    raise notice '0549: % · % · % games (% final, % live) · newest write %', r.sport, r.game_date, r.games, r.finals, r.live, r.latest;
  end loop;
  for r in select sport, count(*) lines, count(distinct game_id) games, max(updated_at) latest
             from game_stat_line where sport in ('epl', 'mls') and updated_at > timestamptz '2026-12-27 16:34+00'
            group by sport loop
    raise notice '0549: % · % stat lines over % games written since the switch · newest %', r.sport, r.lines, r.games, r.latest;
  end loop;
  raise notice '0549: EPL/MLS stat lines written since the switch: %',
    (select count(*) from game_stat_line where sport in ('epl', 'mls') and updated_at > timestamptz '2026-12-27 16:34+00');
  raise notice '0549: now %', now();
end $$;
