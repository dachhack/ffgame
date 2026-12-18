-- 0545: read only. Did the worker's first Sleeper sweep land (v0.748.0)?
-- Counts per source for week 15's rows and the season board; changes nothing.
do $$
declare r record;
begin
  for r in select source, count(*) n, max(updated_at) latest from nfl_week_proj where season = '2026' and week = 15 group by source order by source loop
    raise notice '0545: week 15 · % · % rows · latest %', r.source, r.n, r.latest;
  end loop;
  for r in select source, count(*) n, max(fetched_at) latest from proj_board group by source order by source loop
    raise notice '0545: season board · % · % rows · stamped %', r.source, r.n, r.latest;
  end loop;
  raise notice '0545: StatHead last build held %', (select max(as_of) from nfl_def_vs_pos);
end $$;
