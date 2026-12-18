-- 0546: read only. Did the FantasyCalc board land (v0.749.0)? Changes nothing.
do $$
declare r record;
begin
  for r in select source, kind, count(*) n, count(slug) placed, max(fetched_at) latest from dyn_board group by source, kind order by source, kind loop
    raise notice '0546: dynasty board · % · % · % rows (% with a slug) · stamped %', r.source, r.kind, r.n, r.placed, r.latest;
  end loop;
  raise notice '0546: fresh for the screens: %', (select coalesce(max(fetched_at) > now() - interval '10 days', false) from dyn_board);
  raise notice '0546: 2027 Mid 1st 1QB % · 2028 Mid 1st %', (select v1qb from dyn_board where key = 'pick:2027 Mid 1st'), (select v1qb from dyn_board where key = 'pick:2028 Mid 1st');
end $$;
