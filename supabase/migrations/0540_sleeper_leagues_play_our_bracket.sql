-- ═══════════════════════════════════════════════════════════════════════════
-- 0540 · SLEEPER LEAGUES PLAY THE APP'S BRACKET
--
-- Founder: "We shouldn't be taking brackets from sleeper. All of the
-- competition happens in our app. Sleeper is just for roster management."
--
-- A Sleeper league's weekly pairings have been mirrored from Sleeper
-- (server/src/sync.js), and the bracket machinery (0073/0476) refused it:
-- `_bracket_league` was native or a head-to-head contest league. Now:
--   • `_bracket_league` takes provider 'sleeper' too, so set_playoff_rules,
--     generate_playoffs_bracket and the commissioner's seeding work for it
--     (advance_playoffs never gated on provider);
--   • the worker (same release) stops mirroring Sleeper's pairings from the
--     league's playoff start, and books / advances the bracket as it does for
--     a native league.
-- A Sleeper league that ALREADY holds regular-season games at or past its
-- playoff start (Sleeper's week 15) would otherwise get no bracket at all
-- (the generator refuses that start) and no later games (the mirror stops):
-- its playoff start moves to the week after its last regular-season week.
-- Only leagues with playoffs on and no bracket yet; each one is printed.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function _bracket_league(p_league_id uuid) returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from league l where l.id = p_league_id
                  and (l.provider in ('native', 'sleeper')
                       or (_is_contest(l) and not _is_open_contest(l) and l.contest_week is null and _contest_format_of(l) = 'h2h')));
$$;
revoke all on function _bracket_league(uuid) from public, anon, authenticated;

do $$
declare r record; reg_last int; sw int;
begin
  for r in select l.id, l.name from league l
            where l.provider = 'sleeper' and league_sport(l.id) = 'nfl' and not league_is_college_calendar(l.id)
              and league_playoff_teams(l.id) > 0
              and not exists (select 1 from matchup p where p.league_id = l.id and p.is_playoff)
  loop
    sw := league_playoff_start(r.id);
    reg_last := _regular_last_week(r.id, sw);
    if reg_last is not null and sw <= reg_last then
      update league set settings_json = coalesce(settings_json, '{}'::jsonb) || jsonb_build_object('playoff_start_week', reg_last + 1)
       where id = r.id;
      raise notice '0540: % (%) — regular season runs to week %, playoffs now from week %', r.name, r.id, reg_last, reg_last + 1;
    end if;
  end loop;
end $$;

-- ── No Sleeper pairing in a playoff week ────────────────────────────────────
-- The worker's mirror stops at the playoff start (sync.js, same release), and
-- so does the admin console's "sync week" (admin_upsert_matchups). This is the
-- floor under both, and under a worker still running the old code while this
-- release deploys: a non-playoff game written into a Sleeper league's playoff
-- week is dropped (the row only, so the rest of a batch still lands).
create or replace function _no_regular_game_in_bracket_weeks() returns trigger
  language plpgsql security definer set search_path = public as $$
begin
  if new.is_playoff then return new; end if;
  if exists (select 1 from league l where l.id = new.league_id and l.provider = 'sleeper')
     and league_playoff_teams(new.league_id) > 0
     and new.week >= league_playoff_start(new.league_id) and new.week < 100 then
    return null;
  end if;
  return new;
end $$;
drop trigger if exists no_regular_game_in_bracket_weeks on matchup;
create trigger no_regular_game_in_bracket_weeks before insert on matchup
  for each row execute function _no_regular_game_in_bracket_weeks();
