-- ═══════════════════════════════════════════════════════════════════════════
-- 0539 · WEEK 15 PLAYOFFS — THE SIZES
--
-- Founder: playoffs from week 15 in the leagues they run, 4 teams for 8-team
-- leagues, 6 with byes for the top 2 in 10- and 12-team leagues. 0538's look
-- found every native/contest bracket league they run already starting at
-- week 15 with no regular-season games at 15+, so nothing is removed. Gridiron
-- Gang and Turf Warriors are Sleeper leagues: Sleeper sets their schedule and
-- playoffs, not this app.
--
-- Three leagues need a 6-team bracket instead of 4:
--   Drip Open 2026 (10 teams, no bracket yet),
--   Weekly Bullseye Leagye, Weekly Cointest (12 teams, a 4-team bracket built).
-- For each: only if its regular season is complete, no bracket game has
-- started, and nobody has a lineup, power-up or coin tied to a bracket game
-- yet. Then the old (unplayed) bracket goes, the size is 6 from week 15, and
-- the bracket is rebuilt from the league's own seeding (the generator's auto
-- path, which also refuses anything it shouldn't). Every step is printed.
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare lg uuid; nm text; tied int; res jsonb;
begin
  foreach lg in array array['8d9867e4-8fd8-47d7-9c81-110c637193b6', '12dc3802-c005-4ded-9df2-bc315435dfc6',
                            '5551fed6-ba4f-42e7-8326-3fe65c18c6c5']::uuid[] loop
    select name into nm from league where id = lg;
    if nm is null then raise notice '0539: % — no such league', lg; continue; end if;
    if (select count(*) from league_membership where league_id = lg) not in (10, 12) then
      raise notice '0539: % — not 10 or 12 teams, left alone', nm; continue;
    end if;
    if not _regular_season_complete(lg) then
      raise notice '0539: % — regular season not complete, left alone', nm; continue;
    end if;
    if exists (select 1 from matchup where league_id = lg and is_playoff and status <> 'scheduled') then
      raise notice '0539: % — a bracket game has started, left alone', nm; continue;
    end if;
    select (select count(*) from sealed_pick s join matchup m on m.id = s.matchup_id where m.league_id = lg and m.is_playoff)
         + (select count(*) from hero_applied h join matchup m on m.id = h.matchup_id where m.league_id = lg and m.is_playoff)
         + (select count(*) from pot_action p join matchup m on m.id = p.matchup_id where m.league_id = lg and m.is_playoff)
         + (select count(*) from applied_state a join matchup m on m.id = a.matchup_id where m.league_id = lg and m.is_playoff)
         + (select count(*) from coin_ledger c join matchup m on m.id = c.matchup_id where m.league_id = lg and m.is_playoff)
      into tied;
    if tied > 0 then
      raise notice '0539: % — % lineup/power-up/coin row(s) on its bracket games, left alone', nm, tied; continue;
    end if;
    -- One league at a time: if the rebuild says no, this league is put back
    -- exactly as it was (the block's savepoint) and the next one goes on.
    begin
      delete from matchup where league_id = lg and is_playoff;
      update league set settings_json = coalesce(settings_json, '{}'::jsonb)
          || jsonb_build_object('playoff_teams', 6, 'playoff_start_week', 15) - 'playoff_bracket'
       where id = lg;
      res := generate_playoffs_bracket(lg, null, true);
      if coalesce((res ->> 'ok')::boolean, false) is not true or res ->> 'generated' = 'false' then
        raise exception 'rebuild refused: %', res;
      end if;
      raise notice '0539: % — 6 teams from week %: %', nm, league_playoff_start(lg), res -> 'bracket' -> 'seeds';
    exception when others then
      raise notice '0539: % — put back as it was (%)', nm, sqlerrm;
    end;
  end loop;
end $$;
