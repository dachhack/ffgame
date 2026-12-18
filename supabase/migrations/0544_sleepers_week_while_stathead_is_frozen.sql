-- ═══════════════════════════════════════════════════════════════════════════
-- 0544 · SLEEPER'S WEEK, WHILE STATHEAD IS FROZEN (v0.748.0).
--
-- stathead.app stopped rebuilding its NFL files on Nov 19; the worker refuses
-- a file older than the one it holds, so every week's number sat at the Nov 25
-- build, and ESPN (the fallback) refuses the worker since Dec 1. Founder:
-- "With stathead down, looks like the projections are off."
--
-- The worker now also writes Sleeper's weekly projections (source 'sleeper',
-- keyed by sleeper id, as StatHead's are). This reader takes a StatHead row
-- only while it is fresh (written in the last day), then Sleeper's, then a
-- stale StatHead row, then ESPN's — so the day StatHead publishes again it is
-- first again, with no change here.
--
-- league_week_projections copied from 0443 with only the marked 0544 change.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function league_week_projections(p_league_id uuid, p_week int) returns jsonb
  language plpgsql stable security definer set search_path = public as $$
declare seas text; res jsonb; cur int;
begin
  if not (is_league_member(p_league_id) or is_league_commish(p_league_id) or is_admin()
          or coalesce(league_public_api(p_league_id), false)) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select season into seas from league where id = p_league_id;
  cur := _current_slate_week(seas);
  with best as (
    select lp.slug, w.pts, w.mult, w.opp, w.home, w.status, w.source, w.updated_at,
           i.status as inj,
           -- The discount, as a factor, so points and multiplier move together
           -- and a client that scales its own season number gets the same
           -- answer as one that reads the points.
           case when p_week is distinct from cur or i.status is null then 1
                when i.status in ('O', 'IR') then 0
                when i.status = 'D' then 0.25
                else 1 end as f
      from league_pool lp
      left join injury_status i on i.player_slug = lp.slug
      join lateral (
        select p.* from nfl_week_proj p
         where p.season = seas and p.week = p_week
           and ((p.source in ('stathead', 'sleeper') and p.player_key = lp.sleeper_id)
             or (p.source not in ('stathead', 'sleeper') and p.player_key = lp.espn_id))
         -- 0544: StatHead while its row is fresh, then Sleeper, then the rest.
         order by case when p.source = 'stathead' and p.updated_at > now() - interval '1 day' then 0
                       when p.source = 'sleeper' then 1
                       when p.source = 'stathead' then 2
                       else 3 end
         limit 1) w on true
     where lp.league_id = p_league_id
  )
  select jsonb_build_object('ok', true, 'season', seas, 'week', p_week,
    'current_week', cur,
    'as_of', (select max(updated_at) from best),
    'projections', coalesce((select jsonb_object_agg(slug, round(pts * f, 2)) from best where pts is not null), '{}'::jsonb),
    'rows', coalesce((select jsonb_object_agg(slug, jsonb_build_object(
        'pts', round(pts * f, 2), 'mult', round(mult * f, 4), 'opp', opp,
        'home', home, 'status', status, 'source', source,
        'inj', inj, 'adjusted', f <> 1)) from best), '{}'::jsonb),
    -- 0443: the season's defense-vs-position table, beside the rows.
    'def_vs_pos', coalesce((select tbl from nfl_def_vs_pos where season = seas), '{}'::jsonb))
    into res;
  return res;
end $$;
grant execute on function league_week_projections(uuid, int) to authenticated;
