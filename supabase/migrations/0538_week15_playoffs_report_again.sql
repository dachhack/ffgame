-- ═══════════════════════════════════════════════════════════════════════════
-- 0538 · WEEK 15 PLAYOFFS — THE LOOK, AGAIN (read only)
--
-- Founder: "let's have week 15 be the start of all playoffs. 4 teams for 8
-- team leagues. 6 teams in 10 team leagues with byes for top 2 seeds" — just
-- the leagues the founder runs; 12-team leagues get the same 6 with byes;
-- "let's remove the regular season week 15 and start play offs".
--
-- Removing week 15 deletes its games and, by cascade, the lineups and any
-- power-ups set for them. This migration CHANGES NOTHING: for each NFL
-- bracket league the founder commissions it prints the size, the bracket it
-- would get, the regular-season games at week 15+, how many are already
-- under way, the lineups saved for them, and any power-ups or coin tied to
-- them. 0539 does the change, from what this shows.
-- 0537 found no league: the founder's handle isn't on the commissioner's
-- account. The founder is the app's pilot owner (0006's app_admin), so the
-- leagues are found through that sign-in instead (no name or email here).
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare found int := 0; r record; n int; games int; started int; picks int; powerups int; coin int; done14 int; plan text;
begin
  for r in
    select l.id, l.name, l.season
      from league l
     where l.commissioner_id in (select au.id from auth.users au
                                   join app_admin a on lower(a.email) = lower(au.email)
                                  where a.note = 'pilot owner')
     order by l.name
  loop
    found := found + 1;
    if league_sport(r.id) <> 'nfl' or league_is_college_calendar(r.id) or not _bracket_league(r.id) then
      raise notice '0538: % (%) — not an NFL bracket league, left alone', r.name, r.id; continue;
    end if;
    select count(*)::int into n from league_membership where league_id = r.id;
    plan := case n when 8 then '4 teams' when 10 then '6 teams, top 2 bye' when 12 then '6 teams, top 2 bye' else 'NO RULE for ' || n || ' teams — left alone' end;
    select count(*)::int, count(*) filter (where status <> 'scheduled')::int into games, started
      from matchup where league_id = r.id and not is_playoff and week between 15 and 99;
    select count(*)::int into done14 from matchup where league_id = r.id and not is_playoff and week < 15 and status <> 'final';
    select count(*)::int into picks from sealed_pick sp join matchup m on m.id = sp.matchup_id
     where m.league_id = r.id and not m.is_playoff and m.week between 15 and 99;
    select (select count(*) from hero_applied h join matchup m on m.id = h.matchup_id where m.league_id = r.id and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from pot_action p join matchup m on m.id = p.matchup_id where m.league_id = r.id and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from applied_state a join matchup m on m.id = a.matchup_id where m.league_id = r.id and not m.is_playoff and m.week between 15 and 99)
      into powerups;
    select count(*)::int into coin from coin_ledger c join matchup m on m.id = c.matchup_id
     where m.league_id = r.id and not m.is_playoff and m.week between 15 and 99;
    raise notice '0538: % (%) season % · % teams → % · now: % teams from week % · bracket built: % · reg games wk15+: % (started %) · unfinished before wk15: % · lineups: % · power-ups: % · coin rows: %',
      r.name, r.id, r.season, n, plan, league_playoff_teams(r.id), league_playoff_start(r.id),
      exists (select 1 from matchup where league_id = r.id and is_playoff), games, started, done14, picks, powerups, coin;
  end loop;
  raise notice '0538: % league(s) found for the pilot owner', found;
end $$;
