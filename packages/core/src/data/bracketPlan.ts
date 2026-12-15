// THE BRACKET AS A PLAN (v0.745.0, founder: "If you move forward to a playoff
// week, it should show the bracket or projected bracket").
//
// The league scoreboard's week arrows only knew weeks that had games, so the
// playoff weeks didn't exist until their games were built. This is the shape
// the bracket WILL take: the same pairings generate_playoffs_bracket (0476)
// and advance_playoffs (0073) build, for 2, 4, 6 or 8 teams, with each side
// either a seed or "the winner of" an earlier game. Fed the league's seeds
// (the bracket's own once it exists, else league_default_seeds' top N: the
// bracket if the season ended today), it says who plays whom in each round,
// filling in winners as games finish.
import type { PlayoffState, PlayoffMatchup } from './liveApi';

export type PlanSide = { seed: number } | { winnerOf: string };
export interface PlanGame { key: string; round: number; label: string; home: PlanSide; away: PlanSide }
export interface BracketPlan { teams: number; rounds: number; games: PlanGame[]; byes: number[] }

const S = (seed: number): PlanSide => ({ seed });
const W = (key: string): PlanSide => ({ winnerOf: key });

export function bracketPlan(teams: number): BracketPlan | null {
  const g = (key: string, round: number, label: string, home: PlanSide, away: PlanSide): PlanGame => ({ key, round, label, home, away });
  switch (teams) {
    case 2: return { teams, rounds: 1, byes: [], games: [g('f', 1, 'Championship', S(1), S(2))] };
    case 4: return { teams, rounds: 2, byes: [], games: [
      g('s1', 1, 'Semifinal', S(1), S(4)), g('s2', 1, 'Semifinal', S(2), S(3)),
      g('f', 2, 'Championship', W('s1'), W('s2'))] };
    // 0073: seed 1 hosts the 4v5 winner, seed 2 the 3v6 winner.
    case 6: return { teams, rounds: 3, byes: [1, 2], games: [
      g('r1', 1, 'Round 1', S(3), S(6)), g('r2', 1, 'Round 1', S(4), S(5)),
      g('s1', 2, 'Semifinal', S(1), W('r2')), g('s2', 2, 'Semifinal', S(2), W('r1')),
      g('f', 3, 'Championship', W('s1'), W('s2'))] };
    case 8: return { teams, rounds: 3, byes: [], games: [
      g('q1', 1, 'Quarterfinal', S(1), S(8)), g('q2', 1, 'Quarterfinal', S(4), S(5)),
      g('q3', 1, 'Quarterfinal', S(3), S(6)), g('q4', 1, 'Quarterfinal', S(2), S(7)),
      g('s1', 2, 'Semifinal', W('q1'), W('q2')), g('s2', 2, 'Semifinal', W('q3'), W('q4')),
      g('f', 3, 'Championship', W('s1'), W('s2'))] };
    default: return null;
  }
}

/** The last regular-season week in the start week's own hundred (0536):
 *  board weeks 1–18 are the NFL season, 101+ preseason practice, 201+ the
 *  college calendar, 301+ the daily sports. Anything else is ignored. */
export function regularLast(ps: PlayoffState): number | null {
  const r = ps.regular_last_week;
  return r != null && Math.floor(r / 100) === Math.floor(ps.playoff_start_week / 100) ? r : null;
}

/** The week a bracket not yet built would open (0535): the start week, but
 *  never on a week that still holds regular-season games. */
export function firstPlayoffWeek(ps: PlayoffState): number {
  return Math.max(ps.playoff_start_week, (regularLast(ps) ?? 0) + 1);
}

/** True when the start week sits on regular-season games and no bracket
 *  exists yet: the commissioner's settings should say so. */
export function startClashes(ps: PlayoffState): boolean {
  return ps.playoff_teams > 0 && !(ps.matchups ?? []).length
    && (regularLast(ps) ?? 0) >= ps.playoff_start_week;
}

/** The week each round is played: the bracket's own games where they exist,
 *  else one week after the round before. */
export function roundWeeks(ps: PlayoffState, plan: BracketPlan): number[] {
  const out: number[] = [];
  for (let r = 1; r <= plan.rounds; r++) {
    const own = (ps.matchups ?? []).filter((m) => m.round === r && !m.consolation).map((m) => m.week);
    out.push(own.length ? Math.min(...own) : (r === 1 ? firstPlayoffWeek(ps) : out[r - 2] + 1));
  }
  return out;
}

/** Every playoff week, for the scoreboard's week arrows. */
export function playoffWeeks(ps: PlayoffState | null | undefined): number[] {
  if (!ps || ps.error || !ps.playoff_teams || !ps.playoff_start_week) return [];
  const plan = bracketPlan(ps.playoff_teams);
  const ws = new Set<number>(plan ? roundWeeks(ps, plan) : [firstPlayoffWeek(ps)]);
  for (const m of ps.matchups ?? []) ws.add(m.week);
  return [...ws].sort((a, b) => a - b);
}

export interface ShownSide { rid: number | null; seed: number | null; text: string }
export interface ShownGame { key: string; label: string; home: ShownSide; away: ShownSide; winner: number | null; final: string | null }
export interface ShownRound { round: number; week: number; label: string; games: ShownGame[]; byes: ShownSide[] }
export interface ShownBracket {
  /** false = the bracket if the season ended today (none built yet). */
  real: boolean;
  rounds: ShownRound[];
}

/** The whole bracket, each side named as far as is known. `seeds` is the
 *  bracket's own once built, else the league's default order (top N used). */
export function showBracket(ps: PlayoffState, defaultSeeds: number[] | null | undefined, nameOf: (rid: number) => string): ShownBracket | null {
  const plan = bracketPlan(ps.playoff_teams);
  if (!plan) return null;
  const real = !!(ps.seeds && ps.seeds.length >= plan.teams);
  const seeds = (real ? ps.seeds! : (defaultSeeds ?? [])).slice(0, plan.teams);
  if (seeds.length < plan.teams) return null;
  const weeks = roundWeeks(ps, plan);
  const title = (ps.matchups ?? []).filter((m) => !m.consolation);
  const byKey = new Map(plan.games.map((g) => [g.key, g]));
  const memo = new Map<string, { home: ShownSide; away: ShownSide; m: PlayoffMatchup | null }>();

  const seedSide = (n: number): ShownSide => ({ rid: seeds[n - 1], seed: n, text: `#${n} ${nameOf(seeds[n - 1])}` });
  const sideOf = (s: PlanSide): ShownSide => {
    if ('seed' in s) return seedSide(s.seed);
    const feed = resolve(s.winnerOf);
    const won = feed.m?.winner ?? null;
    if (won != null) {
      const n = seeds.indexOf(won) + 1;
      return { rid: won, seed: n || null, text: `${n ? `#${n} ` : ''}${nameOf(won)}` };
    }
    // Both sides known: "winner of #4 v #5". Else name the game: "winner of semifinal 1".
    if (feed.home.seed && feed.away.seed) return { rid: null, seed: null, text: `winner of #${feed.home.seed} v #${feed.away.seed}` };
    const g = byKey.get(s.winnerOf)!;
    const nth = plan.games.filter((x) => x.round === g.round).findIndex((x) => x.key === g.key) + 1;
    return { rid: null, seed: null, text: `winner of ${g.label.toLowerCase()} ${nth}` };
  };
  const resolve = (key: string) => {
    const hit = memo.get(key);
    if (hit) return hit;
    const g = byKey.get(key)!;
    const home = sideOf(g.home), away = sideOf(g.away);
    const m = home.rid != null && away.rid != null
      ? title.find((x) => x.round === g.round && ((x.home === home.rid && x.away === away.rid) || (x.home === away.rid && x.away === home.rid))) ?? null
      : null;
    const out = { home, away, m };
    memo.set(key, out);
    return out;
  };

  const rounds: ShownRound[] = [];
  for (let r = 1; r <= plan.rounds; r++) {
    const games = plan.games.filter((g) => g.round === r).map((g) => {
      const { home, away, m } = resolve(g.key);
      const final = m && m.home_final != null && m.away_final != null
        ? (m.home === home.rid ? `${Number(m.home_final).toFixed(1)}–${Number(m.away_final).toFixed(1)}` : `${Number(m.away_final).toFixed(1)}–${Number(m.home_final).toFixed(1)}`)
        : null;
      return { key: g.key, label: g.label, home, away, winner: m?.winner ?? null, final };
    });
    rounds.push({ round: r, week: weeks[r - 1], label: games[0]?.label ?? `Round ${r}`, games, byes: r === 1 ? plan.byes.map(seedSide) : [] });
  }
  return { real, rounds };
}
