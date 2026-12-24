-- 0548: read only. Did week 16's Sleeper rosters land after the worker
-- 0548: read only. Did week 16's Sleeper rosters land after v0.749.3?
do $$
declare r record;
begin
  for r in select l.name, sl.week, count(*) n, sum(jsonb_array_length(coalesce(sl.starters_json, '[]'::jsonb))) players
             from sleeper_lineup sl join league l on l.id = sl.league_id
            where l.id in ('798acff0-e0bb-4e11-9e1b-4a3bb29525bd', '29bb2fba-0491-4743-88b6-165b053d066c') and sl.week between 15 and 17
            group by l.name, sl.week order by l.name, sl.week loop
    raise notice '0548: % · week % · % rosters · % players', r.name, r.week, r.n, r.players;
  end loop;
  for r in select l.name, m.week, count(*) n, count(*) filter (where m.is_playoff) po from matchup m join league l on l.id = m.league_id
            where l.id in ('798acff0-e0bb-4e11-9e1b-4a3bb29525bd', '29bb2fba-0491-4743-88b6-165b053d066c') and m.week between 15 and 17
            group by l.name, m.week order by l.name, m.week loop
    raise notice '0548: % · week % · % games (% bracket)', r.name, r.week, r.n, r.po;
  end loop;
end $$;
