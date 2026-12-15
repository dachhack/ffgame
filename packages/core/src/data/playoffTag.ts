// What a playoff game is FOR, in words a member reads at a glance (v0.744.0,
// founder: "label playoff matches on the matchup view so players know the
// match is for a playoff round or final ranking"). The labels are the
// bracket's own (0073: Round 1 · Semifinal · Championship · 3rd Place Game ·
// Consolation); the line under each says what winning gets you.
import type { PlayoffMatchup, PlayoffState } from './liveApi';

export interface PlayoffTag {
  /** The banner: "🏆 CHAMPIONSHIP", "PLAYOFFS · SEMIFINAL", "CONSOLATION". */
  title: string;
  /** One short line: what this game decides. */
  sub: string;
  /** The title track (true) or the ladder for final ranking (false). */
  title_track: boolean;
}

export function playoffTag(m: Pick<PlayoffMatchup, 'label' | 'consolation' | 'round'>): PlayoffTag {
  const lbl = (m.label ?? '').trim();
  if (m.consolation) {
    if (/3rd/i.test(lbl)) return { title: '3RD PLACE GAME', sub: 'for 3rd place in the final ranking', title_track: false };
    return { title: 'CONSOLATION', sub: 'out of the title race · plays for final ranking', title_track: false };
  }
  if (/champ/i.test(lbl)) return { title: '🏆 CHAMPIONSHIP', sub: 'the winner is league champion', title_track: true };
  if (/semi/i.test(lbl)) return { title: 'PLAYOFFS · SEMIFINAL', sub: 'win and play for the title', title_track: true };
  return { title: `PLAYOFFS · ${lbl ? lbl.toUpperCase() : `ROUND ${m.round}`}`, sub: 'win and advance', title_track: true };
}

/** The tag for one matchup id, if it is a bracket game. */
export function playoffTagFor(ps: PlayoffState | null | undefined, matchupId: string | null | undefined): PlayoffTag | null {
  if (!ps || !matchupId || !Array.isArray(ps.matchups)) return null;
  const m = ps.matchups.find((x) => x.id === matchupId);
  return m ? playoffTag(m) : null;
}

/** The last week this seat has a game: the regular season's end, or later
 *  when the bracket (or the consolation ladder) has a game for it. */
export function lastWeekFor(ps: PlayoffState | null | undefined, seat: number | null | undefined): number | null {
  if (!ps?.playoff_start_week) return null;
  const reg = ps.regular_last_week;   // only within the start week's hundred (0536)
  let last = Math.max(1, ps.playoff_start_week - 1,
    reg != null && Math.floor(reg / 100) === Math.floor(ps.playoff_start_week / 100) ? reg : 0);
  for (const m of ps.matchups ?? []) if (m.home === seat || m.away === seat) last = Math.max(last, m.week);
  return last;
}
