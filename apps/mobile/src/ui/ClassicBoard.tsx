// CLASSIC (normie) league board, native (0157) — the app twin of web's
// src/screens/ClassicBoard.tsx. One weekly lineup, standard scoring, live
// totals; no windows, no metrics, no power-up chrome. Same logic, same
// storage: sealed_pick rows under the 'wk' pseudo-window, sealed at the
// week's first kickoff (matchup.lock_at), scored by core's classicPoints off
// the same live play stream, refreshed every 60s.
import { rememberedWeek, rememberWeek } from '@drip/core/data/viewWeek';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Pressable, RefreshControl, ScrollView, Text, View, PanResponder } from 'react-native';
import { leagueSlotDefs, leagueBestball, leagueGolfZeroPtsOf, slotAllows, isRetSlot, slotDisplayNames, slotAcceptsLabel, slotFilterLabel, planSpotMove, autoSlotPlan, slateAwareProj, CLASSIC_WIN, classicPoints, bestballFillBy, type ClassicPick, type ClassicScoring, type ClassicSlotDef, type SlotSpec } from '@drip/core/engine/classic';
import { setLeagueFlags, flagsLeague, setLeagueAdjustments, clearLeagueAdjustments, adjustmentsLeague } from '@drip/core/data/commish';
import { setLeagueScoring, parseScoring, scoringLeague } from '@drip/core/engine/leagueScoring';
import { setLeagueGolf } from '@drip/core/engine/golf';
import { setLeagueBullseye, clearLeagueBullseye, setBullseyeRoster, bullseyeConfigOf, dealBullseyeCard, cardsFromRows, ringLabel, type BullseyeConfig, type BullseyeCard } from '@drip/core/engine/bullseye';
import { setLeagueProjScoring, clearLeagueProjScoring, leagueCatalogOf, setLiveProjRate } from '@drip/core/engine/projScoring';
import { projFigure, buildMatchupBoard, gameFor, entryState, collegeEntryState, tbdKickLabel, compactKick, venueTeam, isPrimetime, isBye, slateChips, slateScores, slateSummary, lineupChipSummary, isRehearsalPool, type BoardEntry, type BoardSide, type SlateChip } from '@drip/core/engine/matchupBoard';
import { roofFor } from '@drip/core/data/stadiums';
import { injuryFor } from '@drip/core/data/injuries';
import { playRisk } from '@drip/core/engine/golfFloor';
import { slugMeta, normTeam, setSlugMetaOverrides, setSlugSleeperIds, stripSlugTag, liveTeamFor } from '@drip/core/data/slugMeta';
import { LIVE_SEASON } from '@drip/core/data/realPbp';
import { shortName } from '@drip/core/data/players';
import { collegeNameFor, boardTeamFor, isCollegeSlug } from '@drip/core/data/college';
import { SimStrip } from './SimStrip';
import { SportWeekPanel } from './SportWeekPanel';
import { SPORTS } from '@drip/core/sports/index';
import { sportGameFor, sportEntryState, sportKickLabel, sportOpponentLabel, sportToday, type SportSlateGame } from '@drip/core/sports/slate';
import { sportPeriod, sportNow } from '@drip/core/sports/league';
import { installSportMarket, sportWeekProjFor } from '@drip/core/sports/market';
import { normalizeScoring } from '@drip/core/sports/score';
import { setSportNames, sportNameFor, type Sport } from '@drip/core/sports/index';
import { sportSettingsOf, type SportLeagueSettings } from '@drip/core/sports/league';
import { headshot } from '@drip/core/data/media';
import { setLivePlays, liveRowsToPbp } from '@drip/core/data/realPbp';
import { setLiveGameFeed, feedRowsToWeek, gameFeedFor, feedClockLabel, fmtQuarterClock, groupFieldGames, type FieldBoardEntry } from '@drip/core/data/gameFeed';
import { setRuntimeSlate, boardWeekTitle, weekTitle, weekLabel } from '@drip/core/data/nflSlate';
import type { Pos, WindowId } from '@drip/core/types';
import { boardStatline } from '@drip/core/engine/sim';
import {
  myMatchup, defaultOpenWeek, leagueWeekRole, myPool, myPicks, savePicks, getRevealedPicks, matchupTeams,
  liveSlate, leagueStandings,
  leagueGameMode, bullseyeCard, sportLeagueGames, sportLeagueMarket, leagueMarket, installCollegeProjections, weekLivePlays, weekGameFeeds, friendlyError, playerFlags, leaguePoolExp, leaguePoolIds, leagueScoringGet, leagueTestLiveAt,
  type LiveMatchup, type PoolPlayer, type TeamInfo, type GameFeedRow,
  nativeRosters, loadLiveInjuries, ensureTeamByes, byeTag, playoffState, loadTeamOverrides, loadDepthChart,
  vampireState, feedingBell, bittenNotice, type VampireState,
} from '@drip/core/data/liveApi';
import type { PlayoffState } from '@drip/core/data/liveApi';
import { playoffTagFor, lastWeekFor } from '@drip/core/data/playoffTag';
import { boardStashSets, boardHeldBy, heldNow, boardOffRoster } from '@drip/core/data/copies';
import { useTheme, MONO, fsTight } from '../theme.native';
import { tap, commit } from './feedback';
import { Card, Chip, Display, Mono, PosPill } from './prims';
import { WeddingChip } from './WeddingChip';
import { requestTeamTab, requestVows, goLeagueRoom } from './leagueNav';
import { NoGame } from './NoGame';
import { InjuryNow } from './rosterGroup';
import { Overlay } from './Overlay';
import { VampireCard } from './LeagueExtras';
import { FieldView } from './FieldView';
import { FieldsList } from './FieldsList';
import { openPlayerCard } from './PlayerCardSheet';
import { ensureCollegeNames, collegeGamesInNflWeek, weekMatchups, getRevealedPicks as revealedPicksOf, matchupSeatUsers, seatUserIn, leaguePlayerAdjustments, leagueRosterIssues, leagueWeekProjections, type MatchupResult, type PlayerAdjustment, type WeekProjRow } from '@drip/core/data/liveApi';
import { matchupGrade, matchupGradeLabel, MATCHUP_BAND_COLOR, MATCHUP_BAND_WORD } from '@drip/core/data/weekProj';
import { matchupOrdinal, orderMatchups } from '@drip/core/data/matchupBrowse';
import { playerHelmetFace, helmetSize } from './HelmetFace';

/** ── THE WEEK'S SLATE, IN THE SCOREBOARD'S DEAD SPACE (v0.312.0) ───────────
 *  Founder: "the middle of the top is super empty. Maybe have the week's game
 *  slate with info and stats? In a chip you can select."
 *
 *  It is a FULL-WIDTH row rather than the literal centre column, because that
 *  column is ~90px between two team heads and a slate does not fit in it. The
 *  centre keeps what it is for (LIVE, the golf marker); the emptiness the card
 *  actually had is the band under the two totals, and that is what this fills.
 *
 *  Each chip carries what a generic scoreboard cannot: how many of THIS
 *  matchup's starters are in that game and what they are worth. A game neither
 *  side is in is dimmed rather than dropped — it was asked for as the week's
 *  slate, and hiding games would misrepresent the week. */
function SlateStrip({ chips, sel, onSel, locked }: {
  chips: SlateChip[]; sel: string | null; onSel: (k: string | null) => void; locked: boolean;
}) {
  const t = useTheme();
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
  return (
    <View style={{ paddingVertical: 4 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingRight: 8 }}>
        {chips.map((c) => {
          const mine = c.homeCount + c.awayCount > 0;
          const on = c.key === sel;
          const hasScore = c.homeScore !== null && c.awayScore !== null;
          return (
            <Pressable
              key={c.key}
              onPress={() => { tap(); onSel(on ? null : c.key); }}
              style={{
                paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7, minWidth: 84,
                borderWidth: 1, borderColor: on ? t.you : t.bd,
                backgroundColor: on ? `${t.you}22` : t.bg,
              }}>
              {/* No chip-wide opacity (v0.323.0) — see the web board: a game
                  nobody is in rendered at 45% with no numbers, which is how a
                  full slate came to read as matchup-only. The teams carry the
                  distinction; the SCORE stays at full strength either way. */}
              <Mono size={9} weight="700" tone={on ? 'you' : mine ? 'text' : 'dim'}>{`${c.away}@${c.home}`}</Mono>
              {hasScore ? (
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 1 }}>
                  <Mono size={9.5} weight="700">{`${c.awayScore}-${c.homeScore}`}</Mono>
                  <Mono size={7} tone={c.state === 'live' ? 'warn' : 'faint'}>{when(c)}</Mono>
                </View>
              ) : (
                <Mono size={7.5} tone={c.state === 'live' ? 'warn' : 'faint'} style={{ marginTop: 1 }}>{when(c)}</Mono>
              )}
              {mine && (
                <Mono size={8} tone="dim" style={{ marginTop: 2 }}>
                  {`${c.homePts.toFixed(1)} · ${c.awayPts.toFixed(1)}`}
                </Mono>
              )}
            </Pressable>
          );
        })}
      </ScrollView>
      {open && (
        <View style={{ marginTop: 8, borderTopWidth: 1, borderTopColor: t.bd, paddingTop: 7 }}>
          {/* The game first, always (v0.323.0) — the old panel opened a
              non-matchup game onto one sentence about the matchup. */}
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 7, marginBottom: 6 }}>
            <Mono size={9.5} weight="700">{`${open.away} @ ${open.home}`}</Mono>
            {open.homeScore !== null && open.awayScore !== null && (
              <Mono size={9.5} weight="700">{`${open.awayScore}-${open.homeScore}`}</Mono>
            )}
            <Mono size={8.5} tone={open.state === 'live' ? 'warn' : 'faint'}>{when(open)}</Mono>
          </View>
          {open.homeCount + open.awayCount === 0
            ? <Mono size={8.5} tone="faint">no starters from this matchup are in it</Mono>
            : (
              <View style={{ flexDirection: 'row', gap: 10 }}>
                {([['home', open.homePlayers], ['away', open.awayPlayers]] as const).map(([side, ps]) => (
                  <View key={side} style={{ flex: 1, minWidth: 0 }}>
                    <Mono size={7.5} tone="faint" style={{ marginBottom: 3 }}>
                      {side === 'home' ? 'YOURS' : 'THEIRS'}
                    </Mono>
                    {ps.length === 0
                      ? <Mono size={8.5} tone="faint">—</Mono>
                      : ps.map((e) => (
                          <View key={e.slug} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 6, paddingVertical: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1, minWidth: 0 }}>
                              <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 9, color: t.text, flexShrink: 1 }}>
                                {shortName(e.name)}
                              </Text>
                              <InjuryNow slug={e.slug} size={7} />
                            </View>
                            <Mono size={9} weight="700" tone="dim">
                              {(locked ? e.live : e.proj).toFixed(1)}
                            </Mono>
                          </View>
                        ))}
                  </View>
                ))}
              </View>
            )}
        </View>
      )}
    </View>
  );
}

/** One team in the scoreboard: crest, name, record + seed, and the headline
 *  number.
 *
 *  `mode`: 'live' — points. 'proj' — nothing has kicked off, so the projected
 *  total is the headline. 'hidden' — the opponent's lineup is sealed until
 *  kickoff (RLS, not shyness), so there is no number to show and a 0.00 would
 *  read as "they have nobody". */
function TeamHead({ side, align, mode }: { side: BoardSide; align: 'left' | 'right'; mode: 'live' | 'proj' | 'hidden' }) {
  const t = useTheme();
  const rec = side.record;
  const right = align === 'right';
  // BULLSEYE (v0.643.0): the headline is the RING total, the points beneath.
  const aim = side.aim;
  // UNDER BULLSEYE THE HEADLINE IS THE DISTANCE (v0.646.1, founder: "the
  // running score should be how far away from the target your team is with
  // + or - and the actual total smaller in parentheses").
  const pts = mode === 'proj' ? side.projected : side.live;
  // THE ZERO PENALTY (v0.648.0): the distance shown includes every no-show's
  // penalty, pushed in the direction the team is already off.
  const dist = aim ? (mode === 'proj' ? aim.projDist : aim.dist) : 0;
  const zeros = aim ? (mode === 'proj' ? aim.projZeros : aim.zeros) : 0;
  const off = aim ? (pts - aim.target > 0 ? dist : -dist) : 0;
  const big = mode === 'hidden' ? '—'
    : aim ? `${off > 0 ? '+' : off < 0 ? '−' : ''}${Math.abs(off).toFixed(1)}`
    : mode === 'proj' ? side.projected.toFixed(1) : side.live.toFixed(2);
  const sub = mode === 'hidden' ? 'sealed until kickoff'
    : aim ? `(${pts.toFixed(1)}${mode === 'proj' ? ' proj' : ''})`
    : mode === 'proj' ? 'projected' : side.projected.toFixed(1);
  // The penalties on their own short line (v0.648.1, founder: the subline
  // wrapped) — the total they cost, never a word that needs the width.
  const penLine = aim && zeros > 0 ? `🚫 −${(zeros * aim.penalty).toFixed(0)} penalt${zeros === 1 ? 'y' : 'ies'}` : null;
  return (
    <View style={{ flex: 1, alignItems: right ? 'flex-end' : 'flex-start', minWidth: 0 }}>
      <View style={{ flexDirection: right ? 'row-reverse' : 'row', alignItems: 'center', gap: 6 }}>
        {side.avatar
          ? <Image source={{ uri: side.avatar }} style={{ width: 22, height: 22, borderRadius: 4 }} />
          : <View style={{ width: 22, height: 22, borderRadius: 4, backgroundColor: t.bg, borderWidth: 1, borderColor: t.bd, alignItems: 'center', justifyContent: 'center' }}>
              <Mono size={9} tone="faint" weight="700">{(side.team || '?').charAt(0).toUpperCase()}</Mono>
            </View>}
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '700', color: t.text, flexShrink: 1 }}>{side.team}</Text>
      </View>
      {!!rec && (
        <Mono size={8} tone="faint" style={{ marginTop: 2 }}>
          {rec.wins}-{rec.losses}{rec.ties ? `-${rec.ties}` : ''}{rec.rank ? ` (#${rec.rank})` : ''}
        </Mono>
      )}
      <Display size={24} style={{ marginTop: 3 }}>{big}</Display>
      <Mono size={aim ? 10.5 : 8.5} weight={aim ? '700' : '400'} tone={mode === 'hidden' ? 'faint' : 'dim'} numberOfLines={1}>{sub}</Mono>
      {!!penLine && mode !== 'hidden' && <Mono size={9} tone="opp" weight="700" numberOfLines={1}>{penLine}</Mono>}
      {/* THE TARGET (v0.646.0, founder: "make the top 'aim x' into Target x
          and make the font larger and bold. We need that to be clear"). */}
      {!!aim && mode !== 'hidden' && <Mono size={12} tone="warn" weight="700" style={{ marginTop: 2 }}>{`🎯 Target ${aim.target}`}</Mono>}
      {!!aim && mode !== 'hidden' && aim.variant === 'slots' && <Mono size={8} tone="dim">{mode === 'proj' ? `score ${aim.projected.toFixed(1)} proj` : `score ${aim.live.toFixed(1)}`}</Mono>}
    </View>
  );
}

/** The centre slot marker: eligible positions as colour bands, plus the
 *  spot's REAL NAME under them.
 *
 *  The first cut truncated the name to four characters, which quietly
 *  destroyed the thing the commissioner had just built — "NFC Flex" became
 *  "NFC ", "Rookie Only" became "Rook". A custom label is a rule the league
 *  agreed on; it has to reach the board intact or the builder's label feature
 *  stops meaning anything once the games start. Positions are NAMED as well as
 *  coloured, since colour alone asks the reader to have memorised the palette. */
function SlotPill({ pos, label }: { pos: string[]; label: string }) {
  const t = useTheme();
  const posLine = pos.length > 1 ? pos.map((p) => (p === 'DEF' ? 'D/ST' : p)).join('/') : null;
  const first = t.pos[pos[0] as keyof typeof t.pos];
  return (
    <View style={{ width: 66, alignItems: 'center', gap: 2 }}>
      <View style={{ flexDirection: 'row', width: 40, height: 4, borderRadius: 3, overflow: 'hidden', borderWidth: 1, borderColor: t.bd }}>
        {pos.slice(0, 6).map((p) => (
          <View key={p} style={{ flex: 1, backgroundColor: t.pos[p as keyof typeof t.pos]?.bg ?? t.bg }} />
        ))}
      </View>
      <Text numberOfLines={2} style={{ fontFamily: MONO, fontSize: fsTight(8.5), fontWeight: '700', color: first?.fg ?? t.text, textAlign: 'center' }}>{label}</Text>
      {!!posLine && <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontFamily: MONO, fontSize: fsTight(7), color: t.faint, textAlign: 'center' }}>{posLine}</Text>}
    </View>
  );
}

/** The round portrait, with the team code as its fallback — a missing headshot
 *  costs the picture, never the row. Module level: it is used by BoardCell, the
 *  setter and the picker, and defining it inside the screen made React treat it
 *  as a new component type on every render. */
function Face({ slug, size = 26 }: { slug: string; size?: number }) {
  const t = useTheme();
  // Helmets draw 1.5× a photo's size (v0.713.5, founder: "Could probably make
  // the helmets a bit bigger in classic"): the art is a side view with air
  // around it, so at a photo's 24px it read small beside a three-line row.
  const helmet = playerHelmetFace(slug, helmetSize(size));
  if (helmet) return helmet;
  const uri = headshot(slug);
  return uri
    ? <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.bg }} />
    : (
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center' }}>
        <Mono size={7} tone="faint">{slugMeta(slug).team || '?'}</Mono>
      </View>
    );
}

/** A player on one side of a row, mirrored so both read outward from the pill.
 *  `onGame` makes the game line its own tap target — into the live field +
 *  play log for that NFL game — without stealing the row's picker tap. */
function BoardCell({ e, align, onGame, onName, empty }: {
  e: BoardEntry | null; align: 'left' | 'right'; onGame?: () => void;
  /** The NAME opens the player card (v0.283.0, founder). It is its own target
   *  so the row can stop being one big button: reading about a player and
   *  changing the spot he sits in are different intentions. */
  onName?: () => void;
  /** What an EMPTY cell shows (v0.563.1): a best-ball spot switched off by an
   *  illegal roster (0360) says so in the spot, not just in the banner. */
  empty?: React.ReactNode;
}) {
  const t = useTheme();
  const right = align === 'right';
  if (!e) return <View style={{ flex: 1 }}>{empty ?? <Mono size={10} tone="faint" style={{ textAlign: right ? 'right' : 'left' }}>Empty</Mono>}</View>;
  // NO PORTRAIT HERE, deliberately (founder, v0.241.0): a phone's board is a
  // dense mirrored list, and a face per side costs height for identity the name
  // already carries. The PICKER keeps its faces — that sheet exists to pick a
  // player out of a list, and it has the room. The web board keeps them too.
  //
  // The game line lives on this cell now rather than in a boxed sub-card below,
  // which is most of what made the rows tall.
  // A blank game line reads as a rendering fault, so an unplaceable player
  // says so rather than showing nothing (and rather than claiming a bye).
  // THE STATS ARE THE LINE ONCE THE BALL IS LIVE (v0.368.4, founder: "once
  // the game starts we don't really need the game info. just the player
  // stats"): kickoff + opponent before the whistle, the statline after —
  // "Final" keeps its one word because done-vs-playing still decides whether
  // to keep watching. The clock and score live one tap away in the field.
  const bye = e.opponent === 'BYE';
  const started = !bye && e.state !== 'pre';
  const line = gameLineOf(e);
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      {onName ? (
        <Pressable hitSlop={6} onPress={() => { tap(); onName(); }} style={{ alignSelf: right ? 'flex-end' : 'flex-start' }}>
          <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '700', color: e.state === 'done' ? t.dim : t.text, textAlign: right ? 'right' : 'left' }}>{e.name}</Text>
        </Pressable>
      ) : (
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '700', color: e.state === 'done' ? t.dim : t.text, textAlign: right ? 'right' : 'left' }}>{e.name}</Text>
      )}
      <Text numberOfLines={1} style={{ fontSize: 9, marginTop: 1, color: t.faint, textAlign: right ? 'right' : 'left' }}>
        <Text style={{ color: t.pos[e.pos as keyof typeof t.pos]?.fg ?? t.dim, fontWeight: '700' }}>{e.pos}</Text>
        {(e.team || collegeNameFor(e.slug)?.school) ? ` · ${e.team || collegeNameFor(e.slug)?.school}` : ''}
        {/* v0.712.4: the bye week beside the team, Sleeper's "CLE (11)". */}
        {e.team ? byeTag(e.team) : ''}
        {e.injury ? <Text style={{ color: t.warn, fontWeight: '700' }}>{` ${e.injury}`}</Text> : null}
        {/* v0.730.12: dropped, still on the matchup (he played for them, or his pick holds the spot) */}
        {e.offRoster ? <Text style={{ color: t.warn, fontWeight: '700' }}>{' · OFF ROSTER'}</Text> : null}
      </Text>
      {/* Venue/night marks ride only the pre-kick line — game info, and the
          founder's cut applies to all of it. Three lines once started, so
          the whole compact statline fits a phone cell without ellipsing the
          INT/sk tail a manager goes looking for. */}
      {onGame ? (
        <Pressable hitSlop={6} onPress={() => { tap(); onGame(); }} style={{ alignSelf: right ? 'flex-end' : 'flex-start' }}>
          <Text numberOfLines={started ? 3 : 1} style={{ fontSize: fsTight(8.5), marginTop: 1, color: t.you, textAlign: right ? 'right' : 'left' }}>
            {right ? `▸ ${line}${started ? '' : roofMark(e)}` : `${line}${started ? '' : roofMark(e)} ▸`}
          </Text>
        </Pressable>
      ) : (
        <Text numberOfLines={started ? 3 : 1} style={{ fontSize: fsTight(8.5), marginTop: 1, color: bye ? t.warn : t.faint, textAlign: right ? 'right' : 'left' }}>
          {`${line}${started ? '' : roofMark(e)}`}
        </Text>
      )}
    </View>
  );
}

/** The game line under a name — the board's cell and the picker's row say
 *  the same thing about the same man (v0.639.0): "BYE", the statline once
 *  the ball is live, and kickoff + opponent before it. */
function gameLineOf(e: BoardEntry): string {
  const bye = e.opponent === 'BYE';
  const started = !bye && e.state !== 'pre';
  return bye ? 'BYE'
    // "Final · In progress" (v0.614.2, founder's screenshot of two college
    // players): the statline is null while a man has no counted play, and
    // once his game is final that is "no stats", not "in progress". The web
    // board already prints the dash; the app said both words at once.
    : started ? `${e.state === 'done' ? 'Final · ' : ''}${e.statline ?? (e.state === 'done' ? '—' : 'In progress')}`
    // OPPONENT FIRST (v0.712.4, founder beside a Sleeper screenshot: "make
    // sure the opponent is visible"). Kickoff-then-opponent ran out of cell
    // at "Sun, 9:30 AM vs H…"; the time is what may ellipsize now.
    : ([e.opponent, e.kickoff].filter(Boolean).join(' · ') || 'no game listed');
}

/** The game-line markers, as text so they cost no layout: 🏟 roofed, ☾ night. */
function roofMark(e: BoardEntry): string {
  const roofed = e.roof && e.roof !== 'open';
  return `${roofed ? ' \u{1F3DF}' : ''}${e.primetime ? ' \u263E' : ''}`;
}

/** The figure on a row: points once the ball is live, the projection before it.
 *  No "proj" label — the founder wanted the number alone — and since v0.730.22
 *  the projection in parentheses, "(13.4)": colour alone did not tell it from a
 *  final ("I cannot tell what is real and what is projected score"). */
function scoreOf(e: BoardEntry | null): string {
  if (!e) return '—';
  return e.state === 'pre' ? projFigure(e.proj) : e.live.toFixed(2);
}

/** The row score column: six mono chars, "(21.1)" or "21.40", at 12.5
 *  (~13.5 after fs) with a little air — 42 wrapped the projection. */
const SCORE_W = 52;

const ZERO = { games: 1, passYds: 0, passTds: 0, ints: 0, carries: 0, rushYds: 0, rushTds: 0, targets: 0, receptions: 0, recYds: 0, recTds: 0, ppr: 0 };
const mkPlayer = (slug: string) => {
  const m = slugMeta(slug);
  return { id: slug, name: slug, full: slug, pos: m.pos, team: m.team, stats: { ...ZERO } };
};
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
const r1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
/** "Sun 9:30a", "Sun 1p" — core's compactKick (v0.713.8): the game line fits whole. */
const fmtKick = compactKick;
/** "Q2 8:41" — the play log's clock column, now core's one formatter
 *  (fmtQuarterClock, v0.368.0) so the row clocks and the log can't drift. */
const fmtQClock = fmtQuarterClock;

export function ClassicBoard({ userId, leagueId, rosterId, variant = 'match', fallback }: {
  userId: string; leagueId: string; rosterId: number;
  /** 'team' (v0.657.0): only MY lineup, for the Team tab — week arrows, the
   *  spots as buttons, a projection on every row. */
  variant?: 'match' | 'team';
  /** What the Team tab shows when there is no lineup to draw (no schedule
   *  built, a failed read): its old read-only fit. */
  fallback?: React.ReactNode;
}) {
  const t = useTheme();
  const [state, setState] = useState<'loading' | 'ready' | 'none' | 'error'>('loading');
  const [err, setErr] = useState<string | null>(null);
  const [matchup, setMatchup] = useState<LiveMatchup | null>(null);
  const [ppr, setPpr] = useState(1);
  const [scoring, setScoring] = useState<Record<string, number>>({});
  const [roster, setRosterCfg] = useState<Record<string, number>>({});
  const [flagsVer, setFlagsVer] = useState(0);
  const [bestball, setBestball] = useState<string[]>([]);
  // Golf as REACT state as well as an engine install: the board has to SAY so
  // on screen, because a total that means the opposite of what it looks like
  // is the one thing this screen must never let happen.
  const [golf, setGolf] = useState(false);
  // BULLSEYE (v0.643.0): the setting once the card is installed.
  const [bullseye, setBullseye] = useState<BullseyeConfig | null>(null);
  const [sport, setSport] = useState<Sport>('nfl');
  const [sportSettings, setSportSettings] = useState<SportLeagueSettings | null>(null);
  // THE SPORT'S OWN SLATE (v0.625.0) — the web twin's: the period's games.
  const [sportGames, setSportGames] = useState<SportSlateGame[]>([]);
  const vocab = SPORTS[sport].vocab;
  // THE SPORT MARKET (v0.627.0): the rows project this week's remaining games.
  const [marketVer, setMarketVer] = useState(0);
  useEffect(() => {
    if (sport === 'nfl' || !sportSettings) return;
    let alive = true;
    sportLeagueMarket(leagueId).then((m) => {
      if (!alive || !m?.ok) return;
      installSportMarket(SPORTS[sport], normalizeScoring(SPORTS[sport], sportSettings.scoring), m);
      setMarketVer((v) => v + 1);
    }).catch(() => {});
    return () => { alive = false; };
  }, [leagueId, sport, sportSettings]);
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
  const [playsAt, setPlaysAt] = useState(0);
  const [pickerSlot, setPickerSlot] = useState<string | null>(null);
  // THE BENCH'S ⇄ (v0.640.1): the bench player a spot is being chosen FOR.
  const [benchPick, setBenchPick] = useState<string | null>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  // ▦ FIELDS (v0.270.0): the all-fields sheet, and one game's field + play log
  // (opened from a tapped game line). gameFeeds is state — not just the module
  // cache — because setLiveGameFeed writes a map React cannot see; the row
  // count here is what ties the fields to a re-render when the feeds land.
  const [fieldsOpen, setFieldsOpen] = useState(false);
  // The lineup is a card over the board since v0.321.0 — see the web board's
  // note. On a phone it is the change that matters most: twelve spots with two
  // game cards each, plus both benches, was most of the screen.
  const [slateOpen, setSlateOpen] = useState(false);
  const [fieldGame, setFieldGame] = useState<string | null>(null); // team abbr locating the game
  const [gameFeeds, setGameFeeds] = useState<GameFeedRow[]>([]);
  const [selGame, setSelGame] = useState<string | null>(null);
  // MATCHUP BOARD inputs (v0.229.0) — same three optional reads the web board
  // takes. Each degrades to a quieter row, never to a blank board.
  const [slate, setSlate] = useState<{ home: string; away: string; kickoff?: string | null }[]>([]);
  const [records, setRecords] = useState<Record<number, { wins: number; losses: number; ties: number; rank: number }>>({});
  const [avatars, setAvatars] = useState<{ me: string | null; opp: string | null }>({ me: null, opp: null });
  // ── WALKING THE SEASON (v0.299.1) ─────────────────────────────────────────
  // null = whatever week the league is on. A number is a week asked for, by
  // the arrows or by a swipe.
  // The week the league's other screen was on, if any (v0.666.2): the Team
  // page and the matchup open on the same week and follow each other.
  const [weekWanted, setWeekWantedRaw] = useState<number | null>(() => rememberedWeek(leagueId));
  const setWeekWanted = (w: number | null) => { rememberWeek(leagueId, w); setWeekWantedRaw(w); };
  const [lastRegWeek, setLastRegWeek] = useState<number | null>(null);
  /** The bracket (v0.744.0): labels a playoff game and lets the stepper reach it. */
  const [playoffs, setPlayoffs] = useState<PlayoffState | null>(null);
  // ── EVERY MATCHUP IN THE LEAGUE (v0.424.0, founder: "a chip that goes to
  //    the next matchup for that week") ─────────────────────────────────────
  // `viewRid` is the seat on the LEFT of the board; null is mine. Everything
  // below that used to read the `rosterId` prop reads `seat`, so a rival pair
  // renders through the same path — its lineup read from the league-readable
  // classic picks (0178) rather than myPicks — and editing is off while the
  // seat isn't mine. `seatUser` is the account in that seat, what the poll
  // splits revealed rows by.
  const [viewRid, setViewRid] = useState<number | null>(null);
  const seat = viewRid ?? rosterId;
  const browsing = seat !== rosterId;
  const [seatUser, setSeatUser] = useState<string | null>(userId);
  const [weekList, setWeekList] = useState<MatchupResult[]>([]);
  // THE MATCHUP SWITCHER (v0.434.2). Founder: "We need switch between
  // matchups on the classic matchup view in the app." The ▸ chip stepped
  // the ring one pair at a time; now it opens the week as a list — every
  // pair, its score, MINE and VIEWING marked — and one tap lands on any of
  // them. Team names for every seat in the week are read once per week.
  const [ringOpen, setRingOpen] = useState(false);
  const [ringNames, setRingNames] = useState<Record<number, TeamInfo>>({});
  useEffect(() => {
    const ids = [...new Set(weekList.flatMap((m) => [m.home_roster_id, m.away_roster_id]))];
    if (!ids.length) { setRingNames({}); return; }
    let alive = true;
    matchupTeams(leagueId, ids).then((tm) => { if (alive) setRingNames(tm); }).catch(() => {});
    return () => { alive = false; };
  }, [leagueId, weekList]);
  const ringGo = (m: MatchupResult) => {
    const mine = m.home_roster_id === rosterId || m.away_roster_id === rosterId;
    setViewRid(mine ? null : m.home_roster_id);
    setRingOpen(false);
  };
  useEffect(() => { setViewRid(null); }, [leagueId, rosterId]);
  // 🧪 LIVE TEST — non-null marks a sandbox; the rehearsal feed then drives
  // per-player state (see simTeams below).
  const [testLive, setTestLive] = useState<number | null>(null);
  // THE WEEK THIS SEAT SITS OUT (v0.364.0) — held apart from `matchup` so the
  // stepper keeps an anchor to walk from. Before this, `state = 'none'`
  // returned above the header and stranded whoever stepped onto their bye.
  const [byeWeek, setByeWeek] = useState<number | null>(null);
  // The live injury report is a module cache React can't see; this redraws.
  const [injuryVer, setInjuryVer] = useState(0);
  // 🪓 The week the guillotine took THIS seat (0272), null while it lives.
  const [chopped, setChopped] = useState<number | null>(null);
  // 🧛 THE FEEDING BELL (v0.382.0, founder: "you won! time to feed!"). The win
  // HAPPENS here on the matchup view, but the bite lives in the LEAGUE tab —
  // so a fresh, unfed win rings a banner on this board. One probe answers
  // `vampire:false` for every other format and the poll never starts.
  const [vamp, setVamp] = useState<VampireState | null>(null);
  // Tap the bell to feed (v0.382.1, founder): the steal card in a sheet, right
  // here — no hunting through the LEAGUE tab with the blood cooling.
  const [feedOpen, setFeedOpen] = useState(false);
  const [vampVer, setVampVer] = useState(0);

  useEffect(() => {
    (async () => {
      try {
        setState('loading'); setErr(null);
        // OPEN ON THE WEEK BEING PLAYED (v0.407.0) — the web twin. null
        // weekWanted meant "whatever week the league is on" in the comment and
        // "the league's first week, for ever" in the call, on both hosts.
        const wk = weekWanted ?? await defaultOpenWeek(leagueId).catch(() => null);
        const m = await myMatchup(leagueId, seat, wk ?? undefined);
        if (!m) {
          // No row for this seat is either a BYE or a schedule nobody has
          // built, and only the league-wide view knows which (0247).
          const role = wk == null ? 'unbuilt'
            : await leagueWeekRole(leagueId, seat, wk).catch(() => 'unbuilt');
          // The ring is still there from a bye — the ▸ chip is the way in.
          if (wk != null) weekMatchups(leagueId, wk).then(setWeekList).catch(() => {});
          if (role === 'bye') { setByeWeek(wk); setState('ready'); return; }
          setState('none'); return;
        }
        setByeWeek(null);
        setMatchup(m);
        weekMatchups(leagueId, m.week).then(setWeekList).catch(() => {});
        nativeRosters(leagueId).then((rows) => {
          // COPIES (0500): only this matchup's two teams, my copy first.
          const sets = boardStashSets(rows, [m.home_roster_id, m.away_roster_id], seat);
          setStashed(sets.stashed);
          setOnIr(sets.onIr);
          setHeldBy(boardHeldBy(rows, [m.home_roster_id, m.away_roster_id]));
          setStashReady(true);
        }).catch(() => {});
        leagueGameMode(leagueId).then(async (gm) => {
          // GOLF (v0.303.0) rides the same load: a league setting the engine
          // reads at scoring time, installed like the scoring adjustments.
          if (gm.ok) { if (gm.ppr != null) setPpr(Number(gm.ppr)); setBestball(leagueBestball(gm)); setScoring(gm.scoring ?? {}); setRosterCfg(gm.roster ?? {}); setSlotsSpec(gm.slots ?? null); setLeagueGolf(gm.golf === true, leagueGolfZeroPtsOf(gm)); setGolf(gm.golf === true); }
          // BULLSEYE (v0.643.0): the setting from the mode, the week's card
          // from the table — else dealt here from the same seed.
          if (gm.ok) {
            const cfg = gm.mode === 'classic' ? bullseyeConfigOf(gm) : null;
            if (!cfg) { setLeagueBullseye(null, null); setBullseye(null); }
            else {
              const slots = leagueSlotDefs(gm), catalog = leagueCatalogOf(gm);
              const dealt = dealBullseyeCard(leagueId, m.week, slots, catalog);
              // PER-TEAM deal (v0.645.0): a card for each side of this matchup.
              const rids = cfg.deal === 'team' ? [m.home_roster_id, m.away_roster_id] : [];
              const dealtFor = (rid: number): BullseyeCard => dealBullseyeCard(leagueId, m.week, slots, catalog, rid);
              const install = (pub: ReturnType<typeof cardsFromRows> | null) => {
                const cards: Record<number, BullseyeCard> = {};
                for (const rid of rids) cards[rid] = pub?.cards[rid] ?? dealtFor(rid);
                setLeagueBullseye(cfg, pub?.card ?? dealt, cards); setBullseye(cfg);
              };
              bullseyeCard(leagueId, m.week)
                .then((c) => install(c.ok ? cardsFromRows(c.card) : null))
                .catch(() => install(null));
            }
          }
          // A SPORT LEAGUE (0426) draws its week from locked slot-days.
          if (gm.ok) {
            setSport(gm.sport ?? 'nfl'); setSportSettings(gm.sport && gm.sport !== 'nfl' ? sportSettingsOf({ sport: gm.sport_settings }) : null);
            const ss = gm.sport && gm.sport !== 'nfl' ? sportSettingsOf({ sport: gm.sport_settings }) : null;
            const per = ss ? sportPeriod(m.week, ss.period_start) : null;
            if (per) sportLeagueGames(leagueId, per.from, per.to).then((g) => setSportGames(g ?? [])).catch(() => {});
            if (ss) setLastRegWeek(300 + ss.weeks);
          }
          // A spot with a tenure window (0172) needs years_exp from league_pool.
          // Awaited rather than fired-and-forgotten so the auto-slot below can't
          // run against an empty tenure map and leave every filtered spot blank.
          if (gm.ok && (gm.slots ?? []).some((s) => s.min_exp != null || s.max_exp != null)) {
            try { setExpMap(await leaguePoolExp(leagueId)); } catch { return; }
          }
          if (gm.ok) setSetupReady(true);
        }).catch(() => {});
        // Flag rules (0144) bite classic scoring (bonus_mult / bonus_pts) and
        // the best-ball fill (no_start) — same cache the drip screens keep.
        playerFlags(leagueId).then((f) => {
          if (Array.isArray(f)) { setLeagueFlags(leagueId, f); setFlagsVer((v) => v + 1); }
        }).catch(() => {});
        // SCOPED rules (0145) reach classic as of v0.277.0 — classicPoints
        // reads them, so the board installs the league's before it scores
        // anything, or it draws numbers the worker doesn't. flagsVer is the
        // shared recompute signal: both are module caches React can't see.
        leagueScoringGet(leagueId).then((sc) => {
          if (sc?.ok) { setLeagueScoring(parseScoring(sc), leagueId); setFlagsVer((v) => v + 1); }
        }).catch(() => {});
        const oppRoster = m.home_roster_id === seat ? m.away_roster_id : m.home_roster_id;
        // THE LIVE INJURY REPORT (v0.299.1). This screen had never loaded it —
        // `injuryFor` was answering out of the BAKED 2025 report, so one player
        // wore last year's Q and everybody else wore nothing.
        loadLiveInjuries(m.week).then((n) => { if (n) setInjuryVer((v) => v + 1); }).catch(() => {});
        // v0.712.4: the season's bye weeks, for the "(8)" beside each team.
        ensureTeamByes().then((ok) => { if (ok) setInjuryVer((v) => v + 1); }).catch(() => {});
        // The last regular-season week, for the stepper's far end.
        leagueTestLiveAt(leagueId).then(setTestLive).catch(() => setTestLive(null));
        // v0.744.0: …or later, to this seat's last bracket / consolation game.
        playoffState(leagueId).then((ps) => {
          setPlayoffs(ps ?? null);
          const last = lastWeekFor(ps, seat);
          if (last != null) setLastRegWeek(last);
        }).catch(() => {});
        liveSlate(m.week, String(LIVE_SEASON)).then((sl) => {
          setSlate(sl);
          // v0.413.0 — the web twin: nflSlate derives a week's fixtures from
          // the runtime slate, and this screen had never installed one.
          if (sl.length) setRuntimeSlate(m.week, sl.map((g) => ({
            away: g.away, home: g.home, aScore: 0, hScore: 0,
            win: g.win as WindowId, kickoff: g.kickoff ? Date.parse(g.kickoff) : undefined,
          })));
        }).catch(() => {});
        leagueStandings(leagueId).then((rows) => {
          const map: Record<number, { wins: number; losses: number; ties: number; rank: number }> = {};
          (Array.isArray(rows) ? rows : []).forEach((row, i) => {
            map[row.roster_id] = { wins: row.wins, losses: row.losses, ties: row.ties, rank: i + 1 };
          });
          setRecords(map);
          // 🪓 THE BLADE (0272). Standings were already loaded here for the
          // records; they now carry the week the guillotine took each seat, so
          // a chopped manager can be TOLD instead of finding an empty lineup
          // under a normal-looking board.
          const me = (Array.isArray(rows) ? rows : []).find((row) => row.roster_id === rosterId);
          setChopped(me?.eliminated ?? null);
        }).catch(() => {});
        const teamsP = matchupTeams(leagueId, [seat, oppRoster]);
        teamsP.then((tm: Record<number, TeamInfo>) => {
          setAvatars({ me: tm[seat]?.avatar ?? null, opp: tm[oppRoster]?.avatar ?? null });
          setNames({ me: tm[seat]?.team_name || (browsing ? 'HOME' : 'YOU'), opp: tm[oppRoster]?.team_name || (browsing ? 'AWAY' : 'OPPONENT') });
        }).catch(() => {});
        // The worker's player→team drift (0142) must be in its cache BEFORE the
        // overlay below resolves a single team — this board never loaded it at
        // all, so a post-bake mover fell to the directory's answer. Never throws.
        await loadTeamOverrides();
        // 0293 — the depth chart the projected box prefers before kickoff.
        await loadDepthChart().catch(() => 0);
        // A browsed seat's lineup comes off the league-readable classic picks
        // (0178), keyed by the account in that seat; mine still comes from
        // myPicks, which also carries the per-spot seal.
        // A CPU seat has no member account; its rows are its agent's (0522).
        const vu = browsing ? ((await teamsP.catch(() => ({} as Record<number, TeamInfo>)))[seat]?.user_id
          ?? seatUserIn(await matchupSeatUsers(m.id), seat)) : userId;
        setSeatUser(vu);
        const [pl, pk] = await Promise.all([myPool(leagueId, m.week, seat),
          browsing ? revealedPicksOf(m.id).then((rows) => rows.filter((p) => vu != null && p.app_user_id === vu)) : myPicks(m.id, userId)]);
        setPool(pl);
        // The league's OWN roster meta beats the bake (0200.1): a 2026 rookie
        // the baked slug map has never heard of otherwise resolves to WR with
        // an EMPTY team — which reads as a bye on the board and scores as a WR
        // in classicPoints. The pool row knows his real position and team.
        // THE LIVE TEAM (v0.388.5): the overlay is what every slugMeta consumer on
        // this board reads, so it carries the current team — override, directory,
        // then the row — not whatever team the pool row was seeded with.
        setSlugMetaOverrides(pl.map((x) => ({ slug: x.slug, pos: x.pos, team: liveTeamFor(x.slug, x.team, LIVE_SEASON) })));
        setSportNames(pl.map((x) => ({ slug: x.slug, full: x.full, team: x.team })));
        // …but a roster blob carries no IDENTITY, and the IDP bake is keyed by
        // one: three of its 963 slugs name two different men. `league_pool_ids`
        // (0205) is the map that tells them apart, and it exists for this.
        // Best-effort — a Sleeper-mirror league has no native pool and answers
        // with an empty map, which costs nothing and resolves the other 960.
        leaguePoolIds(leagueId).then((r2) => setSlugSleeperIds(r2?.ids ?? {})).catch(() => {});
        // College players are ESPN ids until the league's names are in (v0.556.4).
        ensureCollegeNames(leagueId, pl.map((x) => x.slug)).then((got) => { if (got) setFlagsVer((v) => v + 1); }).catch(() => {});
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, leagueId, rosterId, seat, weekWanted]);

  // THE WEEK IS UNDERWAY — presentation only (live scores rather than
  // projections, the win bar, the best-ball fill). Since 0178 it is NOT
  // permission to edit: a classic lineup locks one player at a time, at his own
  // kickoff, so editability is the per-row `canEdit` below. Read off the
  // SLATE's first kickoff, not matchup.lock_at, which is deliberately an hour
  // early — "nothing locks before kick off" includes not calling the week live
  // before it is.
  const firstKick = useMemo(() => {
    const ks = slate.map((g) => (g.kickoff ? Date.parse(g.kickoff) : NaN)).filter(Number.isFinite);
    return ks.length ? Math.min(...ks) : null;
  }, [slate]);
  const locked = Object.values(sealedSlots).some(Boolean)
    || (matchup?.status != null && matchup.status !== 'scheduled')
    || (firstKick != null && firstKick <= nowTs);
  useEffect(() => {
    const id = setInterval(() => setNowTs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // The bell's poll — 20s, the vampire card's cadence, so a SIM'd win rings
  // while the founder watches. Vampire leagues only: the first probe decides
  // whether the interval exists at all.
  useEffect(() => {
    let stop = false; let id: ReturnType<typeof setInterval> | null = null;
    const probe = async () => {
      const r = await vampireState(leagueId).catch(() => null);
      if (!stop) setVamp(r?.vampire ? r : null);
      return r?.vampire === true;
    };
    void probe().then((isVamp) => {
      if (!stop && isVamp) id = setInterval(() => void probe(), 20_000);
    });
    return () => { stop = true; if (id) clearInterval(id); };
    // vampVer: bumped when the feed sheet closes, so a done bite clears the
    // bell NOW instead of on the next 20s tick.
  }, [leagueId, vampVer]);
  const bell = useMemo(() => feedingBell(vamp, rosterId), [vamp, rosterId]);
  // 🩸 The other side of the bite (v0.386.0): this seat was fed on.
  const bitten = useMemo(() => bittenNotice(vamp, rosterId), [vamp, rosterId]);

  // The opponent's lineup + roster + the week's live plays. Since 0178 a
  // classic league's lineups are OPEN — sealed_pick's policy hands them over
  // sealed or not — so this runs from the moment the screen opens.
  // PULL TO REFRESH (v0.345.1) — the drip board got this in v0.344.4 and the
  // classic board had the identical gap: no RefreshControl, so the gesture
  // only bounced the list while the 60s poll decided when you saw fresh
  // numbers. Reaches the CURRENT load via ref so a pull refreshes in place
  // instead of remounting the board; a failed pull keeps what's on screen.
  const loadRef = useRef<(() => Promise<void>) | null>(null);
  // The roster-legality check rides the same pull (v0.563.1) — see issuesRef.
  const issuesRef = useRef<(() => Promise<void>) | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const onPullRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await Promise.all([loadRef.current?.(), issuesRef.current?.()]); } catch { /* keep prior */ }
    setRefreshing(false);
  }, []);

  useEffect(() => {
    if (!matchup) return;
    let stop = false;
    // Best ball fills from the opponent's FULL roster, so fetch it once.
    const oppRoster = matchup.home_roster_id === seat ? matchup.away_roster_id : matchup.home_roster_id;
    // The opponent's ROSTER, always — not just in best-ball leagues. Since
    // v0.248.0 an unmanaged seat (no app_user_id, so sealed_pick has nowhere to
    // store a lineup) fields its best projected lineup from its roster, and
    // without this the board would show that seat empty while the resolver
    // scored it. In the founder's own leagues that is seven seats in eight.
    myPool(leagueId, matchup.week, oppRoster).then((p) => { if (!stop) { setOppPool(p); ensureCollegeNames(leagueId, p.map((x) => x.slug)).then((got) => { if (got && !stop) setFlagsVer((v) => v + 1); }).catch(() => {}); setSlugMetaOverrides(p.map((x) => ({ slug: x.slug, pos: x.pos, team: liveTeamFor(x.slug, x.team, LIVE_SEASON) }))); setSportNames(p.map((x) => ({ slug: x.slug, full: x.full, team: x.team }))); } }).catch(() => {});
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
        // exclusivity rule as the drip board: a live week must never fall
        // through to baked 2025 drives, which would draw a plausible, wrong
        // field. Empty rows install an empty overlay, deliberately.
        setLiveGameFeed(matchup.week, feedRowsToWeek(gf));
        setGameFeeds(gf);
        setPlaysAt(Date.now());
      } catch { /* transient — next tick retries */ }
    };
    void load();
    loadRef.current = load;
    // A rehearsal moves at hundreds of times real time — the production minute
    // cadence reads as a dead board there (founder: "scoring is not flowing
    // through in the app"; at 600× the whole live window fits inside one 60s
    // gap). 10s under LIVE TEST, the usual 60s outside — the web twin's rule.
    const id = setInterval(() => { void load(); }, testLive != null ? 10_000 : 60_000);
    return () => { stop = true; clearInterval(id); loadRef.current = null; };
  }, [matchup, userId, leagueId, seat, seatUser, testLive]);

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
  useEffect(() => {
    let alive = true;
    leagueMarket(leagueId).then((m) => {
      if (alive && m?.proj && Object.keys(m.proj).length) { setLiveProjRate(m.proj); setProjVer((v) => v + 1); }
    }).catch(() => {});
    return () => { alive = false; };
  }, [leagueId]);

  // College players' projections (0373) for this matchup's week — their
  // per-game lines and who has a game — so the board prices them like anyone.
  const projWeek = matchup?.week ?? null;
  useEffect(() => {
    if (projWeek == null) return;
    let alive = true;
    installCollegeProjections(projWeek).then((n) => { if (alive && n) setProjVer((v) => v + 1); }).catch(() => {});
    return () => { alive = false; };
  }, [projWeek]);
  // THE WEEK'S MATCHUP ROWS (v0.639.0) and the season's defense-vs-position
  // table (v0.639.1, 0443), for the picker's grade: each candidate's
  // opponent, and what that defense concedes to his position. One read per
  // week (the player card reads the same RPC per open); a miss leaves both
  // empty and the picker simply shows no grade.
  const [wk, setWk] = useState<{ rows: Record<string, WeekProjRow>; dvp: Record<string, Record<string, number>> }>({ rows: {}, dvp: {} });
  useEffect(() => {
    if (projWeek == null) { setWk({ rows: {}, dvp: {} }); return; }
    let alive = true;
    leagueWeekProjections(leagueId, projWeek)
      .then((r) => { if (alive) setWk({ rows: r?.rows ?? {}, dvp: r?.def_vs_pos ?? {} }); })
      .catch(() => { if (alive) setWk({ rows: {}, dvp: {} }); });
    return () => { alive = false; };
  }, [leagueId, projWeek]);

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
  // Both module caches now name the league they hold, so the board can ask
  // rather than assume. flagsVer is the recompute signal both installs bump.
  const rulesReady = useMemo(() => {
    void flagsVer;
    return scoringLeague() === leagueId && flagsLeague() === leagueId && (matchup == null || adjustmentsLeague() === leagueId);
  }, [flagsVer, leagueId, matchup]);
  // THE COMMISSIONER'S ADJUSTMENTS (0355) — the web twin's comment applies: a
  // week-scoped module cache classicPoints reads, reloaded with the week,
  // cleared on exit, and installed empty when the load fails.
  const [adjusts, setAdjusts] = useState<PlayerAdjustment[]>([]);
  const adjWeek = matchup?.week;
  useEffect(() => {
    if (adjWeek == null) return;
    let alive = true;
    const install = (rows: PlayerAdjustment[]) => {
      if (!alive) return;
      setLeagueAdjustments(leagueId, rows); setAdjusts(rows); setFlagsVer((v) => v + 1);
    };
    leaguePlayerAdjustments(leagueId, adjWeek).then((r) => install(r?.ok ? r.adjustments ?? [] : [])).catch(() => install([]));
    return () => { alive = false; };
  }, [leagueId, adjWeek]);
  // THE ROSTER HAS TO BE LEGAL (0360) — the web twin's comment applies: which
  // teams are illegal right now, refreshed every minute.
  const [issues, setIssues] = useState<Record<string, string>>({});
  // BEST BALL GOES OFF ONLY FOR A REAL OVERFLOW (0523, v0.733.1): a stash
  // problem (a healed IR player) still freezes the lineup, but best ball keeps
  // filling from the active roster. Falls back to `issues` before 0523.
  const [bbOff, setBbOff] = useState<Record<string, unknown>>({});
  // RE-ASKED ON DEMAND (v0.563.1, founder: "have that fix on a legal roster
  // when you pull to refresh or revisit the matchup view"). The matchup view
  // remounts on a revisit, so it asks on mount; a pull-to-refresh asks again
  // (issuesRef), and so does the app coming back to the foreground — a
  // manager who just fixed the roster on MY TEAM shouldn't wait out the minute.
  useEffect(() => {
    let alive = true;
    const get = () => leagueRosterIssues(leagueId).then((r) => { if (alive && r?.ok) setIssues(r.issues ?? {}); setBbOff(r.bestball_off ?? r.issues ?? {}); }).catch(() => {});
    void get();
    issuesRef.current = get;
    const id = setInterval(get, 60_000);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void get(); });
    return () => { alive = false; clearInterval(id); sub.remove(); if (issuesRef.current === get) issuesRef.current = null; };
  }, [leagueId]);
  // Cleared on leaving the league, not on changing week (keyed by week).
  useEffect(() => () => { clearLeagueAdjustments(); clearLeagueBullseye(); }, [leagueId]);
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
      // O/IR → out. A Q or D is a PLAY RISK (v0.429.0): a normal league still
      // starts him at full value; a golf league prices the blank he might post.
      return st === 'O' || st === 'IR' ? true : playRisk(st);
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- projVer: the live rate landed
    [matchup, slate, projVer],
  );
  // THE NUMBER ON THE ROW: the projection itself — bye and O/IR at 0.0 —
  // never golf's expected score, which is the fill's business, not the row's.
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
  const bench = useMemo(() => pool.filter((p) => !used.has(p.slug) && heldNow(heldBy, seat, p.slug)), [pool, used, heldBy, seat]);

  // ── The head-to-head board (v0.229.0) ───────────────────────────────────
  // Same three steps as the web board, and deliberately the same numbers:
  // every figure comes out of buildMatchupBoard, so a manager comparing the
  // phone against the site can never find a discrepancy to argue about.
  //
  // FINAL is inferred at 3h20m past kickoff — the slate carries no status
  // column, and without an end signal every started game reads 'live' forever
  // and the projection never settles on the real score.
  const finalTeams = useMemo(() => {
    const out = new Set<string>();
    for (const g of slate) {
      const t = g.kickoff ? Date.parse(g.kickoff) : NaN;
      if (Number.isFinite(t) && nowTs - t > 3.34 * 3600_000) { out.add((g.home ?? '').toUpperCase()); out.add((g.away ?? '').toUpperCase()); }
    }
    return out;
  }, [slate, nowTs]);

  // 🧪 REHEARSAL (v0.367.2, ported from the web twin): under LIVE TEST the
  // worker's sim streams a baked week while the REAL slate's kickoffs sit in
  // the future, so the slate clock kept every player 'pre' and hid accruing
  // points. In a sandbox the FEED is the truth: a team with plays flowing is
  // LIVE, done once the matchup is final. normTeam both sides — the feed
  // speaks nflverse (LA/WAS/JAX) and the pool may not.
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
      const meta = slugMeta(slug);
      // A college player's game is matched by his school on a college week.
      const team = boardTeamFor(slug, meta.team, matchup?.week);
      // In an NFL week a college player's game comes off the college games in
      // its window, matched by school; `team` stays blank there, so the NFL
      // chips and feeds never mistake a school code for an NFL one.
      const cg = isCollegeSlug(slug) && (matchup?.week ?? 0) <= 100
        ? gameFor(collegeNameFor(slug)?.school, collegeSlate) : null;
      // A DAILY SPORT (v0.625.0): today's game for the player's team, else the
      // team's next one in the period — from sport_game, never the NFL slate.
      if (sport !== 'nfl') {
        const vnow = sportNow(sportSettings, new Date(nowTs));
        const sg = sportGameFor(team, sportGames, sportToday(vnow));
        const sst = sportEntryState(sg, vnow.getTime());
        return {
          slug, name: prettySlug(slug), pos: meta.pos ?? '', team: team || null,
          live: pts(slug, slotPos),
          // This week's remaining games × last season's rate (v0.627.0); 0 until the market lands.
          proj: sportWeekProjFor(slug, sportToday(vnow)) ?? 0,
          state: sst,
          kickoff: sportKickLabel(sg),
          clock: sst === 'live' ? (sg?.clock ?? null) : null,
          statline: sst === 'done' && sg ? `${sg.awayScore ?? ''}–${sg.homeScore ?? ''}` : null,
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
        pos: meta.pos ?? '',
        team: team || null,
        live: pts(slug, slotPos),
        // LEAGUE- AND SPOT-AWARE (v0.308.0) — see the web twin. Was the raw
        // bake, so a custom-scoring league projected under rules it does not
        // play by, and a spot-scoped bonus never showed in the spot it pays.
        // AND INJURY- AND BYE-AWARE (v0.426.0). Founder: "AJ Brown is on IR,
        // how does he have a projection?" The bake is a season per-game
        // number and this printed it raw — a man on IR read 13.7, was summed
        // into the side's projected total and moved the win chance. The
        // fills already valued him at 0 through fillValue; the row now prints
        // the same value it is filled by (O/IR and a proven bye → 0.0; Q and
        // D keep their number, as they keep their spot).
        proj: showValue({ id: slug, pos: meta.pos ?? '', team: meta.team },
          slot ? { slot, type: '', pos: (slotPos ?? []) as Pos[] } : undefined),
        state: st,
        kickoff: g?.tbd ? tbdKickLabel(g.kickoff) : g?.kickoff ? fmtKick(g.kickoff) : null,
        // The clock and the statline are FEED facts, not slate facts (v0.368.0,
        // founder: rows sat on the kickoff time and bare points while the sim
        // streamed). Both refresh with playsAt — each poll re-renders them.
        clock: st === 'live' ? feedClockLabel(matchup?.week ?? 1, team) : null,
        statline: st !== 'pre' && matchup ? boardStatline(mkPlayer(slug), matchup.week, true) : null,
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
  // eslint-disable-next-line react-hooks/exhaustive-deps -- marketVer: the sport market landed
  }, [slate, collegeSlate, pts, nowTs, finalTeams, matchup, playsAt, flagsVer, injuryVer, simTeams, showValue, sport, sportGames, vocab, sportSettings, marketVer]);

  // The EFFECTIVE lineup per side: manual picks in non-best-ball slots plus
  // the engine's fills — the same bestballFill the worker scores with.
  const effective = useMemo(() => {
    void playsAt;
    // Judged while the week is being scored (0360); a stamped week keeps the
    // fill it was scored with.
    const off = (rid: number | undefined) => rid != null && matchup?.status !== 'final' && !!bbOff[String(rid)];
    const oppRid = matchup ? (matchup.home_roster_id === seat ? matchup.away_roster_id : matchup.home_roster_id) : undefined;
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
        // A DAILY SPORT (0436) previews its fill by projection all week; the
        // real fill is the worker's, in the locks the week panel shows.
        const fills = bestballFillBy(manualPicks, bestball, ros, slotDefs, locked && sport === 'nfl' ? finalValue : fillValue);
        for (const f of fills) out[f.slot] = f.player.id;
      }
      return out;
    };
    // BULLSEYE per-team deal (v0.645.0): each side's best-ball fill values ITS card.
    setBullseyeRoster(seat ?? null);
    const mineFx = build(mine, pool.filter((p) => heldNow(heldBy, seat, p.slug)).map((p) => p.slug), off(seat));
    setBullseyeRoster(oppRid ?? null);
    const theirsFx = build(theirs, oppPool.filter((p) => heldNow(heldBy, oppRid, p.slug)).map((p) => p.slug), off(oppRid));
    setBullseyeRoster(null);
    return { mine: mineFx, theirs: theirsFx };
  }, [mine, theirs, pool, oppPool, bb, bestball, locked, matchup, sc, slotDefs, playsAt, flagsVer, stashed, heldBy, expMap, fillValue, entryFor, issues, bbOff, seat, sport, bullseye]);

  const board = useMemo(() => {
    if (!matchup) return null;
    const oppRoster = matchup.home_roster_id === seat ? matchup.away_roster_id : matchup.home_roster_id;
    const mkSide = (rid: number, team: string, avatar: string | null, lineup: Record<string, string | null>, benchList: PoolPlayer[]) => ({
      rosterId: rid, team, avatar,
      record: records[rid] ?? null,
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
      home: mkSide(seat, names.me, avatars.me, effective.mine, benchOf(pool, effective.mine)),
      // THEIR BENCH TOO (v0.249.0, founder). Classic lineups are open all week
      // (0178) and the board already fills their spots from that same roster —
      // so there was never anything here to withhold, only a column nobody had
      // wired up.
      away: mkSide(oppRoster, names.opp, avatars.opp, effective.theirs, benchOf(oppPool, effective.theirs)),
    });
  }, [matchup, seat, slotDefs, effective, names, avatars, records, pool, oppPool, stashed, heldBy, entryFor, locked, bullseye]);

  // EVERY GAME'S SCORE (v0.323.0). `gameFeeds` is the whole week's feeds, and
  // the worker polls every live game rather than only rostered ones, so this is
  // the real NFL scoreboard — no extra fetch, it was already in memory.
  const liveScores = useMemo(() => slateScores(gameFeeds), [gameFeeds]);

  // THE WEEK'S SLATE, aggregated against THIS matchup's starters (v0.312.0).
  // Derived from the board rather than from the pool, so a chip's points and
  // the headline totals above it can only ever agree.
  const chips = useMemo(() => {
    // A daily sport's chip counts TODAY's games (v0.625.0).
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

  // 'home' is this caller's own side on the board, so the chip counts THEIR
  // games rather than the league's. See lineupChipSummary.
  const lineChip = useMemo(() => lineupChipSummary(chips, 'home', board?.home.filled), [chips, board]);

  // A whole-pool preseason week, said out loud (v0.322.0). See isRehearsalPool.
  const rehearsal = isRehearsalPool(pool.length);
  // A selection is only meaningful while that game is still on the slate —
  // changing week must not leave a chip open for a game that isn't there.
  useEffect(() => {
    if (selGame && !chips.some((c) => c.key === selGame)) setSelGame(null);
  }, [chips, selGame]);

  // ── ▦ FIELDS (v0.270.0) ──────────────────────────────────────────────────
  /** EVERY game on the matchup week's feed, the ones with a starter first
   *  (v0.412.0, founder: "add the fields chip to the matchup view in classic
   *  mode. It opens the fields for the specific matchup week").
   *
   *  This used to be built from the two lineups alone, so a week nobody had
   *  set a lineup for — the week you most want to look at — offered no chip at
   *  all. The web board never had that problem because its overlay derives
   *  from the week's feed; this one is handed an explicit list, so the list is
   *  what had to change.
   *
   *  groupFieldGames is that rule, already in core and already driving the web:
   *  a card per game on the feed, yours marked and sorted first, finished ones
   *  last. Reused rather than re-derived, so the two hosts cannot end up
   *  ordering the same week differently. gameFeeds (state) is the re-render
   *  tie — setLiveGameFeed writes a module map React cannot see. */
  const fieldGames = useMemo(() => {
    // v0.413.0: a week with FIXTURES has fields, feed or no feed — before the
    // first whistle the feed map is empty and this used to return nothing.
    if (!matchup || (!gameFeeds.length && !slate.length)) return [] as { key: string; away: string; home: string; team: string }[];
    const entries: FieldBoardEntry[] = [];
    for (const row of board?.starters ?? []) {
      if (row.home?.team) entries.push({ team: row.home.team, side: 'you', clock: Number.MAX_SAFE_INTEGER });
      if (row.away?.team) entries.push({ team: row.away.team, side: 'their', clock: Number.MAX_SAFE_INTEGER });
    }
    return groupFieldGames(matchup.week, entries, slate)
      .map((g) => ({ key: g.feed.key, away: g.feed.away, home: g.feed.home, team: g.feed.home, kickoff: g.feed.kickoff ?? null }));
  }, [matchup, board, gameFeeds, slate]);
  /** A game line's tap handler — only when that game has a published feed, so
   *  the line never opens onto an empty sheet. */
  const gameOpener = (e: BoardEntry | null): (() => void) | undefined => {
    if (!e?.team || !matchup || !gameFeeds.length || !gameFeedFor(matchup.week, e.team)) return undefined;
    const team = e.team;
    return () => setFieldGame(team);
  };
  const fieldFeed = fieldGame && matchup ? gameFeedFor(matchup.week, fieldGame) : null;

  /** ── THE WEEK STEPPER (v0.299.1) ──────────────────────────────────────
   *  Weeks 1 … the last regular-season one, whose bound comes from the
   *  league's playoff start. Until that read lands the forward arrow won't
   *  offer a week the board can't fill — `myMatchup` for a week with no game
   *  returns nothing, and the screen would empty. */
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
    if (canGo(d) && w != null) { tap(); setViewRid(null); setWeekWanted(w + d); }
  };

  /** SWIPE (founder: "a swipe action would be cool"). Left goes forward, the
   *  way pages move under a thumb. The responder only claims a gesture that is
   *  clearly HORIZONTAL — 20px across and twice as much across as down — so
   *  scrolling a long board is never read as a week change. */
  //  v0.300.1: the handlers ride a WRAPPER VIEW and claim on CAPTURE. Spreading
  //  them on the ScrollView itself (the first cut) puts the JS responder in a
  //  fight it loses — the native scroll view intercepts the drag on Android
  //  before the ScrollView's own responder props are ever consulted, so the
  //  swipe simply never fired on a phone. A parent that captures gets asked
  //  first, and only ever says yes to a gesture the guard has already proved
  //  is horizontal, so vertical scrolling reaches the list untouched.
  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) > 20 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 20 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onPanResponderRelease: (_e, g) => {
      if (Math.abs(g.dx) < 70) return;
      weekStep.current(g.dx < 0 ? 1 : -1);
    },
  })).current;
  // The responder is created ONCE (a fresh one mid-gesture cancels it), so the
  // handler reads the current step through a ref rather than closing over the
  // first render's copy.
  const weekStep = useRef(goWeek);
  weekStep.current = goWeek;


  /** Has this player's game started? The one question that decides everything
   *  editable on this screen now. A player with no game (bye) never starts. */
  const kickedOff = (slug: string | null | undefined): boolean => {
    if (!slug) return false;
    const e = entryFor(slug);
    return !!e && e.state !== 'pre';
  };
  /** May I still change this spot? Sealed by the server, or holding a player
   *  whose game has begun, means no. */
  // An illegal roster (0360) can't change its lineup: the server refuses the
  // write, so the board doesn't offer it. The banner above says why.
  const illegalMine = !!issues[String(seat)];
  const canEdit = (slot: string): boolean =>
    !browsing && !illegalMine && !sealedSlots[slot] && !bb.has(slot) && !kickedOff(effective.mine[slot]);
  /** WHY NOT (v0.666.1, refs #1204 — "Seems like I can't adjust my lineup"):
   *  a spot that can't be changed used to be a dead tap. It says why now. */
  const whyNot = (slot: string): string | null => {
    if (browsing || bb.has(slot)) return null;
    if (illegalMine) return `lineup frozen — roster isn’t legal: ${issues[String(seat)]}`;
    if (sealedSlots[slot]) return 'sealed — this spot is locked for the week';
    if (kickedOff(effective.mine[slot])) return 'locked — his game has started; a spot whose game hasn’t started can still change';
    return null;
  };

  /** Write one or more spots in a single save. A MOVE touches two — the target
   *  and the spot the player left — and they must travel together, or the same
   *  player stands in two spots until the next poll. */
  const applyMove = async (writes: { slot: string; player: string | null }[]) => {
    if (!matchup || !writes.length || browsing) return;
    const before = mine;
    const next = { ...mine };
    for (const w of writes) next[w.slot] = w.player;
    setMine(next); setPickerSlot(null); setSaveNote(null);
    try {
      await savePicks(matchup.id, userId, writes.map((w) => ({
        game_window: CLASSIC_WIN, roster_slot: w.slot, player_slug: w.player, metric_id: null,
      })));
      commit();
      setSaveNote('✓ saved');
    } catch (e) {
      setMine(before);
      setSaveNote(friendlyError(e));
    }
  };
  const assign = (slot: string, slug: string | null) => applyMove([{ slot, player: slug }]);
  /** Picking someone already starting elsewhere is a MOVE; core decides whether
   *  the displaced player can swap back into the vacated spot. */
  const pickInto = (slot: string, slug: string) =>
    applyMove(planSpotMove(slotDefs, effective.mine, slot, slug, (target, cand) => {
      const d = slotDefs.find((x) => x.slot === target);
      const p = pool.find((x) => x.slug === cand);
      return !!d && !!p && slotAllows(d, { id: cand, pos: p.pos, team: p.team, exp: expMap[cand] ?? null });
    }, bestball));

  /** THE OTHER DIRECTION (v0.640.1, founder: "put switch chips next to
   *  players on the bench too"). The ⇄ on a starter asks "who goes here?";
   *  the ⇄ on a bench player asks "where does HE go?" — every starting spot
   *  he may legally fill that is still open to a change, with whoever stands
   *  in it now. Same guards as the picker: not a best-ball spot, not sealed,
   *  not holding a man whose game has begun. */
  const spotsFor = (slug: string): { d: ClassicSlotDef; occupant: string | null }[] => {
    const p = pool.find((x) => x.slug === slug);
    if (!p) return [];
    return slotDefs
      .filter((d) => !bb.has(d.slot) && canEdit(d.slot) && effective.mine[d.slot] !== slug)
      .filter((d) => slotAllows(d, { id: slug, pos: p.pos, team: p.team, exp: expMap[slug] ?? null }))
      .map((d) => ({ d, occupant: effective.mine[d.slot] ?? null }));
  };
  /** May this bench player be offered a spot at all? Mine, legal, not kicked off, not stashed. */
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
      .filter((p) => heldNow(heldBy, seat, p.slug))              // dropped since kickoff (v0.730.11)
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


  // THE RULES BEFORE THE NUMBERS (v0.473.0). `setLeagueScoring` and
  // `setLeagueFlags` are module caches filled by two fetches that land AFTER
  // the first paint, and the scoring cache used to carry no league at all — so
  // a board opened in one league scored its players under the PREVIOUS
  // league's tdBonus, ydMult, toPenalty and scoped bonuses until its own
  // arrived, then quietly settled on a different total. A founder in eight
  // leagues met that every time he changed screens.
  //
  // A wrong score is worse than a late one, and this one was wrong SILENTLY —
  // nothing on the card said the rules were still in the post. So the board
  // waits for both caches to speak for THIS league, which is the same spinner
  // it already shows and typically the same tick.
  if (state === 'loading' || !rulesReady) return <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={t.you} /></View>;
  if (byeWeek != null && variant !== 'team') return (
    <NoGame week={byeWeek} bye>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 2 }}>
        <Chip label={`‹ ${weekLabel(byeWeek - 1)}`} disabled={!canGo(-1)} onPress={() => goWeek(-1)} />
        <Chip label={`${weekLabel(byeWeek + 1)} ›`} disabled={!canGo(1)} onPress={() => goWeek(1)} />
        {weekList.length > 0 && (
          <Chip label={`▸ ${matchupOrdinal(weekList, seat)}`} a11y="the week's matchups"
            onPress={() => setRingOpen(true)} />
        )}
      </View>
    </NoGame>
  );
  if (variant === 'team' && (state === 'none' || state === 'error')) return <>{fallback ?? null}</>;
  if (state === 'none') return <View style={{ padding: 24 }}><Mono size={10} tone="faint">No matchup this week.</Mono></View>;
  if (state === 'error') return <View style={{ padding: 24 }}><Mono size={10} tone="warn">{err}</Mono></View>;

  // Totals now come from the board (same arithmetic, plus projections and
  // empty-spot handling); the fallback grid below computes its own inline.

  const slotDef = pickerSlot ? slotDefs.find((d) => d.slot === pickerSlot) : null;

  // The two pickers, shared by the matchup board and the Team tab's lineup
  // (v0.657.0): one way to change a spot, wherever the spot is drawn.
  const pickerSheets = (
    <>
      {/* ── THE PICKER, as a sheet over the board ──────────────────────────
          It used to render inline BELOW the whole board, so tapping a spot near
          the top scrolled the answer off screen — you pressed a thing and
          nothing appeared to happen. A spot is a question ("who goes here?"),
          so the answer comes up over it, in the app's own bottom-sheet idiom
          (ui/Overlay: enters from the thumb's edge, drag to dismiss).

          It lists ONLY what may legally go in this spot: the spot's own
          position + filter rules (slotAllows), minus anyone already starting,
          minus anyone whose game has kicked off — the database refuses all
          three, and a picker that offers a refusal is a trap. */}
      <Overlay
        visible={!!(pickerSlot && slotDef && canEdit(pickerSlot))}
        title={slotDef ? nameOf(slotDef) : 'Set spot'}
        subtitle={slotDef
          ? `TAKES ${slotDef.pos.join(' / ')}${slotFilterLabel(slotDef.flt) ? ` · ${slotFilterLabel(slotDef.flt)}` : ''}`
          : undefined}
        onClose={() => setPickerSlot(null)}>
        {pickerSlot && slotDef && (() => {
          // EVERY eligible player on the roster, not just the bench (founder):
          // "put my TE in the flex" was a two-step dance when it is one move.
          const spotOf = new Map<string, string>();
          for (const x of slotDefs) { const sl = effective.mine[x.slot]; if (sl) spotOf.set(sl, x.slot); }
          const eligible = pool
            .filter((p) => !stashed.has(p.slug))
            .filter((p) => slotAllows(slotDef, { id: p.slug, pos: p.pos, team: p.team, exp: expMap[p.slug] ?? null }))
            .filter((p) => !kickedOff(p.slug))
            .filter((p) => spotOf.get(p.slug) !== pickerSlot)
            // Starting in a spot that has locked means he cannot leave it: the
            // DB refuses the vacating write, so don't offer the move.
            // …but a BEST-BALL spot never holds anyone (v0.424.1, founder:
            // "I can't move him into my WR spot"): the fill parked him there
            // and will simply pick someone else once he starts manually.
            .filter((p) => { const from = spotOf.get(p.slug); return !from || bb.has(from) || canEdit(from); })
            // THE ROW CARRIES THE DECISION (v0.639.0). A member: "I can't
            // always see the opponent for my players in the matchup screen
            // where I switch the lineup around … so I have to toggle between
            // screens." Each candidate is the board's own entry for this spot
            // — kickoff, opponent, venue marks, the spot-aware projection —
            // plus the position matchup graded red to green (v0.639.1), and
            // the list runs best first so the choice is usually the top row.
            .map((p) => ({ p, e: entryFor(p.slug, slotDef.pos, pickerSlot), grade: matchupGrade(wk.rows[p.slug], p.pos, wk.dvp) }))
            .sort((a, b) => (b.e?.proj ?? 0) - (a.e?.proj ?? 0) || a.p.full.localeCompare(b.p.full));
          const anyGrade = eligible.some((x) => x.grade && (x.e?.proj ?? 0) > 0);
          return (
            // The body must be able to SHRINK or the sheet clips its own bottom
            // — the one contract ui/Overlay asks of every caller, and the bug
            // the founder hit: `flexShrink: 1` on a ScrollView, not a View.
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 24 }}>
              {!!mine[pickerSlot] && (
                <Pressable onPress={() => { tap(); void assign(pickerSlot, null); setPickerSlot(null); }}
                  style={{ paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: t.bd }}>
                  <Mono size={10} tone="dim">✕ LEAVE THIS SPOT EMPTY</Mono>
                </Pressable>
              )}
              {eligible.length === 0 && (
                <Mono size={10} tone="faint" style={{ lineHeight: 16, paddingVertical: 8 }}>
                  Nobody on your roster can fill this spot right now — everyone eligible has already {vocab.started}.
                </Mono>
              )}
              {eligible.map(({ p, e, grade }) => {
                const bye = e?.opponent === 'BYE';
                const game = e ? `${gameLineOf(e)}${e.state === 'pre' ? roofMark(e) : ''}` : 'no game listed';
                const team = p.team || collegeNameFor(p.slug)?.school || '';
                // No grade on a man the board prices at 0 (O/IR, a proven
                // bye): the injury tag and the BYE line already say it.
                const g = grade && (e?.proj ?? 0) > 0 ? grade : null;
                return (
                <Pressable key={p.slug} onPress={() => { tap(); void pickInto(pickerSlot, p.slug); }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: t.bd }}>
                  <Face slug={p.slug} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Display size={12.5}>{shortName(p.full)}</Display>
                      <InjuryNow slug={p.slug} size={8} />
                      {!!spotOf.get(p.slug) && (
                        <Mono size={8} tone="you">{`in ${slotName.get(spotOf.get(p.slug)!) ?? spotOf.get(p.slug)}`}</Mono>
                      )}
                    </View>
                    <Mono size={8.5} tone={bye ? 'warn' : 'faint'} numberOfLines={1} style={{ marginTop: 1 }}>
                      {`${team ? `${team} · ` : ''}${game}`}
                    </Mono>
                  </View>
                  <PosPill pos={p.pos} />
                  <View style={{ width: 66, alignItems: 'flex-end' }}>
                    <Mono size={11} tone="dim" weight="700">{(e?.proj ?? 0).toFixed(1)}</Mono>
                    {/* THE GRADE, AS A PILL (v0.639.1, founder: "more linear
                        with more distinction — red / orange / yellow /
                        yellow-green / green"). The percent is the opponent's
                        factor against his position; the colour is its band. */}
                    {g && (
                      <View style={{ marginTop: 2, borderWidth: 1, borderColor: MATCHUP_BAND_COLOR[g.band], borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1 }}>
                        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontFamily: MONO, fontSize: fsTight(7.5), fontWeight: '700', color: MATCHUP_BAND_COLOR[g.band] }}>
                          {`${g.basis === 'def' ? (p.pos === 'DEF' ? 'DST' : p.pos) : 'wk'} ${matchupGradeLabel(g)}`}
                        </Text>
                      </View>
                    )}
                  </View>
                </Pressable>
                );
              })}
              {anyGrade && (
                <View style={{ paddingTop: 8, gap: 3 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    {([1, 2, 3, 4, 5] as const).map((b) => (
                      <View key={b} style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                        <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: MATCHUP_BAND_COLOR[b] }} />
                        <Mono size={7.5} tone="faint">{MATCHUP_BAND_WORD[b]}</Mono>
                      </View>
                    ))}
                  </View>
                  <Mono size={8} tone="faint" style={{ lineHeight: 12 }}>
                    Matchup: what the defense he faces gives up to his position, against the league average. “wk” is his whole week’s line against his usual, where the defense table has no entry.
                  </Mono>
                </View>
              )}
            </ScrollView>
          );
        })()}
      </Overlay>

      {/* ── THE SPOT PICKER, for a bench player (v0.640.1) ─────────────────
          The mirror of the sheet above: he is fixed, the spot is the
          question. One row per spot he may take, with who stands in it now
          (he goes to the bench) or EMPTY, and his own projection IN that
          spot on the right — a flex and a WR spot can price him differently. */}
      <Overlay
        visible={!!benchPick}
        title={benchPick ? `Start ${prettySlug(benchPick)}` : 'Start'}
        subtitle="WHERE HE CAN GO · TAP A SPOT · HIS PROJECTION THERE, RIGHT"
        onClose={() => setBenchPick(null)}>
        {benchPick && (() => {
          const me = entryFor(benchPick);
          const spots = spotsFor(benchPick);
          return (
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 24 }}>
              {!!me && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: t.bd }}>
                  <Face slug={benchPick} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Display size={12.5}>{me.name}</Display>
                      <InjuryNow slug={benchPick} size={8} />
                    </View>
                    <Mono size={8.5} tone={me.opponent === 'BYE' ? 'warn' : 'faint'} numberOfLines={1}>
                      {`${me.pos}${me.team ? ` · ${me.team}${byeTag(me.team)}` : ''} · ${gameLineOf(me)}${me.state === 'pre' ? roofMark(me) : ''}`}
                    </Mono>
                  </View>
                  <Mono size={11} tone="dim" weight="700">{me.proj.toFixed(1)}</Mono>
                </View>
              )}
              {spots.length === 0 && (
                <Mono size={10} tone="faint" style={{ lineHeight: 16, paddingVertical: 8 }}>
                  No spot he can take is open right now — every one that fits him has {vocab.started}, is best ball, or already holds him.
                </Mono>
              )}
              {spots.map(({ d, occupant }) => {
                const oe = occupant ? entryFor(occupant, d.pos, d.slot) : null;
                const here = entryFor(benchPick, d.pos, d.slot);
                return (
                  <Pressable key={d.slot} onPress={() => { tap(); void pickInto(d.slot, benchPick); setBenchPick(null); }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: t.bd }}>
                    <View style={{ width: 66, alignItems: 'center' }}>
                      <SlotPill pos={d.pos} label={nameOf(d)} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      {oe ? (
                        <>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Display size={12.5}>{oe.name}</Display>
                            <InjuryNow slug={occupant!} size={8} />
                          </View>
                          <Mono size={8.5} tone="faint" numberOfLines={1}>{`${oe.proj.toFixed(1)} · ${gameLineOf(oe)} → bench`}</Mono>
                        </>
                      ) : (
                        <Mono size={10} tone="you">+ EMPTY</Mono>
                      )}
                    </View>
                    <Mono size={11} tone="you" weight="700" style={{ width: 36, textAlign: 'right' }}>{here ? here.proj.toFixed(1) : ''}</Mono>
                  </Pressable>
                );
              })}
            </ScrollView>
          );
        })()}
      </Overlay>

    </>
  );

  // ── THE TEAM TAB'S LINEUP (v0.657.0) ──────────────────────────────────────
  // Founder, with Sleeper's team screen open beside ours: "Can we add weeks
  // to my team so you can change your lineup on that screen as well as the
  // matchup. Also include projections." The Team tab drew a read-only FIT of
  // the roster; this is the same lineup the matchup board edits, one side of
  // it, written by the same applyMove/pickInto and priced by the same
  // week-aware projection — so the two screens can never disagree about who
  // starts. It sits inside the Team tab's own ScrollView, so no scroller and
  // no swipe of its own: the arrows walk the weeks.
  if (variant === 'team') {
    const side = board?.home;
    // Projections until the first starter kicks off; points (projection under) after.
    const pre = !board?.starters.some((r) => r.home && r.home.state !== 'pre');
    const scoreCol = (e: BoardEntry | null) => {
      if (!e) return null;
      return e.state === 'pre'
        ? <Mono size={12.5} tone="dim" weight="700">{projFigure(e.proj)}</Mono>
        : <>
            <Mono size={12.5} weight="700">{e.live.toFixed(2)}</Mono>
            <Mono size={8} tone="faint">{`proj ${e.proj.toFixed(1)}`}</Mono>
          </>;
    };
    const row = (key: string, badge: React.ReactNode, e: BoardEntry | null, empty: React.ReactNode) => (
      <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: t.bd }}>
        <View style={{ width: 66, alignItems: 'center' }}>{badge}</View>
        {e ? <Face slug={e.slug} size={30} /> : <View style={{ width: 30 }} />}
        {e ? (
          <BoardCell e={e} align="left" onGame={gameOpener(e)}
            onName={() => openPlayerCard({ slug: e.slug, name: e.name, pos: e.pos, team: e.team ?? '', week: matchup?.week, userId })} />
        ) : <View style={{ flex: 1 }}>{empty}</View>}
        <View style={{ width: 52, alignItems: 'flex-end' }}>{scoreCol(e)}</View>
      </View>
    );
    // The spot's pill IS the button, Sleeper's way: tap QB to change the QB.
    const spotBadge = (slot: string, pos: string[], label: string, on: boolean, onPress: () => void, why: string | null = null) => (
      <Pressable disabled={!on && !why} hitSlop={4} onPress={() => { tap(); if (on) onPress(); else if (why) setSaveNote(why); }}
        accessibilityRole="button" accessibilityLabel={on ? `change ${label}` : why ?? label}
        style={{ alignItems: 'center', opacity: on ? 1 : 0.55 }}>
        <SlotPill pos={pos} label={label} />
        {bb.has(slot) && <Mono size={7} tone="you" numberOfLines={1}>🎯 AUTO</Mono>}
      </Pressable>
    );
    const weekNav = (title: string) => (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Pressable onPress={() => goWeek(-1)} disabled={!canGo(-1)} hitSlop={10} accessibilityLabel="previous week">
          <Mono size={15} tone={canGo(-1) ? 'you' : 'faint'} weight="700">‹</Mono>
        </Pressable>
        <Mono size={10} tone="you" weight="700" track={0.08}>{title}</Mono>
        <Pressable onPress={() => goWeek(1)} disabled={!canGo(1)} hitSlop={10} accessibilityLabel="next week">
          <Mono size={15} tone={canGo(1) ? 'you' : 'faint'} weight="700">›</Mono>
        </Pressable>
      </View>
    );
    if (byeWeek != null) return (
      <View style={{ gap: 6, marginTop: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Mono size={9} tone="faint" track={0.12}>STARTERS</Mono>
          {weekNav(weekTitle(byeWeek))}
        </View>
        <Mono size={10} tone="faint">{`Your team is off in ${weekTitle(byeWeek)} — no lineup to set.`}</Mono>
      </View>
    );
    if (!board || !matchup || !side) return <>{fallback ?? null}</>;
    return (
      <View style={{ marginTop: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <View style={{ flexShrink: 1 }}>
            <Mono size={9} tone="faint" track={0.12}>STARTERS</Mono>
            <Mono size={8} tone="faint" numberOfLines={1}>
              {issues[String(seat)] ? 'lineup frozen — roster isn’t legal' : `tap a spot to change it · each locks at its own ${vocab.start}`}
            </Mono>
          </View>
          {weekNav(boardWeekTitle(matchup.week, slate.map((g) => g.kickoff)))}
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'baseline', gap: 6, paddingVertical: 4 }}>
          {!pre && <Mono size={12} weight="700">{side.live.toFixed(2)}</Mono>}
          <Mono size={9} tone="faint">{pre ? `projected ${side.projected.toFixed(2)}` : `proj ${side.projected.toFixed(1)}`}</Mono>
        </View>
        {board.starters.map((r) => {
          const settable = canEdit(r.slot) && !bb.has(r.slot);
          const d = slotDefs.find((x) => x.slot === r.slot);
          const accepts = d ? slotAcceptsLabel(d) || d.pos.join('/') : '';
          const why = settable ? null : whyNot(r.slot);
          return row(`s-${r.slot}`,
            spotBadge(r.slot, r.pos, r.label, settable, () => setPickerSlot(r.slot), why),
            r.home,
            bb.has(r.slot)
              ? <Mono size={10} tone="you">🎯 BEST BALL</Mono>
              : <Pressable disabled={!settable && !why} onPress={() => { tap(); if (settable) setPickerSlot(r.slot); else if (why) setSaveNote(why); }}>
                  <Mono size={10} tone={settable ? 'you' : 'faint'}>{settable ? `+ SET ${r.label}` : 'Empty'}</Mono>
                  {settable && !!accepts && <Mono size={8} tone="faint" numberOfLines={1}>{`takes ${accepts}`}</Mono>}
                </Pressable>);
        })}
        {board.bench.home.length > 0 && (
          <Mono size={9} tone="faint" track={0.12} style={{ marginTop: 14, marginBottom: 2 }}>{`BENCH (${board.bench.home.length})`}</Mono>
        )}
        {board.bench.home.map((e) => row(`b-${e.slug}`,
          spotBadge(`bn-${e.slug}`, [e.pos], 'BN', canBenchPick(e.slug), () => setBenchPick(e.slug)),
          e, null))}
        {saveNote && <Mono size={9} tone={saveNote.startsWith('✓') ? 'faint' : 'warn'} style={{ marginTop: 6 }}>{saveNote}</Mono>}
        {pickerSheets}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }} {...swipe.panHandlers}>
    <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 48, gap: 10 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={t.you} colors={[t.you]} />}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
        {/* THE WEEK IS NAVIGATION NOW (v0.299.1), not a status line: the game
            mode and the PPR setting are league settings you read on the league
            page, not facts about the game in front of you. The week stayed and
            earns its place by moving you through the season — arrows here, and
            a swipe anywhere on the board. */}
        {matchup && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Pressable onPress={() => goWeek(-1)} disabled={!canGo(-1)} hitSlop={8}>
              <Mono size={12} tone={canGo(-1) ? 'dim' : 'faint'}>‹</Mono>
            </Pressable>
            <Mono size={9} tone="dim" weight="700" track={0.1}>{boardWeekTitle(matchup.week, slate.map((g) => g.kickoff))}</Mono>
            <Pressable onPress={() => goWeek(1)} disabled={!canGo(1)} hitSlop={8}>
              <Mono size={12} tone={canGo(1) ? 'dim' : 'faint'}>›</Mono>
            </Pressable>
          </View>
        )}
        {/* ▸ THE NEXT MATCHUP (v0.424.0, founder). One tap walks the week's
            ring — every pair in the league, mine included — and the chip says
            where in it you are. Lit while the pair on screen isn't yours. */}
        {matchup && weekList.length > 1 && (
          <Chip label={`▸ ${matchupOrdinal(weekList, seat)}`} on={browsing} a11y="the week's matchups"
            onPress={() => setRingOpen(true)} />
        )}
        {/* ▦ FIELDS (founder) — the same all-fields idea the drip board has,
            fed by classic's starters. Only offered once feeds exist: a chip
            into an empty sheet would read as broken. */}
        {fieldGames.length > 0 && <Chip label="▦ FIELDS" onPress={() => { tap(); setFieldsOpen(true); }} />}
        {/* 💍 THE WEDDING (v0.705.0): the impending shotgun wedding, while one is pending */}
        {variant === 'match' && <WeddingChip leagueId={leagueId} onOpen={() => { requestTeamTab('trades'); requestVows(); goLeagueRoom('team'); }} />}
      </View>
      {browsing && matchup && (
        <Pressable onPress={() => { tap(); setViewRid(null); }} accessibilityRole="button"
          style={{ alignItems: 'center', paddingVertical: 2 }}>
          <Mono size={8.5} tone="faint" track={0.08}>VIEWING {names.me.toUpperCase()} vs {names.opp.toUpperCase()} · ↩ MY MATCHUP</Mono>
        </Pressable>
      )}

      {/* 🏆 A PLAYOFF GAME SAYS SO (v0.744.0, founder) — the round, or that it
          plays for final ranking, above the scoreboard. */}
      {(() => {
        const tag = byeWeek == null && matchup ? playoffTagFor(playoffs, matchup.id) : null;
        if (!tag) return null;
        return (
          <View style={{ marginBottom: 9, borderWidth: 1, borderColor: tag.title_track ? t.you : t.bd, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 7, alignItems: 'center', gap: 2 }}>
            <Mono size={11} tone={tag.title_track ? 'you' : 'dim'} weight="700" track={0.1}>{tag.title}</Mono>
            <Mono size={8.5} tone="faint">{tag.sub}</Mono>
          </View>
        );
      })()}
      {/* ── SCOREBOARD (v0.229.0) ─────────────────────────────────────────
          The web board's header, in RN. Pre-lock the projection half stays
          hidden: nothing has happened, so a win % would be asserting
          something about a lineup that can still change. */}
      {board && (
        <>
        {/* ⚠ AN ILLEGAL ROSTER (0360), either side — the web twin's banner. */}
        {matchup && [seat, matchup.home_roster_id === seat ? matchup.away_roster_id : matchup.home_roster_id].map((rid, i) => {
          const why = issues[String(rid)];
          if (!why) return null;
          const mineSide = i === 0 && !browsing;
          // YOURS ONLY (v0.712.6, founder: "I don't need the full alerts for when the
          // opposing team doesn't have a legal roster. That's their problem").
          if (!mineSide) return null;
          return (
            <View key={rid} style={{ marginBottom: 9, borderWidth: 1, borderColor: t.warn, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 4 }}>
              <Mono size={11} tone="warn" weight="700" track={0.08}>
                {mineSide ? '⚠ YOUR ROSTER ISN’T LEGAL' : `⚠ ${(i === 0 ? names.me : names.opp).toUpperCase()}’S ROSTER ISN’T LEGAL`}
              </Mono>
              <Mono size={8.5} tone="dim" style={{ lineHeight: 13 }}>
                {`${why}. ${mineSide
                  ? 'Until it is, your lineup is frozen, pickups are refused and best-ball spots stay empty. Moving a player to a spot he is allowed in, or dropping one, always works (MY TEAM).'
                  : 'Until it is fixed, that lineup is frozen and its best-ball spots stay empty.'}`}
              </Mono>
            </View>
          );
        })}
        {/* 🪓 CHOPPED (v0.385.0). The audit's finding: a manager whose team fell
            saw a normal board with an empty lineup and nothing saying why. The
            block's CHOPPED list was the only record, and it isn't on this
            screen. Now the board says it, where they actually look. */}
        {chopped != null && !browsing && (
          <View style={{ marginBottom: 9, borderWidth: 1, borderColor: t.opp, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 4 }}>
            <Mono size={11} tone="opp" weight="700" track={0.08}>🪓 CHOPPED IN {weekTitle(chopped)}</Mono>
            <Mono size={8.5} tone="dim" style={{ lineHeight: 13 }}>
              Your team was the low score that week, so the guillotine took it: the roster went to the frenzy and this seat can't add players again. You keep your seat at the table — the chat, the pots, and the block, where the rest of the season plays out.
            </Mono>
          </View>
        )}
        {/* 🩸 BITTEN (v0.386.0). The audit's finding, the mirror of the
            chopped banner: a vampire's victim lost a player and gained a
            stranger with nothing on their own screens saying why — only the
            register and the vampire card carried it. */}
        {bitten && (
          <View style={{ marginBottom: 9, borderWidth: 1, borderColor: t.warn, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 4 }}>
            <Mono size={11} tone="warn" weight="700" track={0.08}>
              🩸 {bitten.pending ? 'A BITE IS DECLARED' : `BITTEN IN ${weekTitle(bitten.week)}`}
            </Mono>
            <Mono size={8.5} tone="dim" style={{ lineHeight: 13 }}>
              {bitten.pending
                ? `${bitten.vampire} beat you and has declared ${prettySlug(bitten.take)} — awaiting the commissioner's ruling. ${prettySlug(bitten.give)} would come back the other way.`
                : `${bitten.vampire} beat you and fed: ${prettySlug(bitten.take)} is theirs, and ${prettySlug(bitten.give)} came back the other way. One steal per win — you're safe until they beat you again.`}
            </Mono>
          </View>
        )}
        {/* 🧛 THE FEEDING BELL (v0.382.0): this seat won the latest completed
            week and hasn't fed — the one moment the vampire format exists for,
            rung where the win shows. Tap to feed (v0.382.1): the steal card
            opens right here in a sheet. */}
        {bell && (
          <Pressable onPress={() => { tap(); setFeedOpen(true); }}
            style={({ pressed }) => ({ marginBottom: 9, borderWidth: 1, borderColor: t.opp, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 4, opacity: pressed ? 0.85 : 1 })}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Mono size={11} tone="opp" weight="700" track={0.08} style={{ flex: 1 }}>🧛 YOU WON — TIME TO FEED! 🩸</Mono>
              <Mono size={12} tone="opp">→</Mono>
            </View>
            <Mono size={8.5} tone="dim" style={{ lineHeight: 13 }}>
              Your week {bell.week} win over {bell.victim} is fresh: one steal from their active roster, one of yours back. Tap to sink the teeth — the window closes when the next week goes final.
            </Mono>
          </Pressable>
        )}
        {/* 🧪 SIM STRIP (v0.381.0): the web rehearsal controls, on this board —
            server-gated, so it renders for a super-admin on a LIVE TEST league
            and for nobody else. */}
        {matchup && sport !== 'nfl' && sportSettings && (
          <SportWeekPanel leagueId={leagueId} matchupId={matchup.id} week={matchup.week} sport={sport} settings={sportSettings}
            homeRosterId={matchup.home_roster_id} awayRosterId={matchup.away_roster_id} myRosterId={seat} bestball={bestball} />
        )}
        {testLive != null && matchup && (
          <SimStrip leagueId={leagueId} week={matchup.week} onChanged={() => void onPullRefresh()} />
        )}
        {/* ── "THIS IS NOT YOUR ROSTER" (v0.322.0) ─────────────────────────
            Weeks 101-104 hold the whole player pool by design, so every
            manager holds every player. Unsaid, that is indistinguishable from
            a roster that has broken — which is exactly how it was read. */}
        {rehearsal && (
          <Card style={{ borderColor: t.warn }}>
            <Mono size={9} tone="warn" weight="700" track={0.08}>PRESEASON REHEARSAL</Mono>
            <Mono size={8.5} tone="dim" style={{ lineHeight: 13 }}>
              Every player in the league is available on this board, so adds and drops will not show here. Your real roster is on Week 1.
            </Mono>
          </Card>
        )}
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <TeamHead side={board.home} align="left" mode={locked ? 'live' : 'proj'} />
            <View style={{ alignItems: 'center', width: 104 }}>
              {/* ── THE SLATE CHIP (v0.321.0, repointed v0.322.2) ─────────
                  The one column that belongs to neither side, and the way in
                  to the lineup. It ABSORBS the old bare "LIVE": "⏵ 2 LIVE"
                  says the same thing about the game's state and then says how
                  many of YOUR games, which the single word never could.
                  GOLF (v0.303.0) still has to be said here: two numbers side
                  by side read as "bigger is winning" everywhere else. */}
              <Pressable onPress={() => setSlateOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`Open the ${(matchup?.week ?? 0) > 200 ? 'college' : 'NFL'} slate. ${lineChip.label}${lineChip.detail ? `. ${lineChip.detail}` : ''}`}
                style={{ width: '100%', alignItems: 'center', paddingVertical: 5, paddingHorizontal: 4, borderRadius: 5, borderWidth: 1, borderColor: lineChip.tone === 'live' ? t.you : t.bd, backgroundColor: t.bg }}>
                <Mono size={7.5} tone="faint" weight="700" track={0.1}>{sport !== 'nfl' ? vocab.slate : (matchup?.week ?? 0) > 200 ? 'COLLEGE SLATE' : 'NFL SLATE'}</Mono>
                <Mono size={10.5} weight="700" style={{ color: lineChip.tone === 'live' ? t.you : t.text }}>
                  {lineChip.tone === 'live' ? '⏵ ' : ''}{lineChip.label}
                </Mono>
                {!!lineChip.detail && <Mono size={7} tone="faint" style={{ textAlign: 'center' }}>{lineChip.detail}</Mono>}
                {lineChip.tone === 'pre' && !!lineChip.nextKickoff && (
                  <Mono size={7} tone="faint">{fmtKick(lineChip.nextKickoff)}</Mono>
                )}
              </Pressable>
              {golf && <Mono size={8} tone="warn" weight="700" style={{ marginTop: 3 }}>⛳ LOW WINS</Mono>}
            </View>
            <TeamHead side={board.away} align="right" mode={locked ? 'live' : 'proj'} />
          </View>
          {locked && (
            <>
              <View style={{ flexDirection: 'row', gap: 4, marginTop: 9, height: 5 }}>
                <View style={{ flex: Math.max(0.02, board.home.winPct), backgroundColor: t.you, borderRadius: 3 }} />
                <View style={{ flex: Math.max(0.02, board.away.winPct), backgroundColor: t.opp, borderRadius: 3 }} />
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                <Mono size={9} tone="you" weight="700">{Math.round(board.home.winPct * 100)}% WIN</Mono>
                <Mono size={9} tone="opp" weight="700">{Math.round(board.away.winPct * 100)}% WIN</Mono>
              </View>
              {/* PLAYING is its own count now (v0.368.0): "yet to play (9)"
                  over nine live rows was the header contradicting its own
                  board. Yet-to-play means has not started; a side with nothing
                  left and nobody on the field is simply all final. */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 7, gap: 10 }}>
                {([['left', board.home], ['right', board.away]] as const).map(([alignSide, s]) => (
                  <View key={alignSide} style={{ flex: 1, alignItems: alignSide === 'right' ? 'flex-end' : 'flex-start' }}>
                    {s.playing > 0 && (
                      <Mono size={8.5} tone={alignSide === 'left' ? 'you' : 'opp'} weight="700">{`playing (${s.playing})`}</Mono>
                    )}
                    {s.yetToPlay > 0
                      ? <Mono size={8.5} tone="faint" style={{ textAlign: alignSide === 'right' ? 'right' : 'left', lineHeight: 12 }}>
                          {`yet to play (${s.yetToPlay})${s.yetToPlayBreakdown ? `\n${s.yetToPlayBreakdown}` : ''}`}
                        </Mono>
                      // v0.411.0 — the web twin: a side with no starters is
                      // not finished, it is unset.
                      : s.filled === 0 ? <Mono size={8.5} tone="warn">no lineup set</Mono>
                      : s.playing === 0 ? <Mono size={8.5} tone="faint">all final</Mono> : null}
                  </View>
                ))}
              </View>
            </>
          )}
        </Card>
        </>
      )}

      {/* ── STARTERS, head to head ─────────────────────────────────────────
          Renders BEFORE the lock too (v0.237.0): a manager wants the week —
          kickoffs, projections, byes — while they can still act on it. YOUR
          rows stay tappable into the picker (this is the only lineup screen
          the app has), and THEIR column is absent rather than blank, because
          sealed_pick's RLS hands out an opponent's picks only once locked. */}
      {/* ── THE NFL SLATE, AS A SHEET OVER THE BOARD (v0.322.2) ───────────
          Founder: "the nfl game slate is what pops up if clicked on the center
          chip." `Overlay` rather than a hand-rolled Modal, so this dismisses
          the same way the picker and the field board do (backdrop, ✕, the same
          slide), and so stacked Modals — flaky on Android, per the note below
          — stay a thing this screen does exactly once. */}
      {/* 🧛 tap-to-feed (v0.382.1): the same steal card the LEAGUE tab holds,
          opened from the bell. Closing re-probes so a done bite clears the
          bell now, not on the next 20s tick. */}
      {/* ── THE WEEK'S MATCHUPS, AS A SHEET (v0.434.2) ─────────────────────
          Every pair in the ring order both hosts walk (core matchupBrowse),
          with the score where there is one, MINE and VIEWING marked. A tap
          lands the board on that pair; my own pair clears the browse. */}
      <Overlay
        visible={ringOpen}
        title="THE WEEK'S MATCHUPS"
        subtitle={`${(matchup?.week ?? byeWeek) != null ? weekTitle((matchup?.week ?? byeWeek)!) : 'WEEK'} · ${weekList.length} ${weekList.length === 1 ? 'PAIR' : 'PAIRS'} · TAP ONE TO VIEW`}
        onClose={() => setRingOpen(false)}>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 30, gap: 8 }}>
          {orderMatchups(weekList).map((m, i) => {
            const mine = m.home_roster_id === rosterId || m.away_roster_id === rosterId;
            const viewing = m.home_roster_id === seat || m.away_roster_id === seat;
            const hn = ringNames[m.home_roster_id]?.team_name || `Seat ${m.home_roster_id}`;
            const an = ringNames[m.away_roster_id]?.team_name || `Seat ${m.away_roster_id}`;
            const scored = m.home_final != null || m.away_final != null;
            const line = scored
              ? `${Number(m.home_final ?? 0).toFixed(1)} – ${Number(m.away_final ?? 0).toFixed(1)}${m.status === 'final' ? ' · FINAL' : m.status === 'live' ? ' · LIVE' : ''}`
              : m.status === 'live' ? 'LIVE' : 'not yet';
            return (
              <Pressable key={m.id} onPress={() => { tap(); ringGo(m); }} accessibilityRole="button"
                style={{ borderWidth: 1, borderColor: viewing ? t.you : t.bd, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, gap: 4, backgroundColor: viewing ? `${t.you}14` : t.surface }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Mono size={8.5} tone="faint" track={0.1}>{i + 1}/{weekList.length}{mine ? ' · MY MATCHUP' : ''}{viewing && !mine ? ' · VIEWING' : viewing ? ' · ON SCREEN' : ''}</Mono>
                  <Mono size={8.5} tone={m.status === 'live' ? 'you' : 'faint'} track={0.08}>{line}</Mono>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Mono size={11} tone={mine ? 'you' : 'text'} weight="700" style={{ flex: 1 }} numberOfLines={1}>{hn}</Mono>
                  <Mono size={9} tone="faint">vs</Mono>
                  <Mono size={11} tone={mine ? 'you' : 'text'} weight="700" style={{ flex: 1, textAlign: 'right' }} numberOfLines={1}>{an}</Mono>
                </View>
              </Pressable>
            );
          })}
          {browsing && (
            <Pressable onPress={() => { tap(); setViewRid(null); setRingOpen(false); }} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 8 }}>
              <Mono size={9} tone="you" weight="700" track={0.1}>↩ MY MATCHUP</Mono>
            </Pressable>
          )}
        </ScrollView>
      </Overlay>

      <Overlay
        visible={feedOpen}
        title="🧛 The vampire"
        subtitle="THE STEAL WINDOW · SINK THE TEETH"
        onClose={() => { setFeedOpen(false); setVampVer((v) => v + 1); }}>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 30, gap: 12 }}>
          <VampireCard leagueId={leagueId} myRoster={rosterId} isCommish={false} />
        </ScrollView>
      </Overlay>

      <Overlay
        visible={!!board && slateOpen}
        title={sport !== 'nfl' ? vocab.slate : (matchup?.week ?? 0) > 200 ? 'COLLEGE SLATE' : 'NFL SLATE'}
        subtitle={`${slateTotals.games} ${slateTotals.games === 1 ? 'game' : 'games'}${slateTotals.live ? ` · ${slateTotals.live} live` : ''} · ${slateTotals.involved} with a starter from this matchup`}
        onClose={() => setSlateOpen(false)}>
        {!!board && (
          <Card style={{ paddingVertical: 2 }}>
            <SlateStrip chips={chips} sel={selGame} onSel={setSelGame} locked={locked} />
          </Card>
        )}
      </Overlay>

      {/* ── THE LINEUP IS THE BOARD (v0.322.2) ─────────────────────────────
          v0.321.0 put the LINEUP behind the centre chip and left the NFL slate
          on the board. Wrong way round — the founder: "I still want the head
          to head line up on the matchup board, but the nfl game slate is what
          pops up if clicked on the center chip."

          The lineup IS long on a phone, and that was the argument for hiding
          it. But this screen is the matchup board, and the head to head is the
          thing it is for; the slate is reference material, and the shorter of
          the two besides. See the web board for the same note. */}
      {!!board && (
        <>
          <Card style={{ paddingVertical: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 6 }}>
              <Mono size={8.5} tone="faint" weight="700" track={0.1}>STARTERS</Mono>
              {/* 0178: both lineups are open all week, each spot locking at its
                  own player's kickoff. The rule of the screen, said once. */}
              {!locked && <Mono size={8} tone="faint" numberOfLines={1} style={{ flexShrink: 1 }}>open · each spot locks at its own {vocab.start}</Mono>}
            </View>
            {board.starters.map((row) => {
              const auto = bb.has(row.slot);
              const settable = canEdit(row.slot);
              const d = slotDefs.find((x) => x.slot === row.slot);
              const accepts = d ? slotAcceptsLabel(d) || d.pos.join('/') : '';
              // THE WARNING IN THE SPOT (v0.563.1, founder: "let's have a
              // warning in the bestball spots"). An illegal roster (0360)
              // keeps its best-ball spots empty; the banner says why, but the
              // spot itself just read "🎯 BEST BALL". Either side.
              const homeWhy = auto && !row.home && bbOff[String(board.home.rosterId)] ? issues[String(board.home.rosterId)] ?? 'too many active players' : undefined;
              const awayWhy = auto && !row.away && bbOff[String(board.away.rosterId)] ? issues[String(board.away.rosterId)] ?? 'too many active players' : undefined;
              const offNote = (why: string, alignRight: boolean) => (
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Mono size={10} tone="warn" weight="700" style={{ textAlign: alignRight ? 'right' : 'left' }}>🎯 BEST BALL — OFF</Mono>
                  <Mono size={8} tone="dim" numberOfLines={3} style={{ textAlign: alignRight ? 'right' : 'left', lineHeight: 11 }}>
                    {`${alignRight ? 'Their' : 'Your'} roster isn’t legal — ${why}`}
                  </Mono>
                </View>
              );
              return (
                <View key={row.slot}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 7, borderTopWidth: 1, borderTopColor: t.bd }}>
                  {row.home ? (
                    <>
                      <BoardCell e={row.home} align="left" onGame={gameOpener(row.home)}
                        onName={() => openPlayerCard({ slug: row.home!.slug, name: row.home!.name, pos: row.home!.pos, team: row.home!.team ?? '', week: matchup?.week, userId })} />
                      {/* ⇄ THE SWAP, as its own small chip (founder). The row
                          used to be one button that opened the picker, which
                          left no way to simply READ about the player standing
                          in it. */}
                    </>
                  ) : homeWhy ? offNote(homeWhy, false) : (
                    <Pressable onPress={() => { if (settable) { tap(); setPickerSlot(pickerSlot === row.slot ? null : row.slot); } }} style={{ flex: 1 }}>
                      <Mono size={10} tone={settable ? 'you' : 'faint'}>{auto ? '🎯 BEST BALL' : settable ? `+ SET ${row.label}` : 'Empty'}</Mono>
                      {settable && !!accepts && <Mono size={8} tone="faint" numberOfLines={1}>{`takes ${accepts}`}</Mono>}
                    </Pressable>
                  )}
                  {/* ⇄ THE SWAP KEEPS ITS SPACE EVEN WHEN IT ISN'T THERE
                      (v0.303.2, founder: "bestball middle text is not aligned
                      with non bestball"). It used to render only on a settable
                      spot, so a BEST-BALL row — which is never settable — lost
                      the chip's width and every column after it slid across.
                      One board, one set of columns: the chip's box is always
                      here, sometimes empty. */}
                  <View style={{ width: 26, alignItems: 'center' }}>
                    {row.home && settable && (
                      <Pressable hitSlop={8} onPress={() => { tap(); setPickerSlot(pickerSlot === row.slot ? null : row.slot); }}
                        style={{ borderWidth: 1, borderColor: t.bd, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 3 }}>
                        <Mono size={9} tone="you" weight="700">⇄</Mono>
                      </Pressable>
                    )}
                  </View>
                  {/* 12.5 in a SCORE_W box (v0.368.1, founder: "room to make
                      the points larger?"; widened v0.732.1 for the six-char
                      "(21.1)" projection, which wrapped in the old 42px). */}
                  <View style={{ width: SCORE_W, alignItems: 'flex-end' }}>
                    <Mono size={12.5} weight="700" numberOfLines={1} tone={row.home && row.home.state === 'pre' ? 'faint' : 'text'} style={{ textAlign: 'right' }}>
                      {scoreOf(row.home)}
                    </Mono>
                    {/* THE ZERO PENALTY (v0.648.0): a no-show costs the radius. */}
                    {!!row.penalty?.home && <Mono size={8} tone="opp" weight="700" numberOfLines={1}>{`🚫 −${row.penalty.points}`}</Mono>}
                  </View>
                  {/* …and the centre column is FIXED at the pill's own width,
                      so a long spot name ("Rookie BB", "FLEX (RB/WR/TE)") can
                      never widen it and shove the scores around. */}
                  <View style={{ width: 66, alignItems: 'center' }}>
                    <SlotPill pos={row.pos} label={row.label} />
                    {auto && <Mono size={7} tone="you" numberOfLines={1}>🎯 AUTO</Mono>}
                    {row.aim && <Mono size={8} tone="warn" weight="700" numberOfLines={1}>{`🎯 ${row.aim.awayTarget !== row.aim.target ? `${row.aim.target} | ${row.aim.awayTarget}` : row.aim.target}`}</Mono>}
                    {row.aim && bullseye && (row.aim.home || row.aim.away) && (
                      <Mono size={6.5} tone="faint" numberOfLines={1}>
                        {`${row.aim.home ? `${ringLabel(row.aim.home.dist, bullseye.radius)} ${row.aim.home.ring.toFixed(1)}` : '—'} · ${row.aim.away ? `${ringLabel(row.aim.away.dist, bullseye.radius)} ${row.aim.away.ring.toFixed(1)}` : '—'}`}
                      </Mono>
                    )}
                  </View>
                  <View style={{ width: SCORE_W, alignItems: 'flex-start' }}>
                    <Mono size={12.5} weight="700" numberOfLines={1} tone={row.away && row.away.state === 'pre' ? 'faint' : 'dim'}>
                      {scoreOf(row.away)}
                    </Mono>
                    {!!row.penalty?.away && <Mono size={8} tone="opp" weight="700" numberOfLines={1}>{`🚫 −${row.penalty.points}`}</Mono>}
                  </View>
                  <BoardCell e={row.away} align="right" onGame={gameOpener(row.away)}
                    empty={awayWhy ? offNote(awayWhy, true) : undefined}
                    onName={row.away ? () => openPlayerCard({ slug: row.away!.slug, name: row.away!.name, pos: row.away!.pos, team: row.away!.team ?? '', week: matchup?.week, userId }) : undefined} />
                </View>
              );
            })}
          </Card>
          {/* BENCH and the stashes, BOTH SIDES (v0.249.0, founder). Classic
              lineups are open all week (0178), so there was never anything to
              withhold here — the board already fills their starting spots from
              this very roster. Rows pair by INDEX and nothing more, because two
              benches are just two lists: whichever side runs out first leaves
              its half of the row empty rather than stretching to match.
              Column widths mirror the STARTERS rows above so the two cards read
              as one board rather than two tables. */}
          {(['bench', 'ir'] as const).map((k) => {
            const rows = Math.max(board[k].home.length, board[k].away.length);
            if (!rows) return null;
            return (
              <Card key={k} style={{ paddingVertical: 2 }}>
                <Mono size={8.5} tone="faint" weight="700" track={0.1} style={{ paddingVertical: 6 }}>
                  {k === 'bench' ? 'BENCH' : 'TAXI / IR'}
                </Mono>
                {Array.from({ length: rows }, (_, i) => {
                  const h = board[k].home[i] ?? null;
                  const a = board[k].away[i] ?? null;
                  return (
                    <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 7, borderTopWidth: 1, borderTopColor: t.bd }}>
                      {h ? <BoardCell e={h} align="left" onGame={gameOpener(h)}
                             onName={() => openPlayerCard({ slug: h.slug, name: h.name, pos: h.pos, team: h.team ?? '', week: matchup?.week, userId })} /> : <View style={{ flex: 1 }} />}
                      {/* ⇄ ON THE BENCH TOO (v0.640.1, founder). The same
                          26px box the starters rows keep, so the score
                          columns line up card to card; filled only on MY
                          bench, for a man who can still be started. */}
                      <View style={{ width: 26, alignItems: 'center' }}>
                        {h && k === 'bench' && canBenchPick(h.slug) && (
                          <Pressable hitSlop={8} onPress={() => { tap(); setBenchPick(h.slug); }}
                            style={{ borderWidth: 1, borderColor: t.bd, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 3 }}>
                            <Mono size={9} tone="you" weight="700">⇄</Mono>
                          </Pressable>
                        )}
                      </View>
                      <Mono size={12.5} weight="700" numberOfLines={1} tone={h && h.state === 'pre' ? 'faint' : 'dim'} style={{ width: SCORE_W, textAlign: 'right' }}>
                        {h ? (k === 'ir' && onIr.has(h.slug) && h.state === 'pre' ? '—' : scoreOf(h)) : ''}
                      </Mono>
                      <Mono size={8} tone="faint" weight="700">{k === 'bench' ? 'BN' : onIr.has((h ?? a)!.slug) ? 'IR' : 'TX'}</Mono>
                      <Mono size={12.5} weight="700" numberOfLines={1} tone={a && a.state === 'pre' ? 'faint' : 'dim'} style={{ width: SCORE_W }}>
                        {a ? (k === 'ir' && onIr.has(a.slug) && a.state === 'pre' ? '—' : scoreOf(a)) : ''}
                      </Mono>
                      {a ? <BoardCell e={a} align="right" onGame={gameOpener(a)}
                             onName={() => openPlayerCard({ slug: a.slug, name: a.name, pos: a.pos, team: a.team ?? '', week: matchup?.week, userId })} /> : <View style={{ flex: 1 }} />}
                    </View>
                  );
                })}
              </Card>
            );
          })}
        </>
      )}

      {/* The plain setter grid, now the FALLBACK ONLY: the board covers both
          sides of the lock since v0.237.0, but if it can't assemble this is
          still a working lineup editor rather than a blank screen. */}
      {!board && (
      <Card style={{ paddingVertical: 2 }}>
        {slotDefs.map((d, i) => {
          const auto = bb.has(d.slot);
          const my = effective.mine[d.slot];
          const their = effective.theirs[d.slot];
          const accepts = slotAcceptsLabel(d);
          return (
          <View key={d.slot} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: t.bd }}>
            {/* The spot as the commissioner built it: what it's CALLED, and —
                when the name doesn't already say it — what it ACCEPTS. A custom
                label ("Only NFC Players") hides eligibility entirely, which is
                exactly when a manager needs the positions spelled out. */}
            <View style={{ width: 76 }}>
              <Mono size={9} tone={auto ? 'you' : 'dim'} weight="700" numberOfLines={1}>{nameOf(d)}{auto ? ' 🎯' : ''}</Mono>
              {!!accepts && <Mono size={8} tone="faint" numberOfLines={1}>{accepts}</Mono>}
            </View>
            <Pressable
              onPress={() => { if (canEdit(d.slot)) { tap(); setPickerSlot(pickerSlot === d.slot ? null : d.slot); } }}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              {auto && !locked ? (
                <Mono size={9} tone="faint">BEST BALL — fills itself{'\n'}with your top scorer{sport !== 'nfl' ? ' each night' : ''}</Mono>
              ) : my ? (
                <>
                  <Face slug={my} />
                  <View style={{ flexShrink: 1 }}>
                    <Display size={12.5}>{prettySlug(my)}</Display>
                    <Mono size={8} tone="faint">{slugMeta(my).team}</Mono>
                  </View>
                </>
              ) : (
                <Mono size={10} tone={canEdit(d.slot) ? 'you' : 'faint'}>{canEdit(d.slot) ? '+ SET' : '—'}</Mono>
              )}
            </Pressable>
            <Mono size={12} tone="you" weight="700">{locked || my ? r1(pts(my, d.pos, d.slot)) : ''}</Mono>
            {locked && (
              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 7 }}>
                <Mono size={12} tone="dim" weight="700">{r1(pts(their, d.pos, d.slot))}</Mono>
                {their
                  ? <View style={{ flexShrink: 1, alignItems: 'flex-end' }}>
                      <Display size={12.5}>{prettySlug(their)}</Display>
                    </View>
                  : <Mono size={10} tone="faint">—</Mono>}
              </View>
            )}
          </View>
          );
        })}
      </Card>
      )}
      {saveNote && <Mono size={9} tone={saveNote.startsWith('✓') ? 'faint' : 'warn'}>{saveNote}</Mono>}

      {pickerSheets}

      {/* ── ▦ ALL FIELDS, in a sheet (v0.270.0) ────────────────────────────
          Every NFL game with a starter on either side, one live drive chart
          each — the drip board's all-fields sheet, fed by classic's lineup.
          Tapping a field goes deeper: it closes this sheet and opens that
          game's field + full play log (stacked Modals are flaky on Android,
          so the sheets take turns instead). */}
      <Overlay
        visible={fieldsOpen}
        title="All fields"
        subtitle="EVERY GAME WITH A STARTER · LIVE DRIVES"
        onClose={() => setFieldsOpen(false)}>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 12, gap: 12, paddingBottom: 30 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={t.you} colors={[t.you]} />}>
          {/* Tap a field to SELECT it for the reader (v0.390.2); the play log
              is its own link on the right, as before. */}
          <FieldsList week={matchup?.week ?? 0} empty="No games on this week's feed yet."
            games={fieldGames.map((g) => ({ key: g.key, away: g.away, home: g.home, team: g.team }))}
            extra={(g) => (
              <Pressable onPress={() => { tap(); setFieldsOpen(false); setFieldGame(g.team); }} hitSlop={8}>
                <Mono size={8} tone="faint">play log ▸</Mono>
              </Pressable>
            )} />
        </ScrollView>
      </Overlay>

      {/* ── One game's field + PLAY LOG (v0.270.0, founder) ────────────────
          Opened from a tapped game line (or a field above): the live drive
          chart on top, then every play of the game newest first — quarter
          clock, description, and the score after each scoring play. */}
      <Overlay
        visible={!!fieldGame}
        title={fieldFeed ? `${fieldFeed.away} @ ${fieldFeed.home}` : 'Game field'}
        subtitle="LIVE FIELD · FULL PLAY LOG"
        onClose={() => setFieldGame(null)}>
        {!!fieldGame && !!matchup && (
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 12, paddingBottom: 30 }}>
            <FieldView week={matchup.week} team={fieldGame} clock={Number.MAX_SAFE_INTEGER} />
            {!fieldFeed?.plays.length && (
              <Mono size={10} tone="faint" style={{ marginTop: 12, textAlign: 'center' }}>No plays yet — the log fills in live.</Mono>
            )}
            {!!fieldFeed && [...fieldFeed.plays].reverse().map((p, i) => (
              <View key={p.pid ?? `${p.c}-${i}`} style={{ flexDirection: 'row', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: t.bd }}>
                <View style={{ width: 58 }}>
                  <Mono size={8.5} tone="faint">{fmtQClock(p.c)}</Mono>
                  <Mono size={8} tone="faint" style={{ marginTop: 1 }}>{p.tm}</Mono>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 11, lineHeight: 15, color: p.sc ? t.warn : p.to ? t.opp : t.text }}>{p.txt}</Text>
                  {!!p.sc && (
                    <Mono size={8.5} tone="warn" style={{ marginTop: 1 }}>{`${fieldFeed.away} ${p.as} — ${p.hs} ${fieldFeed.home}`}</Mono>
                  )}
                </View>
              </View>
            ))}
          </ScrollView>
        )}
      </Overlay>

      {/* Bench, as chips — the FALLBACK's bench. The board draws its own with
          game lines, so this would otherwise be the same players twice. */}
      {!board && (
      <Card>
        <Mono size={9} tone="faint" weight="700" style={{ marginBottom: 8 }}>BENCH</Mono>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {bench.map((p) => (
            <View key={p.slug} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Chip label={`${shortName(p.full)} · ${p.pos}${locked ? ` · ${r1(pts(p.slug))}` : ''}`} dim onPress={() => {}} />
              <InjuryNow slug={p.slug} size={8} />
            </View>
          ))}
          {!bench.length && <Mono size={10} tone="faint">everyone's starting</Mono>}
        </View>
      </Card>
      )}

      {adjusts.length > 0 && (
        <Card>
          <Mono size={9} tone="faint" weight="700" style={{ marginBottom: 6 }}>{`✏️ COMMISSIONER ADJUSTMENTS · ${(adjWeek != null ? weekTitle(adjWeek) : "WEEK")}`}</Mono>
          {adjusts.map((a) => (
            <Text key={a.slug} style={{ fontSize: 11, lineHeight: 17, color: t.text }}>
              <Text style={{ fontWeight: '700' }}>{a.name}</Text>
              <Text style={{ fontWeight: '700', color: a.points > 0 ? t.you : t.warn }}>{` ${a.points > 0 ? '+' : ''}${r1(Number(a.points))}`}</Text>
              <Text style={{ color: t.dim }}>{` — ${a.note}`}</Text>
            </Text>
          ))}
          <Mono size={8.5} tone="faint" style={{ marginTop: 4 }}>Already included in each player's points above.</Mono>
        </Card>
      )}
    </ScrollView>
    </View>
  );
}
