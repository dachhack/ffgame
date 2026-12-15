-- ═══════════════════════════════════════════════════════════════════════════
-- 0541 · GRIDIRON GANG AND TURF WARRIORS: PLAYOFFS FROM WEEK 15
--
-- Founder: playoffs from week 15 in the leagues they run; 12-team leagues get
-- six teams with byes for the top two; "let's remove the regular season week
-- 15 and start play offs"; and (0540) Sleeper is rosters only.
--
-- For each league, only if: a Sleeper league of 12 teams, no bracket yet,
-- every game at week 15+ still unstarted, and no power-up or coin tied to
-- one. Then:
--   1. the lineups saved for week 15 are kept aside;
--   2. the regular-season games at week 15+ go (Sleeper's mirror of them;
--      0540's trigger keeps them from coming back);
--   3. six teams from week 15, and the bracket is built from the league's own
--      seeding (the generator's auto path, which refuses an unfinished season);
--   4. each saved lineup moves onto its team's week-15 game: a round-1 game
--      (#3–#6) or the consolation ladder (#7–#12). #1 and #2 have a bye, so
--      theirs has no game to go to. Counted either way.
-- One league at a time: anything refused puts that league back as it was.
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare lg uuid; nm text; n int; tied int; res jsonb; moved int; dropped int; open_wk15 int;
begin
  foreach lg in array array['798acff0-e0bb-4e11-9e1b-4a3bb29525bd', '29bb2fba-0491-4743-88b6-165b053d066c']::uuid[] loop
    select name into nm from league where id = lg and provider = 'sleeper';
    if nm is null then raise notice '0541: % — not a Sleeper league here, left alone', lg; continue; end if;
    select count(*)::int into n from league_membership where league_id = lg;
    if n <> 12 then raise notice '0541: % — % teams, not 12, left alone', nm, n; continue; end if;
    if exists (select 1 from matchup where league_id = lg and is_playoff) then
      raise notice '0541: % — a bracket already exists, left alone', nm; continue;
    end if;
    if exists (select 1 from matchup where league_id = lg and not is_playoff and week between 15 and 99 and status <> 'scheduled') then
      raise notice '0541: % — a week-15+ game has started, left alone', nm; continue;
    end if;
    select (select count(*) from hero_applied h join matchup m on m.id = h.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from pot_action p join matchup m on m.id = p.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from applied_state a join matchup m on m.id = a.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from coin_ledger c join matchup m on m.id = c.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
      into tied;
    if tied > 0 then raise notice '0541: % — % power-up/coin row(s) on week 15+, left alone', nm, tied; continue; end if;

    begin
      -- 1. the week-15 lineups, each with the seat it was set for
      create temp table if not exists _wk15_picks on commit drop as
        select null::uuid as league_id, 0 as roster_id, s.app_user_id, s.game_window, s.roster_slot, s.player_slug, s.metric_id
          from sealed_pick s where false;
      delete from _wk15_picks where league_id = lg;
      insert into _wk15_picks
        select lg, case when exists (select 1 from league_membership lm where lm.league_id = lg and lm.app_user_id = s.app_user_id
                                              and lm.sleeper_roster_id = m.home_roster_id)
                        then m.home_roster_id else m.away_roster_id end,
               s.app_user_id, s.game_window, s.roster_slot, s.player_slug, s.metric_id
          from sealed_pick s join matchup m on m.id = s.matchup_id
         where m.league_id = lg and not m.is_playoff and m.week = 15;

      -- 2. Sleeper's week 15+ out
      delete from matchup where league_id = lg and not is_playoff and week between 15 and 99;

      -- 3. six teams from week 15, bracket built
      update league set settings_json = coalesce(settings_json, '{}'::jsonb)
          || jsonb_build_object('playoff_teams', 6, 'playoff_start_week', 15)
       where id = lg;
      res := generate_playoffs_bracket(lg, null, true);
      if coalesce((res ->> 'ok')::boolean, false) is not true or res ->> 'generated' = 'false' then
        raise exception 'bracket refused: %', res;
      end if;

      -- 4. each lineup onto its team's week-15 game, if it has one
      perform set_config('drip.commish_lineup', 'on', true);
      insert into sealed_pick (matchup_id, app_user_id, game_window, roster_slot, player_slug, metric_id)
        select m.id, p.app_user_id, p.game_window, p.roster_slot, p.player_slug, p.metric_id
          from _wk15_picks p join matchup m on m.league_id = lg and m.is_playoff and m.week = 15
                                          and p.roster_id in (m.home_roster_id, m.away_roster_id)
         where p.league_id = lg
        on conflict do nothing;
      get diagnostics moved = row_count;
      perform set_config('drip.commish_lineup', '', true);
      select count(*)::int - moved into dropped from _wk15_picks where league_id = lg;
      select count(*)::int into open_wk15 from matchup where league_id = lg and is_playoff and week = 15;

      raise notice '0541: % — week 15 regular season removed; 6 teams from week 15, seeds %; % week-15 game(s); % lineup pick(s) moved, % with no game (byes)',
        nm, res -> 'bracket' -> 'seeds', open_wk15, moved, dropped;
    exception when others then
      raise notice '0541: % — put back as it was (%)', nm, sqlerrm;
    end;
  end loop;
end $$;
