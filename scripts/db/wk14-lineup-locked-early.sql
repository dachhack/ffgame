-- Week 14, Sunday Dec 13, ~17:05 UTC (55 minutes before the 18:00 games): the
-- founder can't swap Gibbs for Vaki (both DET, 18:00) in one classic league or
-- Vaki for Marvin Harrison in another; the app says the spot is locked. A
-- classic pick seals at its own player's kickoff, so these should be open.
-- Read only. Seats as numbers; no member names.
\pset pager off
set search_path = public;

\echo '── 0. the two leagues'
select id, name, settings_json ->> 'game_mode' as mode from league where name in ('Turf Warriors', 'Gridiron Gang');

\echo '── 1. their week 14 matchups'
select l.name, m.home_roster_id, m.away_roster_id, m.status, m.lock_at
  from matchup m join league l on l.id = m.league_id
 where l.name in ('Turf Warriors', 'Gridiron Gang') and m.week = 14 order by 1, 2;

\echo '── 2. every week 14 pick naming gibbs / vaki / harrison in those leagues'
select l.name, mem.sleeper_roster_id as seat, sp.game_window, sp.roster_slot, sp.player_slug, sp.locked, sp.revealed_at, sp.updated_at,
       classic_kickoff_for(m.league_id, 14, sp.player_slug) as db_kickoff,
       lp.team as pool_team
  from sealed_pick sp join matchup m on m.id = sp.matchup_id join league l on l.id = m.league_id
  left join league_membership mem on mem.league_id = m.league_id and mem.app_user_id = sp.app_user_id
  left join league_pool lp on lp.league_id = m.league_id and lp.slug = sp.player_slug
 where l.name in ('Turf Warriors', 'Gridiron Gang') and m.week = 14
   and sp.player_slug ~* '(gibbs|vaki|harrison)'
 order by 1, 2, 4;

\echo '── 3. the same seats: all week 14 picks, locked or not'
select l.name, mem.sleeper_roster_id as seat, sp.roster_slot, sp.player_slug, sp.locked, sp.revealed_at,
       classic_kickoff_for(m.league_id, 14, sp.player_slug) as db_kickoff
  from sealed_pick sp join matchup m on m.id = sp.matchup_id join league l on l.id = m.league_id
  left join league_membership mem on mem.league_id = m.league_id and mem.app_user_id = sp.app_user_id
 where l.name in ('Turf Warriors', 'Gridiron Gang') and m.week = 14
   and sp.app_user_id in (select sp2.app_user_id from sealed_pick sp2 join matchup m2 on m2.id = sp2.matchup_id
                           join league l2 on l2.id = m2.league_id
                          where l2.name in ('Turf Warriors', 'Gridiron Gang') and m2.week = 14 and sp2.player_slug ~* 'gibbs|harrison')
 order by 1, 2, 3;

\echo '── 4. seat roster legality'
select l.name, mem.sleeper_roster_id as seat, roster_illegal_reason(l.id, mem.sleeper_roster_id) as reason
  from league l join league_membership mem on mem.league_id = l.id
 where l.name in ('Turf Warriors', 'Gridiron Gang') order by 1, 2;

\echo '── 5. week 14 NFL slate stored'
select count(*) as games, min(kickoff) as first_kick, max(kickoff) as last_kick, max(season) as season
  from nfl_slate where week = 14 and season = (select max(season) from nfl_slate where week = 14);
select home, away, kickoff from nfl_slate where week = 14 and season = (select max(season) from nfl_slate where week = 14)
   and (home in ('DET','ARI','TEN') or away in ('DET','ARI','TEN'));

\echo '── 6. pool rows for the three players'
select l.name, lp.slug, lp.team, lp.pos from league_pool lp join league l on l.id = lp.league_id
 where l.name in ('Turf Warriors', 'Gridiron Gang') and lp.slug ~* '(gibbs|vaki|harrison)' order by 1, 2;
