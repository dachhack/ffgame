// League home (0182), native — the hub an open league lands on. The web
// LeagueHubPage's sibling: instead of dropping straight onto the matchup
// board, a league opens HERE, and the board / team desk / chat / shop /
// commissioner's tools are each one tile away. The tab strip stays — the hub
// is the 🏠 LEAGUE tab, and the strip is still the fast lane between rooms.
import { Ev, track } from '@drip/core/analytics';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { leagueNote, leagueSignals, nativeRosters, leaguePool, matchupTeams, playoffState, leagueGameMode, leaveLeague, friendlyError, leagueContracts, chatMembers, setLeagueArchived, vampireState, feedingBell, leagueWeekScoreboard, defaultOpenWeek, leagueWriteApi, leagueDefaultSeeds, type PlayoffState, type TeamInfo, type VampireState } from '@drip/core/data/liveApi';
import { LadderCard } from '../ui/Ladder';
import { TiersCard } from '../ui/LeagueTiers';
import { useTheme, alpha, MONO, fs, fsTight } from '../theme.native';
import { tap, warn } from '../ui/feedback';
import { Mono } from '../ui/prims';
import { Overlay } from '../ui/Overlay';
import { openPlayerCard } from '../ui/PlayerCardSheet';
import { InjuryNow } from '../ui/rosterGroup';
import { PushPrefs } from '../ui/SettingsModal';
import { Standings, Playoffs, GuillotineCard, VampireCard, DartsBoard, BracketPlanCard } from '../ui/LeagueExtras';
import { playoffWeeks } from '@drip/core/data/bracketPlan';
import { ScoringView, RosterRulesView, RegisterView, RecruitView, ApiKeysView } from '../ui/LeagueInfo';
import { LeagueHistoryView } from '../ui/LeagueHistory';
import { useLeagueScroll } from '../ui/scrollChrome';
import { weekTitle } from '@drip/core/data/nflSlate';

export type LeagueRoom = 'picks' | 'draft' | 'team' | 'chat' | 'commishtools';

/** ── THE GEAR (0341) ────────────────────────────────────────────────────────
 *
 *  Founder, with Sleeper's LEAGUE tab open beside ours: "Put all the league
 *  settings and info that is there now in a chip up by the league name. Hit
 *  the chip, open the settings."
 *
 *  The chip belongs beside the NAME, which App.tsx renders — one component up
 *  from this screen and with no business knowing what a vampire card is. So
 *  the sheet is a module-level bus, the same shape as `openPlayerCard`: App
 *  renders the chip and calls `openLeagueSettings`, a host mounted once
 *  presents it, and everything it opens stays here where it already lived.
 *
 *  v0.467.0 — founder: "Need a way to go back to the settings. The settings
 *  chip only works on the league tab." The first cut installed this context
 *  from LeagueHome, which meant it was torn down the moment you left the
 *  LEAGUE tab — so on MATCHUP, MY TEAM or CHAT the chip was still drawn and
 *  did nothing, which is worse than not drawing it. The CHIP lives as long as
 *  a league is open, so its context has to as well: App installs it now, for
 *  the whole time `open` is set, and clears it when the league closes. */
export interface LeagueSettingsReq {
  leagueId: string; rosterId: number | null; native: boolean; commish: boolean;
  teamName?: string | null;
  onGo: (room: LeagueRoom) => void;
  onShop: () => void;
  onBack: () => void;
  onMessage: (peerId: string, peer: string) => void;
  onTrade: (rosterId: number) => void;
}
let settingsListener: ((p: LeagueSettingsReq | null) => void) | null = null;
/** What the gear needs, installed by the league screen rather than threaded
 *  through App — which knows the league's id and nothing else about it. Null
 *  the moment the league closes, so the chip cannot open a stale league. */
let settingsReq: LeagueSettingsReq | null = null;
export const setLeagueSettingsCtx = (p: LeagueSettingsReq | null): void => { settingsReq = p; };
/** True when the chip has something to open — App hides it otherwise rather
 *  than offering a gear that does nothing. */
export const leagueSettingsReady = (leagueId: string): boolean => settingsReq?.leagueId === leagueId;
export const openLeagueSettings = (): void => {
  if (!settingsReq) return;
  track(Ev.hubTileOpened, { tile: 'settings' });
  settingsListener?.(settingsReq);
};
export function LeagueSettingsHost() {
  const [req, setReq] = useState<LeagueSettingsReq | null>(null);
  useEffect(() => { settingsListener = setReq; return () => { settingsListener = null; }; }, []);
  if (!req) return null;
  return <LeagueSettingsSheet req={req} onClose={() => setReq(null)} />;
}


// ── THE SHEET THE GEAR OPENS ────────────────────────────────────────────────
export function LeagueSettingsSheet({ req, onClose }: { req: LeagueSettingsReq; onClose: () => void }) {
  return (
    <Overlay visible title="League settings" subtitle="TEAMS · RULES · HISTORY · ALERTS" onClose={onClose}>
      <LeagueMenu leagueId={req.leagueId} teamName={req.teamName} rosterId={req.rosterId}
        native={req.native} commish={req.commish}
        onGo={(r) => { onClose(); req.onGo(r); }}
        onShop={() => { onClose(); req.onShop(); }}
        onBack={() => { onClose(); req.onBack(); }}
        onMessage={(id, peer) => { onClose(); req.onMessage(id, peer); }}
        onTrade={(rid) => { onClose(); req.onTrade(rid); }} />
    </Overlay>
  );
}

// ── THE LEAGUE TAB (0341) ───────────────────────────────────────────────────
// Founder: "Let's follow the sleeper convention for my league. Matchups
// summary, rankings, then activity."
//
// What was here was a MENU — twelve tiles, each a door to a sheet. Sleeper's
// is a PAGE: this week's games, the table, what the league just did. The
// second reads as a league; the first reads as a filing cabinet you have to
// open a drawer of before anything tells you what is happening.
//
// So the tiles go behind the gear beside the league's name (App renders the
// chip, `openLeagueSettings` opens it) and THIS is the league: three sections,
// in the order a person asks about them.
export function LeagueHome(props: {
  leagueId: string;
  teamName?: string | null;
  rosterId: number | null;
  native: boolean;
  commish: boolean;
  onGo: (room: LeagueRoom) => void;
  onMessage: (peerId: string, peer: string) => void;
  onTrade: (rosterId: number) => void;
  onShop: () => void;
  onBack: () => void;
}) {
  const { leagueId, rosterId, native, commish } = props;
  const t = useTheme();
  const chromeScroll = useLeagueScroll();   // the shell's folding chrome (v0.356.0)
  const [sb, setSb] = useState<Awaited<ReturnType<typeof leagueWeekScoreboard>> | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  const [teams, setTeams] = useState<Record<number, TeamInfo>>({});
  /** The bracket (v0.745.0): the week arrows reach the playoff weeks, and a
   *  playoff week with no games yet shows the bracket, real or projected. */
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
  const [activityOpen, setActivityOpen] = useState(false);

  // WHICH WEEK THIS OPENS ON (v0.465.2). Founder: "We should move default
  // views to the next week on Weds AM" — and the rule for that already
  // existed, in core's `openWeekFrom` (v0.401.0): a week stays open until the
  // first Wednesday 00:00 ET after its games are done. Tuesday is when you
  // read what just happened; Wednesday is when you start caring about what is
  // next.
  //
  // This page was not asking it. It let the RPC default, and the RPC's own
  // rule was "the lowest week not final" — which rolls the moment the last
  // matchup STAMPS, on Tuesday morning. So LEAGUE showed week 3 while MATCHUP,
  // which does ask, still showed week 2. One league, two answers, on the same
  // phone. It asks now, so the two tabs cannot disagree.
  useEffect(() => {
    let alive = true;
    if (week != null) return;
    defaultOpenWeek(leagueId).then((w) => { if (alive && w != null) setWeek(w); }).catch(() => {});
    return () => { alive = false; };
  }, [leagueId, week]);

  // THE SCOREBOARD, on a poll. Once a person pages, their choice sticks rather
  // than being pulled back by the next tick.
  useEffect(() => {
    let alive = true;
    const load = () => leagueWeekScoreboard(leagueId, week).then((r) => {
      if (!alive || !r?.ok) return;
      setSb(r);
      if (week == null && r.week != null) setWeek(r.week);
      const ids = [...new Set((r.games ?? []).flatMap((g) => [g.home.roster_id, g.away.roster_id]))];
      if (ids.length) matchupTeams(leagueId, ids).then((tm) => { if (alive) setTeams(tm); }).catch(() => {});
    }).catch(() => {});
    void load();
    const id = setInterval(load, 30000);
    return () => { alive = false; clearInterval(id); };
  }, [leagueId, week]);

  const pWeeks = playoffWeeks(ps);
  const weeks = [...new Set([...(sb?.weeks ?? []), ...pWeeks])].sort((a, b) => a - b);
  const at = weeks.indexOf(week ?? -1);
  /** A playoff week whose games aren't built yet: the bracket stands in. */
  const planWeek = ps != null && week != null && pWeeks.includes(week) && sb?.week === week && (sb.games ?? []).length === 0;
  const step = (d: number) => { const n = weeks[at + d]; if (n != null) { tap(); setWeek(n); } };
  const nameOf = (rid: number, fallback: string | null) => teams[rid]?.team_name || fallback || `Roster ${rid}`;
  const num = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));

  const Section = ({ title, right }: { title: string; right?: React.ReactNode }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 18, marginBottom: 6 }}>
      <Text style={{ fontSize: 17, fontWeight: '700', color: t.text }}>{title}</Text>
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );

  return (
    <ScrollView style={{ flex: 1 }} {...chromeScroll} contentContainerStyle={{ padding: 12, paddingBottom: 104 }}>
      {!!props.teamName && <Mono size={9.5} tone="faint">you are {props.teamName}{commish ? ' · commissioner' : ''}</Mono>}

      {/* ── MATCHUPS ──────────────────────────────────────────────────────
          The week's games, each side's total, and who is ahead. A side still
          being played is marked rather than silently mixed in with a final —
          the number means something different before the whistle. */}
      <Section title="Matchups" right={weeks.length > 1 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Pressable hitSlop={8} disabled={at <= 0} onPress={() => step(-1)}>
            <Mono size={13} weight="700" tone={at <= 0 ? 'faint' : 'you'}>‹</Mono>
          </Pressable>
          <Mono size={10} weight="700" tone="dim">{week != null ? weekTitle(week) : 'WEEK —'}</Mono>
          <Pressable hitSlop={8} disabled={at < 0 || at >= weeks.length - 1} onPress={() => step(1)}>
            <Mono size={13} weight="700" tone={at < 0 || at >= weeks.length - 1 ? 'faint' : 'you'}>›</Mono>
          </Pressable>
        </View>
      ) : undefined} />
      {planWeek && ps && week != null && <BracketPlanCard ps={ps} defaultSeeds={dfltSeeds} week={week} myRoster={rosterId} />}
      {sb && !planWeek && (sb.games ?? []).length === 0 && (
        <Mono size={9.5} tone="faint" style={{ lineHeight: 14 }}>No games scheduled for this week yet.</Mono>
      )}
      {(sb?.games ?? []).map((g) => {
        const hp = g.home.points, ap = g.away.points;
        const hw = hp != null && ap != null && hp > ap;
        const aw = hp != null && ap != null && ap > hp;
        const mine = rosterId != null && (g.home.roster_id === rosterId || g.away.roster_id === rosterId);
        const side = (s: typeof g.home, won: boolean) => (
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontSize: 13.5, fontWeight: won ? '800' : '600', color: won ? t.text : t.dim }}>
              {nameOf(s.roster_id, s.team)}
            </Text>
            <Text style={{ fontFamily: MONO, fontSize: 15, fontWeight: '700', color: won ? t.you : t.text, marginTop: 2 }}>
              {num(s.points)}{s.live ? <Mono size={8.5} tone="warn"> LIVE</Mono> : null}
            </Text>
          </View>
        );
        return (
          <View key={g.matchup_id} style={{
            borderWidth: StyleSheet.hairlineWidth, borderColor: mine ? t.you : t.bd, borderRadius: 10,
            backgroundColor: mine ? alpha(t.you, 8) : 'transparent',
            paddingHorizontal: 12, paddingVertical: 10, marginTop: 8,
          }}>
            {!!(g.playoff || g.label) && (
              <Mono size={8} tone="faint" track={0.1} style={{ marginBottom: 4 }}>
                {g.label || (g.consolation ? 'CONSOLATION' : 'PLAYOFF')}
              </Mono>
            )}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {side(g.home, hw)}
              <Mono size={9} tone="faint">vs</Mono>
              {side(g.away, aw)}
            </View>
          </View>
        );
      })}

      {/* ── RANKINGS ──────────────────────────────────────────────────────
          The table, inline. It used to be a tile that opened a sheet, which
          is one tap to learn where you are in your own league. */}
      {/* 💍 Tuesday's weddings (v0.653.0) — renders nothing elsewhere. */}
      {/* the shotgun wedding card left this page (v0.706.0): the vows are the two teams' and the commissioner's, on My Team › Trades */}
      {/* 🏆 The bracket rides ABOVE the table once it exists (v0.743.0, founder):
          come playoff time it is the question, and the 🏆 sheet was a tile away. */}
      <Playoffs leagueId={leagueId} hideEmpty />
      <Section title="Standings" />
      <GuillotineCard leagueId={leagueId} myRoster={rosterId} />
      <VampireCard leagueId={leagueId} myRoster={rosterId} isCommish={commish} />
      <Standings leagueId={leagueId} myRoster={rosterId} />
      <LadderCard leagueId={leagueId} />
      <TiersCard leagueId={leagueId} myRoster={rosterId} />
      <DartsBoard leagueId={leagueId} myRoster={rosterId} week={week} />

      {/* ── ACTIVITY ──────────────────────────────────────────────────────
          What the league just did. The register in full is long, so the page
          carries it and the sheet is there for reading back through it. */}
      {native && <Section title="Activity" right={
        <Pressable hitSlop={8} onPress={() => { tap(); setActivityOpen(true); }}>
          <Mono size={10} weight="700" tone="you">View all</Mono>
        </Pressable>} />}
      {native && (
        <View style={{ maxHeight: 420, overflow: 'hidden' }}>
          <RegisterView leagueId={leagueId} />
        </View>
      )}

      <Overlay visible={activityOpen} title="League register" subtitle="EVERY MOVE SINCE THE DRAFT · NEWEST FIRST" onClose={() => setActivityOpen(false)}>
        <RegisterView leagueId={leagueId} />
      </Overlay>
    </ScrollView>
  );
}

/** THE MENU, NOW BEHIND THE GEAR (0341). Every tile it ever had, unchanged —
 *  what moved is where you reach it from. The page in front of it is the
 *  league; this is the filing cabinet, and a filing cabinet is a fine thing to
 *  have as long as it is not the first thing you see. */
function LeagueMenu({ leagueId, teamName, rosterId, native, commish, onGo, onShop, onBack, onMessage, onTrade }: {
  leagueId: string;
  teamName?: string | null;
  rosterId: number | null;
  native: boolean;
  commish: boolean;
  onGo: (room: LeagueRoom) => void;
  /** 👥 Teams & rosters actions (v0.356.3): open a DM with a member / open
   *  MY TEAM's propose sheet pointed at a seat. */
  onMessage: (peerId: string, peer: string) => void;
  onTrade: (rosterId: number) => void;
  /** Opens the board with the power-up shop already up. */
  onShop: () => void;
  onBack: () => void;
}) {
  const t = useTheme();
  // The note lives HERE now (0182.1 — off the board, founder's call), so the
  // commissioner's empty-state prompt shows too, not just a standing note.
  const [note, setNote] = useState<{ text: string; canEdit: boolean } | null>(null);
  const [teamsOpen, setTeamsOpen] = useState(false);
  // 🔔 Alerts (v0.272.0 — off the MY TEAM tabs, founder's call): push prefs
  // in a sheet. Device-level settings, so any member gets the tile.
  const [alertsOpen, setAlertsOpen] = useState(false);
  // The league's own reference sheets (v0.274.0, founder's menu list). One
  // piece of state: only ever one sheet is up, and `null` is the menu itself.
  const [sheet, setSheet] = useState<null | 'standings' | 'scoring' | 'roster' | 'register' | 'recruit' | 'vampire' | 'history' | 'api'>(null);
  // Is the write API on here? One probe decides whether members see the 🔑 tile (0352).
  const [writeApi, setWriteApi] = useState(false);
  useEffect(() => { leagueWriteApi(leagueId).then((v) => setWriteApi(v === true)).catch(() => {}); }, [leagueId]);
  // 🧛 (v0.382.1, founder: "I dont see the feeding option in the league tab")
  // — the vampire card was buried inside the Standings sheet. A vampire
  // league gets its own tile; every other format answers `vampire:false` to
  // this one probe and no tile shows.
  const [vampSt, setVampSt] = useState<VampireState | null>(null);
  const probeVamp = () => vampireState(leagueId).then((v) => setVampSt(v.vampire ? v : null)).catch(() => {});
  // Leaving (0188) — armed on the first tap, done on the second.
  const [leaveArmed, setLeaveArmed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveErr, setLeaveErr] = useState<string | null>(null);
  // Only the commissioner's queue is still read here — the chat dot rides on
  // the nav strip, and the waiver badge left with the MY TEAM tile.
  const [sig, setSig] = useState<{ commish: { waiting: number; review: number } | null }>({ commish: null });
  const [champion, setChampion] = useState<string | null>(null);
  // Classic leagues (0157) have no power-ups, so no shop tile (v0.273.0,
  // founder). Defaults false — the tile shows until the answer lands, since
  // drip is the common case and a popping-in tile would be worse.
  const [classic, setClassic] = useState(false);
  useEffect(() => {
    leagueGameMode(leagueId)
      .then((gm) => { if (gm.ok && gm.mode === 'classic') setClassic(true); })
      .catch(() => {});
    leagueNote(leagueId)
      .then((r) => { if (r.ok && (r.text || r.can_edit)) setNote({ text: r.text ?? '', canEdit: !!r.can_edit }); })
      .catch(() => {});
    leagueSignals(leagueId)
      .then((r) => { if (r.ok) setSig({ commish: r.commish ?? null }); })
      .catch(() => {});
    // Season's end (0162): once a champion is crowned, the hub says so.
    playoffState(leagueId)
      .then((st) => { if (st.champion_team) setChampion(st.champion_team); })
      .catch(() => {});
    void probeVamp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leagueId]);

  /** NO ICONS (v0.293.1, founder: "get rid of icons on the league home"). Nine
   *  emoji in a vertical stack were nine different art styles — a scroll, a cap,
   *  a bell, a megaphone — doing the job the TITLE was already doing, in a
   *  column narrow enough that they read as noise before they read as meaning.
   *  The `icon` argument is kept and ignored rather than threaded out of nine
   *  call sites: it costs nothing, and it is where an icon would go back if the
   *  answer is "a consistent SET", not "none". */
  const tile = (_icon: string, title: string, sub: string, onPress: () => void, opts?: { accent?: boolean; badge?: string }) => (
    <Pressable key={title} onPress={() => { tap(); onPress(); }} android_ripple={{ color: alpha(t.you, 16) }}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12,
        backgroundColor: t.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd,
        ...(opts?.accent ? { borderLeftWidth: 3, borderLeftColor: t.you } : {}),
        borderRadius: 10, paddingHorizontal: 14, paddingVertical: 13, opacity: pressed ? 0.85 : 1,
      })}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ fontSize: 14.5, fontWeight: '700', color: t.text }}>{title}</Text>
          {!!opts?.badge && (
            <View style={{ backgroundColor: t.you, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 }}>
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontFamily: MONO, fontSize: fsTight(8.5), fontWeight: '700', color: t.onAccent }}>{opts.badge}</Text>
            </View>
          )}
        </View>
        <Text style={{ fontFamily: MONO, fontSize: 9, color: t.dim, marginTop: 2, lineHeight: 12 }}>{sub}</Text>
      </View>
      <Text style={{ fontFamily: MONO, fontSize: 12, color: t.faint }}>→</Text>
    </Pressable>
  );

  const doLeave = async () => {
    if (leaving) return;
    if (!leaveArmed) { tap(); setLeaveArmed(true); return; }
    setLeaving(true); setLeaveErr(null);
    try {
      const r = await leaveLeague(leagueId);
      if (!r.ok) { warn(); setLeaveErr(friendlyError(r.error ?? 'that didn\u2019t work')); setLeaveArmed(false); return; }
      // Straight out to the leagues list — the screen behind this one is a
      // league this account is no longer in.
      onBack();
    } catch (x) { warn(); setLeaveErr(friendlyError(x)); setLeaveArmed(false); }
    finally { setLeaving(false); }
  };

  return (
    // `flexShrink: 1`, NOT `flex: 1` — the sheet's card has `maxHeight: '92%'`
    // and no fixed height, so it sizes to its children. A `flex: 1` child of an
    // auto-height parent resolves to ZERO, which is why the first cut of this
    // opened as a header and nothing else (founder: "It didn't actually pop up
    // when I hit it. Just a tiny peek at the bottom"). Every other Overlay in
    // the app passes flexShrink; this one kept `flex: 1` from the days it was
    // the whole screen.
    <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 12, paddingBottom: 40, gap: 10 }}>
      {!!champion && (
        <View style={{ backgroundColor: alpha(t.you, 14), borderWidth: StyleSheet.hairlineWidth, borderColor: t.you, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 11 }}>
          <Text style={{ fontSize: 14.5, fontWeight: '800', color: t.text }}>🏆 {champion}</Text>
          <Mono size={9} tone="faint" style={{ marginTop: 2 }}>LEAGUE CHAMPIONS — the season is in the books</Mono>
        </View>
      )}
      {/* NO SECOND TITLE (founder): the app header one row up became the
          league's name at header size in v0.279.3, and printing it again here
          just pushed the menu down. What is left is the line the header
          doesn't carry — which seat you are — and the way out. */}
      {/* No "← leagues" here (v0.356.2, founder) — the brand bar's
          "← my leagues" is the one exit, and a second one was noise. */}
      {!!teamName && <Mono size={9.5} tone="faint">you are {teamName}{commish ? ' · commissioner' : ''}</Mono>}

      {!!note && (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: alpha('#A87BD8', 10), borderWidth: StyleSheet.hairlineWidth, borderColor: '#A87BD8', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8 }}>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontFamily: MONO, fontSize: fs(8.5), fontWeight: '700', letterSpacing: 1, color: '#A87BD8', paddingTop: 1 }}>LEAGUE NOTE</Text>
          {note.text
            ? <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: t.text }}>{note.text}</Text>
            : <Text style={{ flex: 1, fontFamily: MONO, fontSize: 9.5, lineHeight: 13, color: t.faint }}>nothing posted — say something to the league</Text>}
          {note.canEdit && (
            <Pressable hitSlop={6} onPress={() => { tap(); onGo('commishtools'); }}>
              <Text style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: '700', color: t.dim }}>✎ {note.text ? 'edit' : 'write'}</Text>
            </Pressable>
          )}
        </View>
      )}

      {/* MATCHUP / MY TEAM / CHAT / FIELDS are NOT here (v0.275.0, founder):
          the first three are one tap away on the nav strip above this screen,
          and ▦ FIELDS is a chip on the matchup board itself. A menu that
          repeats the strip is a menu you have to read twice. The shop stays —
          it has no chip anywhere, and drip coin is yours, not the league's. */}
      {rosterId != null && !classic && tile('◈', 'Power-up shop', 'spend drip coin — opens on your board', () => { track(Ev.hubTileOpened, { tile: 'shop' }); onShop(); })}
      {/* ── THE LEAGUE ITSELF (v0.274.0, founder's list) ────────────────────
          Above this line is YOUR week — your board, your team, the chat. Below
          it is the league: who's in it, what it did, and the rules it runs on.
          The heading is what stops the menu reading as one undifferentiated
          pile of nine tiles. */}
      {/* No "THE LEAGUE" label (v0.356.2, founder) — the whole screen is the
          league; the tiles say what they are. */}

      {native && tile('👥', 'Teams & rosters', "teams · rosters · owners", () => { track(Ev.hubTileOpened, { tile: 'teams' }); setTeamsOpen(true); })}
      {native && tile('', 'Draft room', 'players · board · teams · queue', () => { track(Ev.hubTileOpened, { tile: 'draft' }); onGo('draft'); })}
      {native && tile('🏆', 'Standings', 'table · playoff bracket', () => { track(Ev.hubTileOpened, { tile: 'standings' }); setSheet('standings'); })}
      {/* 🧛 the vampire's own door (v0.382.1) — the card also still rides the
          Standings sheet, but feeding is an ACTION and the founder couldn't
          find it there. Badge = this seat's window is open: time to feed. */}
      {native && vampSt && tile('🧛', 'The vampire', 'steal window · feeding log · coven',
        () => { track(Ev.hubTileOpened, { tile: 'vampire' }); setSheet('vampire'); },
        feedingBell(vampSt, rosterId) ? { accent: true, badge: '🩸 time to feed' } : {})}
      {native && tile('📜', 'League register', 'adds · drops · claims · trades', () => { track(Ev.hubTileOpened, { tile: 'register' }); setSheet('register'); })}
      {/* 🏛 THE LEAGUE'S HISTORY (0324) — champions, the all-time table and the
          record book, across every season this league has rolled through. */}
      {tile('🏛', 'League history', 'champions · all-time · records', () => { track(Ev.hubTileOpened, { tile: 'history' }); setSheet('history'); })}
      {tile('⊞', 'Scoring settings', 'catalog · adjustments · scoped bonuses', () => { track(Ev.hubTileOpened, { tile: 'scoring' }); setSheet('scoring'); })}
      {native && tile('🧢', 'Roster settings', 'lineup · limits · waivers · free agency · trades', () => { track(Ev.hubTileOpened, { tile: 'roster_rules' }); setSheet('roster'); })}
      {tile('🔔', 'Alerts', 'chat · trades · waivers · playoffs', () => { track(Ev.hubTileOpened, { tile: 'alerts' }); setAlertsOpen(true); })}
      {/* 📣 RECRUIT (v0.291.0) — every member gets the tile, because the LINK
          half is every member's; the board half inside it is commish-gated and
          simply isn't drawn for anyone else. */}
      {tile('📣', 'Recruit', commish ? 'invite link · board listing' : 'invite link',
        () => { track(Ev.hubTileOpened, { tile: 'recruit' }); setSheet('recruit'); })}
      {/* 🔑 API KEYS (0352) — the commissioner, who can switch it on, or anybody
          once it is on. A tile for a shut door is a tile to ignore. */}
      {(commish || writeApi) && tile('🔑', 'API keys', writeApi ? 'run your team from another tool' : 'off — switch on under Commissioner',
        () => { track(Ev.hubTileOpened, { tile: 'api' }); setSheet('api'); })}
      {commish && tile('⚑', 'Commissioner', 'seats · rules · kit · scoring', () => { track(Ev.hubTileOpened, { tile: 'commish' }); onGo('commishtools'); },
        { accent: true, ...(sig.commish && sig.commish.waiting + sig.commish.review > 0 ? { badge: `${sig.commish.waiting + sig.commish.review} waiting` } : {}) })}

      {/* ── THE WAY OUT (0188) ────────────────────────────────────────────
          Quiet, last, and below the tiles — a door you should be able to find
          without being offered it. Two taps, because leaving is not undoable
          by you: the seat opens and the next manager inherits your team.

          The COMMISSIONER doesn't get it. `leave_league` refuses them (they
          would orphan the league — every commish RPC is
          `commissioner_id = auth.uid()`), so offering the button and then
          explaining the refusal would be worse than not offering it. Their way
          out is ⚑ COMMISSIONER → delete the league. */}
      {/* 🗄 THE SHELF (0239, founder: "the ability to archive leagues") —
          one tap, reversible, per-user: the league folds into the leagues
          list's 🗂 archive (the chip beside ADD). Everyone gets it, commissioner included:
          shelving touches nothing but your own list. */}
      <View style={{ marginTop: 22, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
        <Pressable onPress={() => { tap(); void setLeagueArchived(leagueId, true).catch(() => {}); onBack(); }}
          style={{ alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 14 }}>
          <Mono size={9.5} weight="700" tone="faint">archive this league</Mono>
        </Pressable>
        <Mono size={8.5} tone="faint" style={{ textAlign: 'center', marginTop: 2, lineHeight: 12 }}>
          Hides it from your leagues list — just for you; bring it back from 🗂 beside ADD.
        </Mono>
      </View>
      {!commish && (
        <View style={{ marginTop: 4 }}>
          {leaveErr && <Mono size={9.5} tone="opp" style={{ marginBottom: 8, lineHeight: 14 }}>{leaveErr}</Mono>}
          <Pressable disabled={leaving} onPress={doLeave} style={{ alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 14, opacity: leaving ? 0.5 : 1 }}>
            <Mono size={9.5} weight="700" tone={leaveArmed ? 'opp' : 'faint'}>
              {leaving ? 'LEAVING…' : leaveArmed ? '✕ TAP AGAIN TO LEAVE THIS LEAGUE' : 'leave this league'}
            </Mono>
          </Pressable>
          {leaveArmed && !leaving && (
            <Mono size={8.5} tone="faint" style={{ textAlign: 'center', marginTop: 2, lineHeight: 12 }}>
              Your seat opens for someone else. Your team name and roster stay with it.
            </Mono>
          )}
        </View>
      )}

      {native && <TeamsSheet visible={teamsOpen} leagueId={leagueId} myRoster={rosterId} onClose={() => setTeamsOpen(false)}
        onMessage={(peerId, peer) => { setTeamsOpen(false); onMessage(peerId, peer); }}
        onTrade={(rid) => { setTeamsOpen(false); onTrade(rid); }} />}

      {/* 🔔 push prefs, in a sheet — lived on the MY TEAM tabs (v0.268.0),
          moved here because alerts are league-wide plumbing, not roster
          management. */}
      {/* Standings moved off MY TEAM's tabs (v0.274.0): the table is the
          league's, not the team's. Playoffs ride along — the bracket answers
          the same question one round later. */}
      <Overlay visible={sheet === 'standings'} title="Standings" subtitle="THE TABLE · PLAYOFF BRACKET" onClose={() => setSheet(null)}>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 30, gap: 12 }}>
          {/* Format cards first (0221/0222): in a guillotine league the
              cutline IS the standings; both render nothing elsewhere. */}
          <GuillotineCard leagueId={leagueId} myRoster={rosterId} />
          <VampireCard leagueId={leagueId} myRoster={rosterId} isCommish={commish} />
          {/* No cap sheet here (v0.356.2, founder: "All that info is in the
              teams and rosters tab, no?") — payrolls and deals ride on 👥
              Teams & rosters, and the full front office is MY TEAM → 📜
              CONTRACTS. Standings is the table again. */}
          <Standings leagueId={leagueId} myRoster={rosterId} />
          <Playoffs leagueId={leagueId} />
        </ScrollView>
      </Overlay>

      <Overlay visible={sheet === 'vampire'} title="🧛 The vampire" subtitle="THE STEAL WINDOW · THE FEEDING LOG"
        onClose={() => { setSheet(null); void probeVamp(); /* feeding clears the tile's badge */ }}>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 30, gap: 12 }}>
          <VampireCard leagueId={leagueId} myRoster={rosterId} isCommish={commish} />
        </ScrollView>
      </Overlay>

      <Overlay visible={sheet === 'register'} title="League register" subtitle="EVERY MOVE SINCE THE DRAFT · NEWEST FIRST" onClose={() => setSheet(null)}>
        <RegisterView leagueId={leagueId} />
      </Overlay>

      <Overlay visible={sheet === 'history'} title="🏛 League history" subtitle="CHAMPIONS · ALL-TIME · THE RECORD BOOK" onClose={() => setSheet(null)}>
        <LeagueHistoryView leagueId={leagueId} />
      </Overlay>

      <Overlay visible={sheet === 'scoring'} title="⊞ Scoring settings" subtitle="HOW THIS LEAGUE TURNS PLAYS INTO POINTS" onClose={() => setSheet(null)}>
        <ScoringView leagueId={leagueId} />
      </Overlay>

      <Overlay visible={sheet === 'api'} title="🔑 API keys" subtitle="LET ANOTHER TOOL RUN YOUR TEAM" onClose={() => setSheet(null)}>
        <ApiKeysView leagueId={leagueId} />
      </Overlay>

      <Overlay visible={sheet === 'recruit'} title="📣 Recruit"
        subtitle={commish ? 'SEND A LINK · POST TO THE BOARD' : 'SEND A LINK TO A FRIEND'} onClose={() => setSheet(null)}>
        <RecruitView leagueId={leagueId} commish={commish} />
      </Overlay>

      <Overlay visible={sheet === 'roster'} title="Roster settings" subtitle="LINEUP SPOTS · LIMITS · WAIVERS · TRADES" onClose={() => setSheet(null)}>
        <RosterRulesView leagueId={leagueId} />
      </Overlay>

      <Overlay visible={alertsOpen} title="Alerts" subtitle="THIS LEAGUE · EVERY DEVICE" onClose={() => setAlertsOpen(false)}>
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 30 }}>
          <PushPrefs leagueId={leagueId} />
        </ScrollView>
      </Overlay>
    </ScrollView>
  );
}


// ── every team's roster, in a sheet (the web hub's TeamsRosters, native) ─────
// One group per seat, my team accented, players ordered by position then name.
// Each row opens the player card — the app has the sheet, so a roster listing
// that DIDN'T tap through would feel broken.
interface TeamGroup { rid: number; name: string; mine: boolean; players: { slug: string; name: string; pos: string; team: string }[]; }
const POS_ORDER: Record<string, number> = { QB: 0, RB: 1, WR: 2, TE: 3, K: 4, DEF: 5 };
const prettify = (slug: string) => slug.split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');

function TeamsSheet({ visible, leagueId, myRoster, onClose, onMessage, onTrade }: {
  visible: boolean; leagueId: string; myRoster: number | null; onClose: () => void;
  onMessage: (peerId: string, peer: string) => void;
  onTrade: (rosterId: number) => void;
}) {
  const t = useTheme();
  const [groups, setGroups] = useState<TeamGroup[] | null>(null);
  const [err, setErr] = useState(false);
  const [openRid, setOpenRid] = useState<number | null>(null);
  // A contract league's roster IS its payroll (v0.355.9, founder: "teams and
  // rosters page ... should see the contracts"): every player carries his
  // deal, every team header its total. Both maps stay empty without contracts.
  const [deals, setDeals] = useState<Map<string, string>>(new Map());
  const [pay, setPay] = useState<Map<number, string>>(new Map());
  // Who OWNS each seat (0238): roster → member, for the owner line and the
  // MESSAGE / ⇄ TRADE actions.
  const [owners, setOwners] = useState<Map<number, { id: string; name: string; me: boolean }>>(new Map());
  useEffect(() => {
    if (!visible || groups !== null) return;
    let dead = false;
    chatMembers(leagueId).then((r) => {
      if (dead || !r.ok) return;
      const byId = new Map((r.members ?? []).map((m) => [m.id, m]));
      setOwners(new Map((r.seats ?? []).flatMap((st) => {
        const m = byId.get(st.user);
        return m ? [[st.roster, m] as const] : [];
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, leagueId]);
  return (
    <Overlay visible={visible} title="Teams & rosters" subtitle="tap a player for his card" onClose={onClose}>
      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 30 }}>
        {err && <Mono size={10} tone="opp">Couldn't load the rosters.</Mono>}
        {!err && groups === null && <Mono size={10} tone="faint">Loading rosters…</Mono>}
        {groups?.length === 0 && <Mono size={10} tone="faint">No rosters yet — they arrive with the draft.</Mono>}
        {groups?.map((g) => (
          <View key={g.rid} style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.bd }}>
            <Pressable onPress={() => { tap(); setOpenRid(openRid === g.rid ? null : g.rid); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 11 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 13.5, fontWeight: '700', color: g.mine ? t.you : t.text }}>
                  {g.name}
                </Text>
                {/* The MEMBER behind the seat (0238, founder: "show the name
                    of the league member who owns each team") */}
                {owners.get(g.rid) && (
                  <Mono size={8.5} tone="faint" style={{ marginTop: 1 }}>{owners.get(g.rid)!.name}</Mono>
                )}
              </View>
              <Mono size={9} tone="faint">{pay.get(g.rid) ? `${pay.get(g.rid)} · ` : ''}{g.players.length} players {openRid === g.rid ? '▾' : '▸'}</Mono>
            </Pressable>
            {openRid === g.rid && (
              <View style={{ paddingBottom: 10, gap: 2 }}>
                {/* ...and the two things you'd want with them: a DM and an
                    offer (v0.356.3). Your own seat needs neither. */}
                {!g.mine && (
                  <View style={{ flexDirection: 'row', gap: 8, marginBottom: 6 }}>
                    {owners.get(g.rid) && !owners.get(g.rid)!.me && (
                      <Pressable onPress={() => { tap(); const o = owners.get(g.rid)!; onMessage(o.id, o.name); }}
                        style={{ flexDirection: 'row', gap: 5, borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd, borderRadius: 7, paddingHorizontal: 11, paddingVertical: 6 }}>
                        <Text style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: '700', color: t.text }}>MESSAGE</Text>
                      </Pressable>
                    )}
                    {myRoster != null && (
                      <Pressable onPress={() => { tap(); onTrade(g.rid); }}
                        style={{ flexDirection: 'row', gap: 5, borderWidth: StyleSheet.hairlineWidth, borderColor: t.you, borderRadius: 7, paddingHorizontal: 11, paddingVertical: 6 }}>
                        <Text style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: '700', color: t.you }}>TRADE</Text>
                      </Pressable>
                    )}
                  </View>
                )}
                {g.players.map((p) => (
                  <Pressable key={p.slug} onPress={() => { tap(); openPlayerCard({ slug: p.slug, name: p.name, pos: p.pos, team: p.team, leagueId }); }}
                    style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingVertical: 3 }}>
                    <Text style={{ fontFamily: MONO, fontSize: 9, fontWeight: '700', color: t.dim, width: 30 }}>{p.pos === 'DEF' ? 'DST' : p.pos}</Text>
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Text style={{ flexShrink: 1, fontSize: 12.5, color: t.text }}>{p.name}</Text>
                      <InjuryNow slug={p.slug} size={7.5} />
                    </View>
                    {deals.get(p.slug) != null && <Text style={{ fontFamily: MONO, fontSize: 9, fontWeight: '700', color: t.dim }}>{deals.get(p.slug)}</Text>}
                    <Text style={{ fontFamily: MONO, fontSize: 9, color: t.faint }}>{p.team}</Text>
                  </Pressable>
                ))}
                {g.players.length === 0 && <Mono size={10} tone="faint">Empty roster.</Mono>}
              </View>
            )}
          </View>
        ))}
      </ScrollView>
    </Overlay>
  );
}
