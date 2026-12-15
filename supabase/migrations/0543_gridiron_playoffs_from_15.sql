-- ═══════════════════════════════════════════════════════════════════════════
-- 0543: Gridiron Gang plays its playoffs from week 15, six teams (top 2 bye).
-- 0541/0542 left it alone: one team had a hero power-up set up on its week-15
-- regular-season game (hero_applied — the client's saved setup, no coin row).
-- The founder chose to clear it: the setup goes with the old game, and the
-- team sets it again on its new week-15 game (bye teams have none).
-- Same steps and guards as 0541/0542, except hero_applied no longer blocks;
-- pot_action, applied_state and coin rows still do.
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare lg uuid := '798acff0-e0bb-4e11-9e1b-4a3bb29525bd'; nm text; n int; tied int; res jsonb; moved int; dropped int;
        open_wk15 int; hero_roster int; hero_seed int;
begin
  select name into nm from league where id = lg and provider = 'sleeper';
  if nm is null then raise notice '0543: % — not a Sleeper league here, left alone', lg; return; end if;
  select count(*)::int into n from league_membership where league_id = lg;
  if n <> 12 then raise notice '0543: % — % teams, not 12, left alone', nm, n; return; end if;
  if exists (select 1 from matchup where league_id = lg and is_playoff) then
    raise notice '0543: % — a bracket already exists, left alone', nm; return;
  end if;
  if exists (select 1 from matchup where league_id = lg and not is_playoff and week between 15 and 99 and status <> 'scheduled') then
    raise notice '0543: % — a week-15+ game has started, left alone', nm; return;
  end if;
  select (select count(*) from pot_action p join matchup m on m.id = p.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
       + (select count(*) from applied_state a join matchup m on m.id = a.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
       + (select count(*) from coin_ledger c join matchup m on m.id = c.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
    into tied;
  if tied > 0 then raise notice '0543: % — % pot/applied/coin row(s) on week 15+, left alone', nm, tied; return; end if;

  -- the team whose hero setup is cleared (seed reported, no names)
  select lm.sleeper_roster_id into hero_roster
    from hero_applied h join matchup m on m.id = h.matchup_id
    join league_membership lm on lm.league_id = lg and lm.app_user_id = h.app_user_id
                             and lm.sleeper_roster_id in (m.home_roster_id, m.away_roster_id)
   where m.league_id = lg and not m.is_playoff and m.week between 15 and 99
   limit 1;

  begin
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

    delete from matchup where league_id = lg and not is_playoff and week between 15 and 99;

    update league set settings_json = coalesce(settings_json, '{}'::jsonb)
        || jsonb_build_object('playoff_teams', 6, 'playoff_start_week', 15)
     where id = lg;
    res := generate_playoffs_bracket(lg, null, true);
    if coalesce((res ->> 'ok')::boolean, false) is not true or res ->> 'generated' = 'false' then
      raise exception 'bracket refused: %', res;
    end if;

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
    select ord::int into hero_seed from jsonb_array_elements_text(res -> 'bracket' -> 'seeds') with ordinality t(v, ord)
     where v::int = hero_roster;

    raise notice '0543: % — week 15 regular season removed; 6 teams from week 15, seeds %; % week-15 game(s); % lineup pick(s) moved, % with no game (byes); hero setup cleared for %',
      nm, res -> 'bracket' -> 'seeds', open_wk15, moved, dropped,
      case when hero_roster is null then 'no team'
           when hero_seed is null then 'a consolation team'
           else 'seed #' || hero_seed end;
  exception when others then
    raise notice '0543: % — put back as it was (%)', nm, sqlerrm;
  end;
end $$;
