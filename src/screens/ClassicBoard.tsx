// CLASSIC (normie) league board, web (0157): one weekly lineup, standard
// scoring, live totals — traditional fantasy on the drip spine.
//
// Replaces the whole drip board for a classic league (LivePicks branches here
// on league_game_mode): no windows, no metrics, no power-up chrome. Pre-lock
// it's a lineup setter — nine named slots filled from your roster, saved as
// sealed_pick rows under the 'wk' pseudo-window. From the week's first kickoff
// (matchup.lock_at) the lineup seals and the board turns into the live view:
// your starters vs theirs, each scoring classicPoints off the same live play
// stream the drip boards run on, refreshed every 60s.
import { rememberedWeek, rememberWeek } from '@drip/core/data/viewWeek';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Pos } from '@drip/core/types';
import { SimStrip } from './SimStrip';
import { leagueSlotDefs, leagueBestball, leagueGolfZeroPtsOf, slotAllows, isRetSlot, slotDisplayNames, slotAcceptsLabel, slotFilterLabel, planSpotMove, autoSlotPlan, slateAwareProj, CLASSIC_WIN, classicPoints, bestballFillBy, type ClassicPick, type ClassicScoring, type ClassicSlotDef, type SlotSpec } from '@drip/core/engine/classic';
import { setLeagueFlags, flagsLeague, setLeagueAdjustments, clearLeagueAdjustments, adjustmentsLeague } from '@drip/core/data/commish';
import { setLeagueScoring, parseScoring, scoringLeague } from '@drip/core/engine/leagueScoring';
import { setLeagueGolf } from '@drip/core/engine/golf';
import { setLeagueBullseye, clearLeagueBullseye, setBullseyeRoster, bullseyeConfigOf, dealBullseyeCard, cardsFromRows, ringLabel, type BullseyeConfig, type BullseyeCard } from '@drip/core/engine/bullseye';
import { setLeagueProjScoring, clearLeagueProjScoring, leagueCatalogOf, setLiveProjRate } from '@drip/core/engine/projScoring';
import { projFigure, buildMatchupBoard, gameFor, entryState, collegeEntryState, tbdKickLabel, venueTeam, isPrimetime, isBye, slateChips, slateScores, slateSummary, lineupChipSummary, isRehearsalPool, type BoardEntry, type SlateChip } from '@drip/core/engine/matchupBoard';
import { setRuntimeSlate, boardWeekTitle, weekTitle, weekLabel } from '@drip/core/data/nflSlate';
import type { WindowId } from '@drip/core/types';
import { roofFor, ROOF_LABEL } from '@drip/core/data/stadiums';
import { injuryFor } from '@drip/core/data/injuries';
import { playRisk } from '@drip/core/engine/golfFloor';
import { slugMeta, normTeam, setSlugMetaOverrides, setSlugSleeperIds, stripSlugTag } from '@drip/core/data/slugMeta';
import { shortName } from '@drip/core/data/players';
import { collegeNameFor, boardTeamFor, isCollegeSlug } from '@drip/core/data/college';
import { setLivePlays, liveRowsToPbp } from '@drip/core/data/realPbp';
import { setLiveGameFeed, feedRowsToWeek, gameFeedFor, feedClockLabel } from '@drip/core/data/gameFeed';
import { boardStatline } from '@drip/core/engine/sim';
import {
  myRoster, myMatchup, defaultOpenWeek, leagueWeekRole, myPool, myPicks, savePicks, getRevealedPicks, matchupTeams,
  liveSlate, leagueStandings,
  leagueGameMode, bullseyeCard, sportLeagueGames, sportLeagueMarket, leagueMarket, installCollegeProjections, weekLivePlays, weekGameFeeds, friendlyError, playerFlags, leaguePoolExp, leaguePoolIds, leagueScoringGet, leagueTestLiveAt,
  type LiveMatchup, type PoolPlayer, type TeamInfo, type GameFeedRow,
  nativeRosters, loadLiveInjuries, ensureTeamByes, byeTag, playoffState,
  vampireState, feedingBell, bittenNotice, type VampireState,
} from '@drip/core/data/liveApi';
import type { PlayoffState } from '@drip/core/data/liveApi';
import { playoffTagFor, lastWeekFor } from '@drip/core/data/playoffTag';
import { boardStashSets, boardHeldBy, heldNow, boardOffRoster } from '@drip/core/data/copies';
import { PlayerImg, PosPill, InjuryNow, useIsMobile, usePullRefresh, NoGameScreen, Sheet } from '../app/ui';
import { VampirePanel } from './VampirePanel';
import { SportWeekPanel } from './SportWeekPanel';
import { setSportNames, sportNameFor, SPORTS, type Sport } from '@drip/core/sports/index';
import { sportGameFor, sportEntryState, sportKickLabel, sportOpponentLabel, sportToday, type SportSlateGame } from '@drip/core/sports/slate';
import { sportPeriod, sportNow } from '@drip/core/sports/league';
import { installSportMarket, sportWeekProjFor } from '@drip/core/sports/market';
import { normalizeScoring } from '@drip/core/sports/score';
import { sportSettingsOf, type SportLeagueSettings } from '@drip/core/sports/league';
import { openPlayerCard } from '../app/playerCard';
import { FieldBoard, type FieldBoardEntry } from '../app/FieldView';
import { FieldGame } from './FieldGame';
import { ensureCollegeNames, collegeGamesInNflWeek, weekMatchups, getRevealedPicks as revealedPicksOf, matchupSeatUsers, seatUserIn, leaguePlayerAdjustments, leagueRosterIssues, leagueWeekProjections, type MatchupResult, type PlayerAdjustment, type WeekProjRow } from '@drip/core/data/liveApi';
import { matchupGrade, matchupGradeLabel, MATCHUP_BAND_COLOR, MATCHUP_BAND_WORD } from '@drip/core/data/weekProj';
import { nextMatchupSeat, matchupOrdinal } from '@drip/core/data/matchupBrowse';

/** The sub-card under a name: WHERE and WHEN the game is, and the number.
 *
 *  Sleeper's board puts three things on this line — kickoff, venue conditions
 *  and the score. We show two of them. The third is WEATHER, which we have no
 *  feed for, so the markers here are only the two facts we actually hold: a
 *  roof (data/stadiums.ts) and a night kickoff (isPrimetime). A made-up sun
 *  icon would be worse than none.
 *
 *  The NUMBER changes meaning with the clock and says which it is, because a
 *  bare figure beside "Yet to play" is ambiguous exactly when the manager is
 *  deciding something: before kickoff it reads `proj 15.3` in the quiet colour;
 *  once the ball is live it's points, in full. */
/** The pre-kick game line, OPPONENT FIRST (v0.712.4, founder: "make sure the
 *  opponent is visible"): "vs CHI · Sun 1:00 PM". Kickoff-then-opponent ran
 *  out of card at "Sun 1:00 PM vs CH…"; one line still, and now it's the
 *  time that ellipsizes. The app's gameLineOf says the same. */
function preGameLine(e: { opponent?: string | null; kickoff?: string | null }): string {
  return [e.opponent, e.kickoff].filter(Boolean).join(' · ') || 'no game listed';
}

function GameCard({ e, align, onOpen, stashed }: { e: BoardEntry | null; align: 'left' | 'right'; onOpen?: () => void;
  /** An IR row (v0.427.1, founder: "Stribling is on IR and has a
   *  projection"; v0.427.2 narrowed it from taxi too — "taxi spot players
   *  should still get a projection, they could score this week"): a man on
   *  IR is not going to play, so the pre-game number is a dash rather than a
   *  projection that reads like it counts. Live points still print. */
  stashed?: boolean }) {
  const right = align === 'right';
  const box: React.CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 8,
    padding: '7px 10px', display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0,
    // A game line with a feed is a DOOR (v0.270.0): it opens that game's live
    // field + play log as a card over the board.
    ...(onOpen ? { cursor: 'pointer' } : {}),
  };
  if (!e) return <div style={{ ...box, opacity: 0.5 }}><span className="mono" style={{ fontSize: 10, color: 'var(--faint)' }}>—</span></div>;
  const bye = e.opponent === 'BYE';
  const pre = e.state === 'pre';
  const roof = e.roof && e.roof !== 'open' ? e.roof : null;
  const field = onOpen && <span style={{ color: 'var(--you)', marginLeft: 5, whiteSpace: 'nowrap' }}>▦ field</span>;
  return (
    /* THE STATS ARE THE CARD ONCE THE BALL IS LIVE (v0.368.4, founder: "once
       the game starts we don't really need the game info. just the player
       stats"). Before kickoff the card answers WHEN — kickoff, opponent,
       venue marks, projection. From the first snap those all stop deciding
       anything, so they leave: the full statline takes the card, wrapping
       freely beside the score. One word survives the cut — "Final" — because
       done-vs-still-playing is the fact that decides whether to keep
       watching. The clock, the score and the play log stay one tap away
       behind ▦ field. */
    <div style={box} onClick={onOpen} title={onOpen ? "open this game's live field + play log" : undefined}>
      {pre || bye ? (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexDirection: right ? 'row-reverse' : 'row' }}>
            <div className="mono" style={{ flex: 1, minWidth: 0, textAlign: right ? 'right' : 'left', fontSize: 10, color: bye ? 'var(--warn, #c66)' : 'var(--dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {bye ? 'BYE' : preGameLine(e)}
              {roof && <span title={ROOF_LABEL[roof]} style={{ marginLeft: 5 }}>🏟</span>}
              {e.primetime && <span title="Primetime kickoff" style={{ marginLeft: 4 }}>☾</span>}
            </div>
            {/* NO "proj" LABEL (founder, v0.241.0): the number alone — the
                quiet colour and, since v0.730.22, parentheses say it is a
                projection ("I cannot tell what is real and what is
                projected score"). 16px since v0.368.1. */}
            <span className="mono" style={{ fontSize: 16, fontWeight: 800, color: 'var(--faint)', whiteSpace: 'nowrap' }}>
              {stashed ? '—' : projFigure(e.proj)}
            </span>
          </div>
          <div className="mono" style={{ fontSize: 9, color: 'var(--faint)', textAlign: right ? 'right' : 'left', lineHeight: 1.5 }}>
            {bye ? 'No game this week' : 'Yet to play'}
            {field}
          </div>
        </>
      ) : (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexDirection: right ? 'row-reverse' : 'row' }}>
          <div className="mono" style={{ flex: 1, minWidth: 0, textAlign: right ? 'right' : 'left', fontSize: 9.5, color: 'var(--faint)', lineHeight: 1.55, overflowWrap: 'break-word' }}>
            {e.state === 'done' && <span style={{ color: 'var(--dim)', fontWeight: 700 }}>{'Final · '}</span>}
            {e.statline ?? (e.state === 'done' ? '—' : 'In progress')}
            {field}
          </div>
          <span className="mono" style={{ fontSize: 16, fontWeight: 800, color: 'var(--text)', whiteSpace: 'nowrap' }}>
            {e.live.toFixed(2)}
          </span>
        </div>
      )}
    </div>
  );
}

const ZERO = { games: 1, passYds: 0, passTds: 0, ints: 0, carries: 0, rushYds: 0, rushTds: 0, targets: 0, receptions: 0, recYds: 0, recTds: 0, ppr: 0 };
const mkPlayer = (slug: string) => {
  const m = slugMeta(slug);
  return { id: slug, name: slug, full: slug, pos: m.pos, team: m.team, stats: { ...ZERO } };
};

const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--bd)', borderRadius: 8, padding: 16 };

// Display name straight from the slug (the opponent's side arrives as bare
// slugs). Team units read as units, not as capitalized slug fragments.
const prettySlug = (slug: string): string => {
  // A college slug is an ESPN id — its name comes from the league's pool.
  const cn = collegeNameFor(slug);
  if (cn) return shortName(cn.full);
  // A sport key (0426) is a feed id — its name comes from the league's pool.
  const sn = sportNameFor(slug);
  if (sn) return shortName(sn.full);
  if (slug.endsWith('-dst')) return `${slugMeta(slug).team} D/ST`;
  if (slug.endsWith('-k')) return `${slugMeta(slug).team} K`;
  return shortName(stripSlugTag(slug).split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' '));
};

/** "Sun 1:00 PM" — the player row's game line. Local to the reader, because
 *  a kickoff time is only useful in the timezone they're sitting in. */
const fmtKick = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
};


/** ── THE WEEK'S SLATE, IN THE SCOREBOARD'S DEAD SPACE (v0.312.0) ───────────
 *  Founder, on the mobile board: "the middle of the top is super empty. Maybe
 *  have the week's game slate with info and stats? In a chip you can select."
 *
 *  A FULL-WIDTH band under the two totals rather than the literal centre
 *  column — that column is one `SPOT_COL` wide between two team heads and a
 *  slate does not fit in it. It keeps what it is for (LIVE, the golf rule);
 *  the emptiness the card actually had is the space beneath, and that is what
 *  this fills.
 *
 *  Each chip carries what a general NFL scoreboard cannot: how many of THIS
 *  matchup's starters are in the game and what they are worth. A game neither
 *  side is in is dimmed, not dropped — it was asked for as the week's slate,
 *  and hiding games would misrepresent the week. */
function SlateStrip({ chips, sel, onSel, locked }: {
  chips: SlateChip[]; sel: string | null; onSel: (k: string | null) => void; locked: boolean;
}) {
  if (!chips.length) return null;
  const open = chips.find((c) => c.key === sel) ?? null;
  const when = (c: SlateChip) => {
    if (c.state === 'done') return 'FINAL';
    if (c.state === 'live') return 'LIVE';
    if (!c.kickoff) return '—';
    const d = new Date(c.kickoff);
    return Number.isNaN(d.getTime()) ? '—'
      : d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  };
  // ── WHY THIS SCROLLER NEEDS ITS ANCESTORS CAPPED (v0.322.1) ─────────────
  // `overflowX: 'auto'` makes this row SCROLL only once something upstream
  // gives it a width to scroll within. It does not shrink itself: the chips are
  // `flex: 0 0 auto`, so the row's MIN-CONTENT width is the sum of all of them
  // — 1028px on an 11-game slate — and a plain `overflow` on a block child does
  // not zero that contribution to its ancestors.
  //
  // The board's page container was `display: 'grid'` with no template, whose
  // implicit `auto` track sizes to its widest item's min-content. `maxWidth:
  // 720` capped the container's BOX and not that track, so the card rendered
  // 1062px wide inside a 744px page: the slate ran off the screen, the
  // scoreboard's two `1fr` tracks stretched with it, and the AWAY TEAM HEAD
  // ended up past the right edge — the matchup looked hidden, when in fact it
  // had been pushed off. Measured in headless Chromium, before and after.
  //
  // Fixed by `minmax(0, 1fr)` on every `fr` track from the page down. The lower
  // bound is the whole point: a bare `1fr` is `minmax(auto, 1fr)`, and `auto`
  // means min-content, which is exactly the floor that did the stretching.
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
        {chips.map((c) => {
          const mine = c.homeCount + c.awayCount > 0;
          const on = c.key === sel;
          const hasScore = c.homeScore !== null && c.awayScore !== null;
          return (
            <button
              key={c.key}
              onClick={() => onSel(on ? null : c.key)}
              className="mono"
              title={`${c.away} at ${c.home}${mine ? ' — you have starters in this game' : ''}`}
              style={{
                flex: '0 0 auto', minWidth: 88, textAlign: 'left', cursor: 'pointer',
                padding: '5px 8px', borderRadius: 7, lineHeight: 1.35,
                border: `1px solid ${on ? 'var(--you)' : 'var(--bd)'}`,
                background: on ? 'color-mix(in srgb, var(--you) 13%, transparent)' : 'var(--bg)',
                color: 'var(--text)',
              }}>
              {/* NO OPACITY ON THE WHOLE CHIP (v0.323.0). A game nobody is in
                  used to render at 45% with no numbers, which is how a full
                  sixteen-game slate came to read as matchup-only. The teams
                  carry the distinction now — dim when you have nobody in it —
                  and the SCORE stays at full strength either way, because the
                  score is the reason the game is on the card at all. */}
              <div style={{ fontSize: 9.5, fontWeight: 700, color: on ? 'var(--you)' : mine ? 'var(--text)' : 'var(--dim)' }}>{`${c.away}@${c.home}`}</div>
              {hasScore ? (
                <div style={{ display: 'flex', gap: 5, alignItems: 'baseline' }}>
                  <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text)' }}>{`${c.awayScore}-${c.homeScore}`}</span>
                  <span style={{ fontSize: 7.5, color: c.state === 'live' ? 'var(--warn)' : 'var(--faint)' }}>{when(c)}</span>
                </div>
              ) : (
                <div style={{ fontSize: 8, color: c.state === 'live' ? 'var(--warn)' : 'var(--faint)' }}>{when(c)}</div>
              )}
              {/* Your stake in it, as an ADDITION to a game that already stands
                  on its own — never as the thing that makes it worth showing. */}
              {mine && (
                <div style={{ fontSize: 8.5, color: 'var(--dim)' }}>{`${c.homePts.toFixed(1)} · ${c.awayPts.toFixed(1)}`}</div>
              )}
            </button>
          );
        })}
      </div>
      {open && (
        <div style={{ marginTop: 8, borderTop: '1px solid var(--bd)', paddingTop: 7 }}>
          {/* THE GAME FIRST, ALWAYS (v0.323.0) — the old panel opened a
              non-matchup game onto the single sentence "nobody from this
              matchup is in this game", which is true and tells you nothing
              about the game you just clicked. */}
          <div className="mono" style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 6 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text)' }}>{`${open.away} @ ${open.home}`}</span>
            {open.homeScore !== null && open.awayScore !== null && (
              <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text)' }}>{`${open.awayScore}-${open.homeScore}`}</span>
            )}
            <span style={{ fontSize: 9, color: open.state === 'live' ? 'var(--warn)' : 'var(--faint)' }}>{when(open)}</span>
          </div>
          {open.homeCount + open.awayCount === 0
            ? <span className="mono" style={{ fontSize: 9.5, color: 'var(--faint)' }}>no starters from this matchup are in it</span>
            : (
              <div style={{ display: 'flex', gap: 12 }}>
                {([['home', open.homePlayers], ['away', open.awayPlayers]] as const).map(([side, ps]) => (
                  <div key={side} style={{ flex: 1, minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: 8, color: 'var(--faint)', marginBottom: 3 }}>
                      {side === 'home' ? 'YOURS' : 'THEIRS'}
                    </div>
                    {ps.length === 0
                      ? <span className="mono" style={{ fontSize: 9.5, color: 'var(--faint)' }}>—</span>
                      : ps.map((e) => (
                          <div key={e.slug} className="mono" style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 9.5, padding: '1px 0' }}>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 3, minWidth: 0 }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shortName(e.name)}</span>
                              <InjuryNow slug={e.slug} />
                            </span>
                            <span style={{ fontWeight: 700, color: 'var(--dim)' }}>{(locked ? e.live : e.proj).toFixed(1)}</span>
                          </div>
                        ))}
                  </div>
                ))}
              </div>
            )}
        </div>
      )}
    </div>
  );
}

/** One team's identity in the scoreboard: crest, name, record + seed, live
 *  score with the projected final beneath it. */
function TeamHead({ side, align, accent, mode }: {
  side: import('@drip/core/engine/matchupBoard').BoardSide;
  align: 'left' | 'right'; accent: string;
  /** 'live' — the game is on, show points. 'proj' — nothing has kicked off, so
   *  the projected total IS the headline number. 'hidden' — the opponent's
   *  lineup is sealed until kickoff (RLS, not shyness), so there is no number
   *  to show and pretending otherwise would read as "they have nobody". */
  mode: 'live' | 'proj' | 'hidden';
}) {
  const rec = side.record;
  // BULLSEYE (v0.643.0): the headline is the RING total; the points and the
  // number aimed at sit beneath it, so the raw score is never hidden.
  const aim = side.aim;
  // UNDER BULLSEYE THE HEADLINE IS THE DISTANCE (v0.646.1, founder: "the
  // running score should be how far away from the target your team is with
  // + or - and the actual total smaller in parentheses"). Signed: over is +,
  // under is −; the raw total sits beneath in parentheses, the target under
  // that, and the number that decides the matchup (the darts' sum) last.
  const pts = mode === 'proj' ? side.projected : side.live;
  // THE ZERO PENALTY (v0.648.0): the distance shown already includes every
  // no-show's penalty, pushed in the direction the team is already off.
  const dist = aim ? (mode === 'proj' ? aim.projDist : aim.dist) : 0;
  const zeros = aim ? (mode === 'proj' ? aim.projZeros : aim.zeros) : 0;
  const off = aim ? (pts - aim.target > 0 ? dist : -dist) : 0;
  const big = mode === 'hidden' ? '—'
    : aim ? `${off > 0 ? '+' : off < 0 ? '−' : ''}${Math.abs(off).toFixed(1)}`
    : mode === 'proj' ? side.projected.toFixed(1) : side.live.toFixed(2);
  const sub = mode === 'hidden' ? 'sealed until kickoff'
    : aim ? `(${pts.toFixed(1)}${mode === 'proj' ? ' proj' : ''})`
    : mode === 'proj' ? 'projected' : side.projected.toFixed(1);
  // The penalties on their own short line (v0.648.1): what they cost.
  const penLine = aim && zeros > 0 ? `🚫 −${(zeros * aim.penalty).toFixed(0)} penalt${zeros === 1 ? 'y' : 'ies'}` : null;
  return (
    <div style={{ textAlign: align, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexDirection: align === 'right' ? 'row-reverse' : 'row' }}>
        {side.avatar
          ? <img src={side.avatar} alt="" width={26} height={26} style={{ borderRadius: 5, objectFit: 'cover', flexShrink: 0 }} />
          : <span style={{ width: 26, height: 26, borderRadius: 5, background: 'var(--bg)', border: '1px solid var(--bd)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: 'var(--faint)', flexShrink: 0 }}>{(side.team || '?').charAt(0).toUpperCase()}</span>}
        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{side.team}</span>
      </div>
      {rec && (
        <div className="mono" style={{ fontSize: 9, color: 'var(--faint)', marginTop: 3 }}>
          {rec.wins}-{rec.losses}{rec.ties ? `-${rec.ties}` : ''}{rec.rank ? ` (#${rec.rank})` : ''}
        </div>
      )}
      <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4, color: mode === 'hidden' ? 'var(--faint)' : 'var(--text)' }}>{big}</div>
      <div className="mono" style={{ fontSize: aim ? 11 : 9.5, fontWeight: aim ? 700 : 400, color: mode === 'hidden' ? 'var(--faint)' : aim ? 'var(--dim)' : accent, whiteSpace: 'nowrap' }}>{sub}</div>
      {penLine && mode !== 'hidden' && <div className="mono" style={{ fontSize: 10, fontWeight: 800, color: 'var(--opp, var(--warn))', whiteSpace: 'nowrap' }}>{penLine}</div>}
      {/* THE TARGET (v0.646.0, founder: "make the top 'aim x' into Target x
          and make the font larger and bold. We need that to be clear"). */}
      {aim && mode !== 'hidden' && (
        <div className="mono" style={{ fontSize: 13, fontWeight: 800, color: 'var(--warn)', letterSpacing: '0.02em', marginTop: 2 }}>🎯 Target {aim.target}</div>
      )}
      {aim && mode !== 'hidden' && aim.variant === 'slots' && (
        <div className="mono" style={{ fontSize: 9, color: accent }}>{mode === 'proj' ? `score ${aim.projected.toFixed(1)} proj` : `score ${aim.live.toFixed(1)}`}</div>
      )}
    </div>
  );
}

/** The slot marker down the middle: the ELIGIBLE POSITIONS as colour bands
 *  plus the spot's real name underneath.
 *
 *  The first cut truncated the name to four characters to fit a fixed pill,
 *  which quietly destroyed exactly the thing the commissioner had just built:
 *  "NFC Flex" became "NFC ", "Rookie Only" became "Rook". A custom spot label
 *  is a rule the league agreed on — it has to survive to the board, at full
 *  length, or the builder's label feature stops meaning anything once the
 *  games start. The positions are named as well as coloured, because colour
 *  alone asks the reader to have memorised the palette. */
/** THE BOARD'S CENTRE COLUMN, in one number (v0.303.2, founder: "bestball
 *  middle text is not aligned with non bestball"). Every row of this board is
 *  its own grid, so an `auto` middle sized itself to that row's own label — a
 *  long spot name ("Rookie BB", "FLEX (RB/WR/TE)") widened its row's centre and
 *  pushed that row's names and scores off the line every other row sat on. A
 *  fixed column is the only thing separate grids can agree about, and the
 *  header, the starters and the bench all take it. */
const SPOT_COL = 104;
/** ── THE SAME COLUMN, SIZED FOR A PHONE (v0.323.1) ─────────────────────────
 *
 *  Founder, on mobile web: "let's make more room for player names." The board
 *  was rendering "C. Br…", "K. C…", "D. St…", "T. W…" down the whole home
 *  column while the away column showed full names — an asymmetry that says
 *  where the width was going.
 *
 *  MEASURED AT 393px (an iPhone in Safari), the home name box was **35px**.
 *  The arithmetic: 393 − 24 page padding − 28 row padding = 341; minus the
 *  104px centre and two 10px gaps leaves 108 a side; the home cell then spends
 *  32 on the face and ~34 on the ⇄ swap button that only IT carries, and 35 is
 *  what was left. The away cell, with no swap, had 68 — which is why one column
 *  truncated and the other did not.
 *
 *  Four changes, each measured in headless Chromium at 360/393/430:
 *    • this column 104 → 72 (the label already wraps, so nothing is lost);
 *    • the face 32 → 26, the gaps 10 → 6, the row padding 14 → 10;
 *    • the ⇄ moves down onto the position line, where there is slack, instead
 *      of standing beside the name and taking width the name needed;
 *    • the duplicated eligibility line goes (see SlotPill).
 *
 *  393px: home 35 → **100**, away 68 → 100, neither clipped. 360px — the
 *  smallest common phone — 19 → 83, and both stop clipping there too. Row
 *  height is unchanged at 57px, so none of this costs scroll. */
const SPOT_COL_NARROW = 72;
/** Phones, not tablets: at 481+ the wide numbers already fit comfortably. */
const NARROW_MAX = 480;

function SlotPill({ pos, label, width }: { pos: string[]; label: string; width: number }) {
  // FLEX-style spots list what they accept; a single-position spot would just
  // repeat itself, so it shows the name alone.
  const rawPosLine = pos.length > 1 ? pos.map((p) => (p === 'DEF' ? 'D/ST' : p)).join('/') : null;
  // …and neither does a spot whose LABEL already lists them: the stock flex is
  // named "FLEX (RB/WR/TE)", so the line under it read "RB/WR/TE" — the same
  // fact, one line lower, on a screen where lines are the scarce thing. A
  // league's own label ("Rookie BB") still gets its line, because that one
  // genuinely does not say what it takes.
  const posLine = rawPosLine && !label.replace(/\s/g, '').toUpperCase().includes(rawPosLine.replace(/\s/g, '').toUpperCase())
    ? rawPosLine : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, minWidth: 0 }}>
      <div style={{ display: 'flex', width: 54, height: 6, borderRadius: 3, overflow: 'hidden', border: '1px solid var(--bd)' }}>
        {pos.slice(0, 6).map((p) => (
          <span key={p} style={{ flex: 1, background: `var(--pos-${p}-bg, var(--bg))` }} />
        ))}
      </div>
      <span className="mono" title={posLine ? `${label} — ${posLine}` : label}
        style={{ fontSize: 9.5, fontWeight: 700, color: `var(--pos-${pos[0]}-fg, var(--text))`, textAlign: 'center', lineHeight: 1.25, maxWidth: width }}>
        {label}
      </span>
      {posLine && (
        <span className="mono" style={{ fontSize: 8, color: 'var(--faint)', textAlign: 'center', lineHeight: 1.2, maxWidth: width }}>{posLine}</span>
      )}
    </div>
  );
}

/** A player on one side of a row: name, position line, game line, score.
 *  Mirrored for the away side so both read outward from the centre pill. */
function BoardCell({ e, align, onName, face = 32, gap = 8, action, empty }: {
  e: import('@drip/core/engine/matchupBoard').BoardEntry | null; align: 'left' | 'right';
  /** The NAME opens the player card (v0.283.0, founder) — reading about a
   *  player and changing his spot are different intentions, so the row stops
   *  being one big button. */
  onName?: () => void;
  /** Face size and inner gap, narrower on a phone — see SPOT_COL_NARROW. */
  face?: number;
  gap?: number;
  /** A small control for this cell — the ⇄ swap. It rides on the POSITION
   *  LINE rather than beside the name (v0.323.1): as a sibling of the whole
   *  cell it was taking ~34px off the name box on the one side that has it,
   *  which is why the home column truncated and the away column did not. The
   *  position line is short ("RB · CIN") and had the room going spare, so this
   *  costs the name nothing and the row no height. */
  action?: React.ReactNode;
  /** What an EMPTY cell says (v0.563.1): a best-ball spot switched off by an
   *  illegal roster (0360) says so in the spot, not just in the banner. */
  empty?: React.ReactNode;
}) {
  const right = align === 'right';
  if (!e) return <div className="mono" style={{ fontSize: 12, color: 'var(--faint)', textAlign: align }}>{empty ?? 'Empty'}</div>;
  const dim = e.state === 'done';
  return (
    <div style={{ display: 'flex', flexDirection: right ? 'row-reverse' : 'row', alignItems: 'center', gap, minWidth: 0 }}>
      {/* The face goes on the OUTER edge so both sides read outward from the
          centre pill, the same way the names and scores do. PlayerImg already
          degrades headshot → team logo → position pill, so a missing portrait
          costs the picture and never the row. */}
      {/* Helmets face the middle (v0.713.4): yours (left column) face right,
          the opponent's (right column) face left. */}
      <PlayerImg playerId={e.slug} team={e.team} pos={e.pos as Pos} size={face} opponent={right} />
      <div style={{ textAlign: align, minWidth: 0, flex: 1 }}>
      <div onClick={onName ? (ev) => { ev.stopPropagation(); onName(); } : undefined}
        title={onName ? 'open the player card' : undefined}
        style={{ fontSize: 14, fontWeight: 700, color: dim ? 'var(--dim)' : 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: onName ? 'pointer' : undefined }}>{e.name}</div>
      <div className="mono" style={{ fontSize: 9.5, marginTop: 2, color: 'var(--faint)', display: 'flex', alignItems: 'center', gap: 5, flexDirection: right ? 'row-reverse' : 'row' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <span style={{ color: `var(--pos-${e.pos}-fg, var(--dim))`, fontWeight: 700 }}>{e.pos}</span>
          {(e.team || collegeNameFor(e.slug)?.school) ? ` · ${e.team || collegeNameFor(e.slug)?.school}` : ''}
          {/* v0.712.4: the bye week beside the team, Sleeper's "CLE (11)". */}
          {e.team ? byeTag(e.team) : ''}
          {e.injury ? <span style={{ color: 'var(--warn, #c66)', fontWeight: 700 }}> {e.injury}</span> : null}
          {/* v0.730.12: dropped, still on the matchup (he played for them, or his pick holds the spot) */}
          {e.offRoster ? <span title="No longer on this team's roster: he played for them this week, so his points stay on the matchup" style={{ color: 'var(--warn, #c66)', fontWeight: 700 }}> · OFF ROSTER</span> : null}
        </span>
        {action}
      </div>
      </div>
    </div>
  );
}

export function ClassicBoard({ userId, leagueId, rosterId, onBack, hideBack, switcher, variant = 'match', fallback }: {
  userId: string; leagueId?: string; rosterId?: number; onBack: () => void;
  /** 'team' (v0.657.0): only MY lineup, for the Team tab — week arrows, the
   *  spots as buttons, a projection on every row. */
  variant?: 'match' | 'team';
  /** What the Team tab shows when there is no lineup to draw (no schedule
   *  built, a failed read): its old read-only fit. */
  fallback?: ReactNode;
  /** The room bar is on screen (v0.356.11) — its LEAGUE button is this
   *  board's way back, so the header's own "← LEAGUE" would be a second
   *  door in the same square inch. `onBack` still runs the swipe gesture. */
  hideBack?: boolean;
  /** The league switcher (v0.388.0's chip, v0.418.2 here): the drip board
   *  owns the seats list and the "Your matchups" menu, and hands this board
   *  the chip so both boards open the same door. Null with one league. */
  switcher?: ReactNode;
}) {
  const [state, setState] = useState<'loading' | 'ready' | 'none' | 'error'>('loading');
  const [err, setErr] = useState<string | null>(null);
  const [matchup, setMatchup] = useState<LiveMatchup | null>(null);
  const [ros, setRos] = useState<{ leagueId: string; rosterId: number } | null>(null);
  const [ppr, setPpr] = useState(1);
  const [scoring, setScoring] = useState<Record<string, number>>({});
  const [roster, setRoster] = useState<Record<string, number>>({});
  const [flagsVer, setFlagsVer] = useState(0);
  const [bestball, setBestball] = useState<string[]>([]);
  // Golf as REACT state as well as an engine install: the board has to SAY so
  // on screen, because a total that means the opposite of what it looks like
  // is the one thing this screen must never let happen.
  const [golf, setGolf] = useState(false);
  // BULLSEYE (v0.643.0): the league's setting once the card is installed —
  // the board re-derives its totals as darts when this lands.
  const [bullseye, setBullseye] = useState<BullseyeConfig | null>(null);
  const [sport, setSport] = useState<Sport>('nfl');
  const [sportSettings, setSportSettings] = useState<SportLeagueSettings | null>(null);
  // THE SPORT'S OWN SLATE (v0.625.0): the period's games from sport_game, so
  // a row's opponent, start and state come from the sport, not the NFL week.
  const [sportGames, setSportGames] = useState<SportSlateGame[]>([]);
  const vocab = SPORTS[sport].vocab;
  const [slotsSpec, setSlotsSpec] = useState<SlotSpec[] | null>(null);
  // TAXI/IR stashes (0164): stashed players can't start or best-ball fill —
  // the DB refuses them; filtering here keeps the picker and fills honest.
  const [stashed, setStashed] = useState<Set<string>>(new Set());
  // WHO EACH TEAM HOLDS NOW (v0.730.11): a live week's pool keeps the players dropped since kickoff (0314,
  // add-only); the bench, the fill preview and the auto-slot read the roster as it stands. Null until loaded.
  const [heldBy, setHeldBy] = useState<Map<number, Set<string>> | null>(null);
  // WHICH of the stashed are on IR (v0.427.2, founder: "Taxi spot players
  // should still get a projection. They could score this week. IR guys are
  // not going to play so no points"). The board draws taxi and IR in one
  // card; this is what tells the two rows apart there.
  const [onIr, setOnIr] = useState<Set<string>>(new Set());
  // Tenure by slug (0172) — loaded only when a spot actually filters on it.
  const [expMap, setExpMap] = useState<Record<string, number>>({});
  // AUTO-SLOT PRE-CONDITIONS (v0.247.0). The fill below writes to the server,
  // so it must not run on half-loaded inputs: the spot list decides what is
  // legal, tenure decides who clears a filtered spot, and a stash the DB would
  // refuse takes the whole batch down. Each flag is set only on the SUCCESS
  // path of its own load — a failed read leaves the fill to the worker rather
  // than guessing from an empty default.
  const [setupReady, setSetupReady] = useState(false);
  const [stashReady, setStashReady] = useState(false);
  const [pool, setPool] = useState<PoolPlayer[]>([]);
  const [oppPool, setOppPool] = useState<PoolPlayer[]>([]);
  // A MIXED LEAGUE'S COLLEGE STARTERS IN AN NFL WEEK (0384): their games sit
  // on the college calendar (201+), inside this week's window. Read only when
  // either side holds a college player.
  const [collegeSlate, setCollegeSlate] = useState<{ home: string; away: string; kickoff: string | null }[]>([]);
  const cWeek = matchup?.week ?? 0;
  const hasCollege = pool.some((x) => isCollegeSlug(x.slug)) || oppPool.some((x) => isCollegeSlug(x.slug));
  useEffect(() => {
    let stop = false;
    if (!hasCollege || cWeek < 1 || cWeek > 100) { setCollegeSlate([]); return; }
    collegeGamesInNflWeek(cWeek).then((g) => { if (!stop) setCollegeSlate(g); }).catch(() => {});
    return () => { stop = true; };
  }, [hasCollege, cWeek]);
  const [mine, setMine] = useState<Record<string, string | null>>({});
  // Which of MY spots the server has sealed (0178: one player at a time, at
  // his own kickoff — so this is per slot, not one flag for the week).
  const [sealedSlots, setSealedSlots] = useState<Record<string, boolean>>({});
  const [theirs, setTheirs] = useState<Record<string, string>>({});
  const [names, setNames] = useState<{ me: string; opp: string }>({ me: 'YOU', opp: 'OPPONENT' });
  const [playsAt, setPlaysAt] = useState(0); // bump → recompute points
  const [pickerSlot, setPickerSlot] = useState<string | null>(null);
  // THE BENCH'S ⇄ (v0.640.1): the bench player a spot is being chosen FOR.
  const [benchPick, setBenchPick] = useState<string | null>(null);
  // MATCHUP BOARD inputs (v0.228.0) — the extra reads the head-to-head view
  // needs beyond the lineup itself. All optional: every one degrades to a
  // quieter row rather than an empty board, because a missing kickoff or a
  // slate the worker hasn't synced must never blank out the scores.
  const [slate, setSlate] = useState<{ home: string; away: string; kickoff?: string | null }[]>([]);
  const [records, setRecords] = useState<Record<number, { wins: number; losses: number; ties: number; rank: number }>>({});
  const [avatars, setAvatars] = useState<{ me: string | null; opp: string | null }>({ me: null, opp: null });
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  // ▦ FIELDS (v0.270.0): the all-fields overlay, plus the game feeds as STATE —
  // setLiveGameFeed writes a module cache React cannot see, and the row count
  // here is what ties the fields to a re-render when the feeds land.
  const [fieldsOpen, setFieldsOpen] = useState(false);
  // THE LINEUP IS NOW A CARD OVER THE BOARD (v0.321.0), opened from the chip in
  // the scoreboard's middle column. Closed by default: the scoreboard and the
  // slate answer "how am I doing", and the lineup answers "who have I got" —
  // a question with a moment rather than a permanent one.
  const [slateOpen, setSlateOpen] = useState(false);
  // One game's field + play log, as a CARD over the board (v0.271.0 — the
  // founder walked back v0.270.0's new tab: "just a card"). Team abbr locates
  // the game.
  const [fieldGame, setFieldGame] = useState<string | null>(null);
  const [gameFeeds, setGameFeeds] = useState<GameFeedRow[]>([]);
  const [selGame, setSelGame] = useState<string | null>(null);
  // ── WALKING THE SEASON (v0.299.1, founder: "it would be good if you could go
  //    to the next week all the way through the last week of the regular season
  //    and back. A swipe action would be cool.") ──────────────────────────────
  // null means "whatever week the league is on" — the board's own default, and
  // what it opens on. A number is a week the manager asked for.
  // The week the league's other screen was on, if any (v0.666.2): the Team
  // page and the matchup open on the same week and follow each other.
  const [weekWanted, setWeekWantedRaw] = useState<number | null>(() => (leagueId ? rememberedWeek(leagueId) : null));
  const setWeekWanted = (w: number | null) => { const id = ros?.leagueId ?? leagueId; if (id) rememberWeek(id, w); setWeekWantedRaw(w); };
  // ── EVERY MATCHUP IN THE LEAGUE (v0.424.0, founder: "a chip that goes to
  //    the next matchup for that week") ─────────────────────────────────────
  // `viewRid` is the seat on the LEFT of the board; null is mine. `ros` (the
  // seat everything below reads) follows it, so a rival pair renders through
  // the same path — its lineup read from the league-readable classic picks
  // (0178) rather than myPicks — and editing is off while the seat isn't
  // mine. `mySeat` remembers which seat IS mine once the loader resolved it;
  // `seatUser` is the account in the left seat, what the poll splits by.
  const [viewRid, setViewRid] = useState<number | null>(null);
  const [mySeat, setMySeat] = useState<number | null>(null);
  const [seatUser, setSeatUser] = useState<string | null>(userId);
  const [weekList, setWeekList] = useState<MatchupResult[]>([]);
  const browsing = ros != null && mySeat != null && ros.rosterId !== mySeat;
  useEffect(() => { setViewRid(null); }, [leagueId, rosterId]);
  // 🧪 LIVE TEST (0053): non-null marks this league a sandbox, which is what
  // lets the REHEARSAL strip below offer the worker-driven sim (0251) on THIS
  // board. The founder's call (v0.367.1): the week-0 client-side replay is
  // gone — a rehearsal that proves the plumbing has to run on the real board,
  // through the real feed, or it proves a different board.
  const [testLive, setTestLive] = useState<number | null>(null);
  // Bumped by the strip's ▶/⏹ — a dep of the live poll below, so the board
  // refetches the instant a rehearsal starts or resets instead of leaving the
  // old scores up for the rest of a poll interval. Pull-to-refresh (v0.369.1)
  // bumps the same counter: both mean "re-run the whole load, now".
  const [simVer, setSimVer] = useState(0);
  // 🧛 THE FEEDING BELL (v0.382.0, founder: "you won! time to feed!"). The win
  // HAPPENS here on the matchup view, but the bite lives in the league tab —
  // so a fresh, unfed win rings a banner on this board. One probe answers
  // `vampire:false` for every other format and the poll never starts.
  const [vamp, setVamp] = useState<VampireState | null>(null);
  // 🪓 The week the guillotine took THIS seat (0272), null while it lives.
  const [chopped, setChopped] = useState<number | null>(null);
  // Click the bell to feed (v0.383.0, the app's v0.382.1 twin): the steal
  // panel in a sheet, right on the board.
  const [feedOpen, setFeedOpen] = useState(false);
  const [vampVer, setVampVer] = useState(0);
  // ↓ PULL TO REFRESH (v0.369.1, founder: "right now pull down kicks you back
  // to your leagues"). The browser's native gesture is off (styles.css); a
  // pull from the top of the board re-runs the loader in place. Disabled
  // while any card is over the board — a drag inside a fixed sheet still
  // reads scrollY 0 and would fire a refresh under it.
  const pullArmed = usePullRefresh(
    () => setSimVer((v) => v + 1),
    !fieldsOpen && !fieldGame && !slateOpen && !pickerSlot,
  );
  // THE WEEK THIS SEAT SITS OUT (v0.364.0). An odd-sized league byes one team
  // a week, and `state = 'none'` — which returns before the header and its
  // stepper render — stranded whoever stepped onto theirs. Held separately
  // from `matchup` so the arrows below keep an anchor to walk from.
  const [byeWeek, setByeWeek] = useState<number | null>(null);
  // The last regular-season week: the playoff start minus one. Read from the
  // league rather than assumed, because 14 is a default and not a rule.
  const [lastRegWeek, setLastRegWeek] = useState<number | null>(null);
  /** The bracket (v0.744.0): labels a playoff game and lets the stepper reach it. */
  const [playoffs, setPlayoffs] = useState<PlayoffState | null>(null);
  // The live injury report is a MODULE cache React cannot see; this is the
  // re-render signal, same shape as flagsVer above.
  const [injuryVer, setInjuryVer] = useState(0);
  // The live poll's own load(), held for the All-fields overlay's
  // pull-to-refresh (v0.369.2): a pull there wants FRESH FEEDS now, without
  // tearing the overlay down the way the full loader re-run would.
  const reloadLive = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    (async () => {
      try {
        setState('loading'); setErr(null);
        const base = leagueId && rosterId != null ? { leagueId, rosterId } : await myRoster(userId);
        if (!base) { setState('none'); return; }
        const r = viewRid != null ? { leagueId: base.leagueId, rosterId: viewRid } : base;
        const peeking = r.rosterId !== base.rosterId;
        setMySeat(base.rosterId);
        setRos(r);
        // OPEN ON THE WEEK BEING PLAYED (v0.407.0). Founder, on a classic
        // league board: "still opens to week 1."
        //
        // weekWanted starts null, and its comment has always said null means
        // "whatever week the league is on" — but the call below passed
        // undefined straight through to myMatchup, which is
        // `.order('week').limit(1)`: the league's FIRST week, for ever. The
        // comment described the intent and the code did the other thing.
        // v0.401.0 fixed this for the app's matchup screen, the leagues list
        // and the hub, and missed the board itself, which is the screen a
        // classic league actually opens.
        const wk = weekWanted ?? await defaultOpenWeek(r.leagueId).catch(() => null);
        const m = await myMatchup(r.leagueId, r.rosterId, wk ?? undefined);
        if (!m) {
          // No row for this seat is either a BYE or a schedule nobody has
          // built, and only the league-wide view knows which (0247).
          const role = wk == null ? 'unbuilt'
            : await leagueWeekRole(r.leagueId, r.rosterId, wk).catch(() => 'unbuilt');
          // The ring is still there from a bye — the ▸ chip is the way in.
          if (wk != null) weekMatchups(r.leagueId, wk).then(setWeekList).catch(() => {});
          if (role === 'bye') { setByeWeek(wk); setState('ready'); return; }
          setState('none'); return;
        }
        setByeWeek(null);
        setMatchup(m);
        weekMatchups(r.leagueId, m.week).then(setWeekList).catch(() => {});
        nativeRosters(r.leagueId).then((rows) => {
          // COPIES (0500): only this matchup's two teams, my copy first.
          const sets = boardStashSets(rows, [m.home_roster_id, m.away_roster_id], r.rosterId);
          setStashed(sets.stashed);
          setOnIr(sets.onIr);
          setHeldBy(boardHeldBy(rows, [m.home_roster_id, m.away_roster_id]));
          setStashReady(true);
        }).catch(() => {});
        leagueGameMode(r.leagueId).then(async (gm) => {
          if (gm.ok && gm.ppr != null) setPpr(Number(gm.ppr));
          // GOLF (v0.303.0) rides the same load: it is a league setting the
          // engine reads at scoring time, installed exactly like the scoring
          // adjustments below and cleared on exit with them.
          if (gm.ok) { setBestball(leagueBestball(gm)); setScoring(gm.scoring ?? {}); setRoster(gm.roster ?? {}); setSlotsSpec(gm.slots ?? null); setLeagueGolf(gm.golf === true, leagueGolfZeroPtsOf(gm)); setGolf(gm.golf === true); }
          // BULLSEYE (v0.643.0) rides the same load: the setting from the
          // mode, the week's card from the table — or, before the worker has
          // published it, dealt here from the same seed (identical numbers).
          if (gm.ok) {
            const cfg = gm.mode === 'classic' ? bullseyeConfigOf(gm) : null;
            if (!cfg) { setLeagueBullseye(null, null); setBullseye(null); }
            else {
              const slots = leagueSlotDefs(gm), catalog = leagueCatalogOf(gm);
              const dealt = dealBullseyeCard(r.leagueId, m.week, slots, catalog);
              // PER-TEAM deal (v0.645.0): a card for each side of this matchup.
              const rids = cfg.deal === 'team' ? [m.home_roster_id, m.away_roster_id] : [];
              const dealtFor = (rid: number): BullseyeCard => dealBullseyeCard(r.leagueId, m.week, slots, catalog, rid);
              const install = (pub: ReturnType<typeof cardsFromRows> | null) => {
                const cards: Record<number, BullseyeCard> = {};
                for (const rid of rids) cards[rid] = pub?.cards[rid] ?? dealtFor(rid);
                setLeagueBullseye(cfg, pub?.card ?? dealt, cards); setBullseye(cfg);
              };
              bullseyeCard(r.leagueId, m.week)
                .then((c) => install(c.ok ? cardsFromRows(c.card) : null))
                .catch(() => install(null));
            }
          }
          // A SPORT LEAGUE (0426) draws its week from locked slot-days, not
          // plays: the panel above the lineup is where its score lives.
          if (gm.ok) { setSport(gm.sport ?? 'nfl'); setSportSettings(gm.sport && gm.sport !== 'nfl' ? sportSettingsOf({ sport: gm.sport_settings }) : null);
            const ss = gm.sport && gm.sport !== 'nfl' ? sportSettingsOf({ sport: gm.sport_settings }) : null;
            const per = ss ? sportPeriod(m.week, ss.period_start) : null;
            if (per) sportLeagueGames(r.leagueId, per.from, per.to).then((g) => setSportGames(g ?? [])).catch(() => {});
            if (ss) setLastRegWeek(300 + ss.weeks); }
          // A spot with a tenure window (0172) needs years_exp from league_pool.
          // Awaited rather than fired-and-forgotten so the auto-slot below can't
          // run against an empty tenure map and leave every filtered spot blank.
          if (gm.ok && (gm.slots ?? []).some((s) => s.min_exp != null || s.max_exp != null)) {
            try { setExpMap(await leaguePoolExp(r.leagueId)); } catch { return; }
          }
          if (gm.ok) setSetupReady(true);
        }).catch(() => {});
        // Flag rules (0144) bite classic scoring (bonus_mult / bonus_pts) and
        // the best-ball fill (no_start) — same cache the drip screens keep.
        playerFlags(r.leagueId).then((f) => {
          if (Array.isArray(f)) { setLeagueFlags(r.leagueId, f); setFlagsVer((v) => v + 1); }
        }).catch(() => {});
        // SCOPED rules (0145) reach classic as of v0.277.0 — classicPoints
        // reads them, so the board has to install the league's before it
        // scores anything, or it would draw numbers the worker doesn't.
        // flagsVer is the same recompute signal; scoring and flags are both
        // module caches React cannot see.
        leagueScoringGet(r.leagueId).then((sc) => {
          if (sc?.ok) { setLeagueScoring(parseScoring(sc), r.leagueId); setFlagsVer((v) => v + 1); }
        }).catch(() => {});
        const oppRoster = m.home_roster_id === r.rosterId ? m.away_roster_id : m.home_roster_id;
        const teamsP = matchupTeams(r.leagueId, [r.rosterId, oppRoster]);
        teamsP.then((t: Record<number, TeamInfo>) => {
          setNames({ me: t[r.rosterId]?.team_name || (peeking ? 'HOME' : 'YOU'), opp: t[oppRoster]?.team_name || (peeking ? 'AWAY' : 'OPPONENT') });
          setAvatars({ me: t[r.rosterId]?.avatar ?? null, opp: t[oppRoster]?.avatar ?? null });
        }).catch(() => {});
        // THE LIVE INJURY REPORT (v0.299.1, founder: "we also need any injury
        // designations on players in the matchup view"). Nothing on this screen
        // had ever loaded it: `injuryFor` was answering out of the BAKED 2025
        // report, so one player wore last year's Q and everybody else wore
        // nothing. It is a module cache, so the version bump is what redraws.
        loadLiveInjuries(m.week).then((n) => { if (n) setInjuryVer((v) => v + 1); }).catch(() => {});
        // v0.712.4: the season's bye weeks, for the "(8)" beside each team.
        ensureTeamByes().then((ok) => { if (ok) setInjuryVer((v) => v + 1); }).catch(() => {});
        // The last regular-season week — the playoff start minus one — so the
        // week stepper knows where the season ends.
        // v0.744.0: …or later, to this seat's last bracket / consolation game.
        playoffState(r.leagueId).then((ps) => {
          setPlayoffs(ps ?? null);
          const last = lastWeekFor(ps, r.rosterId);
          if (last != null) setLastRegWeek(last);
        }).catch(() => {});
        // 🧪 LIVE TEST → the REHEARSAL strip may offer the worker-driven sim here.
        leagueTestLiveAt(r.leagueId).then(setTestLive).catch(() => setTestLive(null));
        // The week's NFL slate drives every player's kickoff, opponent and —
        // by absence — their bye. Scoped to the matchup's own season/week.
        liveSlate(m.week, '2026').then((sl) => {
          setSlate(sl);
          // INSTALL IT GLOBALLY TOO (v0.413.0). nflSlate derives a week's
          // windows and fixtures from whatever runtime slate it has been
          // handed, and this screen had never handed it one — so the box
          // score's game strip fell back to the BAKED 2025 schedule for the
          // week number, which is the wrong fixtures for a 2026 league. Every
          // other screen that shows a slate does this; the classic board
          // simply never did.
          if (sl.length) setRuntimeSlate(m.week, sl.map((g) => ({
            away: g.away, home: g.home, aScore: 0, hScore: 0,
            win: g.win as WindowId, kickoff: g.kickoff ? Date.parse(g.kickoff) : undefined,
          })));
        }).catch(() => {});
        // Records for the header. Rank is the standings order the RPC already
        // returns (wins desc, PF desc), so it matches the playoff seeding
        // rather than inventing a second ordering.
        leagueStandings(r.leagueId).then((rows) => {
          const map: Record<number, { wins: number; losses: number; ties: number; rank: number }> = {};
          (Array.isArray(rows) ? rows : []).forEach((row, i) => {
            map[row.roster_id] = { wins: row.wins, losses: row.losses, ties: row.ties, rank: i + 1 };
          });
          setRecords(map);
          // 🪓 THE BLADE (0272) — see the app twin: standings were already
          // loaded for the records and now carry the week each seat fell, so a
          // chopped manager is told instead of finding an empty lineup.
          const me = (Array.isArray(rows) ? rows : []).find((row) => row.roster_id === r.rosterId);
          setChopped(me?.eliminated ?? null);
        }).catch(() => {});
        // A browsed seat's lineup comes off the league-readable classic picks
        // (0178), keyed by the account in that seat; mine still comes from
        // myPicks, which also carries the per-spot seal.
        // A CPU seat has no member account; its rows are its agent's (0522).
        const vu = peeking ? ((await teamsP.catch(() => ({} as Record<number, TeamInfo>)))[r.rosterId]?.user_id
          ?? seatUserIn(await matchupSeatUsers(m.id), r.rosterId)) : userId;
        setSeatUser(vu);
        const [pl, pk] = await Promise.all([myPool(r.leagueId, m.week, r.rosterId),
          peeking ? revealedPicksOf(m.id).then((rows) => rows.filter((p) => vu != null && p.app_user_id === vu)) : myPicks(m.id, userId)]);
        setPool(pl);
        // The league's OWN roster meta beats the bake (0200.1): a 2026 rookie
        // the baked slug map has never heard of otherwise resolves to WR with
        // an EMPTY team — which reads as a bye on the board and scores as a WR
        // in classicPoints. The pool row knows his real position and team.
        setSlugMetaOverrides(pl.map((x) => ({ slug: x.slug, pos: x.pos, team: x.team })));
        setSportNames(pl.map((x) => ({ slug: x.slug, full: x.full, team: x.team })));
        // …but a roster blob carries no IDENTITY, and the IDP bake is keyed by
        // one: three of its 963 slugs name two different men. `league_pool_ids`
        // (0205) is the map that tells them apart, and it exists for this.
        // Best-effort — a Sleeper-mirror league has no native pool and answers
        // with an empty map, which costs nothing and resolves the other 960.
        leaguePoolIds(r.leagueId).then((r2) => setSlugSleeperIds(r2?.ids ?? {})).catch(() => {});
        // College players are ESPN ids until the league's names are in (v0.556.4).
        ensureCollegeNames(r.leagueId, pl.map((x) => x.slug)).then((got) => { if (got) setFlagsVer((v) => v + 1); }).catch(() => {});
        const map: Record<string, string | null> = {};
        const seal: Record<string, boolean> = {};
        for (const p of pk) {
          if (p.game_window !== CLASSIC_WIN) continue;
          map[p.roster_slot] = p.player_slug;
          seal[p.roster_slot] = !!p.locked;
        }
        setMine(map);
        setSealedSlots(seal);
        setState('ready');
      } catch (e) {
        setErr(e instanceof Error ? e.message : 'Failed to load.'); setState('error');
      }
    })();
    // simVer: the strip's ▶/⏹ re-runs the WHOLE load — reset flips
    // matchup.status back to scheduled and unlocks picks, which only this
    // loader reads, so a poll-only refresh would leave the header in live
    // dress over a reverted week.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, leagueId, rosterId, viewRid, weekWanted, simVer]);

  // THE WEEK IS UNDERWAY — the only thing this flag still decides is
  // PRESENTATION (live scores rather than projections, the win bar, the
  // best-ball fill). It is no longer permission to edit: since 0178 a classic
  // lineup locks one player at a time, at his own kickoff, so editability is a
  // per-row question answered by `canEdit` below.
  //
  // Read off the SLATE's first kickoff rather than matchup.lock_at, because
  // lock_at is deliberately an hour early (the drip lead) and "nothing locks
  // before kick off" now includes not calling the week live before it is.
  const firstKick = useMemo(() => {
    const ks = slate.map((g) => (g.kickoff ? Date.parse(g.kickoff) : NaN)).filter(Number.isFinite);
    return ks.length ? Math.min(...ks) : null;
  }, [slate]);
  const locked = Object.values(sealedSlots).some(Boolean)
    || (matchup?.status != null && matchup.status !== 'scheduled')
    || (firstKick != null && firstKick <= nowTs);
  useEffect(() => {
    const t = window.setInterval(() => setNowTs(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  // Escape closes the picker and the game-field card — a dialog you can only
  // dismiss with a mouse is a dialog a keyboard user is stuck in.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPickerSlot(null); setFieldGame(null); setSlateOpen(false); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The opponent's lineup + roster (best ball fills from it) + the week's live
  // plays, on a minute cadence. Since 0178 a classic league's lineups are OPEN
  // — sealed_pick's policy hands them over whether or not they're locked — so
  // this runs from the moment the screen opens rather than waiting for lock.
  useEffect(() => {
    if (!matchup || !ros) return;
    let stop = false;
    const oppRoster = matchup.home_roster_id === ros.rosterId ? matchup.away_roster_id : matchup.home_roster_id;
    // The opponent's ROSTER, always — not just in best-ball leagues. Since
    // v0.248.0 an unmanaged seat (no app_user_id, so sealed_pick has nowhere to
    // store a lineup) fields its best projected lineup from its roster, and
    // without this the board would show that seat empty while the resolver
    // scored it. In the founder's own leagues that is seven seats in eight.
    myPool(ros.leagueId, matchup.week, oppRoster).then((p) => { if (!stop) { setOppPool(p); ensureCollegeNames(ros.leagueId, p.map((x) => x.slug)).then((got) => { if (got && !stop) setFlagsVer((v) => v + 1); }).catch(() => {}); setSlugMetaOverrides(p.map((x) => ({ slug: x.slug, pos: x.pos, team: x.team }))); setSportNames(p.map((x) => ({ slug: x.slug, full: x.full, team: x.team }))); } }).catch(() => {});
    const load = async () => {
      try {
        const [rev, rows, gf] = await Promise.all([
          getRevealedPicks(matchup.id), weekLivePlays(matchup.week),
          weekGameFeeds(matchup.week).catch(() => [] as GameFeedRow[]),
        ]);
        if (stop) return;
        const opp: Record<string, string> = {};
        for (const p of rev) {
          if (p.app_user_id === seatUser || p.game_window !== CLASSIC_WIN || !p.player_slug) continue;
          opp[p.roster_slot] = p.player_slug;
        }
        setTheirs(opp);
        setLivePlays(matchup.week, liveRowsToPbp(rows));
        // Install the week's per-game feeds so gameFeedFor() resolves — same
        // exclusivity rule as the drip board: a live week never falls through
        // to baked 2025 drives (a plausible, wrong field). Empty rows install
        // an empty overlay, deliberately.
        setLiveGameFeed(matchup.week, feedRowsToWeek(gf));
        setGameFeeds(gf);
        setPlaysAt(Date.now());
      } catch { /* transient — next tick retries */ }
    };
    void load();
    reloadLive.current = load;
    // A rehearsal moves at 10-40× real time — the production minute cadence
    // reads as a dead board there. 10s under LIVE TEST, the usual 60s outside.
    const t = window.setInterval(() => { void load(); }, testLive != null ? 10_000 : 60_000);
    return () => { stop = true; reloadLive.current = null; window.clearInterval(t); };
  }, [matchup, userId, ros, seatUser, testLive]);

  // The bell's poll — 20s, the app vampire card's cadence, so a SIM'd win
  // rings while the founder watches. Vampire leagues only: the first probe
  // decides whether the interval exists at all.
  useEffect(() => {
    if (!ros) return;
    let stop = false; let id: number | null = null;
    const probe = async () => {
      const r = await vampireState(ros.leagueId).catch(() => null);
      if (!stop) setVamp(r?.vampire ? r : null);
      return r?.vampire === true;
    };
    void probe().then((isVamp) => {
      if (!stop && isVamp) id = window.setInterval(() => void probe(), 20_000);
    });
    return () => { stop = true; if (id != null) window.clearInterval(id); };
    // vampVer: bumped when the feed sheet closes, so a done bite clears the
    // bell NOW instead of on the next 20s tick.
  }, [ros, vampVer]);
  const bell = useMemo(() => feedingBell(vamp, ros?.rosterId), [vamp, ros]);
  // 🩸 The other side of the bite (v0.386.0): this seat was fed on.
  const bitten = useMemo(() => bittenNotice(vamp, ros?.rosterId), [vamp, ros]);

  // Through leagueCatalogOf (0209) so the ORDER lives in one place: `ppr`
  // has a settings_json home and a catalog home, and a bare `{...scoring,
  // ppr}` puts the settings_json one last — which would overwrite a
  // per-reception value a commissioner had just typed into the field.
  const sc = useMemo<Partial<ClassicScoring>>(() => leagueCatalogOf({ scoring, ppr }), [scoring, ppr]);
  // THE LEAGUE'S CATALOG, ON THE PROJECTION SIDE (v0.310.0). Keyed on `sc`,
  // not on the load callback, because `sc` IS the catalog this board scores
  // live points with — installing anything else is how the two sides drift.
  // v0.308.0 installed `gm.scoring` alone and dropped `ppr` with it, so a
  // half-PPR league showed live points at ½ per catch and projections at 1.
  // Cleared on the way out: this is a module global, and a screen that shows
  // projections outside a league must not inherit this one's rules.
  useEffect(() => { setLeagueProjScoring(sc); return () => clearLeagueProjScoring(); }, [sc]);
  // THE LIVE SEASON RATE, INSTALLED BY THIS BOARD (v0.517.0). projectedPoints
  // prices a player off the daily-refreshed rate when one is installed and
  // off the baked 2026 table when not — and only MY TEAM / the draft room
  // installed it, so this board's projections depended on which screen you
  // had visited first, and the widget (which never did) disagreed with both
  // (founder: Tate 10.1 on the widget, 15.2 here). The board asks for its
  // own now; projVer re-prices the rows when it lands.
  const [projVer, setProjVer] = useState(0);
  const rateLeague = ros?.leagueId ?? leagueId;
  useEffect(() => {
    if (!rateLeague) return;
    let alive = true;
    leagueMarket(rateLeague).then((m) => {
      if (alive && m?.proj && Object.keys(m.proj).length) { setLiveProjRate(m.proj); setProjVer((v) => v + 1); }
    }).catch(() => {});
    return () => { alive = false; };
  }, [rateLeague]);
  // THE SPORT MARKET (v0.627.0): a daily-sport league's rows project this
  // week's remaining games at last season's rate under the league's table.
  useEffect(() => {
    if (!rateLeague || sport === 'nfl' || !sportSettings) return;
    let alive = true;
    sportLeagueMarket(rateLeague).then((m) => {
      if (!alive || !m?.ok) return;
      installSportMarket(SPORTS[sport], normalizeScoring(SPORTS[sport], sportSettings.scoring), m);
      setProjVer((v) => v + 1);
    }).catch(() => {});
    return () => { alive = false; };
  }, [rateLeague, sport, sportSettings]);

  // College players' projections (0373) for this matchup's week — their
  // per-game lines and who has a game — so the board prices them like anyone.
  const projWeek = matchup?.week ?? null;
  useEffect(() => {
    if (projWeek == null) return;
    let alive = true;
    installCollegeProjections(projWeek).then((n) => { if (alive && n) setProjVer((v) => v + 1); }).catch(() => {});
    return () => { alive = false; };
  }, [projWeek]);
  // THE WEEK'S MATCHUP ROWS (v0.639.0) and the defense-vs-position table
  // (v0.639.1, 0443), for the picker's grade — see the app's board. One read
  // per week; a miss leaves both empty and no grade shows.
  const [wk, setWk] = useState<{ rows: Record<string, WeekProjRow>; dvp: Record<string, Record<string, number>> }>({ rows: {}, dvp: {} });
  const wkLeague = ros?.leagueId ?? null;
  useEffect(() => {
    if (projWeek == null || !wkLeague) { setWk({ rows: {}, dvp: {} }); return; }
    let alive = true;
    leagueWeekProjections(wkLeague, projWeek)
      .then((r) => { if (alive) setWk({ rows: r?.rows ?? {}, dvp: r?.def_vs_pos ?? {} }); })
      .catch(() => { if (alive) setWk({ rows: {}, dvp: {} }); });
    return () => { alive = false; };
  }, [wkLeague, projWeek]);

  // The league's configured lineup (0161) — slot names, types, eligibility.
  const slotDefs = useMemo(() => leagueSlotDefs({ roster, slots: slotsSpec }), [roster, slotsSpec]);
  // What each spot is CALLED on screen. The stored name (S1, RB2) is a storage
  // key, not something to set a lineup against — this is the commissioner's own
  // label (0174) or the derived one, with repeats numbered so two identical
  // rows can be told apart. One map, so the setter, the picker and the locked
  // board can never disagree about what a spot is called.
  const slotName = useMemo(() => {
    const names = slotDisplayNames(slotDefs);
    return new Map(slotDefs.map((d, i) => [d.slot, names[i]]));
  }, [slotDefs]);
  const nameOf = (d: { slot: string; label?: string; pos: string[] }) => slotName.get(d.slot) ?? d.slot;
  // THE RULES BEFORE THE NUMBERS (v0.473.0) — the app twin's comment applies
  // verbatim. Both module caches now name the league they hold, so the board
  // asks instead of assuming: until they speak for THIS league it is scoring
  // under whatever the last league left behind.
  const rulesReady = useMemo(() => {
    void flagsVer;
    const lid = ros?.leagueId;
    return !!lid && scoringLeague() === lid && flagsLeague() === lid && (matchup == null || adjustmentsLeague() === lid);
  }, [flagsVer, ros?.leagueId, matchup]);
  // THE COMMISSIONER'S ADJUSTMENTS (0355) — a third module cache classicPoints
  // reads, week-scoped, so it reloads with the week and clears on exit. A
  // failed load installs none rather than holding the board on Loading…: the
  // worst it can do is show a total without a correction the final carries.
  const [adjusts, setAdjusts] = useState<PlayerAdjustment[]>([]);
  const adjWeek = matchup?.week;
  useEffect(() => {
    const lid = ros?.leagueId;
    if (!lid || adjWeek == null) return;
    let alive = true;
    const install = (rows: PlayerAdjustment[]) => {
      if (!alive) return;
      setLeagueAdjustments(lid, rows); setAdjusts(rows); setFlagsVer((v) => v + 1);
    };
    leaguePlayerAdjustments(lid, adjWeek).then((r) => install(r?.ok ? r.adjustments ?? [] : [])).catch(() => install([]));
    return () => { alive = false; };
  }, [ros?.leagueId, adjWeek]);
  // THE ROSTER HAS TO BE LEGAL (0360): which teams are illegal right now. Their
  // lineups can't change and their best-ball spots stay empty, on this board as
  // in the worker, so the board says so rather than drawing a fill that won't
  // score. Refreshed every minute: a drop fixes it mid-week.
  const [issues, setIssues] = useState<Record<string, string>>({});
  // BEST BALL GOES OFF ONLY FOR A REAL OVERFLOW (0523, v0.733.1): a stash
  // problem (a healed IR player) still freezes the lineup, but best ball keeps
  // filling from the active roster. Falls back to `issues` before 0523.
  const [bbOff, setBbOff] = useState<Record<string, unknown>>({});
  // RE-ASKED ON DEMAND (v0.563.1, founder: "have that fix on a legal roster
  // when you pull to refresh or revisit the matchup view"). The board is its
  // own route, so a revisit remounts and asks on mount; a pull-to-refresh
  // bumps simVer, and coming back to the browser tab re-asks too — a manager
  // who just fixed the roster on MY TEAM should not wait out the minute.
  useEffect(() => {
    const lid = ros?.leagueId;
    if (!lid) return;
    let alive = true;
    const get = () => leagueRosterIssues(lid).then((r) => { if (alive && r?.ok) setIssues(r.issues ?? {}); setBbOff(r.bestball_off ?? r.issues ?? {}); }).catch(() => {});
    void get();
    const id = window.setInterval(get, 60_000);
    const onVis = () => { if (document.visibilityState === 'visible') void get(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; window.clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [ros?.leagueId, simVer]);
  // Cleared on leaving the league, not on changing week: the cache is keyed by
  // week, so the week before's rows can't score this one, and clearing between
  // weeks would drop the board to Loading… on every ‹ WK ›.
  useEffect(() => () => { clearLeagueAdjustments(); clearLeagueBullseye(); }, [ros?.leagueId]);
  const pts = useMemo(() => {
    void playsAt; void flagsVer;
    if (!matchup) return () => 0;
    // RET spots (0171) score their occupant return-only — mirror the resolver.
    // The SPOT rides along (v0.300.0): a scoped bonus can name one, so the
    // same player is worth different numbers in different spots and the board
    // has to score him where he is standing.
    return (slug: string | null | undefined, slotPos?: string[], slot?: string) =>
      (slug ? classicPoints(mkPlayer(slug), matchup.week, sc, slotPos && isRetSlot(slotPos) ? 'RET' : undefined, slot) : 0);
  }, [matchup, sc, playsAt, flagsVer]);

  const bb = useMemo(() => new Set(bestball), [bestball]);
  // What a player is WORTH to the auto-fills (v0.252.0): the projection,
  // zeroed for a proven bye (this board's own slate) or a player ruled OUT
  // (the live injury feed; O/IR only — Q and D still play too often to
  // auto-bench). No slate or no feed means no claim, which is exactly the old
  // behavior — this can only ever bench someone on EVIDENCE.
  const fillValue = useMemo(
    () => slateAwareProj(matchup?.week ?? 1, slate, (slug) => {
      const st = injuryFor(matchup?.week ?? 1, slug);
      // O/IR → out. A Q or D is a PLAY RISK (v0.429.0): priced in golf only.
      return st === 'O' || st === 'IR' ? true : playRisk(st);
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- projVer: the live rate landed
    [matchup, slate, projVer],
  );
  // The row prints the projection itself, never golf's expected score.
  const showValue = useMemo(
    () => slateAwareProj(matchup?.week ?? 1, slate, (slug) => {
      const st = injuryFor(matchup?.week ?? 1, slug);
      return st === 'O' || st === 'IR';
    }, { expected: false }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- projVer: the live rate landed
    [matchup, slate, projVer],
  );


  // Only MANUAL starters reserve players; best-ball slots never block the picker.
  const used = useMemo(() => new Set(
    slotDefs.filter((d) => !bb.has(d.slot)).map((d) => mine[d.slot]).filter(Boolean) as string[],
  ), [mine, bb, slotDefs]);
  const bench = useMemo(() => pool.filter((p) => !used.has(p.slug) && heldNow(heldBy, ros?.rosterId, p.slug)), [pool, used, heldBy, ros?.rosterId]);

  // ── The head-to-head board (v0.228.0) ────────────────────────────────────
  // A game is treated as FINAL 3h20m after kickoff. The slate carries no
  // status column, and without SOME end signal `entryState` would call every
  // started game 'live' forever — which keeps the projection floating instead
  // of settling on the real score, the one thing a finished matchup must not
  // do. 3h20m is the long side of an NFL game including stoppages; erring
  // long means a game in overtime stays 'live' rather than being called early.
  const finalTeams = useMemo(() => {
    const out = new Set<string>();
    for (const g of slate) {
      const t = g.kickoff ? Date.parse(g.kickoff) : NaN;
      if (Number.isFinite(t) && nowTs - t > 3.34 * 3600_000) { out.add(g.home?.toUpperCase()); out.add(g.away?.toUpperCase()); }
    }
    return out;
  }, [slate, nowTs]);

  // 🧪 REHEARSAL (v0.367.2): under LIVE TEST the worker's sim streams a baked
  // week into the feed while the REAL slate's kickoffs sit in the future — so
  // the slate clock kept every player 'pre' ("Yet to play") and hid points
  // that were already accruing (the founder's "Should the scores be at 0?"
  // screenshot). In a sandbox the FEED is the truth: a team whose game has
  // plays flowing is LIVE, done once the matchup is final. A real Sunday never
  // enters this branch — testLive is the super-admin sandbox flag. normTeam on
  // both sides: the feed speaks nflverse (LA/WAS/JAX) and the pool may not.
  const simTeams = useMemo(() => {
    const s = new Set<string>();
    if (testLive == null) return s;
    for (const f of gameFeeds) {
      if (!f.plays?.length) continue;
      if (f.home) s.add(normTeam(f.home));
      if (f.away) s.add(normTeam(f.away));
    }
    return s;
  }, [testLive, gameFeeds]);

  const entryFor = useMemo(() => {
    void playsAt; void flagsVer;
    return (slug: string | null | undefined, slotPos?: string[], slot?: string): BoardEntry | null => {
      if (!slug) return null;
      const m = slugMeta(slug);
      // A college player's game is matched by his school on a college week.
      const team = boardTeamFor(slug, m.team, matchup?.week);
      // In an NFL week a college player's game comes off the college games in
      // its window, matched by school; `team` stays blank there, so the NFL
      // chips and feeds never mistake a school code for an NFL one.
      const cg = isCollegeSlug(slug) && (matchup?.week ?? 0) <= 100
        ? gameFor(collegeNameFor(slug)?.school, collegeSlate) : null;
      // A DAILY SPORT (v0.625.0): today's game for the player's team, else
      // the team's next one in the period — from sport_game, never the NFL slate.
      if (sport !== 'nfl') {
        // On the league's clock (v0.626.0): a replay league's today is a past date.
        const vnow = sportNow(sportSettings, new Date(nowTs));
        const sg = sportGameFor(team, sportGames, sportToday(vnow));
        const sst = sportEntryState(sg, vnow.getTime());
        return {
          slug, name: sportNameFor(slug)?.full ?? prettySlug(slug), pos: m.pos ?? '', team: team || null,
          live: pts(slug, slotPos),
          // This week's remaining games × last season's rate (v0.627.0); 0 until the market lands.
          proj: sportWeekProjFor(slug, sportToday(vnow)) ?? 0,
          state: sst,
          kickoff: sportKickLabel(sg),
          clock: sst === 'live' ? (sg?.clock ?? null) : null,
          statline: sst === 'done' && sg ? `Final ${sg.awayScore ?? ''}–${sg.homeScore ?? ''}` : null,
          opponent: sportOpponentLabel(sg) ?? vocab.noGame,
          injury: injuryFor(matchup?.week ?? 1, slug),
          roof: null, primetime: false,
        };
      }
      const g = cg ?? gameFor(team, slate);
      const simLive = simTeams.size > 0 && simTeams.has(normTeam(team));
      const st: BoardEntry['state'] = simLive ? (matchup?.status === 'final' ? 'done' : 'live')
        // A TBD kickoff's time is a placeholder (midnight Eastern of game day),
        // so it says nothing about the game having started — until that day is over.
        : g?.tbd && g.kickoff && nowTs < Date.parse(g.kickoff) + 86_400_000 ? 'pre'
        : cg ? collegeEntryState(cg.kickoff, nowTs)
        : g ? entryState(g.kickoff, team, nowTs, finalTeams) : 'pre';
      return {
        slug,
        name: prettySlug(slug),
        pos: m.pos ?? '',
        team: team || null,
        live: pts(slug, slotPos),
        // Season PPG is the projection. It is honest about what it is — a
        // per-game average, not a matchup-adjusted forecast — and it's the
        // same number the draft board already shows, so a manager never sees
        // two different "projected" figures for one player.
        // LEAGUE- AND SPOT-AWARE (v0.308.0). Was the raw bake, which meant a
        // custom-scoring league projected under rules it does not play by —
        // and a spot-scoped bonus never appeared in the spot it pays. Same
        // three layers the live scorer applies, in the same order.
        // Injury- and bye-aware (v0.426.0): the row prints the value it is
        // filled by — O/IR and a proven bye read 0.0 — not the raw season
        // bake, which had a man on IR at 13.7 and in the projected total.
        proj: showValue({ id: slug, pos: m.pos ?? "", team: m.team },
          slot ? { slot, type: '', pos: (slotPos ?? []) as Pos[] } : undefined),
        state: st,
        kickoff: g?.tbd ? tbdKickLabel(g.kickoff) : g?.kickoff ? fmtKick(g.kickoff) : null,
        // The clock and the statline are FEED facts, not slate facts (v0.368.0,
        // founder: rows sat on the kickoff time and bare points while the sim
        // streamed). Both refresh with playsAt — each poll re-renders them.
        clock: st === 'live' ? feedClockLabel(matchup?.week ?? 1, team) : null,
        // FULL format (v0.368.3): the card gives the statline its whole width
        // and lets it wrap, so nothing needs abbreviating away any more.
        statline: st !== 'pre' && matchup ? boardStatline(mkPlayer(slug), matchup.week, false) : null,
        // 'BYE' is a CLAIM, and it needs proof: a known team and a loaded
        // slate. Without both this says nothing — a player the bake doesn't
        // know used to read "BYE" on the day he played his opener.
        opponent: g ? `${g.home ? 'vs' : '@'} ${g.opponent}` : (isBye(team, slate) ? 'BYE' : null),
        injury: injuryFor(matchup?.week ?? 1, slug),
        // Where the game is played, and whether it's a night game — both facts,
        // both read off the slate the board already has. NOT weather (0237).
        roof: g && team && !isCollegeSlug(slug) ? roofFor(venueTeam(team, g)) : null,
        primetime: !g?.tbd && isPrimetime(g?.kickoff),
      };
    };
    // injuryVer: the live report is a module cache, so its arrival is a version bump.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- projVer: the sport market landed
  }, [slate, collegeSlate, pts, nowTs, finalTeams, matchup, playsAt, flagsVer, injuryVer, simTeams, showValue, sport, sportGames, vocab, sportSettings, projVer]);

  // The EFFECTIVE lineup per side: manual picks in non-best-ball slots, plus
  // the engine's fills — the same bestballFill the worker scores with. Fills
  // only exist once locked (pre-lock there are no scores to chase).
  const effective = useMemo(() => {
    void playsAt;
    // The worker judges legality while the week is being scored (0360); a
    // stamped week keeps the fill it was scored with.
    const off = (rid: number | undefined) => rid != null && matchup?.status !== 'final' && !!bbOff[String(rid)];
    const myRid = ros?.rosterId;
    const oppRid = matchup && myRid != null ? (matchup.home_roster_id === myRid ? matchup.away_roster_id : matchup.home_roster_id) : undefined;
    const build = (manual: Record<string, string | null | undefined>, rosterSlugs: string[], bbOff = false) => {
      const out: Record<string, string | null> = {};
      const manualPicks: ClassicPick[] = [];
      for (const d of slotDefs) {
        if (bb.has(d.slot)) { out[d.slot] = null; continue; }
        out[d.slot] = manual[d.slot] ?? null;
        if (manual[d.slot]) manualPicks.push({ slot: d.slot, player: mkPlayer(manual[d.slot]!) });
      }
      // exp rides along (0172) so tenure-filtered spots fill honestly.
      const ros = rosterSlugs.filter((x) => !stashed.has(x)).map((x) => ({ ...mkPlayer(x), exp: expMap[x] ?? null }));
      // THE SEAT NOBODY MANAGES (v0.248.0). sealed_pick hangs off a user, so a
      // seat with no claimed manager cannot store a lineup at all — the worker's
      // auto-slot never reaches it. The engine fields its best projected lineup
      // from the roster instead (classicLineup), and this is the same call, so
      // what this board draws is what the resolver scores. Only when the side
      // stored NOTHING: a seat with rows is managed, and everything it stored
      // stands, empty spots included.
      if (!Object.keys(manual).length && ros.length) {
        for (const r of autoSlotPlan(slotDefs, bestball, {}, ros, fillValue)) {
          out[r.slot] = r.player;
          manualPicks.push({ slot: r.slot, player: mkPlayer(r.player) });
        }
      }
      if (matchup && bb.size && !bbOff) {
        // BEFORE KICKOFF, rank by PROJECTION (founder). A best-ball spot fills
        // itself with whoever scores most, so before anyone has scored it used
        // to render empty and count ZERO toward the projected total —
        // understating a best-ball team by however many spots it auto-fills.
        // Same algorithm either way (bestballFillBy owns eligibility, the
        // manual-start exclusion, one-player-one-spot and the fill order); only
        // the number it sorts on changes, so the preview and the real fill can
        // never disagree about who is ALLOWED, just about who is best.
        // THE PROJECTED FINAL, NOT THE LIVE SCORE (v0.427.1). Founder, on a
        // Saturday: "the game swapped in Washington into the bestball spot
        // despite Sadiq having a higher projection." Once the week's first
        // game had kicked off this ranked by LIVE points (bestballFill) — so
        // every man whose game was still to come was worth exactly 0, the
        // fill tied across the whole bench and fell to roster order. The
        // resolver's live ranking is right at the END, when every game is
        // final; mid-week the honest value of a player is what the board
        // already projects for him — his points if he is done, his
        // projection if he hasn't started, the blend while he plays
        // (projectEntry) — and that is the same number at the end.
        // By the FILL's number, not the row's (v0.430.2): the row prints the
        // bare projection (showValue), while the fill ranks by fillValue —
        // golf's expected score, and a zero worth the spot's fill. A man
        // yet to play is worth that; a finished man his points; a man on the
        // field the same blend projectEntry draws.
        const finalValue = (p: { id: string; pos?: string | null; team?: string | null }, d: ClassicSlotDef) => {
          const e = entryFor(p.id, d.pos, d.slot);
          if (!e || e.state === 'pre') return fillValue(p, d);
          if (e.state === 'done') return e.live;
          return Math.max(e.live, fillValue(p, d));
        };
        // A DAILY SPORT (0436) has no live points on this board — its fill is
        // the worker's, written nightly into the locks the week panel shows —
        // so the spot previews by projection all week.
        const fills = bestballFillBy(manualPicks, bestball, ros, slotDefs, locked && sport === 'nfl' ? finalValue : fillValue);
        for (const f of fills) out[f.slot] = f.player.id;
      }
      return out;
    };
    // BULLSEYE per-team deal (v0.645.0): each side's best-ball fill values ITS card.
    setBullseyeRoster(myRid ?? null);
    const mineFx = build(mine, pool.filter((p) => heldNow(heldBy, myRid, p.slug)).map((p) => p.slug), off(myRid));
    setBullseyeRoster(oppRid ?? null);
    const theirsFx = build(theirs, oppPool.filter((p) => heldNow(heldBy, oppRid, p.slug)).map((p) => p.slug), off(oppRid));
    setBullseyeRoster(null);
    return { mine: mineFx, theirs: theirsFx };
  }, [mine, theirs, pool, oppPool, bb, bestball, locked, matchup, sc, slotDefs, playsAt, flagsVer, stashed, heldBy, expMap, fillValue, entryFor, issues, bbOff, ros?.rosterId, sport, bullseye]);

  const board = useMemo(() => {
    if (!matchup || !ros) return null;
    const oppRoster = matchup.home_roster_id === ros.rosterId ? matchup.away_roster_id : matchup.home_roster_id;
    const mkSide = (rid: number, team: string, avatar: string | null, lineup: Record<string, string | null>, benchList: PoolPlayer[]) => ({
      rosterId: rid, team, avatar,
      record: records[rid] ? { ...records[rid], rank: records[rid].rank } : null,
      // OFF ROSTER, STILL ON THE MATCHUP (v0.730.12): a dropped starter is marked; a dropped bench player stays,
      // marked, only once his game has started — before that he is gone (data/copies boardOffRoster).
      starters: Object.fromEntries(slotDefs.map((d) => { const e = entryFor(lineup[d.slot], d.pos, d.slot); return [d.slot, e ? boardOffRoster(e, heldBy, rid, 'starter') : e]; })),
      bench: benchList.filter((p) => !stashed.has(p.slug)).map((p) => entryFor(p.slug)).filter((e): e is BoardEntry => !!e)
        .map((e) => boardOffRoster(e, heldBy, rid, 'bench')).filter((e): e is BoardEntry => !!e),
      ir: benchList.filter((p) => stashed.has(p.slug)).map((p) => entryFor(p.slug)).filter((e): e is BoardEntry => !!e),
    });
    // Benched = on the roster and NOT in the EFFECTIVE lineup. Deliberately not
    // the stored picks: a best-ball spot's occupant and an unmanaged seat's
    // auto-filled starter have no row of their own, so keying off stored picks
    // listed them under BENCH and in a starting spot at the same time.
    // Who is on the roster NOW is boardOffRoster's call in mkSide (v0.730.12: a dropped man who played stays, marked).
    const benchOf = (roster: PoolPlayer[], lineup: Record<string, string | null>) => {
      const starting = new Set(Object.values(lineup).filter(Boolean) as string[]);
      return roster.filter((p) => !starting.has(p.slug));
    };
    return buildMatchupBoard({
      week: matchup.week, locked, slots: slotDefs, labelFor: nameOf,
      home: mkSide(ros.rosterId, names.me, avatars.me, effective.mine, benchOf(pool, effective.mine)),
      // THEIR BENCH TOO (v0.249.0, founder). Classic lineups are open all week
      // (0178) and the board already fills their spots from that same roster —
      // so there was never anything here to withhold, only a column nobody had
      // wired up.
      away: mkSide(oppRoster, names.opp, avatars.opp, effective.theirs, benchOf(oppPool, effective.theirs)),
    });
  }, [matchup, ros, slotDefs, effective, names, avatars, records, pool, oppPool, stashed, heldBy, entryFor, locked, bullseye]);

  // EVERY GAME'S SCORE (v0.323.0). `gameFeeds` is the whole week's feeds, and
  // the worker polls every live game rather than only rostered ones, so this is
  // the real NFL scoreboard — no extra fetch, it was already in memory.
  const liveScores = useMemo(() => slateScores(gameFeeds), [gameFeeds]);

  // THE WEEK'S SLATE, aggregated against THIS matchup's starters (v0.312.0).
  // Derived from the board rather than from the pool, so a chip's points and
  // the headline totals above it can only ever agree.
  const chips = useMemo(() => {
    // A daily sport's chip counts TODAY's games (v0.625.0); a final is 'done'
    // by the feed's word, which the NFL path reads off finalTeams.
    const vToday = sportToday(sportNow(sportSettings, new Date(nowTs)));
    const chipSlate = sport !== 'nfl'
      ? sportGames.filter((g) => g.game_date === vToday && g.status !== 'postponed' && g.status !== 'cancelled').map((g) => ({ home: g.home, away: g.away, kickoff: g.start_utc }))
      : slate;
    const chipFinal = sport !== 'nfl'
      ? new Set(sportGames.filter((g) => g.game_date === vToday && g.status === 'final').flatMap((g) => [g.home, g.away]))
      : finalTeams;
    const base = board ? slateChips(board.starters, chipSlate, sport !== 'nfl' ? sportNow(sportSettings, new Date(nowTs)).getTime() : nowTs, chipFinal, liveScores) : [];
    // 🧪 REHEARSAL (v0.368.0): the chips' state comes from the slate clock,
    // which under a sim sits in the future — so the NFL SLATE chip kept saying
    // "9 starters to play" over a board of live rows. Same override rule as
    // entryFor's: a game whose feed has plays flowing is LIVE, done once the
    // matchup is final. A game the sim hasn't reached yet stays 'pre'.
    if (!simTeams.size) return base;
    return base.map((c) => (simTeams.has(normTeam(c.home)) || simTeams.has(normTeam(c.away))
      ? { ...c, state: (matchup?.status === 'final' ? 'done' : 'live') as SlateChip['state'] }
      : c));
  }, [board, slate, nowTs, finalTeams, liveScores, simTeams, matchup, sport, sportGames, sportSettings]);
  // THE WEEK'S SCOREBOARD (v0.323.0), out of the feeds the board already has —
  // every game the worker has polled, not only the ones this matchup is in.
  const slateTotals = useMemo(() => slateSummary(chips), [chips]);

  // THE LINEUP CHIP'S CONTENT (v0.321.0). 'home' is always the caller's own
  // side on this board — `TeamHead side={board.home} accent="var(--you)"` — so
  // the chip counts THEIR games, not the league's.
  const lineChip = useMemo(() => lineupChipSummary(chips, 'home', board?.home.filled), [chips, board]);

  // A WHOLE-POOL PRESEASON WEEK, SAID OUT LOUD (v0.322.0). See isRehearsalPool:
  // the seed is deliberate, and the silence about it was not.
  const rehearsal = isRehearsalPool(pool.length);

  // ROOM FOR NAMES ON A PHONE (v0.323.1) — see SPOT_COL_NARROW for the
  // measurements. One flag drives all four dimensions so the board cannot end
  // up half-narrow, and the centre column stays the SAME width in the header,
  // the starters and the bench, which is the whole reason it is fixed at all.
  const narrow = useIsMobile(NARROW_MAX);
  const spotCol = narrow ? SPOT_COL_NARROW : SPOT_COL;
  const faceSize = narrow ? 26 : 32;
  const cellGap = narrow ? 6 : 8;
  const colGap = narrow ? 6 : 10;
  const rowPadX = narrow ? 10 : 14;
  // A selection only means something while that game is still on the slate.
  useEffect(() => {
    if (selGame && !chips.some((c) => c.key === selGame)) setSelGame(null);
  }, [chips, selGame]);

  // ── ▦ FIELDS (v0.270.0) ──────────────────────────────────────────────────
  /** One entry per starter with a published feed, both sides — the all-fields
   *  overlay's input. clock = MAX: a live board always shows the latest play
   *  there is. No pids: classic has no per-play outcome log to tint from, so
   *  the plays render neutral (the fields themselves are the point here). */
  const fieldEntries = useMemo<FieldBoardEntry[]>(() => {
    if (!matchup || !board || !gameFeeds.length) return [];
    const list: FieldBoardEntry[] = [];
    for (const row of board.starters) {
      if (row.home?.team) list.push({ playerId: row.home.slug, team: row.home.team, side: 'you', clock: Number.MAX_SAFE_INTEGER });
      if (row.away?.team) list.push({ playerId: row.away.slug, team: row.away.team, side: 'their', clock: Number.MAX_SAFE_INTEGER });
    }
    return list;
  }, [matchup, board, gameFeeds]);
  /** A game line's opener — that game's live field + play log as a card over
   *  the board (the same dismissal grammar as the picker: backdrop, ✕,
   *  Escape). Offered only when the game has a published feed, so the door
   *  never opens onto nothing. */
  const stepBtn: React.CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 4,
    color: 'var(--dim)', fontSize: 12, lineHeight: 1, padding: '3px 7px', cursor: 'pointer',
  };
  const fieldOpener = (e: BoardEntry | null): (() => void) | undefined => {
    if (!e?.team || !matchup || !gameFeeds.length || !gameFeedFor(matchup.week, e.team)) return undefined;
    const team = e.team;
    return () => setFieldGame(team);
  };

  /** ── THE WEEK STEPPER ─────────────────────────────────────────────────
   *  Weeks 1 … the last regular-season one. The bound comes from the league's
   *  playoff start; until that read lands the forward arrow simply doesn't
   *  offer a week the board can't fill, because `myMatchup` for a week with no
   *  game returns nothing and the screen would empty. */
  const canGo = (d: -1 | 1): boolean => {
    const w = byeWeek ?? matchup?.week;
    if (w == null) return false;
    const next = w + d;
    if (next < (sport !== 'nfl' ? 301 : 1)) return false;
    if (lastRegWeek != null && next > lastRegWeek) return false;
    return true;
  };
  const goWeek = (d: -1 | 1) => {
    const w = byeWeek ?? matchup?.week;
    if (canGo(d) && w != null) { setViewRid(null); setWeekWanted(w + d); }
  };

  /** SWIPE (founder: "a swipe action would be cool"). Left goes forward, the
   *  way pages move under a thumb. Guarded on the vertical component so a
   *  scroll down a long board is never read as a week change, and on a
   *  distance that a tap can't reach by accident. */
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t0 = e.touches[0];
    touch.current = t0 ? { x: t0.clientX, y: t0.clientY } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current; touch.current = null;
    const t0 = e.changedTouches[0];
    if (!start || !t0) return;
    const dx = t0.clientX - start.x, dy = t0.clientY - start.y;
    if (Math.abs(dx) < 70 || Math.abs(dy) > 45) return;
    goWeek(dx < 0 ? 1 : -1);
  };

  /** Has this player's game started? The one question that decides everything
   *  editable on this screen now. A player with no game (bye) never starts. */
  const kickedOff = (slug: string | null | undefined): boolean => {
    if (!slug) return false;
    const e = entryFor(slug);
    return !!e && e.state !== 'pre';
  };
  /** May I still change this spot? Sealed by the server, or holding a player
   *  whose game has begun, means no — everything else is fair game, including
   *  mid-week once other players have played. */
  // An illegal roster (0360) can't change its lineup: the server refuses the
  // write, so the board doesn't offer it. The banner above says why.
  const illegalMine = !!issues[String(ros?.rosterId)];
  const canEdit = (slot: string): boolean =>
    !browsing && !illegalMine && !sealedSlots[slot] && !bb.has(slot) && !kickedOff(effective.mine[slot]);
  /** WHY NOT (v0.666.1, refs #1204 — "Seems like I can't adjust my lineup"):
   *  a spot that can't be changed used to be a dead click. It says why now. */
  const whyNot = (slot: string): string | null => {
    if (browsing || bb.has(slot)) return null;
    if (illegalMine) return `lineup frozen — roster isn’t legal: ${issues[String(ros?.rosterId)]}`;
    if (sealedSlots[slot]) return 'sealed — this spot is locked for the week';
    if (kickedOff(effective.mine[slot])) return 'locked — his game has started; a spot whose game hasn’t started can still change';
    return null;
  };

  /** Write one or more spots in a single save. A MOVE touches two (the target
   *  and the spot the player left), and they have to travel together — writing
   *  only the target would leave the same player standing in two spots until
   *  the next poll. */
  const applyMove = async (writes: { slot: string; player: string | null }[]) => {
    if (!matchup || !writes.length || browsing) return;
    const before = mine;
    const next = { ...mine };
    for (const w of writes) next[w.slot] = w.player;
    setMine(next); setPickerSlot(null); setSaving(true); setSaveNote(null);
    try {
      await savePicks(matchup.id, userId, writes.map((w) => ({
        game_window: CLASSIC_WIN, roster_slot: w.slot, player_slug: w.player, metric_id: null,
      })));
      setSaveNote('saved');
    } catch (e) {
      setMine(before); // revert — the server refused (kicked off, cap, …)
      setSaveNote(friendlyError(e));
    } finally { setSaving(false); }
  };
  const assign = (slot: string, slug: string | null) => applyMove([{ slot, player: slug }]);
  /** Picking someone already starting elsewhere is a MOVE, and core decides
   *  whether the displaced player can swap back into the vacated spot. */
  const pickInto = (slot: string, slug: string) =>
    applyMove(planSpotMove(slotDefs, effective.mine, slot, slug,
      (target, cand) => {
        const d = slotDefs.find((x) => x.slot === target);
        const p = pool.find((x) => x.slug === cand);
        return !!d && !!p && slotAllows(d, { id: cand, pos: p.pos, team: p.team, exp: expMap[cand] ?? null });
      }, bestball));

  /** THE OTHER DIRECTION (v0.640.1, founder: "put switch chips next to
   *  players on the bench too") — the app's board has the note. Every
   *  starting spot he may legally fill that is still open to a change, with
   *  whoever stands in it now. */
  const spotsFor = (slug: string): { d: ClassicSlotDef; occupant: string | null }[] => {
    const p = pool.find((x) => x.slug === slug);
    if (!p) return [];
    return slotDefs
      .filter((d) => !bb.has(d.slot) && canEdit(d.slot) && effective.mine[d.slot] !== slug)
      .filter((d) => slotAllows(d, { id: slug, pos: p.pos, team: p.team, exp: expMap[slug] ?? null }))
      .map((d) => ({ d, occupant: effective.mine[d.slot] ?? null }));
  };
  const canBenchPick = (slug: string): boolean => !browsing && !illegalMine && !kickedOff(slug) && !stashed.has(slug);

  // ── AUTO-SLOT ON OPEN (v0.247.0) ─────────────────────────────────────────
  // The worker sets every classic team's lineup each week (autoSlotClassic-
  // Lineups), which is what makes an OPPONENT's board worth looking at. This
  // does the same thing for the manager who is standing right here, so opening
  // the screen shows a lineup rather than nine dashes and a wait for the next
  // tick. Same function, same projections, same roster — the two can only
  // agree.
  //
  // `mine` is exactly the map autoSlotPlan wants: a key exists iff that spot
  // has a stored row. So a spot the manager EMPTIED holds null, is a key, and
  // is never re-filled — the distinction the whole feature rests on. Runs at
  // most once per mount (a second pass would have nothing to write anyway,
  // which is the real guard; the ref just avoids the round trip).
  const autoSlotted = useRef(false);
  useEffect(() => {
    if (autoSlotted.current || state !== 'ready' || locked || !matchup || browsing) return;
    // The slate gates the WRITE path too (v0.252.0): rows written bye-blind
    // would stand — a spot with a row is never revisited. The worker fills
    // within a tick if the client never gets a slate.
    if (!setupReady || !stashReady || !pool.length || !slotDefs.length || !slate.length) return;
    const roster = pool
      .filter((p) => !stashed.has(p.slug))                       // taxi/IR: the DB would refuse the row
      .filter((p) => heldNow(heldBy, ros?.rosterId, p.slug))     // dropped since kickoff (v0.730.11)
      .map((p) => ({ id: p.slug, pos: p.pos, team: p.team, exp: expMap[p.slug] ?? null }));
    const plan = autoSlotPlan(slotDefs, bestball, mine, roster, fillValue);
    autoSlotted.current = true;
    if (!plan.length) return;
    // Deliberately NOT applyMove: this is not something the manager did, so it
    // gets no "saved" flash, and — unlike a manual pick — the board is updated
    // only AFTER the write lands. An optimistic lineup that failed to save
    // would read as set while the server still had nine empty spots, which is
    // the one thing this screen must never do. A failed write is simply left to
    // the worker, which sets the same lineup on its next tick.
    savePicks(matchup.id, userId, plan.map((r) => ({
      game_window: CLASSIC_WIN, roster_slot: r.slot, player_slug: r.player, metric_id: null,
    }))).then(() => {
      setMine((prev) => {
        const next = { ...prev };
        for (const r of plan) if (next[r.slot] === undefined) next[r.slot] = r.player;
        return next;
      });
    }).catch(() => {});
  }, [state, locked, matchup, userId, browsing, setupReady, stashReady, pool, slotDefs, bestball, mine, stashed, expMap, slate, fillValue]);

  // A wrong score is worse than a late one, and this one was wrong SILENTLY.
  if (state === 'loading' || !rulesReady) return <div className="mono" style={{ padding: 24, fontSize: 11, color: 'var(--faint)' }}>Loading…</div>;
  const weekBtn = (on: boolean): React.CSSProperties => ({
    fontFamily: 'inherit', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em',
    color: on ? 'var(--text)' : 'var(--faint)', background: 'var(--surface)',
    border: '1px solid var(--bd)', borderRadius: 6, padding: '7px 12px',
    cursor: on ? 'pointer' : 'default', opacity: on ? 1 : 0.45,
  });
  if (byeWeek != null && variant !== 'team') return (
    <NoGameScreen week={byeWeek} bye onBack={onBack}>
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={() => goWeek(-1)} disabled={!canGo(-1)} className="mono" style={weekBtn(canGo(-1))}>‹ {weekLabel(byeWeek - 1)}</button>
        <button onClick={() => goWeek(1)} disabled={!canGo(1)} className="mono" style={weekBtn(canGo(1))}>{weekLabel(byeWeek + 1)} ›</button>
        {weekList.length > 0 && (
          <button onClick={() => { const n = nextMatchupSeat(weekList, ros?.rosterId); if (n != null) setViewRid(n === mySeat ? null : n); }}
            className="mono" style={weekBtn(true)} title="The week's matchups">▸ {matchupOrdinal(weekList, ros?.rosterId)}</button>
        )}
      </div>
    </NoGameScreen>
  );
  if (variant === 'team' && (state === 'none' || state === 'error')) return <>{fallback ?? null}</>;
  if (state === 'none') return <div className="mono" style={{ padding: 24, fontSize: 11, color: 'var(--faint)' }}>No matchup this week.</div>;
  if (state === 'error') return (
    <div style={{ padding: 24 }}>
      <div className="mono" style={{ fontSize: 11, color: 'var(--warn, #c66)' }}>{err}</div>
      <button onClick={onBack} style={{ marginTop: 12 }}>← BACK</button>
    </div>
  );

  // The totals now come from the board (which counts them the same way but
  // also knows about projections and empty spots) — the fallback grid below
  // still needs its own, so they're derived from the board when it exists.
  const r1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

  // The two pickers, shared by the matchup board and the Team tab's lineup
  // (v0.657.0): one way to change a spot, wherever the spot is drawn.
  const pickerSheets = (
    <>
      {/* ── THE PICKER, as a card over the board ───────────────────────────
          It used to render inline UNDER the whole board, which meant tapping a
          spot near the top scrolled the answer off screen: you pressed a thing
          and nothing appeared to happen. A spot is a question ("who goes
          here?"), so the answer belongs over the question — dismissed by the
          backdrop, ✕, or Escape, like the draft room's player card.

          It lists ONLY what may legally go in this spot: the spot's own
          position + filter rules (slotAllows), minus anyone already started,
          minus anyone whose game has kicked off — because the database would
          refuse all three and a picker that offers a refusal is a trap. */}
      {pickerSlot && canEdit(pickerSlot) && (() => {
        const d = slotDefs.find((x) => x.slot === pickerSlot);
        const f = slotFilterLabel(d?.flt);
        // EVERY eligible player on the roster, not just the bench (founder):
        // "put my TE in the flex" was a two-step dance — empty the TE spot,
        // then fill the flex — when it is one move. A player already starting
        // shows where he stands, and choosing him moves him.
        const spotOf = new Map<string, string>();
        for (const x of slotDefs) { const sl = effective.mine[x.slot]; if (sl) spotOf.set(sl, x.slot); }
        const eligible = pool
          .filter((p) => !stashed.has(p.slug))                       // taxi/IR can't start
          .filter((p) => d && slotAllows(d, { id: p.slug, pos: p.pos, team: p.team, exp: expMap[p.slug] ?? null }))
          .filter((p) => !kickedOff(p.slug))
          .filter((p) => spotOf.get(p.slug) !== pickerSlot)          // already here
          // If he is starting somewhere his game has locked, he cannot leave —
          // the DB would refuse the vacating write, so don't offer the move.
          // …but a BEST-BALL spot never holds anyone (v0.424.1, founder: "I
          // can't move him into my WR spot"): the fill parked him there and
          // will simply pick someone else once he starts manually.
          .filter((p) => { const from = spotOf.get(p.slug); return !from || bb.has(from) || canEdit(from); })
          // THE ROW CARRIES THE DECISION (v0.639.0) — the app's board has the
          // member's words. Each candidate is the board's own entry for this
          // spot (kickoff, opponent, venue marks, the spot-aware projection)
          // plus the position matchup graded red to green (v0.639.1); best first.
          .map((p) => ({ p, e: d ? entryFor(p.slug, d.pos, pickerSlot) : null, grade: matchupGrade(wk.rows[p.slug], p.pos, wk.dvp) }))
          .sort((a, b) => (b.e?.proj ?? 0) - (a.e?.proj ?? 0) || a.p.full.localeCompare(b.p.full));
        const anyGrade = eligible.some((x) => x.grade && (x.e?.proj ?? 0) > 0);
        return (
          <div onClick={() => setPickerSlot(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 70, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
            <div onClick={(e) => e.stopPropagation()} style={{ ...card, width: '100%', maxWidth: 420, maxHeight: '80vh', overflowY: 'auto', padding: 14, boxShadow: '0 18px 50px rgba(0,0,0,0.55)' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
                <div>
                  <div className="grotesk" style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{d ? nameOf(d) : pickerSlot}</div>
                  <div className="mono" style={{ fontSize: 9.5, color: 'var(--faint)', marginTop: 3 }}>
                    takes {d?.pos.join(' / ')}
                    {f ? <span style={{ color: 'var(--you)' }}> · {f}</span> : null}
                  </div>
                </div>
                <button onClick={() => setPickerSlot(null)} className="mono" aria-label="close"
                  style={{ background: 'none', border: 'none', color: 'var(--dim)', fontSize: 15, cursor: 'pointer', lineHeight: 1, padding: 2 }}>✕</button>
              </div>
              {mine[pickerSlot] && (
                <button onClick={() => { void assign(pickerSlot, null); }} className="mono"
                  style={{ display: 'block', width: '100%', textAlign: 'left', fontSize: 10.5, padding: '8px 9px', marginBottom: 6, background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 6, color: 'var(--dim)', cursor: 'pointer' }}>
                  ✕ LEAVE THIS SPOT EMPTY
                </button>
              )}
              {eligible.length === 0 && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--faint)', lineHeight: 1.6, padding: '6px 2px' }}>
                  Nobody on your roster can fill this spot right now — everyone eligible has already {vocab.started}.
                </div>
              )}
              {eligible.map(({ p, e, grade }) => {
                const bye = e?.opponent === 'BYE';
                const started = !!e && !bye && e.state !== 'pre';
                const game = !e ? 'no game listed'
                  : bye ? 'BYE'
                  : started ? `${e.state === 'done' ? 'Final · ' : ''}${e.statline ?? (e.state === 'done' ? '—' : 'In progress')}`
                  : preGameLine(e);
                const roof = e && !started && e.roof && e.roof !== 'open' ? e.roof : null;
                const team = p.team || collegeNameFor(p.slug)?.school || '';
                const g = grade && (e?.proj ?? 0) > 0 ? grade : null;
                return (
                <button key={p.slug} onClick={() => { void pickInto(pickerSlot, p.slug); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '8px 9px', marginBottom: 2, background: 'none', border: '1px solid transparent', borderRadius: 6, cursor: 'pointer', color: 'inherit' }}>
                  <PlayerImg playerId={p.slug} team={p.team} pos={p.pos as Pos} size={26} />
                  <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {shortName(p.full)}
                      <InjuryNow slug={p.slug} style={{ marginLeft: 5, verticalAlign: 'middle' }} />
                      {spotOf.get(p.slug) && (
                        <span className="mono" style={{ fontSize: 8.5, color: 'var(--you)', marginLeft: 6 }}>
                          in {slotName.get(spotOf.get(p.slug)!) ?? spotOf.get(p.slug)}
                        </span>
                      )}
                    </span>
                    <span className="mono" style={{ fontSize: 9, color: bye ? 'var(--warn, #c66)' : 'var(--faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {team ? `${team} · ` : ''}{game}
                      {roof && <span title={ROOF_LABEL[roof]} style={{ marginLeft: 4 }}>🏟</span>}
                      {e && !started && e.primetime && <span title="Primetime kickoff" style={{ marginLeft: 4 }}>☾</span>}
                    </span>
                  </span>
                  <PosPill pos={p.pos as Pos} />
                  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', width: 64, flex: 'none' }}>
                    <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--dim)' }}>{(e?.proj ?? 0).toFixed(1)}</span>
                    {/* The grade as a pill (v0.639.1): the percent is the
                        opponent's factor against his position, the colour
                        its band — red / orange / yellow / yellow-green / green. */}
                    {g && (
                      <span className="mono" title={`${MATCHUP_BAND_WORD[g.band]} matchup — what ${e?.opponent ?? 'his opponent'} gives up to ${p.pos === 'DEF' ? 'DST' : p.pos}s vs the league average`}
                        style={{ marginTop: 2, fontSize: 8, fontWeight: 700, color: MATCHUP_BAND_COLOR[g.band], border: `1px solid ${MATCHUP_BAND_COLOR[g.band]}`, borderRadius: 4, padding: '1px 4px', whiteSpace: 'nowrap' }}>
                        {`${g.basis === 'def' ? (p.pos === 'DEF' ? 'DST' : p.pos) : 'wk'} ${matchupGradeLabel(g)}`}
                      </span>
                    )}
                  </span>
                </button>
                );
              })}
              {anyGrade && (
                <div className="mono" style={{ fontSize: 8.5, color: 'var(--faint)', lineHeight: 1.5, padding: '8px 2px 0' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 3 }}>
                    {([1, 2, 3, 4, 5] as const).map((b) => (
                      <span key={b} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <span style={{ width: 8, height: 8, borderRadius: 2, background: MATCHUP_BAND_COLOR[b], display: 'inline-block' }} />{MATCHUP_BAND_WORD[b]}
                      </span>
                    ))}
                  </div>
                  Matchup: what the defense he faces gives up to his position, against the league average. “wk” is his whole week’s line against his usual, where the defense table has no entry.
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ── THE SPOT PICKER, for a bench player (v0.640.1) ─────────────────
          The mirror of the picker above: he is fixed, the spot is the
          question. One row per spot he may take, with who stands in it now
          (he goes to the bench) or EMPTY, and his own projection IN that spot
          on the right. */}
      {benchPick && (() => {
        const me = entryFor(benchPick);
        const spots = spotsFor(benchPick);
        return (
          <div onClick={() => setBenchPick(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 70, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
            <div onClick={(e) => e.stopPropagation()} style={{ ...card, width: '100%', maxWidth: 420, maxHeight: '80vh', overflowY: 'auto', padding: 14, boxShadow: '0 18px 50px rgba(0,0,0,0.55)' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div className="grotesk" style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Start {me?.name ?? prettySlug(benchPick)}</div>
                  <div className="mono" style={{ fontSize: 9.5, color: 'var(--faint)', marginTop: 3 }}>
                    {me ? `${me.pos}${me.team ? ` · ${me.team}${byeTag(me.team)}` : ''} · ${me.opponent === 'BYE' ? 'BYE' : preGameLine(me)} · ${me.proj.toFixed(1)}` : ''}
                    <span style={{ color: 'var(--you)' }}> · pick a spot</span>
                  </div>
                </div>
                <button onClick={() => setBenchPick(null)} className="mono" aria-label="close"
                  style={{ background: 'none', border: 'none', color: 'var(--dim)', fontSize: 15, cursor: 'pointer', lineHeight: 1, padding: 2 }}>✕</button>
              </div>
              {spots.length === 0 && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--faint)', lineHeight: 1.6, padding: '6px 2px' }}>
                  No spot he can take is open right now — every one that fits him has {vocab.started}, is best ball, or already holds him.
                </div>
              )}
              {spots.map(({ d, occupant }) => {
                const oe = occupant ? entryFor(occupant, d.pos, d.slot) : null;
                const here = entryFor(benchPick, d.pos, d.slot);
                return (
                  <button key={d.slot} onClick={() => { void pickInto(d.slot, benchPick); setBenchPick(null); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '8px 9px', marginBottom: 2, background: 'none', border: '1px solid transparent', borderRadius: 6, cursor: 'pointer', color: 'inherit' }}>
                    <SlotPill pos={d.pos} label={nameOf(d)} width={spotCol} />
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {oe ? (
                        <>
                          <span style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {oe.name}<InjuryNow slug={occupant!} style={{ marginLeft: 5, verticalAlign: 'middle' }} />
                          </span>
                          <span className="mono" style={{ fontSize: 9, color: 'var(--faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {`${oe.proj.toFixed(1)} · ${oe.opponent === 'BYE' ? 'BYE' : preGameLine(oe)} → bench`}
                          </span>
                        </>
                      ) : (
                        <span className="mono" style={{ fontSize: 10, color: 'var(--you)' }}>+ EMPTY</span>
                      )}
                    </span>
                    <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--you)', width: 36, textAlign: 'right', flex: 'none' }}>{here ? here.proj.toFixed(1) : ''}</span>
                  </button>
                );
              })}
              {spots.length > 0 && (
                <div className="mono" style={{ fontSize: 8.5, color: 'var(--faint)', lineHeight: 1.5, padding: '8px 2px 0' }}>
                  The number on the right is his projection in that spot; the man he replaces goes to the bench.
                </div>
              )}
            </div>
          </div>
        );
      })()}

    </>
  );

  // ── THE TEAM TAB'S LINEUP (v0.657.0) ──────────────────────────────────────
  // The mobile twin's note: the founder, with Sleeper's team screen beside
  // ours, wanted weeks, lineup changes and projections on MY TEAM as well as
  // the matchup. This is the same lineup the board edits, one side of it,
  // written by the same applyMove/pickInto and priced by the same week-aware
  // projection, so the two screens can never disagree about who starts.
  if (variant === 'team') {
    const side = board?.home;
    const pre = !board?.starters.some((r) => r.home && r.home.state !== 'pre');
    const lineOf = (e: import('@drip/core/engine/matchupBoard').BoardEntry): string => {
      if (e.opponent === 'BYE') return 'BYE';
      if (e.state !== 'pre') return `${e.state === 'done' ? 'Final · ' : ''}${e.statline ?? (e.state === 'done' ? '—' : 'In progress')}`;
      return preGameLine(e);
    };
    const pill = (pos: string[], label: string, on: boolean, onClick: () => void, auto = false, why: string | null = null) => (
      <button onClick={on ? onClick : why ? () => setSaveNote(why) : undefined} disabled={!on && !why} title={on ? `change ${label}` : why ?? label} aria-label={on ? `change ${label}` : why ?? label}
        style={{ background: 'none', border: 'none', padding: 0, cursor: on || why ? 'pointer' : 'default', opacity: on ? 1 : 0.55, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
        <SlotPill pos={pos} label={label} width={64} />
        {auto && <span className="mono" style={{ fontSize: 8, color: 'var(--you)' }}>🎯 AUTO</span>}
      </button>
    );
    const row = (key: string, badge: React.ReactNode, e: import('@drip/core/engine/matchupBoard').BoardEntry | null, empty: React.ReactNode) => (
      <div key={key} style={{ display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr) 60px', alignItems: 'center', gap: 10, padding: '9px 0', borderTop: '1px solid var(--bd)' }}>
        {badge}
        {e ? (
          <div style={{ minWidth: 0 }}>
            <BoardCell e={e} align="left" face={34}
              onName={() => openPlayerCard({ slug: e.slug, name: e.name, pos: e.pos, team: e.team ?? '', week: matchup?.week, userId })} />
            <div className="mono" style={{ fontSize: 9.5, color: e.opponent === 'BYE' ? 'var(--warn, #c66)' : 'var(--faint)', marginTop: 2, marginLeft: 42, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lineOf(e)}</div>
          </div>
        ) : <div style={{ minWidth: 0 }}>{empty}</div>}
        <div className="mono" style={{ textAlign: 'right' }}>
          {e && (e.state === 'pre'
            ? <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--dim)' }}>{projFigure(e.proj)}</div>
            : <>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{e.live.toFixed(2)}</div>
                <div style={{ fontSize: 8.5, color: 'var(--faint)' }}>proj {e.proj.toFixed(1)}</div>
              </>)}
        </div>
      </div>
    );
    const weekNav = (title: string) => (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button onClick={() => goWeek(-1)} disabled={!canGo(-1)} aria-label="previous week" className="mono"
          style={{ background: 'none', border: 'none', fontSize: 16, fontWeight: 700, color: canGo(-1) ? 'var(--you)' : 'var(--faint)', cursor: canGo(-1) ? 'pointer' : 'default' }}>‹</button>
        <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--you)' }}>{title}</span>
        <button onClick={() => goWeek(1)} disabled={!canGo(1)} aria-label="next week" className="mono"
          style={{ background: 'none', border: 'none', fontSize: 16, fontWeight: 700, color: canGo(1) ? 'var(--you)' : 'var(--faint)', cursor: canGo(1) ? 'pointer' : 'default' }}>›</button>
      </div>
    );
    const label = (txt: string, top = 0) => (
      <div className="mono" style={{ fontSize: 9.5, letterSpacing: '0.12em', color: 'var(--faint)', marginTop: top }}>{txt}</div>
    );
    if (byeWeek != null) return (
      <div style={{ marginTop: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>{label('STARTERS')}{weekNav(weekTitle(byeWeek))}</div>
        <div className="mono" style={{ fontSize: 11, color: 'var(--faint)', marginTop: 6 }}>Your team is off in {weekTitle(byeWeek)} — no lineup to set.</div>
      </div>
    );
    if (!board || !matchup || !side) return <>{fallback ?? null}</>;
    return (
      <div style={{ marginTop: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            {label('STARTERS')}
            <div className="mono" style={{ fontSize: 9, color: 'var(--faint)', marginTop: 2 }}>
              {illegalMine ? 'lineup frozen — roster isn’t legal' : `tap a spot to change it · each locks at its own ${vocab.start}`}
            </div>
          </div>
          {weekNav(boardWeekTitle(matchup.week, slate.map((g) => g.kickoff)))}
        </div>
        <div className="mono" style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'baseline', gap: 6, padding: '4px 0' }}>
          {!pre && <span style={{ fontSize: 13, fontWeight: 700 }}>{side.live.toFixed(2)}</span>}
          <span style={{ fontSize: 10, color: 'var(--faint)' }}>{pre ? `projected ${side.projected.toFixed(2)}` : `proj ${side.projected.toFixed(1)}`}</span>
        </div>
        {board.starters.map((r) => {
          const auto = bb.has(r.slot);
          const settable = canEdit(r.slot) && !auto;
          const d = slotDefs.find((x) => x.slot === r.slot);
          const accepts = d ? slotAcceptsLabel(d) || d.pos.join('/') : '';
          const why = settable || auto ? null : whyNot(r.slot);
          return row(`s-${r.slot}`, pill(r.pos, r.label, settable, () => setPickerSlot(r.slot), auto, why), r.home,
            auto ? <span className="mono" style={{ fontSize: 11, color: 'var(--you)' }}>🎯 BEST BALL</span>
              : settable ? (
                <button onClick={() => setPickerSlot(r.slot)} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: 'inherit' }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--you)' }}>+ SET {r.label}</span>
                  {!!accepts && <div className="mono" style={{ fontSize: 9, color: 'var(--faint)' }}>takes {accepts}</div>}
                </button>
              ) : <button onClick={why ? () => setSaveNote(why) : undefined} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: why ? 'pointer' : 'default', color: 'inherit' }}><span className="mono" style={{ fontSize: 11, color: 'var(--faint)' }}>Empty</span></button>);
        })}
        {board.bench.home.length > 0 && label(`BENCH (${board.bench.home.length})`, 14)}
        {board.bench.home.map((e) => row(`b-${e.slug}`, pill([e.pos], 'BN', canBenchPick(e.slug), () => setBenchPick(e.slug)), e, null))}
        {saveNote && <div className="mono" style={{ fontSize: 9.5, marginTop: 6, color: saveNote === 'saved' ? 'var(--faint)' : 'var(--warn, #c66)' }}>{saveNote === 'saved' ? (saving ? 'saving…' : '✓ lineup saved') : saveNote}</div>}
        {pickerSheets}
      </div>
    );
  }

  const PlayerCell = ({ slug, right }: { slug: string | null | undefined; right?: boolean }) => {
    if (!slug) return <span className="mono" style={{ fontSize: 10, color: 'var(--faint)' }}>—</span>;
    const meta = slugMeta(slug);
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexDirection: right ? 'row-reverse' : 'row' }}>
        <PlayerImg playerId={slug} team={meta.team} pos={meta.pos as Pos} size={24} />
        <span style={{ fontSize: 12, fontWeight: 600 }}>{prettySlug(slug)}</span>
        <span className="mono" style={{ fontSize: 8.5, color: 'var(--faint)' }}>{meta.team}</span>
      </span>
    );
  };

  return (
    /* GRID TRACKS MUST BE CAPPED, NOT MERELY MAX-WIDTHED (v0.322.1). This
       container is the one that broke: `display: grid` with no template gives
       an implicit `auto` track that grows to its widest item's MIN-CONTENT
       width, and `maxWidth` caps the BOX, not the track. See SlateStrip. */
    <div onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
      style={{ maxWidth: 720, margin: '0 auto', padding: '12px 12px 40px', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
      {/* The pull-to-refresh hint — visible only while the pull is past the
          threshold, so releasing right now is what it describes. */}
      {pullArmed && (
        <div className="mono" style={{ position: 'fixed', top: 10, left: '50%', transform: 'translateX(-50%)', zIndex: 80, background: 'var(--surface)', border: '1px solid var(--bdh, var(--bd))', borderRadius: 14, padding: '5px 12px', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--you)', boxShadow: '0 6px 18px rgba(0,0,0,0.35)' }}>
          ↻ RELEASE TO REFRESH
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          {!hideBack && <button onClick={onBack} className="mono" style={{ background: 'none', border: 'none', fontSize: 10.5, fontWeight: 700, color: 'var(--dim)', cursor: 'pointer', whiteSpace: 'nowrap' }}>← LEAGUE</button>}
          {/* THE SWITCHER (founder: "add the switcher to the classic board
              too"). On a phone the rail hides ← LEAGUE, so this is the row's
              whole left side; on a desktop it sits beside the door, as it
              does on the drip board. */}
          {switcher}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          {/* THE WEEK IS NAVIGATION NOW (v0.299.1), not a status line. The
              founder: "we don't need the classic, week 1, full ppr line" — the
              game mode and the PPR setting are league settings you set once and
              read on the league page, not facts about the game in front of you.
              What was worth keeping is the WEEK, and it earns its place by
              being the control that moves you through the season. */}
          {matchup && (
            <span className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 9.5, color: 'var(--faint)' }}>
              <button onClick={() => goWeek(-1)} disabled={!canGo(-1)} aria-label="previous week"
                style={{ ...stepBtn, opacity: canGo(-1) ? 1 : 0.3 }}>‹</button>
              <span style={{ fontWeight: 700, color: 'var(--dim)', minWidth: 52, textAlign: 'center' }}>{boardWeekTitle(matchup.week, slate.map((g) => g.kickoff))}</span>
              <button onClick={() => goWeek(1)} disabled={!canGo(1)} aria-label="next week"
                style={{ ...stepBtn, opacity: canGo(1) ? 1 : 0.3 }}>›</button>
            </span>
          )}
          {/* ▸ THE NEXT MATCHUP (v0.424.0, founder). One click walks the week's
              ring — every pair in the league, mine included — and the chip
              says where in it you are. Lit while the pair on screen isn't
              yours. */}
          {matchup && weekList.length > 1 && (
            <button onClick={() => { const n = nextMatchupSeat(weekList, ros?.rosterId); if (n != null) setViewRid(n === mySeat ? null : n); }}
              title="Next matchup this week" aria-label="next matchup this week" className="mono"
              style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: browsing ? 'var(--on-accent)' : 'var(--text)', background: browsing ? 'var(--you)' : 'var(--bg)', border: `1px solid ${browsing ? 'var(--you)' : 'var(--bd)'}`, borderRadius: 4, padding: '6px 10px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              ▸ {matchupOrdinal(weekList, ros?.rosterId)}
            </button>
          )}
          {/* ▦ FIELDS (founder) — the drip board's all-fields idea, over the
              week's feed. Offered once FEEDS exist, not once STARTERS do
              (v0.412.0, founder: "add the fields chip to the matchup view in
              classic mode. It opens the fields for the specific matchup
              week").
              
              It was gated on fieldEntries, which is built from the two
              lineups — so the week a manager most wants to look at, the one
              he has not set a lineup for yet, was the one week with no way in.
              The overlay never needed them: groupFieldGames seeds a card from
              every game on the week's feed and uses the entries only to tint
              and sort your own. An empty lineup is a full slate with nothing
              highlighted, which is exactly what it should be. */}
          {(gameFeeds.length > 0 || slate.length > 0) && (
            <button onClick={() => setFieldsOpen(true)} title="Every game this week, as live field visuals — yours highlighted" className="mono"
              style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text)', background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 4, padding: '6px 10px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              ▦ FIELDS
            </button>
          )}
        </div>
      </div>

      {browsing && matchup && (
        <button onClick={() => setViewRid(null)} className="mono"
          style={{ display: 'block', width: '100%', marginTop: 6, background: 'none', border: 0, padding: '2px 0', fontSize: 8.5, letterSpacing: '0.08em', color: 'var(--faint)', cursor: 'pointer', textAlign: 'center' }}>
          VIEWING {names.me.toUpperCase()} vs {names.opp.toUpperCase()} · ↩ MY MATCHUP
        </button>
      )}
      {/* ⚠ AN ILLEGAL ROSTER (0360) — either side of this board. The lineup
          is frozen and best-ball spots stay empty until it's fixed, and a
          board that just showed empty spots would look broken rather than
          ruled on. Mine says how to fix it; theirs says why their spots are
          blank. */}
      {matchup && ros && [ros.rosterId, matchup.home_roster_id === ros.rosterId ? matchup.away_roster_id : matchup.home_roster_id].map((rid, i) => {
        const why = issues[String(rid)];
        if (!why) return null;
        const mineSide = i === 0 && !browsing;
        // YOURS ONLY (v0.712.6, founder: "I don't need the full alerts for when the
        // opposing team doesn't have a legal roster. That's their problem").
        if (!mineSide) return null;
        return (
          <div key={rid} className="mono" style={{ marginTop: 7, border: '1px solid var(--warn)', borderRadius: 6, padding: '8px 10px', background: 'color-mix(in srgb, var(--warn) 8%, var(--surface))' }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--warn)' }}>
              ⚠ {mineSide ? 'YOUR ROSTER ISN’T LEGAL' : `${(i === 0 ? names.me : names.opp).toUpperCase()}’S ROSTER ISN’T LEGAL`}
            </div>
            <div style={{ fontSize: 10, color: 'var(--dim)', marginTop: 3, lineHeight: 1.4 }}>
              {why}. {mineSide
                ? 'Until it is, your lineup is frozen, pickups are refused and best-ball spots stay empty. Moving a player to a spot he is allowed in, or dropping one, always works (MY TEAM).'
                : 'Until it is fixed, that lineup is frozen and its best-ball spots stay empty.'}
            </div>
          </div>
        );
      })}
      {/* 🪓 CHOPPED (v0.385.0) — the app twin's banner. A manager whose team
          fell saw a normal board with an empty lineup and nothing saying why. */}
      {chopped != null && !browsing && (
        <div className="mono" style={{ marginTop: 7, border: '1px solid var(--opp)', borderRadius: 6, padding: '8px 10px', background: 'color-mix(in srgb, var(--opp) 8%, var(--surface))' }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--opp)' }}>🪓 CHOPPED IN {weekTitle(chopped)}</div>
          <div style={{ fontSize: 10, color: 'var(--dim)', marginTop: 3, lineHeight: 1.4 }}>
            Your team was the low score that week, so the guillotine took it: the roster went to the frenzy and this seat can't add players again. You keep your seat at the table — the chat, the pots, and the block, where the rest of the season plays out.
          </div>
        </div>
      )}
      {/* 🩸 BITTEN (v0.386.0) — the app twin. A vampire's victim lost a player
          and gained a stranger with nothing on their own screens saying why. */}
      {bitten && (
        <div className="mono" style={{ marginTop: 7, border: '1px solid var(--warn)', borderRadius: 6, padding: '8px 10px', background: 'color-mix(in srgb, var(--warn) 8%, var(--surface))' }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--warn)' }}>
            🩸 {bitten.pending ? 'A BITE IS DECLARED' : `BITTEN IN ${weekTitle(bitten.week)}`}
          </div>
          <div style={{ fontSize: 10, color: 'var(--dim)', marginTop: 3, lineHeight: 1.4 }}>
            {bitten.pending
              ? `${bitten.vampire} beat you and has declared ${prettySlug(bitten.take)} — awaiting the commissioner's ruling. ${prettySlug(bitten.give)} would come back the other way.`
              : `${bitten.vampire} beat you and fed: ${prettySlug(bitten.take)} is theirs, and ${prettySlug(bitten.give)} came back the other way. One steal per win — you're safe until they beat you again.`}
          </div>
        </div>
      )}
      {/* 🧛 THE FEEDING BELL (v0.382.0): this seat won the latest completed
          week and hasn't fed — the one moment the vampire format exists for,
          rung where the win shows. Click to feed (v0.383.0): the steal panel
          opens right here in a sheet. */}
      {bell && (
        <button className="mono" onClick={() => setFeedOpen(true)}
          style={{ display: 'block', width: '100%', textAlign: 'left', marginTop: 7, border: '1px solid var(--opp)', borderRadius: 6, padding: '8px 10px', background: 'color-mix(in srgb, var(--opp) 8%, var(--surface))', cursor: 'pointer' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1, fontSize: 12, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--opp)' }}>🧛 YOU WON — TIME TO FEED! 🩸</span>
            <span style={{ fontSize: 13, color: 'var(--opp)' }}>→</span>
          </div>
          <div style={{ fontSize: 10, color: 'var(--dim)', marginTop: 3, lineHeight: 1.4 }}>
            Your week {bell.week} win over {bell.victim} is fresh: one steal from their active roster, one of yours back. Click to sink the teeth — the window closes when the next week goes final.
          </div>
        </button>
      )}
      {feedOpen && ros && (
        <Sheet title="🧛 The vampire" subtitle="THE STEAL WINDOW · SINK THE TEETH"
          onClose={() => { setFeedOpen(false); setVampVer((v) => v + 1); }}>
          <VampirePanel leagueId={ros.leagueId} myRoster={ros.rosterId} commish={false} />
        </Sheet>
      )}
      {/* The dress rehearsal's steering wheel (0251) — same strip as the drip
          board: admin-only (it self-gates on the server's forbidden), LIVE TEST
          leagues only. ▶ drives THIS board through the real feed + resolver —
          the founder's call (v0.367.1): the sim runs on the actual matchup
          board, not a replica, so what it proves is the thing that ships. */}
      {ros && matchup && sport !== 'nfl' && sportSettings && (
        <SportWeekPanel leagueId={ros.leagueId} matchupId={matchup.id} week={matchup.week} sport={sport} settings={sportSettings}
          homeRosterId={matchup.home_roster_id} awayRosterId={matchup.away_roster_id} myRosterId={ros.rosterId} bestball={bestball} />
      )}
      {ros && matchup && testLive != null && <SimStrip leagueId={ros.leagueId} week={matchup.week} onChanged={() => setSimVer((v) => v + 1)} />}

      {/* 🏆 A PLAYOFF GAME SAYS SO (v0.744.0, founder) — the round, or that it
          plays for final ranking, above the scoreboard. */}
      {(() => {
        const tag = byeWeek == null && matchup ? playoffTagFor(playoffs, matchup.id) : null;
        if (!tag) return null;
        return (
          <div className="mono" style={{ marginTop: 10, border: `1px solid ${tag.title_track ? 'var(--you)' : 'var(--bd)'}`, borderRadius: 6, padding: '7px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', color: tag.title_track ? 'var(--you)' : 'var(--dim)' }}>{tag.title}</div>
            <div style={{ fontSize: 9.5, color: 'var(--faint)', marginTop: 2 }}>{tag.sub}</div>
          </div>
        );
      })()}
      {/* ── SCOREBOARD (v0.228.0) ──────────────────────────────────────────
          Live score big, projected final under it, and a win bar that reads
          the projections rather than the raw margin — 12 up with eight to
          play is not the same as 12 up with everyone done, and a bare margin
          can't tell you which one you're looking at. Pre-lock the whole
          projection half is hidden: nothing has happened, so a win % would be
          asserting something about a lineup that can still change. */}
      {/* ── "THIS IS NOT YOUR ROSTER" (v0.322.0) ───────────────────────────
          Weeks 101-104 hold the whole player pool by design, so every manager
          is holding every player. Without this line that is indistinguishable
          from a roster that has broken — which is exactly how it was read
          ("dropped Carson Beck yesterday but he's still on the roster"): the
          drop HAD landed in every week the sync writes, and the board was
          showing a rehearsal week where he is on all twelve rosters. */}
      {rehearsal && (
        <div className="mono" style={{ ...card, borderColor: 'var(--warn, #c66)', padding: '9px 12px', fontSize: 9.5, color: 'var(--dim)', lineHeight: 1.55 }}>
          <span style={{ color: 'var(--warn, #c66)', fontWeight: 700, letterSpacing: '0.08em' }}>PRESEASON REHEARSAL</span>
          {' — every player in the league is available on this board, so adds and drops will not show here. '}
          Your real roster is on Week 1.
        </div>
      )}

      {board && (
        <div style={card}>
          <div style={{ display: 'grid', gridTemplateColumns: `minmax(0, 1fr) ${spotCol}px minmax(0, 1fr)`, alignItems: 'center', gap: colGap }}>
            <TeamHead side={board.home} align="left" accent="var(--you)" mode={locked ? 'live' : 'proj'} />
            {/* NO LOCK REMINDER (v0.299.1, founder: "we also don't need the
                lock reminder or time"). Each spot already says its own kickoff
                on its own row — which is where the answer belongs, since 0178
                made locking per-spot — so a second countdown in the middle of
                the scoreboard was the same fact, further from the thing it is
                about. LIVE stays: that is the game's STATE, not a reminder. */}
            {/* GOLF (v0.303.0) has to be SAID here. Two numbers side by side
                read as "bigger is winning" in every scoreboard anyone has ever
                looked at, and in this league that is backwards — so the one
                place the totals meet is the one place the rule belongs. */}
            <div className="mono" style={{ fontSize: 9.5, color: 'var(--faint)', textAlign: 'center', whiteSpace: 'nowrap', lineHeight: 1.4 }}>
              {/* ── THE SLATE CHIP (v0.321.0, repointed v0.322.2) ─────────
                  This column was empty before lock, and it is the one place on
                  the board that belongs to NEITHER side — which makes it the
                  right home for the thing that is about neither team: the NFL
                  slate. The chip both opens it and reports the state of the
                  games in it, so the space earns itself twice. */}
              <button onClick={() => setSlateOpen(true)}
                title="The NFL slate — every game with a starter in it"
                aria-label={`Open the NFL slate — ${lineChip.label}${lineChip.detail ? `, ${lineChip.detail}` : ''}`}
                style={{
                  width: '100%', display: 'block', cursor: 'pointer', textAlign: 'center',
                  background: 'var(--bg)', borderRadius: 5, padding: '5px 4px',
                  border: `1px solid ${lineChip.tone === 'live' ? 'var(--you)' : 'var(--bd)'}`,
                }}>
                <div className="mono" style={{ fontSize: 8, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--faint)' }}>{sport !== 'nfl' ? vocab.slate : (matchup?.week ?? 0) > 200 ? 'COLLEGE SLATE' : 'NFL SLATE'}</div>
                <div className="mono" style={{ fontSize: 11, fontWeight: 800, lineHeight: 1.3, color: lineChip.tone === 'live' ? 'var(--you)' : 'var(--text)' }}>
                  {lineChip.tone === 'live' ? '⏵ ' : ''}{lineChip.label}
                </div>
                {lineChip.detail && (
                  <div className="mono" style={{ fontSize: 7.5, color: 'var(--faint)', lineHeight: 1.3, whiteSpace: 'normal' }}>{lineChip.detail}</div>
                )}
                {/* The clock only where a clock is the next thing to happen. */}
                {lineChip.tone === 'pre' && lineChip.nextKickoff && (
                  <div className="mono" style={{ fontSize: 7.5, color: 'var(--faint)', lineHeight: 1.3 }}>{fmtKick(lineChip.nextKickoff)}</div>
                )}
              </button>
              {golf && <div style={{ color: 'var(--warn)', fontWeight: 700, marginTop: 4 }}>⛳ LOW WINS</div>}
            </div>
            <TeamHead side={board.away} align="right" accent="var(--opp, var(--dim))" mode={locked ? 'live' : 'proj'} />
          </div>
          {locked && (
            <>
              <div style={{ display: 'flex', gap: 4, marginTop: 10, height: 5 }}>
                <div style={{ flex: Math.max(0.02, board.home.winPct), background: 'var(--you)', borderRadius: 3 }} />
                <div style={{ flex: Math.max(0.02, board.away.winPct), background: 'var(--opp, var(--dim))', borderRadius: 3 }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 5 }}>
                <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--you)' }}>{Math.round(board.home.winPct * 100)}% WIN</span>
                <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--opp, var(--dim))' }}>{Math.round(board.away.winPct * 100)}% WIN</span>
              </div>
              {/* PLAYING is its own count now (v0.368.0): "yet to play (9)"
                  over nine live rows was the header contradicting its own
                  board. Yet-to-play means has not started; a side with nothing
                  left and nobody on the field is simply all final. */}
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, gap: 10 }}>
                {([['left', board.home], ['right', board.away]] as const).map(([alignSide, s]) => (
                  <span key={alignSide} className="mono" style={{ fontSize: 9.5, color: 'var(--faint)', textAlign: alignSide, lineHeight: 1.5 }}>
                    {s.playing > 0 && <><span style={{ color: alignSide === 'left' ? 'var(--you)' : 'var(--opp, var(--dim))', fontWeight: 700 }}>playing ({s.playing})</span><br /></>}
                    {s.yetToPlay > 0
                      ? <>yet to play ({s.yetToPlay}){s.yetToPlayBreakdown ? <><br />{s.yetToPlayBreakdown}</> : null}</>
                      // v0.411.0: A SIDE WITH NO STARTERS IS NOT FINISHED. This
                      // read "all final" over a lineup nobody had set, on both
                      // sides at once, which is how a week that never happened
                      // came to look like a week that was over.
                      : s.filled === 0 ? <span style={{ color: 'var(--warn)' }}>no lineup set</span>
                      : s.playing === 0 ? 'all final' : null}
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── THE NFL SLATE, AS A CARD OVER THE BOARD (v0.322.2) ────────────
          Founder: "the nfl game slate is what pops up if clicked on the center
          chip." Same overlay pattern as the picker, the field board and the
          player card — backdrop, stopPropagation, Escape, ✕ — so there is one
          way to dismiss a card on this screen and it works everywhere.

          The rehearsal notice is NOT repeated in here, unlike the lineup card
          it replaces: that warning is about whose ROSTER you are looking at,
          and the slate is the same twelve games whoever holds whom. */}
      {board && slateOpen && (
        <div onClick={() => setSlateOpen(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 70, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 16, overflowY: 'auto' }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', minWidth: 0, maxWidth: 720, display: 'flex', flexDirection: 'column', gap: 10, margin: 'auto 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              {/* THE HEADER COUNTS THE SLATE, NOT YOUR SHARE OF IT (v0.323.0).
                  It read `lineChip.label` — the games THIS SIDE has a starter
                  in — so a sixteen-game sheet was captioned "8 GAMES", a
                  caption contradicting the thing it captions. */}
              <span className="mono" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text)' }}>
                {(matchup?.week ?? 0) > 200 ? 'COLLEGE' : 'NFL'} SLATE · {slateTotals.games} {slateTotals.games === 1 ? 'GAME' : 'GAMES'}
                {slateTotals.live > 0 && <span style={{ color: 'var(--warn)' }}>{` · ${slateTotals.live} LIVE`}</span>}
              </span>
              <button onClick={() => setSlateOpen(false)} aria-label="close the slate" className="mono"
                style={{ fontSize: 13, color: 'var(--dim)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px' }}>✕</button>
            </div>
            {/* `minWidth: 0` is load-bearing, not tidiness — see SlateStrip:
                the chip row's min-content width is the sum of all its chips,
                and without a floor of 0 it stretches this column instead of
                scrolling inside it. */}
            <div style={{ ...card, minWidth: 0 }}>
              <div className="mono" style={{ fontSize: 9, color: 'var(--faint)', marginBottom: 8, lineHeight: 1.5 }}>
                every game this week · {slateTotals.involved} with a starter from this matchup
              </div>
              <SlateStrip chips={chips} sel={selGame} onSel={setSelGame} locked={locked} />
            </div>
          </div>
        </div>
      )}

      {/* ── STARTERS, head to head ─────────────────────────────────────────
          Since v0.237.0 this renders BEFORE the lock too, on the founder's
          Sleeper reference: a manager wants to see the week — kickoffs,
          projections, who's on a bye — while they still have time to do
          something about it, not only once it's too late.

          Two things the pre-lock board must be honest about, and is:
          • YOUR rows stay SETTABLE. Sleeper can be read-only here because it
            sets lineups on another screen; this screen is the only one we have,
            so every row of yours is still a button into the picker.
          • THEIR rows are SEALED, not empty. sealed_pick's RLS hands out an
            opponent's picks only once locked ("THE security boundary", 0001) —
            so the away column says so rather than rendering blanks that read
            as "they haven't set a lineup". */}
      {/* ── THE LINEUP IS THE BOARD (v0.322.2) ─────────────────────────────
          v0.321.0 put the LINEUP behind the centre chip and left the NFL slate
          on the board permanently. That was the wrong way round, and the
          founder said so plainly: "I still want the head to head line up on
          the matchup board, but the nfl game slate is what pops up if clicked
          on the center chip."

          The reasoning that got it backwards is worth keeping, because it was
          reasonable and still wrong: the lineup IS long, and hiding the long
          thing does buy screen. But this screen is called the matchup board,
          and the head to head is the thing it is FOR. What a manager wants at
          a glance is their twelve spots against their opponent's; the league's
          other games are the reference material you go and look up. The slate
          is also the shorter of the two, so the swap costs almost nothing and
          the chip still opens onto something worth a card.

          The chip's summary is unchanged and did not need to change — it was
          always counting GAMES ("8 GAMES", "3 LIVE", "9 starters to play"),
          which is exactly the right label for a control that opens the slate. */}
      {board && (
        <>
          <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, padding: '10px 14px 6px' }}>
              <span className="mono" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--faint)' }}>STARTERS</span>
              {/* 0178: both lineups are open all week, and each spot locks at
                  its own player's kickoff. Said once, here, because it is the
                  rule of the screen rather than a property of any one row. */}
              {!locked && <span className="mono" style={{ fontSize: 9, color: 'var(--faint)' }}>open lineups · each spot locks at its own {vocab.start}</span>}
            </div>
            {board.starters.map((row) => {
              const auto = bb.has(row.slot);
              const settable = canEdit(row.slot);
              // THE WARNING IN THE SPOT (v0.563.1, founder: "let's have a
              // warning in the bestball spots"). An illegal roster (0360)
              // keeps its best-ball spots empty; the banner above says why,
              // but the spot itself read "nobody eligible yet" — which is
              // not the reason. Either side.
              const homeWhy = auto && !row.home && bbOff[String(board.home.rosterId)] ? issues[String(board.home.rosterId)] ?? 'too many active players' : undefined;
              const awayWhy = auto && !row.away && bbOff[String(board.away.rosterId)] ? issues[String(board.away.rosterId)] ?? 'too many active players' : undefined;
              const offNote = (why: string, alignRight: boolean) => (
                <div className="mono" style={{ minWidth: 0, textAlign: alignRight ? 'right' : 'left' }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--warn)' }}>🎯 BEST BALL — OFF</div>
                  <div style={{ fontSize: 9, color: 'var(--dim)', lineHeight: 1.4, marginTop: 2 }} title={why}>
                    {alignRight ? 'Their roster isn’t legal' : 'Your roster isn’t legal'} — {why}
                  </div>
                </div>
              );
              return (
                <div key={row.slot} style={{ padding: `10px ${rowPadX}px 12px`, borderTop: '1px solid var(--bd)' }}>
                  {/* tier 1 — who, either side of the spot pill. Pre-lock there
                      is no opponent column to mirror (their picks are sealed),
                      so the row spans the width instead of leaving half the
                      screen blank beside a one-sided lineup. */}
                  <div style={{ display: 'grid', gridTemplateColumns: `minmax(0, 1fr) ${spotCol}px minmax(0, 1fr)`, alignItems: 'center', gap: colGap }}>
                    {row.home ? (
                      /* ⇄ THE SWAP, still its own small control (founder) — the
                         row is not one big button, because reading about a
                         player and changing his spot are different intentions.
                         v0.323.1 only moves it: it now rides on the POSITION
                         LINE inside the cell instead of standing beside the
                         name, where it was taking ~34px off the name box on the
                         one side that has it. See SPOT_COL_NARROW. */
                      <BoardCell e={row.home} align="left" face={faceSize} gap={cellGap}
                        onName={() => openPlayerCard({ slug: row.home!.slug, name: row.home!.name, pos: row.home!.pos, team: row.home!.team ?? '', week: matchup?.week, userId })}
                        action={settable ? (
                          <button onClick={() => setPickerSlot(pickerSlot === row.slot ? null : row.slot)} title="change this spot" aria-label={`change ${row.label}`} className="mono"
                            style={{ flex: 'none', fontSize: 9, fontWeight: 700, color: 'var(--you)', background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 3, padding: '1px 5px', lineHeight: 1.35, cursor: 'pointer' }}>⇄</button>
                        ) : undefined} />
                    ) : settable ? (
                      <button onClick={() => setPickerSlot(pickerSlot === row.slot ? null : row.slot)} title="set this spot"
                        style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: 'inherit', minWidth: 0 }}>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--you)' }}>+ SET {row.label}</span>
                      </button>
                    ) : homeWhy ? offNote(homeWhy, false)
                      : <span className="mono" style={{ fontSize: 10.5, color: 'var(--faint)' }}>{auto ? '🎯 BEST BALL — nobody eligible yet' : 'Empty'}</span>}
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                      <SlotPill pos={row.pos} label={row.label} width={spotCol} />
                      {auto && <span className="mono" title="best ball — fills itself with your best eligible player" style={{ fontSize: 8, color: 'var(--you)' }}>🎯 AUTO</span>}
                      {row.aim && <span className="mono" title={row.aim.awayTarget !== row.aim.target ? `your spot aims at ${row.aim.target}, theirs at ${row.aim.awayTarget} — closest wins` : `this spot aims at ${row.aim.target} points — closest wins`} style={{ fontSize: 9, fontWeight: 800, color: 'var(--warn)' }}>🎯 {row.aim.awayTarget !== row.aim.target ? `${row.aim.target} | ${row.aim.awayTarget}` : row.aim.target}</span>}
                    </div>
                    <BoardCell e={row.away} align="right" face={faceSize} gap={cellGap}
                      empty={awayWhy ? offNote(awayWhy, true) : undefined}
                      onName={row.away ? () => openPlayerCard({ slug: row.away!.slug, name: row.away!.name, pos: row.away!.pos, team: row.away!.team ?? '', week: matchup?.week, userId }) : undefined} />
                  </div>
                  {/* tier 2 — where and when, and the number */}
                  {(row.home || row.away) && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8, marginTop: 7 }}>
                      {row.home ? <GameCard e={row.home} align="left" onOpen={fieldOpener(row.home)} /> : <div />}
                      {row.away ? <GameCard e={row.away} align="right" onOpen={fieldOpener(row.away)} /> : <div />}
                    </div>
                  )}
                  {/* THE ZERO PENALTY (v0.648.0): a starter who posts nothing
                      costs the team the radius — said on his row. */}
                  {row.penalty && (row.penalty.home || row.penalty.away) && (
                    <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8, marginTop: 4, fontSize: 9.5, fontWeight: 800 }}>
                      {([['left', row.penalty.home], ['right', row.penalty.away]] as const).map(([al, on]) => (
                        <div key={al} style={{ textAlign: al, color: 'var(--opp, var(--warn))' }} title={on ? `a starter who posts nothing costs ${row.penalty!.points} — ${locked ? 'he is' : 'he projects to'} a no-show` : undefined}>
                          {on ? `🚫 PENALTY −${row.penalty!.points}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                  {/* THE DARTS (v0.643.0): once a man has played, how far he
                      landed from the spot's number and what it banked. */}
                  {row.aim && bullseye && (row.aim.home || row.aim.away) && (
                    <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8, marginTop: 4, fontSize: 9, fontWeight: 700 }}>
                      {([['left', row.aim.home], ['right', row.aim.away]] as const).map(([al, d]) => (
                        <div key={al} style={{ textAlign: al, color: d ? (d.ring > 0 ? 'var(--warn)' : 'var(--faint)') : 'var(--faint)' }}>
                          {d ? `${ringLabel(d.dist, bullseye.radius)} · ${d.dist.toFixed(1)} off · +${d.ring.toFixed(1)}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                  {!row.home && settable && (() => {
                    const d = slotDefs.find((x) => x.slot === row.slot);
                    const accepts = d ? slotAcceptsLabel(d) || d.pos.join('/') : '';
                    return accepts
                      ? <div className="mono" style={{ fontSize: 9, color: 'var(--faint)', marginTop: 5 }}>takes {accepts}</div>
                      : null;
                  })()}
                </div>
              );
            })}
          </div>
          {/* BENCH and the stashes, BOTH SIDES (v0.249.0, founder). Classic
              lineups are open all week (0178), so there was never anything to
              withhold here — the board already fills their starting spots from
              this very roster. Rows pair by INDEX and nothing more, because two
              benches are just two lists: whichever side runs out first leaves
              its half of the row empty rather than stretching to match. */}
          {(['bench', 'ir'] as const).map((k) => {
            const rows = Math.max(board[k].home.length, board[k].away.length);
            if (!rows) return null;
            return (
              <div key={k} style={{ ...card, padding: 0, overflow: 'hidden' }}>
                <div className="mono" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--faint)', padding: '10px 14px 6px' }}>
                  {k === 'bench' ? 'BENCH' : 'TAXI / IR'}
                </div>
                {Array.from({ length: rows }, (_, i) => {
                  const h = board[k].home[i] ?? null;
                  const a = board[k].away[i] ?? null;
                  return (
                    <div key={i} style={{ padding: `9px ${rowPadX}px 11px`, borderTop: '1px solid var(--bd)' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: `minmax(0, 1fr) ${spotCol}px minmax(0, 1fr)`, alignItems: 'center', gap: colGap }}>
                        {h ? <BoardCell e={h} align="left" face={faceSize} gap={cellGap} onName={() => openPlayerCard({ slug: h.slug, name: h.name, pos: h.pos, team: h.team ?? '', week: matchup?.week, userId })}
                               /* ⇄ ON THE BENCH TOO (v0.640.1, founder): my bench, a man who can still be started. */
                               action={k === 'bench' && canBenchPick(h.slug) ? (
                                 <button onClick={() => setBenchPick(h.slug)} title="start him — pick a spot" aria-label={`start ${h.name}`} className="mono"
                                   style={{ flex: 'none', fontSize: 9, fontWeight: 700, color: 'var(--you)', background: 'var(--bg)', border: '1px solid var(--bd)', borderRadius: 3, padding: '1px 5px', lineHeight: 1.35, cursor: 'pointer' }}>⇄</button>
                               ) : undefined} /> : <span />}
                        <span className="mono" style={{ fontSize: 9, fontWeight: 700, color: 'var(--faint)', border: '1px solid var(--bd)', borderRadius: 999, padding: '2px 8px' }}>
                          {k === 'bench' ? 'BN' : onIr.has((h ?? a)!.slug) ? 'IR' : 'TX'}
                        </span>
                        {a ? <BoardCell e={a} align="right" face={faceSize} gap={cellGap} onName={() => openPlayerCard({ slug: a.slug, name: a.name, pos: a.pos, team: a.team ?? '', week: matchup?.week, userId })} /> : <span />}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10, marginTop: 7 }}>
                        {h ? <GameCard e={h} align="left" onOpen={fieldOpener(h)} stashed={k === 'ir' && onIr.has(h.slug)} /> : <span />}
                        {a ? <GameCard e={a} align="right" onOpen={fieldOpener(a)} stashed={k === 'ir' && onIr.has(a.slug)} /> : <span />}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </>
      )}

      {/* The plain setter grid, now the FALLBACK ONLY: the board covers both
          sides of the lock since v0.237.0, but if it can't assemble (no
          matchup, no roster) this is still a working lineup editor rather
          than a blank screen. */}
      {!board && (
      <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
        {slotDefs.map((d, i) => {
          const auto = bb.has(d.slot);
          const my = effective.mine[d.slot];
          const their = effective.theirs[d.slot];
          // The spot as the commissioner built it: what it's CALLED, and — when
          // the name doesn't already say it — what it ACCEPTS. A custom label
          // ("Only NFC Players") hides eligibility entirely, which is exactly
          // when a manager needs the positions spelled out.
          const accepts = slotAcceptsLabel(d);
          return (
            <div key={d.slot} style={{ display: 'grid', gridTemplateColumns: '104px minmax(0, 1fr) 52px 52px minmax(0, 1fr)', alignItems: 'center', gap: 6, padding: '8px 12px', borderTop: i ? '1px solid var(--bd)' : 'none' }}>
              <div style={{ minWidth: 0 }}>
                <div className="mono" title={nameOf(d)} style={{ fontSize: 9.5, fontWeight: 700, color: auto ? 'var(--you)' : 'var(--dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(d)}{auto ? ' 🎯' : ''}</div>
                {accepts && <div className="mono" title={accepts} style={{ fontSize: 8, color: 'var(--faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{accepts}</div>}
              </div>
              {auto && !locked ? (
                <span className="mono" style={{ fontSize: 9.5, color: 'var(--faint)' }}>{sport !== 'nfl' ? 'BEST BALL — fills itself each night with your top scorer' : 'BEST BALL — fills itself with your top scorer'}</span>
              ) : !canEdit(d.slot) ? <PlayerCell slug={my} /> : (
                <button onClick={() => setPickerSlot(pickerSlot === d.slot ? null : d.slot)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: 0, color: 'inherit' }}>
                  {my ? <PlayerCell slug={my} /> : <span className="mono" style={{ fontSize: 10, color: 'var(--you)' }}>+ SET</span>}
                </button>
              )}
              <span className="mono" style={{ fontSize: 12.5, fontWeight: 800, textAlign: 'right', color: 'var(--you)' }}>{locked || my ? r1(pts(my, d.pos, d.slot)) : ''}</span>
              <span className="mono" style={{ fontSize: 12.5, fontWeight: 800, textAlign: 'right', color: 'var(--dim)' }}>{locked ? r1(pts(their, d.pos, d.slot)) : ''}</span>
              <div style={{ textAlign: 'right' }}>{locked && <PlayerCell slug={their} right />}</div>
            </div>
          );
        })}
      </div>
      )}
      {saveNote && <div className="mono" style={{ fontSize: 9.5, color: saveNote === 'saved' ? 'var(--faint)' : 'var(--warn, #c66)' }}>{saveNote === 'saved' ? (saving ? 'saving…' : '✓ lineup saved') : saveNote}</div>}

      {pickerSheets}

      {/* Bench, as chips — the FALLBACK's bench. The board draws its own with
          game lines, so this would otherwise be the same players twice. */}
      {!board && (
      <div style={card}>
        <div className="mono" style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--faint)', marginBottom: 8 }}>BENCH</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {bench.map((p) => (
            <span key={p.slug} className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10, border: '1px solid var(--bd)', borderRadius: 999, padding: '3px 9px' }}>
              {shortName(p.full)}<InjuryNow slug={p.slug} /> <span style={{ color: 'var(--faint)', fontSize: 8.5 }}>{p.pos}</span>
              {locked && <span style={{ color: 'var(--dim)', fontWeight: 700 }}>{r1(pts(p.slug))}</span>}
            </span>
          ))}
          {!bench.length && <span className="mono" style={{ fontSize: 10, color: 'var(--faint)' }}>everyone's starting</span>}
        </div>
      </div>
      )}

      {/* ▦ ALL FIELDS — the drip board's full-screen field grid, over classic's
          starters. Same component, so follow mode and the flip memory ride
          along for free. */}
      {fieldsOpen && matchup && (
        <FieldBoard week={matchup.week} entries={fieldEntries} scheduled={slate} onClose={() => setFieldsOpen(false)}
          onRefresh={() => void reloadLive.current?.()} />
      )}

      {/* ── ONE GAME'S FIELD + PLAY LOG, as a card over the board ──────────
          The picker's pattern exactly: backdrop, ✕, Escape. FieldGame is
          self-contained (loads and polls its own feed), so the card just
          hosts it. */}
      {fieldGame && matchup && (
        <div onClick={() => setFieldGame(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 70, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ ...card, width: '100%', maxWidth: 560, maxHeight: '86vh', overflowY: 'auto', padding: 14, boxShadow: '0 18px 50px rgba(0,0,0,0.55)' }}>
            <FieldGame week={matchup.week} team={fieldGame} onClose={() => setFieldGame(null)} />
          </div>
        </div>
      )}

      {adjusts.length > 0 && (
        <div style={card}>
          <div className="mono" style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--faint)', marginBottom: 6 }}>✏️ COMMISSIONER ADJUSTMENTS · {(adjWeek != null ? weekTitle(adjWeek) : "WEEK")}</div>
          {adjusts.map((a) => (
            <div key={a.slug} className="mono" style={{ fontSize: 10.5, lineHeight: 1.7 }}>
              <b>{a.name}</b> <span style={{ color: a.points > 0 ? 'var(--you)' : 'var(--warn)', fontWeight: 700 }}>{a.points > 0 ? '+' : ''}{r1(Number(a.points))}</span>
              <span style={{ color: 'var(--dim)' }}> — {a.note}</span>
            </div>
          ))}
          <div className="mono" style={{ fontSize: 8.5, color: 'var(--faint)', marginTop: 4 }}>Already included in each player's points above.</div>
        </div>
      )}
    </div>
  );
}
