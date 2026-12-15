-- ═══════════════════════════════════════════════════════════════════════════
-- 0542 · THE BRACKET BUILDER COUNTS THE SEASON'S OWN WEEKS; TURF WARRIORS AGAIN
--
-- 0541 left both leagues as they were:
--   • Turf Warriors: the builder refused, "regular-season games exist at week
--     15+". Its check counted every non-playoff week at or past the start,
--     preseason practice (board weeks 101+) included — the same slip 0536
--     fixed in set_playoff_rules. Any league with practice weeks could never
--     have its bracket built. generate_playoffs_bracket now checks only the
--     start week's own hundred (0476's body otherwise).
--   • Gridiron Gang: one power-up/coin row sits on a week-15 game. Listed
--     below by kind (table, reason, amount; no names), not touched.
-- Then Turf Warriors runs 0541's steps again, with the same guards.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function generate_playoffs_bracket(p_league_id uuid, p_seeds jsonb default null, p_auto boolean default false)
  returns jsonb language plpgsql security definer set search_path = public as $$
declare
  n int; members int; wk int; la timestamptz; seas text; seeds int[]; sj jsonb; rounds int;
  ladder int[];
begin
  if p_auto then
    if auth.uid() is not null and not (is_admin() or is_league_commish(p_league_id) or is_league_member(p_league_id)) then
      return jsonb_build_object('ok', false, 'error', 'forbidden');
    end if;
    if exists (select 1 from matchup m where m.league_id = p_league_id and m.is_playoff) then
      return jsonb_build_object('ok', true, 'generated', false, 'note', 'bracket already exists');
    end if;
    if not _regular_season_complete(p_league_id) then
      return jsonb_build_object('ok', false, 'error', 'the regular season is not finished');
    end if;
    p_seeds := null;
  elsif not (is_admin() or is_league_commish(p_league_id)) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if not _bracket_league(p_league_id) then
    return jsonb_build_object('ok', false, 'error', 'native leagues, or a season head-to-head contest league');
  end if;
  perform pg_advisory_xact_lock(hashtext(p_league_id::text));
  if exists (select 1 from draft d where d.league_id = p_league_id and d.status <> 'complete') then
    return jsonb_build_object('ok', false, 'error', 'wait for the draft to finish');
  end if;
  if exists (select 1 from matchup m where m.league_id = p_league_id and m.is_playoff and m.status <> 'scheduled') then
    return jsonb_build_object('ok', false, 'error', 'playoffs are underway — bracket is locked');
  end if;

  n := league_playoff_teams(p_league_id);
  select count(*)::int into members from league_membership where league_id = p_league_id;
  if n > members then return jsonb_build_object('ok', false, 'error', 'playoff teams exceed the league size'); end if;
  wk := league_playoff_start(p_league_id);
  -- 0542: the start week's own hundred only — preseason practice (101+) is not the regular season.
  if exists (select 1 from matchup m where m.league_id = p_league_id and not m.is_playoff and m.week >= wk and m.week / 100 = wk / 100) then
    return jsonb_build_object('ok', false, 'error', 'regular-season games exist at week ' || wk || '+ — pick a later start week');
  end if;
  rounds := case n when 2 then 1 when 4 then 2 else 3 end;

  if p_seeds is not null then
    if jsonb_typeof(p_seeds) <> 'array' or jsonb_array_length(p_seeds) <> n then
      return jsonb_build_object('ok', false, 'error', 'custom seeding must list exactly ' || n || ' teams');
    end if;
    select array_agg(v::int order by ord) into seeds
    from jsonb_array_elements_text(p_seeds) with ordinality t(v, ord);
    if (select count(distinct s) from unnest(seeds) s) <> n
       or exists (select 1 from unnest(seeds) s where not exists
         (select 1 from league_membership m where m.league_id = p_league_id and m.sleeper_roster_id = s)) then
      return jsonb_build_object('ok', false, 'error', 'custom seeding must name ' || n || ' different league teams');
    end if;
  else
    -- 0215: division winners first. Without divisions this IS the standings.
    select array_agg((s.e ->> 'roster_id')::int order by s.ord) into seeds
    from (select e, ord from jsonb_array_elements(league_seed_standings(p_league_id)) with ordinality t(e, ord)
          where ord <= n) s;
  end if;
  if seeds is null or array_length(seeds, 1) < n then
    return jsonb_build_object('ok', false, 'error', 'not enough teams to seed');
  end if;
  select array_agg((s.e ->> 'roster_id')::int order by s.ord) into ladder
  from (select e, ord from jsonb_array_elements(league_seed_standings(p_league_id)) with ordinality t(e, ord)) s
  where not ((s.e ->> 'roster_id')::int = any (seeds));

  delete from matchup where league_id = p_league_id and is_playoff;

  select l.season into seas from league l where l.id = p_league_id;
  select min(kickoff) into la from nfl_slate s where s.season = seas and s.week = wk;

  if n = 2 then
    insert into matchup (league_id, week, home_roster_id, away_roster_id, status, lock_at, is_playoff, playoff_round, bracket_pos, playoff_label)
    values (p_league_id, wk, seeds[1], seeds[2], 'scheduled', la, true, 1, 1, 'Championship');
  elsif n = 4 then
    insert into matchup (league_id, week, home_roster_id, away_roster_id, status, lock_at, is_playoff, playoff_round, bracket_pos, playoff_label) values
      (p_league_id, wk, seeds[1], seeds[4], 'scheduled', la, true, 1, 1, 'Semifinal'),
      (p_league_id, wk, seeds[2], seeds[3], 'scheduled', la, true, 1, 2, 'Semifinal');
  elsif n = 6 then
    insert into matchup (league_id, week, home_roster_id, away_roster_id, status, lock_at, is_playoff, playoff_round, bracket_pos, playoff_label) values
      (p_league_id, wk, seeds[3], seeds[6], 'scheduled', la, true, 1, 1, 'Round 1'),
      (p_league_id, wk, seeds[4], seeds[5], 'scheduled', la, true, 1, 2, 'Round 1');
  else
    insert into matchup (league_id, week, home_roster_id, away_roster_id, status, lock_at, is_playoff, playoff_round, bracket_pos, playoff_label) values
      (p_league_id, wk, seeds[1], seeds[8], 'scheduled', la, true, 1, 1, 'Quarterfinal'),
      (p_league_id, wk, seeds[4], seeds[5], 'scheduled', la, true, 1, 2, 'Quarterfinal'),
      (p_league_id, wk, seeds[3], seeds[6], 'scheduled', la, true, 1, 3, 'Quarterfinal'),
      (p_league_id, wk, seeds[2], seeds[7], 'scheduled', la, true, 1, 4, 'Quarterfinal');
  end if;

  perform make_consolation_round(p_league_id, wk, la, 1, ladder, 0, rounds = 1);

  sj := jsonb_build_object('teams', n, 'start_week', wk, 'rounds', rounds,
    'seeds', (select jsonb_agg(to_jsonb(s) order by ord) from unnest(seeds) with ordinality t(s, ord)),
    'consolation', coalesce(to_jsonb(ladder), '[]'::jsonb));
  update league set settings_json = coalesce(settings_json, '{}'::jsonb)
      || jsonb_build_object('playoff_bracket', sj) || jsonb_build_object('playoff_champion', null)
    where id = p_league_id;
  perform native_materialize(p_league_id);
  return jsonb_build_object('ok', true, 'bracket', sj);
end $$;


-- Gridiron Gang: what is tied to its week-15 games (read only)
do $$
declare lg uuid := '798acff0-e0bb-4e11-9e1b-4a3bb29525bd'; r record;
begin
  for r in select 'coin_ledger' as t, c.reason, c.delta, c.week, m.week as mw from coin_ledger c join matchup m on m.id = c.matchup_id
            where m.league_id = lg and not m.is_playoff and m.week between 15 and 99 loop
    raise notice '0542: Gridiron Gang · % · reason % · delta % · week %', r.t, r.reason, r.delta, coalesce(r.week, r.mw);
  end loop;
  raise notice '0542: Gridiron Gang · hero_applied % · pot_action % · applied_state %',
    (select count(*) from hero_applied h join matchup m on m.id = h.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99),
    (select count(*) from pot_action p join matchup m on m.id = p.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99),
    (select count(*) from applied_state a join matchup m on m.id = a.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99);
end $$;

do $$
declare lg uuid; nm text; n int; tied int; res jsonb; moved int; dropped int; open_wk15 int;
begin
  foreach lg in array array['29bb2fba-0491-4743-88b6-165b053d066c']::uuid[] loop
    select name into nm from league where id = lg and provider = 'sleeper';
    if nm is null then raise notice '0542: % — not a Sleeper league here, left alone', lg; continue; end if;
    select count(*)::int into n from league_membership where league_id = lg;
    if n <> 12 then raise notice '0542: % — % teams, not 12, left alone', nm, n; continue; end if;
    if exists (select 1 from matchup where league_id = lg and is_playoff) then
      raise notice '0542: % — a bracket already exists, left alone', nm; continue;
    end if;
    if exists (select 1 from matchup where league_id = lg and not is_playoff and week between 15 and 99 and status <> 'scheduled') then
      raise notice '0542: % — a week-15+ game has started, left alone', nm; continue;
    end if;
    select (select count(*) from hero_applied h join matchup m on m.id = h.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from pot_action p join matchup m on m.id = p.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from applied_state a join matchup m on m.id = a.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
         + (select count(*) from coin_ledger c join matchup m on m.id = c.matchup_id where m.league_id = lg and not m.is_playoff and m.week between 15 and 99)
      into tied;
    if tied > 0 then raise notice '0542: % — % power-up/coin row(s) on week 15+, left alone', nm, tied; continue; end if;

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

      raise notice '0542: % — week 15 regular season removed; 6 teams from week 15, seeds %; % week-15 game(s); % lineup pick(s) moved, % with no game (byes)',
        nm, res -> 'bracket' -> 'seeds', open_wk15, moved, dropped;
    exception when others then
      raise notice '0542: % — put back as it was (%)', nm, sqlerrm;
    end;
  end loop;
end $$;
