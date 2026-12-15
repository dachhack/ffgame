-- ═══════════════════════════════════════════════════════════════════════════
-- 0535 · THE BRACKET STARTS AFTER THE SEASON DOES
--
-- Gridiron Gang's playoffs were set to start in week 15 (the default) while
-- its schedule holds a full regular-season week 15. generate_playoffs_bracket
-- refuses a start week with regular-season games at or after it, so once
-- week 15 went final the bracket would never have been built, and the app's
-- projected bracket (v0.745.0) put the semifinals on a regular-season week.
-- Founder: "Keep week 15 regular season, start 16, and make both fixes."
--
--   • set_playoff_rules refuses a start week that already has regular-season
--     games, naming the first week that works (0476's body otherwise).
--   • playoff_state reports `regular_last_week`, so the app's projected
--     bracket opens after the regular season (0073's body otherwise).
--   • Gridiron Gang starts its playoffs in week 16. Guarded: only while no
--     bracket exists and week 15 is still regular season there.
--   • Every other league in the same state is LISTED (notice), not changed.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function set_playoff_rules(p_league_id uuid, p_teams int default null, p_start_week int default null)
  returns jsonb language plpgsql security definer set search_path = public as $$
declare n int; college boolean; sw int; tm int; rounds int; last_wk int; seas text; reg_last int;
begin
  if not (is_admin() or is_league_commish(p_league_id)) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if league_sport(p_league_id) <> 'nfl' then
    return jsonb_build_object('ok', false, 'error', 'playoffs are not built for a daily sport yet');
  end if;
  if not _bracket_league(p_league_id) then
    return jsonb_build_object('ok', false, 'error', 'native leagues, or a season head-to-head contest league');
  end if;
  if exists (select 1 from matchup m where m.league_id = p_league_id and m.is_playoff and m.status <> 'scheduled') then
    return jsonb_build_object('ok', false, 'error', 'playoffs are underway — settings are locked');
  end if;
  select count(*)::int into n from league_membership where league_id = p_league_id;
  -- 0 = OFF. Anything else is still a real bracket, and the shapes the builder
  -- knows how to seed and advance are still 2, 4, 6 and 8 (0073/0215) — a
  -- larger field needs the bracket engine generalised, not just this bound.
  if p_teams is not null and p_teams <> 0 and (p_teams not in (2, 4, 6, 8) or p_teams > n) then
    return jsonb_build_object('ok', false, 'error', 'playoff teams must be 0 (no playoffs), 2, 4, 6, or 8 (and fit the league)');
  end if;
  -- 0374: a college-calendar league's weeks are board weeks 201..215; a plain
  -- college week number (2..15) is read as one. Its bracket must also END by
  -- Week 15, since the college regular season does.
  college := league_is_college_calendar(p_league_id);
  if college then
    if p_start_week is not null and p_start_week between 2 and 15 then p_start_week := 200 + p_start_week; end if;
    -- 0375: bowl weeks (216+) are playable too; the last playable week is the
    -- last one the college slate holds for this season (Week 15 without bowls).
    select season into seas from league where id = p_league_id;
    last_wk := greatest(215, coalesce((select max(week) from nfl_slate where season = seas and week between 216 and 223), 215));
    if p_start_week is not null and (p_start_week < 202 or p_start_week > last_wk) then
      return jsonb_build_object('ok', false, 'error',
        'college playoffs must start between college Week 2 and ' || college_week_label(last_wk));
    end if;
    sw := coalesce(p_start_week, league_playoff_start(p_league_id));
    tm := coalesce(p_teams, league_playoff_teams(p_league_id));
    rounds := case tm when 0 then 0 when 2 then 1 when 4 then 2 else 3 end;
    if rounds > 0 and sw + rounds - 1 > last_wk then
      return jsonb_build_object('ok', false, 'error',
        'a bracket of ' || tm || ' needs ' || rounds || ' weeks — start by ' || college_week_label(last_wk - rounds + 1)
        || ' so it ends by ' || college_week_label(last_wk));
    end if;
  elsif p_start_week is not null and (p_start_week < 2 or p_start_week > 18) then
    return jsonb_build_object('ok', false, 'error', 'playoffs must start between week 2 and 18');
  end if;
  -- 0535: a bracket can't open on a week that already holds regular-season
  -- games (generate_playoffs_bracket refuses it, so the season would end
  -- with no bracket at all). Checked whenever the result is a bracket.
  sw := coalesce(p_start_week, league_playoff_start(p_league_id));
  tm := coalesce(p_teams, league_playoff_teams(p_league_id));
  if tm > 0 and not exists (select 1 from matchup m where m.league_id = p_league_id and m.is_playoff) then
    select max(week) into reg_last from matchup m where m.league_id = p_league_id and not m.is_playoff;
    if reg_last is not null and sw <= reg_last then
      return jsonb_build_object('ok', false, 'error',
        case when college then college_week_label(sw) else 'week ' || sw end
        || ' already has regular-season games — start the playoffs at '
        || case when college then college_week_label(reg_last + 1) else 'week ' || (reg_last + 1) end || ' or later');
    end if;
  end if;
  -- Turning them OFF clears a bracket that was only ever SCHEDULED. The guard
  -- above already refused if any playoff game has been played, so this can
  -- never erase a result.
  if p_teams = 0 then
    delete from matchup where league_id = p_league_id and is_playoff;
  end if;
  update league set settings_json = coalesce(settings_json, '{}'::jsonb)
      || case when p_teams is not null then jsonb_build_object('playoff_teams', p_teams) else '{}'::jsonb end
      || case when p_start_week is not null then jsonb_build_object('playoff_start_week', p_start_week) else '{}'::jsonb end
    where id = p_league_id;
  return jsonb_build_object('ok', true,
    'playoff_teams', league_playoff_teams(p_league_id),
    'playoff_start_week', league_playoff_start(p_league_id));
end $$;

create or replace function playoff_state(p_league_id uuid)
  returns jsonb language plpgsql stable security definer set search_path = public as $$
declare br jsonb; champ int;
begin
  if not (is_league_member(p_league_id) or is_league_commish(p_league_id) or is_admin()) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select settings_json -> 'playoff_bracket',
         nullif(settings_json ->> 'playoff_champion', '')::int
    into br, champ from league where id = p_league_id;
  if br = 'null'::jsonb then br := null; end if;
  return jsonb_build_object(
    'ok', true,
    'playoff_teams', league_playoff_teams(p_league_id),
    'playoff_start_week', league_playoff_start(p_league_id),
    'generated', br is not null,
    'underway', exists (select 1 from matchup m where m.league_id = p_league_id and m.is_playoff and m.status <> 'scheduled'),
    'rounds', br -> 'rounds', 'seeds', br -> 'seeds',
    'consolation', coalesce(br -> 'consolation', '[]'::jsonb),
    'champion', champ,
    'champion_team', (select team_name from league_membership
      where league_id = p_league_id and sleeper_roster_id = champ),
    'matchups', coalesce((select jsonb_agg(jsonb_build_object(
        'id', mu.id, 'week', mu.week, 'round', mu.playoff_round, 'pos', mu.bracket_pos,
        'label', mu.playoff_label, 'status', mu.status, 'consolation', mu.is_consolation,
        'home', mu.home_roster_id, 'away', mu.away_roster_id,
        'home_final', mu.home_final, 'away_final', mu.away_final,
        -- consolation ties hold rungs — no winner to show
        'winner', case when mu.status = 'final' and mu.home_final is not null
                            and not (mu.is_consolation and mu.home_final = mu.away_final)
                       then playoff_winner(mu, br -> 'seeds') end)
        order by mu.is_consolation, mu.playoff_round, mu.bracket_pos)
      from matchup mu where mu.league_id = p_league_id and mu.is_playoff), '[]'::jsonb),
    'standings', league_standings(p_league_id),
    -- 0535: the last week with regular-season games, so a projected bracket
    -- opens after it rather than on top of it.
    'regular_last_week', (select max(week) from matchup m where m.league_id = p_league_id and not m.is_playoff));
end $$;

grant execute on function set_playoff_rules(uuid, int, int) to authenticated;
grant execute on function playoff_state(uuid) to authenticated;

do $$
declare lg uuid := '798acff0-e0bb-4e11-9e1b-4a3bb29525bd'; reg_last int; r record;
begin
  select max(week) into reg_last from matchup where league_id = lg and not is_playoff;
  if exists (select 1 from matchup where league_id = lg and is_playoff) then
    raise notice '0535: Gridiron Gang already has a bracket — start week left as is';
  elsif reg_last is distinct from 15 then
    raise notice '0535: Gridiron Gang''s last regular-season week is %, not 15 — nothing changed', reg_last;
  else
    update league set settings_json = coalesce(settings_json, '{}'::jsonb) || jsonb_build_object('playoff_start_week', 16)
     where id = lg;
    raise notice '0535: Gridiron Gang playoffs now start week %', league_playoff_start(lg);
  end if;

  for r in
    select l.id, l.name, league_playoff_start(l.id) as sw, max(m.week) as reg_last
      from league l join matchup m on m.league_id = l.id and not m.is_playoff
     where l.id <> lg and league_playoff_teams(l.id) > 0
       and not exists (select 1 from matchup p where p.league_id = l.id and p.is_playoff)
     group by l.id, l.name
    having league_playoff_start(l.id) <= max(m.week)
  loop
    raise notice '0535: also clashing — % (%): playoffs set for week %, regular season runs to week %', r.name, r.id, r.sw, r.reg_last;
  end loop;
end $$;
