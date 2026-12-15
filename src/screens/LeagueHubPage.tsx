// League home (v0.182.0) — the per-league hub between "Your leagues" and the
// board. Clicking a league now lands HERE; the matchup is one tile (and one
// quick-link on the league card) away, and everything else a league offers —
// trades, waivers, the note, the shop, other matchups, other rosters, chat,
// team options, the commissioner's desk — hangs off the same page instead of
// being scattered behind the board and the team screen.
//
// Deliberately inside LiveOnboard's view machine (not a route): the whole
// signed-in area works that way, and a hub needs the Enrollment object the
// home already holds — a cold-loadable #/hub/:id route can come later.
//
// (Not to be confused with screens/LeagueHub.tsx, the demo-era portfolio.)
import { showBracket, playoffWeeks } from '@drip/core/data/bracketPlan';
import { LadderCard } from './LadderPanel';
import { TiersCard } from './LeagueTiersPanel';
import { Ev, track } from '@drip/core/analytics';
import { stripSlugTag } from '@drip/core/data/slugMeta';
import { useEffect, useState } from 'react';
import { useStore } from '../app/store';
import { Img, Sheet, InjuryNow } from '../app/ui';
import { useWide } from './adminUi';
import { NotifPrefsCard } from './NativeLeague';
import {
  myMatchup, defaultOpenWeek, matchupTeams, leagueNote, leagueSignals, nativeRosters, leaguePool, playoffState, leagueGameMode, leagueContracts, chatMembers,
  leaveLeague, friendlyError, leagueTypeLine, vampireState, feedingBell, guillotineState,
  leagueWeekScoreboard, leagueStandings, leagueWriteApi, leagueDefaultSeeds,
  type Enrollment, type LiveMatchup, type TeamInfo, type VampireState, type StandingsRow, type PlayoffState,
} from '@drip/core/data/liveApi';
import { ShotgunWeddingCard } from './ShotgunWeddingCard';
import { VampirePanel } from './VampirePanel';
import { leagueGameMode as gameModeRpc, bullseyeWeekBoard, bullseyeGlobalBoard, defaultOpenWeek as openWeekRpc } from '@drip/core/data/liveApi';
import { GuillotinePanel } from './GuillotinePanel';
import { LeagueHistory } from './LeagueHistory';
import { buildLiveLeague } from '@drip/core/data/liveBoard';
import { PRESEASON_BASE } from '@drip/core/data/nflSlate';
import { setCardLeague } from '../app/playerCard';
import { ScoringPanel, RosterRulesPanel, RegisterPanel, RecruitPanel, ApiKeysPanel } from './LeagueInfo';

const linkBtn: React.CSSProperties = { background: 'none', border: 'none', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--dim)', cursor: 'pointer' };

// ── THE WEEK'S GAMES (0341) ─────────────────────────────────────────────────
// The app's twin (apps/mobile/src/screens/LeagueHome.tsx), same RPC and the
// same rule: the stamped final where there is one, the sum of the worker's
// published windows where there is not, and a dash where nothing has been
// published rather than a manufactured 0–0.
/** The bracket for a playoff week with no games yet (v0.745.0, founder) — the
 *  app's BracketPlanCard: the whole bracket, this week's round lit; the real
 *  one once built, else the bracket if the season ended today. */
function HubBracketPlan({ ps, defaultSeeds, week, myRoster }: { ps: PlayoffState; defaultSeeds: number[] | null; week: number; myRoster: number | null }) {
  const nameOf = (rid: number) => ps.standings.find((s) => s.roster_id === rid)?.team ?? `Roster ${rid}`;
  const b = showBracket(ps, defaultSeeds, nameOf);
  if (!b) return <div className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>Playoffs — the bracket shows here once the seeds are known.</div>;
  const side = (x: { rid: number | null; text: string }, won: boolean) => (
    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: won || (x.rid != null && x.rid === myRoster) ? 700 : 400,
      color: x.rid != null && x.rid === myRoster ? 'var(--you)' : x.rid == null ? 'var(--faint)' : 'var(--text)' }}>{x.text}</div>
  );
  return (
    <div className="mono" style={{ border: '1px solid var(--bd)', borderRadius: 8, padding: '10px 12px' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.12em', color: b.real ? 'var(--you)' : 'var(--dim)' }}>{b.real ? 'PLAYOFF BRACKET' : 'PROJECTED BRACKET'}</div>
      {!b.real && <div style={{ fontSize: 9.5, color: 'var(--faint)', marginTop: 2 }}>if the season ended today</div>}
      {b.rounds.map((r) => {
        const now = r.week === week;
        return (
          <div key={r.round} style={{ marginTop: 10, opacity: now ? 1 : 0.6 }}>
            <div style={{ fontSize: 9, letterSpacing: '0.1em', fontWeight: now ? 700 : 400, color: now ? 'var(--you)' : 'var(--faint)' }}>{`${r.label.toUpperCase()} · WEEK ${r.week}`}</div>
            {r.games.map((g) => (
              <div key={g.key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'center', fontSize: 11.5, padding: '5px 0', borderTop: '1px solid var(--bd)', marginTop: 4 }}>
                <div style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                  {side(g.home, g.winner != null && g.winner === g.home.rid)}
                  {side(g.away, g.winner != null && g.winner === g.away.rid)}
                </div>
                {g.final && <span style={{ fontWeight: 700, color: 'var(--text)' }}>{g.final}</span>}
              </div>
            ))}
            {r.byes.length > 0 && <div style={{ fontSize: 9.5, color: 'var(--faint)', marginTop: 4 }}>{`bye: ${r.byes.map((x) => x.text).join(' · ')}`}</div>}
          </div>
        );
      })}
    </div>
  );
}

function HubMatchups({ leagueId, myRoster, wide }: { leagueId: string; myRoster: number | null; wide: boolean }) {
  const [sb, setSb] = useState<Awaited<ReturnType<typeof leagueWeekScoreboard>> | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [teams, setTeams] = useState<Record<number, TeamInfo>>({});
  // The bracket (v0.745.0, the app's twin): the week arrows reach the playoff
  // weeks, and a playoff week with no games yet shows the bracket.
  const [ps, setPs] = useState<PlayoffState | null>(null);
  const [dfltSeeds, setDfltSeeds] = useState<number[] | null>(null);
  useEffect(() => {
    let alive = true;
    playoffState(leagueId).then((st) => {
      if (!alive || !st || st.error) return;
      setPs(st);
      if (!st.seeds?.length && st.playoff_teams > 0) {
        leagueDefaultSeeds(leagueId).then((d) => { if (alive && d.ok) setDfltSeeds(d.seeds ?? []); }).catch(() => {});
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [leagueId]);
  // WHICH WEEK THIS OPENS ON (v0.465.2) — core's `openWeekFrom`, the same rule
  // the matchup board uses, so the two cannot disagree about what week it is.
  // A week stays open until the first Wednesday 00:00 ET after its games are
  // done; letting the RPC default rolled it the moment the last matchup
  // STAMPED, on Tuesday morning.
  useEffect(() => {
    let alive = true;
    if (week != null) return;
    defaultOpenWeek(leagueId).then((w) => { if (alive && w != null) setWeek(w); }).catch(() => {});
    return () => { alive = false; };
  }, [leagueId, week]);
  useEffect(() => {
    let alive = true;
    const load = () => leagueWeekScoreboard(leagueId, week).then((r) => {
      if (!alive || !r?.ok) return;
      setSb(r);
      if (week == null && r.week != null) setWeek(r.week);
      const ids = [...new Set((r.games ?? []).flatMap((g) => [g.home.roster_id, g.away.roster_id]))];
      if (ids.length) matchupTeams(leagueId, ids).then((t) => { if (alive) setTeams(t); }).catch(() => {});
    }).catch(() => {});
    void load();
    const id = setInterval(load, 30000);
    return () => { alive = false; clearInterval(id); };
  }, [leagueId, week]);
  const pWeeks = playoffWeeks(ps);
  const weeks = [...new Set([...(sb?.weeks ?? []), ...pWeeks])].sort((a, b) => a - b);
  const at = weeks.indexOf(week ?? -1);
  const step = (d: number) => { const n = weeks[at + d]; if (n != null) setWeek(n); };
  const planWeek = ps != null && week != null && pWeeks.includes(week) && sb?.week === week && (sb.games ?? []).length === 0;
  const nameOf = (rid: number, fallback: string | null) => teams[rid]?.team_name || fallback || `Roster ${rid}`;
  const num = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));
  const arrow: React.CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 700, padding: '0 4px' };
  return (
    <div style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <div className="grotesk" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>Matchups</div>
        <div style={{ flex: 1 }} />
        {weeks.length > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button onClick={() => step(-1)} disabled={at <= 0} className="mono" style={{ ...arrow, color: at <= 0 ? 'var(--faint)' : 'var(--you)' }}>‹</button>
            <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--dim)' }}>WEEK {week ?? '—'}</span>
            <button onClick={() => step(1)} disabled={at < 0 || at >= weeks.length - 1} className="mono" style={{ ...arrow, color: at < 0 || at >= weeks.length - 1 ? 'var(--faint)' : 'var(--you)' }}>›</button>
          </div>
        )}
      </div>
      {planWeek && ps && week != null && <HubBracketPlan ps={ps} defaultSeeds={dfltSeeds} week={week} myRoster={myRoster} />}
      {sb && !planWeek && (sb.games ?? []).length === 0 && (
        <div className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>No games scheduled for this week yet.</div>
      )}
      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: wide ? '1fr 1fr' : '1fr' }}>
        {(sb?.games ?? []).map((g) => {
          const hp = g.home.points, ap = g.away.points;
          const hw = hp != null && ap != null && hp > ap;
          const aw = hp != null && ap != null && ap > hp;
          const mine = myRoster != null && (g.home.roster_id === myRoster || g.away.roster_id === myRoster);
          const side = (sd: typeof g.home, won: boolean) => (
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="grotesk" style={{ fontSize: 13, fontWeight: won ? 700 : 600, color: won ? 'var(--text)' : 'var(--dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {nameOf(sd.roster_id, sd.team)}
              </div>
              <div className="mono" style={{ fontSize: 14.5, fontWeight: 700, color: won ? 'var(--you)' : 'var(--text)', marginTop: 2 }}>
                {num(sd.points)}{sd.live && <span style={{ fontSize: 8.5, color: 'var(--warn)' }}> LIVE</span>}
              </div>
            </div>
          );
          return (
            <div key={g.matchup_id} style={{
              border: `1px solid ${mine ? 'var(--you)' : 'var(--bd)'}`, borderRadius: 8, padding: '10px 12px',
              background: mine ? 'color-mix(in srgb, var(--you) 8%, transparent)' : 'transparent',
            }}>
              {(g.playoff || g.label) && (
                <div className="mono" style={{ fontSize: 8, letterSpacing: '0.1em', color: 'var(--faint)', marginBottom: 4 }}>
                  {g.label || (g.consolation ? 'CONSOLATION' : 'PLAYOFF')}
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {side(g.home, hw)}
                <span className="mono" style={{ fontSize: 9, color: 'var(--faint)' }}>vs</span>
                {side(g.away, aw)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── THE TABLE, INLINE (0341) ────────────────────────────────────────────────
// It used to be a tile that opened the results PAGE — one click to learn where
// you sit in your own league. The page is still there behind "every pairing".
/** THE DARTS BOARD (v0.644.0, docs/bullseye.md §9): in a bullseye league,
 *  this week's finals ranked by ring total — this league, or every league
 *  that played it. Renders nothing elsewhere. */
function HubDartsBoard({ leagueId, myRoster }: { leagueId: string; myRoster: number | null }) {
  const [on, setOn] = useState<'slots' | 'total' | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [scope, setScope] = useState<'league' | 'all'>('league');
  const [rows, setRows] = useState<{ rank: number; team: string | null; final: number; league?: string | null; mine?: boolean }[] | null>(null);
  useEffect(() => {
    gameModeRpc(leagueId).then((g) => setOn(g.ok && g.mode === 'classic' ? (g.bullseye ?? null) : null)).catch(() => setOn(null));
    openWeekRpc(leagueId).then(setWeek).catch(() => setWeek(null));
  }, [leagueId]);
  useEffect(() => {
    if (!on || week == null) return;
    setRows(null);
    const q = scope === 'league'
      ? bullseyeWeekBoard(leagueId, week).then((r) => (r.ok ? (r.board ?? []).map((b) => ({ rank: b.rank, team: b.team, final: b.final, mine: myRoster != null && b.roster_id === myRoster })) : []))
      : bullseyeGlobalBoard(week).then((r) => (r.ok ? (r.board ?? []) : []));
    q.then(setRows).catch(() => setRows([]));
  }, [on, week, scope, leagueId, myRoster]);
  if (!on || week == null) return null;
  const cell: React.CSSProperties = { fontSize: 11, color: 'var(--dim)', textAlign: 'right', padding: '5px 0' };
  const tab = (id: 'league' | 'all', label: string) => (
    <button onClick={() => setScope(id)} className="mono" style={{ ...linkBtn, fontSize: 10, fontWeight: 700, color: scope === id ? 'var(--you)' : 'var(--faint)' }}>{label}</button>
  );
  return (
    <div style={{ marginTop: 22 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <div className="grotesk" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>🎯 Darts board · wk {week}</div>
        <div style={{ flex: 1 }} />
        {tab('league', 'THIS LEAGUE')}{tab('all', 'ALL LEAGUES')}
      </div>
      <div className="mono" style={{ fontSize: 10, color: 'var(--faint)', marginBottom: 6 }}>
        {on === 'total' ? 'One number for the lineup — closest wins.' : 'A number per spot — closest wins.'} Highest first{scope === 'all' ? '; every league playing bullseye this week' : ''}.
      </div>
      {rows == null && <div className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>loading…</div>}
      {rows?.length === 0 && <div className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>No finals yet this week.</div>}
      {!!rows?.length && (
        <table className="mono" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} style={{ borderTop: '1px solid var(--bd)', background: r.mine ? 'color-mix(in srgb, var(--you) 8%, transparent)' : undefined }}>
                <td style={{ ...cell, textAlign: 'left', color: r.mine ? 'var(--you)' : 'var(--text)', fontWeight: r.mine ? 700 : 400 }}>
                  <span style={{ color: 'var(--faint)', marginRight: 8 }}>{r.rank}</span>{r.team ?? '—'}
                  {scope === 'all' && r.league && <span style={{ color: 'var(--faint)', marginLeft: 8, fontSize: 9.5 }}>{r.league}</span>}
                </td>
                <td style={{ ...cell, fontWeight: 700, color: 'var(--text)' }}>{Number(r.final).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function HubStandings({ leagueId, myRoster, onFull }: { leagueId: string; myRoster: number | null; onFull: () => void }) {
  const [rows, setRows] = useState<StandingsRow[] | null>(null);
  useEffect(() => {
    leagueStandings(leagueId).then((r) => setRows(Array.isArray(r) ? r : [])).catch(() => setRows([]));
  }, [leagueId]);
  const cell: React.CSSProperties = { fontSize: 11, color: 'var(--dim)', textAlign: 'right', padding: '5px 0' };
  return (
    <div style={{ marginTop: 22 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <div className="grotesk" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>Standings</div>
        <div style={{ flex: 1 }} />
        <button onClick={onFull} className="mono" style={{ ...linkBtn, fontSize: 10, fontWeight: 700 }}>every pairing →</button>
      </div>
      {rows == null && <div className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>loading…</div>}
      {rows?.length === 0 && <div className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>No standings yet — the season has not started.</div>}
      {!!rows?.length && (
        <table className="mono" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ ...cell, textAlign: 'left', fontSize: 9, letterSpacing: '0.1em', color: 'var(--faint)' }}>TEAM</th>
              <th style={{ ...cell, fontSize: 9, letterSpacing: '0.1em', color: 'var(--faint)' }}>W-L</th>
              <th style={{ ...cell, fontSize: 9, letterSpacing: '0.1em', color: 'var(--faint)' }}>PF</th>
              <th style={{ ...cell, fontSize: 9, letterSpacing: '0.1em', color: 'var(--faint)' }}>PA</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const mine = myRoster != null && r.roster_id === myRoster;
              return (
                <tr key={r.roster_id} style={{ borderTop: '1px solid var(--bd)', background: mine ? 'color-mix(in srgb, var(--you) 8%, transparent)' : undefined }}>
                  <td style={{ ...cell, textAlign: 'left', color: mine ? 'var(--you)' : 'var(--text)', fontWeight: mine ? 700 : 400 }}>
                    <span style={{ color: 'var(--faint)', marginRight: 8 }}>{i + 1}</span>
                    {r.vampire ? '🧛 ' : ''}{r.eliminated != null ? '🔪 ' : ''}{r.team ?? `Roster ${r.roster_id}`}
                  </td>
                  <td style={cell}>{r.wins}-{r.losses}{r.ties ? `-${r.ties}` : ''}</td>
                  <td style={cell}>{Number(r.pf ?? 0).toFixed(1)}</td>
                  <td style={cell}>{Number(r.pa ?? 0).toFixed(1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** 🏆 The playoff bracket, above the standings (v0.743.0, founder) — the app's
 *  LEAGUE tab carries the same card in the same place. It shows only once a
 *  bracket (or a champion) exists: all regular season it would just say "not
 *  yet". The full results page behind "every pairing →" still has it all. */
function HubPlayoffs({ leagueId, myRoster }: { leagueId: string; myRoster: number | null }) {
  const [st, setSt] = useState<PlayoffState | null>(null);
  useEffect(() => { playoffState(leagueId).then(setSt).catch(() => {}); }, [leagueId]);
  if (!st || st.error || st.playoff_teams === 0) return null;
  if (st.matchups.length === 0 && st.champion == null) return null;
  const teamOf = (rid: number) => st.standings.find((s) => s.roster_id === rid)?.team ?? `Roster ${rid}`;
  const seedOf = (rid: number) => { const i = (st.seeds ?? []).indexOf(rid); return i >= 0 ? `#${i + 1} ` : ''; };
  const rounds = [...new Set(st.matchups.map((m) => m.round))].sort((a, b) => a - b);
  const side = (rid: number, won: boolean) => (
    <span style={{ fontWeight: won || rid === myRoster ? 700 : 400, color: rid === myRoster ? 'var(--you)' : 'var(--text)' }}>
      {`${seedOf(rid)}${teamOf(rid)}`}
    </span>
  );
  return (
    <div style={{ marginTop: 22 }}>
      <div className="grotesk" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>Playoffs</div>
      {st.champion != null && (
        <div className="mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--you)', marginBottom: 6 }}>
          {`🏆 ${st.champion_team ?? teamOf(st.champion)} — league champion`}
        </div>
      )}
      {rounds.map((round) => (
        <div key={round} style={{ marginTop: 6 }}>
          <div className="mono" style={{ fontSize: 9, letterSpacing: '0.1em', color: 'var(--faint)' }}>{`ROUND ${round}`}</div>
          {st.matchups.filter((m) => m.round === round).map((m) => (
            <div key={m.id} className="mono" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, fontSize: 11, padding: '5px 0', borderTop: '1px solid var(--bd)' }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {side(m.home, m.winner === m.home)}<span style={{ color: 'var(--dim)' }}>{' vs '}</span>{side(m.away, m.winner === m.away)}
                {(m.label || m.consolation) && <span style={{ color: 'var(--faint)' }}>{` · ${m.consolation ? 'consolation' : m.label}`}</span>}
              </span>
              <span style={{ textAlign: 'right', fontWeight: 700, color: m.home_final != null ? 'var(--text)' : m.status === 'live' ? 'var(--you)' : 'var(--faint)' }}>
                {m.home_final != null && m.away_final != null ? `${Number(m.home_final).toFixed(1)}–${Number(m.away_final).toFixed(1)}` : m.status.toUpperCase()}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** A titled band of tiles — the app's league menu splits at "THE LEAGUE" and
 *  this is that heading (v0.287.0). Without it the hub reads as one
 *  undifferentiated pile: your week and the league's own reference sheets look
 *  alike when they are stacked in one column with no seam. */
function Band({ title, wide, children }: { title?: string; wide: boolean; children: React.ReactNode }) {
  return (
    <section style={{ marginTop: 14 }}>
      {/* TITLELESS above THE LEAGUE (v0.296.2): the app's menu has one heading,
          not two — the shop simply sits at the top, and a "YOUR WEEK" band over
          a single tile was a label longer than the thing it labelled. */}
      {!!title && <div className="mono" style={{ fontSize: 8.5, fontWeight: 700, letterSpacing: '0.14em', color: 'var(--faint)', marginBottom: 6 }}>{title}</div>}
      {/* TWO COLUMNS ON DESKTOP, one on a phone. The tiles are a fixed-height
          row of icon + title + sub, so they tile cleanly; below 900px a second
          column would squeeze the subtitles into two lines each. */}
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: wide ? 'repeat(2, minmax(0, 1fr))' : '1fr' }}>
        {children}
      </div>
    </section>
  );
}

// ── one-shot board intent ───────────────────────────────────────────────────
// The shop lives on the board (it needs liveCtx + wallet). The hub's SHOP tile
// builds the board and leaves this flag; Matchup consumes it on mount and
// opens the shop. Module-level like the engine caches — one board at a time.
let pendingShop = false;
export const requestShopOnBoard = (): void => { pendingShop = true; };
export const consumeShopOnBoard = (): boolean => { const v = pendingShop; pendingShop = false; return v; };

/** Build this enrollment's live board and enter it — the exact prelude
 *  LeagueCard's SET YOUR LINEUP runs (kept in sync by hand; the card keeps
 *  its own copy so the hub can't regress it). */
export function useHeroBoard(e: Enrollment | null, userId: string) {
  const { loadSimLeague, navigate } = useStore();
  const [building, setBuilding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const play = async (intent?: 'shop') => {
    // NULLABLE `e` since v0.288.0: LiveOnboard calls this unconditionally at the
    // top of its body so the league strip's ▦ MATCHUP chip can build the board
    // from any room, and a hook cannot be called only when a league is open.
    if (!e || building) return;
    setBuilding(true); setErr(null);
    const ok = await openHeroBoard(e, userId, loadSimLeague, navigate, intent);
    if (!ok) { setErr('Couldn’t load your board — check your connection and try again.'); setBuilding(false); }
  };
  return { play, building, err };
}

/** The board prelude itself, callable WITHOUT the hook (v0.356.16) — the
 *  leagues list opens straight onto the matchup for a league that has drafted,
 *  and it holds one enrollment per card rather than one hook's worth. Returns
 *  false if the board could not be built; the caller owns the message. */
export async function openHeroBoard(
  e: Enrollment,
  userId: string,
  loadSimLeague: ReturnType<typeof useStore>['loadSimLeague'],
  navigate: ReturnType<typeof useStore>['navigate'],
  intent?: 'shop',
): Promise<boolean> {
  try {
    const preseasonOn = !!e.league?.preseason_at;
    const open = await defaultOpenWeek(e.league_id, e.league?.season ?? '2026', preseasonOn)
      .catch(() => (preseasonOn ? PRESEASON_BASE + 1 : 1));
    const first = await buildLiveLeague(e.league_id, e.sleeper_roster_id, open);

    // OPEN ON A WEEK THIS SEAT ACTUALLY PLAYS (v0.364.0). defaultOpenWeek
    // answers for the LEAGUE, and in an odd-sized one somebody sits out every
    // week — so on your bye it used to hand the board a week with no game,
    // which is the state the drip board crashed on. The built schedule is the
    // whole season, so the nearest week of your own is already in hand: prefer
    // the next one, else the last one played.
    const mine = first.built.league.schedule
      .filter((g) => g.homeId === first.youTeamId || g.awayId === first.youTeamId)
      .map((g) => g.week).sort((a, b) => a - b);
    const week = mine.includes(open) ? open : (mine.find((w) => w > open) ?? mine[mine.length - 1] ?? open);
    // buildLiveLeague's lineups are week-scoped, so a moved week rebuilds.
    const { built, youTeamId } = week === open ? first : await buildLiveLeague(e.league_id, e.sleeper_roster_id, week);

    const m = await myMatchup(e.league_id, e.sleeper_roster_id, week).catch(() => null);
    const ctx = m ? { matchupId: m.id, userId: e.pick_user_id ?? userId, leagueId: e.league_id, rosterId: e.sleeper_roster_id, week: m.week } : null;
    loadSimLeague(built, youTeamId, ctx);
    if (intent === 'shop') requestShopOnBoard();
    navigate({ name: 'matchup', week, phase: 'setup' });
    return true;
  } catch {
    return false;
  }
}

const tile: React.CSSProperties = {
  width: '100%', textAlign: 'left', background: 'var(--surface)', border: '1px solid var(--bd)',
  borderRadius: 8, padding: '14px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12,
};
const tileTitle: React.CSSProperties = { fontSize: 14, fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.01em' };
const tileSub: React.CSSProperties = { fontSize: 9.5, color: 'var(--dim)', lineHeight: 1.5, marginTop: 2 };

/** NO ICONS (v0.293.1, founder: "get rid of icons on the league home"). A stack
 *  of emoji — a scroll, a cap, a bell, a megaphone — were as many art styles as
 *  there were tiles, doing the job the TITLE was already doing. `icon` is kept
 *  and ignored rather than threaded out of every call site: it costs nothing,
 *  and it is where an icon would go back if the answer turns out to be "a
 *  consistent SET", not "none". Matches the app's league menu. */
function Tile({ icon: _icon, title, sub, badge, onClick, disabled, accent }: {
  icon: React.ReactNode; title: string; sub: string; badge?: React.ReactNode;
  onClick: () => void; disabled?: boolean; accent?: boolean;
}) {
  return (
    <button onClick={() => { track(Ev.hubTileOpened, { tile: title.toLowerCase() }); onClick(); }} disabled={disabled}
      style={{ ...tile, ...(accent ? { borderLeft: '3px solid var(--you)' } : {}), opacity: disabled ? 0.55 : 1, cursor: disabled ? 'default' : 'pointer' }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className="grotesk" style={{ ...tileTitle, display: 'flex', alignItems: 'center', gap: 8 }}>
          {title} {badge}
        </span>
        <span className="mono" style={{ ...tileSub, display: 'block' }}>{sub}</span>
      </span>
      <span className="mono" style={{ fontSize: 13, color: 'var(--faint)', flexShrink: 0 }}>→</span>
    </button>
  );
}

export function LeagueHubPage({ e, card, commish, userId, viewAsLabel, onBack, onResults, onDraft, onManage, banner }: {
  e: Enrollment;
  /** This week's matchup, when the schedule has one. All that is read from it
   *  now is WHETHER it exists — the shop opens on a board, and a league with no
   *  matchup yet has none to open. */
  card?: { matchup: LiveMatchup; teams: Record<number, TeamInfo> };
  commish: boolean;
  userId: string;
  /** Browse-as (read-only) label — write doors refuse with this name. */
  viewAsLabel: string | null;
  onBack: () => void;
  onResults: () => void;
  onDraft: () => void;
  /** Squeezed in under the header (v0.707.5): the 🎉 wedding banner, when there is one. */
  banner?: React.ReactNode;
  onManage: () => void;
}) {
  const { play, building, err: buildErr } = useHeroBoard(e, userId);
  const native = e.league?.provider === 'native';
  const [note, setNote] = useState<{ text: string; canEdit: boolean } | null>(null);
  // `polls_unvoted` moved to the strip's 💬 dot with the chat tile (v0.288.0),
  // and the waiver count left with the MY TEAM tiles (v0.296.2) — a badge for a
  // room this menu no longer opens is a badge you cannot act on. The
  // commissioner's queue is what is left to badge.
  const [sig, setSig] = useState<{ commish: { waiting: number; review: number } | null }>({ commish: null });
  const [rostersOpen, setRostersOpen] = useState(false);
  // 0341: THE MENU IS BEHIND THE GEAR NOW. The page in front of it is the
  // league — this week's games, the table, what just happened — and every tile
  // it ever had is one click away in the same order, which is where a person
  // looks for settings anyway.
  const [menuOpen, setMenuOpen] = useState(false);
  // The league's reference panels (v0.274.0, founder's menu list). One piece
  // of state — only ever one is open, and they expand in place like the
  // rosters tile above rather than stealing the page.
  // One panel at a time, `null` being the menu itself — the app's rule, and the
  // reason a second click on the open tile closes it. 'alerts' joined in
  // v0.287.0: the app puts push prefs on the league menu, so the web's mirror
  // hosts the same NotifPrefsCard the team screen does rather than a fork.
  type InfoPanel = 'scoring' | 'roster' | 'register' | 'alerts' | 'recruit' | 'vampire' | 'guillotine' | 'history' | 'api';
  const [info, setInfo] = useState<null | InfoPanel>(null);
  // Is the write API on here? One probe decides whether members see the 🔑 tile.
  const [writeApi, setWriteApi] = useState(false);
  useEffect(() => { leagueWriteApi(e.league_id).then((v) => setWriteApi(v === true)).catch(() => {}); }, [e.league_id]);
  // 🧛 (v0.383.0, app v0.382.1's twin): a vampire league gets its own tile —
  // every other format answers `vampire:false` to this one probe and never
  // shows it. The badge is `feedingBell`'s call: this seat's window is open.
  const [vampSt, setVampSt] = useState<VampireState | null>(null);
  const probeVamp = () => vampireState(e.league_id).then((v) => setVampSt(v.vampire ? v : null)).catch(() => {});
  // 🔪 (v0.383.1): same rule for the guillotine — one probe decides the tile.
  const [guill, setGuill] = useState(false);
  // Leaving (0188) — armed on the first click, done on the second.
  const [leaveArmed, setLeaveArmed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveErr, setLeaveErr] = useState<string | null>(null);
  const doLeave = async () => {
    if (leaving) return;
    if (!leaveArmed) { setLeaveArmed(true); return; }
    setLeaving(true); setLeaveErr(null);
    try {
      const r = await leaveLeague(e.league_id);
      if (!r.ok) { setLeaveErr(friendlyError(r.error ?? 'that didn’t work')); setLeaveArmed(false); return; }
      // Out to the leagues list — the page behind this one is a league this
      // account is no longer in.
      onBack();
    } catch (x) { setLeaveErr(friendlyError(x)); setLeaveArmed(false); }
    finally { setLeaving(false); }
  };
  // 0341: a tile opening its own sheet closes the menu first — two stacked
  // sheets is a place to get lost, and the app does the same.
  const toggleInfo = (k: InfoPanel) => { setMenuOpen(false); setInfo((cur) => (cur === k ? null : k)); };
  const [champion, setChampion] = useState<string | null>(null);
  // Classic leagues (0157) have no power-ups, so no shop tile (v0.273.0,
  // founder). Defaults false — drip is the common case, and a tile popping in
  // would be worse than one briefly showing.
  const [classic, setClassic] = useState(false);

  // Cards opened from this page (TeamsRosters) get the league's own
  // panels — who owns him, and what the league did with him (v0.282.0).
  useEffect(() => { setCardLeague(e.league_id); return () => setCardLeague(null); }, [e.league_id]);

  useEffect(() => {
    leagueGameMode(e.league_id)
      .then((gm) => { if (gm.ok && gm.mode === 'classic') setClassic(true); })
      .catch(() => {});
    // The note lives HERE now (0182.1 — off the board, founder's call), so the
    // commissioner's empty-state prompt shows too, not just a standing note.
    leagueNote(e.league_id)
      .then((r) => { if (r.ok && (r.text || r.can_edit)) setNote({ text: r.text ?? '', canEdit: !!r.can_edit }); })
      .catch(() => {});
    leagueSignals(e.league_id)
      .then((r) => { if (r.ok) setSig({ commish: r.commish ?? null }); })
      .catch(() => {});
    // Season's over and someone won it? The hub wears the banner (0199).
    playoffState(e.league_id)
      .then((st) => { if (st.champion_team) setChampion(st.champion_team); })
      .catch(() => {});
    void probeVamp();
    guillotineState(e.league_id).then((g) => setGuill(g.guillotine === true)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e.league_id]);

  const guard = (fn: () => void) => () => {
    if (viewAsLabel) { alert(`Read-only: you're browsing as ${viewAsLabel}. Exit view-as to use this.`); return; }
    fn();
  };

  // Desktop gets the BIG version of the same menu (v0.287.0): two columns of
  // tiles in a 1080px page, rather than the 440px phone column the hub was
  // getting on every screen size.
  const wide = useWide(900);

  // The schedule hasn't dealt this seat a game yet — the shop has no board to
  // open on, so its tile greys out. The rest of what was derived from the
  // matchup went with the THIS WEEK line (v0.296.2).
  const pending = !card?.matchup;

  return (
    <div style={{ maxWidth: wide ? 1080 : 560, margin: '0 auto' }}>
      {/* champion banner — the season is decided; the hub says so first */}
      {champion && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, background: 'color-mix(in srgb, #D8B24A 14%, var(--surface))', border: '1px solid #D8B24A', borderRadius: 8, padding: '12px 16px', marginBottom: 12 }}>
          <span style={{ fontSize: 24, flexShrink: 0 }}>🏆</span>
          <div style={{ minWidth: 0 }}>
            <div className="grotesk" style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.01em' }}>{champion}</div>
            <div className="mono" style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', color: '#D8B24A', marginTop: 2 }}>LEAGUE CHAMPIONS — THE SEASON IS IN THE BOOKS</div>
          </div>
        </div>
      )}
      {/* THE LEAGUE'S OWN HEADER (v0.356.9, founder: "the league avatar, the
          league name, league type and a commish badge") — one block: crest,
          name at title size, the season + what KIND of league it is, and the
          badge when this account runs it. The strip's name is hidden on the
          hub so the name prints once. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
        <Img src={e.league?.avatar_url} size={52} radius={10} alt={e.league?.name ?? ''}
          fallback={<div className="grotesk" style={{ width: 52, height: 52, borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--bd)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: 19, fontWeight: 700, color: 'var(--you)' }}>{(e.league?.name ?? 'L').slice(0, 1).toUpperCase()}</div>} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="grotesk" style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.02em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {e.league?.name ?? 'League'}
          </div>
          <div className="mono" style={{ fontSize: 9.5, color: 'var(--faint)', marginTop: 2, letterSpacing: '0.06em' }}>
            {leagueTypeLine(e)}
          </div>
        </div>
        {commish && (
          <span className="mono" style={{ flex: 'none', fontSize: 8.5, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--you)', border: '1px solid var(--you)', borderRadius: 5, padding: '4px 8px' }}>COMMISH</span>
        )}
        {/* THE GEAR (0341, founder: "Put all the league settings and info that
            is there now in a chip up by the league name. Hit the chip, open
            the settings."). Beside the name, because that is where it was
            asked for and where every other product puts it. */}
        <button onClick={() => setMenuOpen(true)} className="mono" title="League settings & info"
          style={{ flex: 'none', fontSize: 11, fontWeight: 700, color: 'var(--dim)', background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 999, padding: '5px 12px', cursor: 'pointer' }}>
          ⚙ SETTINGS
        </button>
      </div>
      {banner}

      {/* the commissioner's standing note — the board banner's message, here too */}
      {note && (
        <div className="mono" style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 11, lineHeight: 1.5, color: 'var(--text)', background: 'color-mix(in srgb, #A87BD8 10%, var(--surface))', border: '1px solid #A87BD8', borderRadius: 6, padding: '7px 11px', margin: '10px 0 0' }}>
          <span style={{ fontWeight: 700, letterSpacing: '0.1em', fontSize: 9, color: '#A87BD8', flex: 'none' }}>LEAGUE NOTE</span>
          {note.text
            ? <span style={{ minWidth: 0, flex: 1, whiteSpace: 'pre-wrap' }}>{note.text}</span>
            : <span style={{ minWidth: 0, flex: 1, color: 'var(--faint)' }}>nothing posted — say something to the league</span>}
          {note.canEdit && <button onClick={onManage} className="mono" style={{ ...linkBtn, flex: 'none', padding: 0 }}>✎ {note.text ? 'edit' : 'write'}</button>}
        </div>
      )}

      {/* ── THE MENU IS THE APP'S MENU (v0.287.0, matched item-for-item in
          v0.296.2) ─────────────────────────────────────────────────────────
          Founder: "I like the league and commish menu layout on the app —
          mirror that in the mobile web and create a big version for desktop",
          then: "using the app as the standard, let's match the mobile web
          league page menu and selection locations to the app."

          So the app is the standard and this is its menu: the shop, unlabelled
          and alone, then THE LEAGUE and the league's own rooms and reference
          sheets in the app's order. What used to differ was everything ABOVE
          the heading — a THIS WEEK line, a YOUR WEEK band, and tiles for
          trades / waivers / team options — all of it either a chip on the strip
          above this page or a section of the page that chip opens.

          The one deliberate divergence left is 🏆 STANDINGS, which on the web
          opens the full results page: the app's sheet holds a table and a
          bracket, and the web's page holds those plus every pairing of every
          week. Same place in the menu, more behind it. */}
      {/* THE SHOP, ALONE AND UNLABELLED — the app's arrangement exactly
          (v0.296.2). Trades, waivers and team options used to sit beside it
          under a YOUR WEEK heading; every one of them is a SECTION OF THE TEAM
          PAGE, which is a chip on the strip above this menu, so the tiles were
          scroll shortcuts wearing the clothes of destinations. The app dropped
          them for that reason ("a menu that repeats the strip is a menu you
          have to read twice") and keeps only the shop, which has no chip
          anywhere and spends coin that is yours rather than the league's. */}
      {/* ── THE LEAGUE, IN THE ORDER A PERSON ASKS ABOUT IT (0341) ─────────
          Matchups, rankings, activity — the app's twin, and Sleeper's
          convention. What was here was the menu below, which meant the hub
          opened on a list of doors rather than on the league. */}
      {/* 💍 Tuesday's weddings sit above the matchups (v0.653.0): the one
          thing on the page with a deadline today. Renders nothing elsewhere. */}
      {native && <div style={{ marginTop: 14 }}><ShotgunWeddingCard leagueId={e.league_id} /></div>}
      <HubMatchups leagueId={e.league_id} myRoster={e.sleeper_roster_id ?? null} wide={wide} />
      <HubPlayoffs leagueId={e.league_id} myRoster={e.sleeper_roster_id ?? null} />
      <HubStandings leagueId={e.league_id} myRoster={e.sleeper_roster_id ?? null} onFull={onResults} />
      <LadderCard leagueId={e.league_id} />
      <TiersCard leagueId={e.league_id} myRoster={e.sleeper_roster_id ?? null} />
      <HubDartsBoard leagueId={e.league_id} myRoster={e.sleeper_roster_id ?? null} />
      {native && (
        <div style={{ marginTop: 22 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
            <div className="grotesk" style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>Activity</div>
            <div style={{ flex: 1 }} />
            <button onClick={() => toggleInfo('register')} className="mono" style={{ ...linkBtn, fontSize: 10, fontWeight: 700 }}>View all →</button>
          </div>
          <div style={{ maxHeight: 460, overflow: 'hidden' }}>
            <RegisterPanel leagueId={e.league_id} bare />
          </div>
        </div>
      )}
      {buildErr && <div className="mono" style={{ fontSize: 10, color: 'var(--opp)', lineHeight: 1.4, marginTop: 8 }}>{buildErr}</div>}

      {/* ── AND THE MENU, BEHIND THE GEAR ──────────────────────────────────
          Item for item what it always was, in the same order, with the same
          sheets behind the same tiles. A tile that opens one of those sheets
          closes this one first — two stacked sheets is a place to get lost. */}
      {menuOpen && (
      <Sheet title="⚙ League settings & info" subtitle="TEAMS · RULES · HISTORY · ALERTS" max={720} onClose={() => setMenuOpen(false)}>
      <>
      {!classic && (
        <Band wide={false}>
          <Tile icon="◈" title="Power-up shop" sub="spend drip coin — opens on your board"
            onClick={guard(() => { setMenuOpen(false); void play('shop'); })} disabled={building || pending} />
        </Band>
      )}

      {/* SELECTIONS ARRIVE AS POPUPS (v0.296.3, founder: "stick with the pop
          up for all the items where we have that in the app"). These panels
          used to EXPAND — first below the whole menu, then under their own tile
          — and both readings put the menu in motion under your finger and left
          the web answering a tap differently than the app does. Every one of
          these is an Overlay on the app, so every one of them is a Sheet here:
          over the page, one dismiss from gone, the menu untouched behind it. */}
      <Band wide={wide}>
        {native && (
          <Tile icon="👥" title="Teams & rosters" sub="teams · rosters · owners"
            onClick={() => setRostersOpen((v) => !v)} />
        )}
        {native && <Tile icon="" title="Draft room" sub="players · board · teams · queue" onClick={guard(() => { setMenuOpen(false); onDraft(); })} />}

        {/* The app's wording, plus the half the app's sheet cannot hold: the
            web opens the full results page, which is the table AND every
            pairing of every week. */}
        <Tile icon="🏆" title="Standings" sub="table · bracket · every pairing" onClick={() => { setMenuOpen(false); onResults(); }} />

        {/* 🔪 the guillotine's own door (v0.383.1) — the block, the frenzy,
            and the season's record of the chopped, in a sheet. */}
        {native && guill && (
          <Tile icon="🔪" title="The chopping block" sub="the block · the frenzy · the chopped"
            onClick={() => toggleInfo('guillotine')} />
        )}

        {/* 🧛 the vampire's own door (v0.383.0) — the app league menu's twin:
            the steal window, the ruling, and the feeding log, in a sheet. */}
        {native && vampSt && (
          <Tile icon="🧛" title="The vampire" sub="steal window · feeding log · coven"
            onClick={() => toggleInfo('vampire')}
            accent={!!feedingBell(vampSt, e.sleeper_roster_id)}
            badge={feedingBell(vampSt, e.sleeper_roster_id)
              ? <span className="mono" style={{ fontSize: 8.5, fontWeight: 700, color: 'var(--on-accent)', background: 'var(--opp)', borderRadius: 999, padding: '2px 7px' }}>🩸 time to feed</span>
              : undefined} />
        )}

        {/* The league's own reference sheets (v0.274.0) — what it did, and the
            rules it runs on. Read-only for everyone; the commissioner edits the
            same facts behind ⚑ Manage league. */}
        {native && <Tile icon="📜" title="League register" sub="adds · drops · claims · trades" onClick={() => toggleInfo('register')} />}
        {/* 🏛 THE LEAGUE'S HISTORY (0324) — champions, the all-time table and
            the record book. Every league has one from its first Sunday; a
            league with seasons behind it has the whole lineage. */}
        <Tile icon="🏛" title="League history" sub="champions · all-time · records" onClick={() => toggleInfo('history')} />
        <Tile icon="⊞" title="Scoring settings" sub="catalog · adjustments · scoped bonuses" onClick={() => toggleInfo('scoring')} />
        {native && <Tile icon="🧢" title="Roster settings" sub="lineup · limits · waivers · free agency · trades" onClick={() => toggleInfo('roster')} />}
        <Tile icon="🔔" title="Alerts" sub="chat · trades · waivers · playoffs" onClick={() => toggleInfo('alerts')} />
        {/* 📣 RECRUIT (v0.291.0) — every member gets the tile, because the LINK
            half is every member's; the board half inside it is commish-gated
            and simply isn't drawn for anyone else. */}
        <Tile icon="📣" title="Recruit" sub={commish ? 'invite link · board listing' : 'invite link'}
          onClick={() => toggleInfo('recruit')} />
        {/* 🔑 API KEYS (0352) — only where there is something to do: the
            commissioner, who can switch the write API on, or anybody once
            it is on. A tile for a door that is shut is a tile to ignore. */}
        {(commish || writeApi) && (
          <Tile icon="🔑" title="API keys" sub={writeApi ? 'run your team from another tool' : 'off — switch on under Commissioner'}
            onClick={() => toggleInfo('api')} />
        )}
        {commish && (
          <Tile icon="⚑" title="Commissioner" sub="seats · rules · kit · scoring" onClick={() => { setMenuOpen(false); onManage(); }} accent
            badge={sig.commish && sig.commish.waiting + sig.commish.review > 0
              ? <span className="mono" style={{ fontSize: 8.5, fontWeight: 700, color: 'var(--on-accent)', background: 'var(--warn)', borderRadius: 999, padding: '2px 7px' }}>{sig.commish.waiting + sig.commish.review} waiting</span>
              : undefined} />
        )}
      </Band>
      </>
      </Sheet>
      )}

      {/* The sheets — one at a time, the app's rule, with the app's titles and
          subtitles so the same room is announced the same way on both. */}
      {rostersOpen && native && (
        <Sheet title="👥 Teams & rosters" subtitle="TAP A TEAM TO SEE WHO THEY'RE HOLDING" max={620} onClose={() => setRostersOpen(false)}>
          <TeamsRosters leagueId={e.league_id} myRoster={e.sleeper_roster_id} />
        </Sheet>
      )}
      {info === 'guillotine' && (
        <Sheet title="🔪 The chopping block" subtitle="WHO FALLS IF IT ENDED NOW · THE CHOPPED" max={620} onClose={() => setInfo(null)}>
          <GuillotinePanel leagueId={e.league_id} myRoster={e.sleeper_roster_id} />
        </Sheet>
      )}
      {info === 'vampire' && (
        <Sheet title="🧛 The vampire" subtitle="THE STEAL WINDOW · THE FEEDING LOG" max={620}
          onClose={() => { setInfo(null); void probeVamp(); /* feeding clears the tile's badge */ }}>
          <VampirePanel leagueId={e.league_id} myRoster={e.sleeper_roster_id} commish={commish} />
        </Sheet>
      )}
      {info === 'history' && (
        <Sheet title="🏛 League history" subtitle="CHAMPIONS · ALL-TIME · THE RECORD BOOK" max={620} onClose={() => setInfo(null)}>
          <LeagueHistory leagueId={e.league_id} />
        </Sheet>
      )}
      {info === 'register' && (
        <Sheet title="📜 League register" subtitle="EVERY MOVE SINCE THE DRAFT · NEWEST FIRST" max={760} onClose={() => setInfo(null)}>
          <RegisterPanel leagueId={e.league_id} bare />
        </Sheet>
      )}
      {info === 'scoring' && (
        <Sheet title="⊞ Scoring settings" subtitle="HOW THIS LEAGUE TURNS PLAYS INTO POINTS" max={760} onClose={() => setInfo(null)}>
          <ScoringPanel leagueId={e.league_id} bare />
        </Sheet>
      )}
      {info === 'roster' && (
        <Sheet title="🧢 Roster settings" subtitle="LINEUP SPOTS · LIMITS · WAIVERS · TRADES" max={760} onClose={() => setInfo(null)}>
          <RosterRulesPanel leagueId={e.league_id} bare />
        </Sheet>
      )}
      {info === 'alerts' && (
        <Sheet title="Alerts" subtitle="THIS LEAGUE · EVERY DEVICE" onClose={() => setInfo(null)}>
          <NotifPrefsCard bare leagueId={e.league_id} />
        </Sheet>
      )}
      {info === 'api' && (
        <Sheet title="🔑 API keys" subtitle="LET ANOTHER TOOL RUN YOUR TEAM" max={620} onClose={() => setInfo(null)}>
          <ApiKeysPanel leagueId={e.league_id} bare />
        </Sheet>
      )}
      {info === 'recruit' && (
        <Sheet title="📣 Recruit" subtitle={commish ? 'SEND A LINK · POST TO THE BOARD' : 'SEND A LINK TO A FRIEND'} onClose={() => setInfo(null)}>
          <RecruitPanel leagueId={e.league_id} commish={commish} bare />
        </Sheet>
      )}

      {/* ── THE WAY OUT (0188) ──────────────────────────────────────────────
          Quiet, last, and below the bands — a door you should be able to find
          without being offered it. Two clicks, because leaving is not undoable
          by you: the seat opens and the next manager inherits your team.

          The COMMISSIONER doesn't get it. `leave_league` refuses them — they
          would orphan the league, since every commish RPC is
          `commissioner_id = auth.uid()` — so offering the button and then
          explaining the refusal would be worse than not offering it. Their way
          out is ⚑ Manage league → DANGER. */}
      {!commish && (
        <div style={{ marginTop: 26, paddingTop: 14, borderTop: '1px solid var(--bd)', textAlign: 'center' }}>
          {leaveErr && <div className="mono" style={{ fontSize: 9.5, color: 'var(--opp)', lineHeight: 1.5, marginBottom: 8 }}>{leaveErr}</div>}
          <button onClick={doLeave} disabled={leaving} className="mono"
            style={{ background: 'none', border: 'none', padding: '8px 14px', fontSize: 9.5, fontWeight: 700, letterSpacing: '0.06em',
              color: leaveArmed ? 'var(--opp)' : 'var(--faint)', cursor: leaving ? 'default' : 'pointer' }}>
            {leaving ? 'LEAVING…' : leaveArmed ? '✕ CLICK AGAIN TO LEAVE THIS LEAGUE' : 'leave this league'}
          </button>
          {leaveArmed && !leaving && (
            <div className="mono" style={{ fontSize: 8.5, color: 'var(--faint)', marginTop: 2, lineHeight: 1.5 }}>
              Your seat opens for someone else. Your team name and roster stay with it.
            </div>
          )}
        </div>
      )}

    </div>
  );
}

// ── every team's roster, expanded in place ──────────────────────────────────
interface TeamGroup { rid: number; name: string; mine: boolean; players: { slug: string; name: string; pos: string; team: string }[]; }
const POS_ORDER: Record<string, number> = { QB: 0, RB: 1, WR: 2, TE: 3, K: 4, DEF: 5 };
const prettify = (slug: string) => stripSlugTag(slug).split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');

function TeamsRosters({ leagueId, myRoster }: { leagueId: string; myRoster: number }) {
  const [groups, setGroups] = useState<TeamGroup[] | null>(null);
  const [err, setErr] = useState(false);
  const [openRid, setOpenRid] = useState<number | null>(null);
  // A contract league's roster IS its payroll (v0.355.9, founder: "teams and
  // rosters page ... should see the contracts"): every player carries his
  // deal, every team header its total. Both maps stay empty without contracts.
  const [deals, setDeals] = useState<Map<string, string>>(new Map());
  const [pay, setPay] = useState<Map<number, string>>(new Map());
  // Who OWNS each seat (0238) — the member's name under the team's.
  const [owners, setOwners] = useState<Map<number, string>>(new Map());
  useEffect(() => {
    let dead = false;
    chatMembers(leagueId).then((r) => {
      if (dead || !r.ok) return;
      const byId = new Map((r.members ?? []).map((m) => [m.id, m.name]));
      setOwners(new Map((r.seats ?? []).flatMap((st) => {
        const n = byId.get(st.user);
        return n ? [[st.roster, n] as const] : [];
      })));
    }).catch(() => {});
    leagueContracts(leagueId).then((c) => {
      if (dead || !c.contracts) return;
      setDeals(new Map((c.deals ?? []).map((d) => [d.slug, `$${d.salary}·${d.years}yr${d.tagged ? ' ⭐' : ''}`])));
      setPay(new Map((c.payrolls ?? []).map((p) => [p.roster_id, `$${p.payroll}${p.cap != null ? ` of $${p.cap}` : ''}`])));
    }).catch(() => {});
    (async () => {
      try {
        const [rows, pool] = await Promise.all([nativeRosters(leagueId), leaguePool(leagueId)]);
        const ids = [...new Set(rows.map((r) => r.roster_id))].sort((a, b) => a - b);
        const teams = await matchupTeams(leagueId, ids).catch(() => ({} as Record<number, TeamInfo>));
        const bySlug = new Map(pool.map((p) => [p.slug, p]));
        const g = ids.map((rid) => ({
          rid,
          name: teams[rid]?.team_name ?? `Roster ${rid}`,
          mine: rid === myRoster,
          players: rows.filter((r) => r.roster_id === rid).map((r) => {
            const p = bySlug.get(r.slug);
            return { slug: r.slug, name: p?.full_name ?? prettify(r.slug), pos: p?.pos ?? '', team: p?.team ?? '' };
          }).sort((a, b) => (POS_ORDER[a.pos] ?? 9) - (POS_ORDER[b.pos] ?? 9) || a.name.localeCompare(b.name)),
        }));
        if (!dead) setGroups(g);
      } catch { if (!dead) setErr(true); }
    })();
    return () => { dead = true; };
  }, [leagueId, myRoster]);
  if (err) return <div className="mono" style={{ fontSize: 10, color: 'var(--opp)' }}>Couldn’t load the rosters.</div>;
  if (groups == null) return <div className="mono" style={{ fontSize: 10, color: 'var(--faint)' }}>Loading rosters…</div>;
  // No card of its own: this only ever renders inside a Sheet now (v0.296.3),
  // which is the card.
  return (
    <div>
      {groups.map((g) => (
        <div key={g.rid} style={{ borderBottom: '1px solid var(--bd)' }}>
          <button onClick={() => setOpenRid(openRid === g.rid ? null : g.rid)}
            style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '10px 0', cursor: 'pointer' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: g.mine ? 'var(--you)' : 'var(--text)', flex: 1, minWidth: 0 }}>
              {g.name}
              {owners.get(g.rid) && <span className="mono" style={{ fontSize: 9, fontWeight: 400, color: 'var(--faint)' }}> · {owners.get(g.rid)}</span>}
            </span>
            <span className="mono" style={{ fontSize: 9, color: 'var(--faint)' }}>{pay.get(g.rid) ? `${pay.get(g.rid)} · ` : ''}{g.players.length} players {openRid === g.rid ? '▾' : '▸'}</span>
          </button>
          {openRid === g.rid && (
            <div style={{ paddingBottom: 10 }}>
              {g.players.map((p) => (
                <div key={p.slug} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '3px 0' }}>
                  <span className="mono" style={{ fontSize: 9, fontWeight: 700, color: 'var(--dim)', width: 28 }}>{p.pos}</span>
                  <span style={{ fontSize: 12, color: 'var(--text)', flex: 1 }}>{p.name}<InjuryNow slug={p.slug} style={{ marginLeft: 4, verticalAlign: 'middle' }} /></span>
                  {deals.get(p.slug) != null && <span className="mono" style={{ fontSize: 9, fontWeight: 700, color: 'var(--dim)', whiteSpace: 'nowrap' }}>{deals.get(p.slug)}</span>}
                  <span className="mono" style={{ fontSize: 9, color: 'var(--faint)' }}>{p.team}</span>
                </div>
              ))}
              {g.players.length === 0 && <div className="mono" style={{ fontSize: 10, color: 'var(--faint)' }}>Empty roster.</div>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
