// League-wide panels for the team screen: standings, the playoff bracket, and
// the commissioner's player-move tools. Split out of Team.tsx so that file
// stays about the caller's own roster.
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  advancePlayoffs, autoGeneratePlayoffs, commishMovePlayer, commishRemovePlayer, friendlyError, leagueDefaultSeeds, commishSeedPlayoffs, leaguePool,
  leagueStandings, nativeRosters, playoffState, setPlayoffRules,
  leagueContracts, setContractYears, franchiseTag, extendContract, rfaTender, rfaBid, rfaResolve, lockContracts,
  guillotineTick, guillotineState, vampireState, vampireSteal, commishRuleSteal,
  type GuillotineState, type VampireState, type VampireChair,
  type LeaguePoolPlayer, type PlayoffState, type StandingsRow, type LeagueContracts,
} from '@drip/core/data/liveApi';
import { holdersBySlug, copyOpen } from '@drip/core/data/copies';
import { useTheme, MONO, fs } from '../theme.native';
import { tap, commit, warn } from './feedback';
import { Card, Chip, Mono, PosPill, PrimaryButton } from './prims';
import { Overlay } from './Overlay';
import { InjuryNow } from './rosterGroup';
import { LabelInfo } from './InfoChip';
import { seedStart, seedsCustom, moveSeed } from '@drip/core/data/seeds';
import { weekLabel } from '@drip/core/data/nflSlate';
import { showBracket, startClashes, regularLast } from '@drip/core/data/bracketPlan';
import { leagueGameMode as gameModeRpc, bullseyeWeekBoard, bullseyeGlobalBoard } from '@drip/core/data/liveApi';

// ── Standings: wins, points, differential ────────────────────────────────────
type StandSort = 'record' | 'pf' | 'diff';

export function Standings({ leagueId, myRoster }: { leagueId: string; myRoster: number | null }) {
  const t = useTheme();
  const [rows, setRows] = useState<StandingsRow[] | null>(null);
  const [sort, setSort] = useState<StandSort>('record');

  useEffect(() => {
    leagueStandings(leagueId).then((r) => setRows(Array.isArray(r) ? r : [])).catch(() => setRows([]));
  }, [leagueId]);

  const sorted = useMemo(() => {
    const rs = [...(rows ?? [])];
    const diff = (r: StandingsRow) => r.pf - r.pa;
    if (sort === 'pf') rs.sort((a, b) => b.pf - a.pf || b.wins - a.wins);
    else if (sort === 'diff') rs.sort((a, b) => diff(b) - diff(a) || b.wins - a.wins);
    // 'record' keeps the server's order: wins desc, PF desc — the seeding order.
    return rs;
  }, [rows, sort]);

  // DIVISIONS (0215): active when every seat is labeled and ≥2 labels exist —
  // the same rule the server seeds playoffs by. The RECORD view groups by
  // division (each group already in the server's race order, so the top row of
  // a group IS its current winner); POINTS / DIFF stay one flat table, because
  // those sorts are cross-league questions.
  const divisions = useMemo(() => {
    const rs = rows ?? [];
    if (sort !== 'record' || rs.length === 0 || rs.some((r) => !r.division)) return null;
    const names = [...new Set(rs.map((r) => r.division as string))];
    if (names.length < 2) return null;
    return names.sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, teams: rs.filter((r) => r.division === name) }));
  }, [rows, sort]);

  if (rows === null) return <Card><ActivityIndicator color={t.you} /></Card>;
  if (rows.length === 0) return null;
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Mono size={9} tone="faint" track={0.12}>STANDINGS</Mono>
        <View style={{ flex: 1 }} />
        {(([['record', 'RECORD'], ['pf', 'POINTS'], ['diff', '± DIFF']] as const)).map(([id, label]) => (
          <Chip key={id} label={label} on={sort === id} onPress={() => { tap(); setSort(id); }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, paddingBottom: 3 }}>
        <Mono size={7.5} tone="faint" track={0.1} style={{ width: 18 }}>#</Mono>
        <Mono size={7.5} tone="faint" track={0.1} style={{ flex: 1 }}>TEAM</Mono>
        <Mono size={7.5} tone="faint" track={0.1} style={{ width: 44, textAlign: 'right' }}>W-L</Mono>
        <Mono size={7.5} tone="faint" track={0.1} style={{ width: 48, textAlign: 'right' }}>PF</Mono>
        <Mono size={7.5} tone="faint" track={0.1} style={{ width: 48, textAlign: 'right' }}>DIFF</Mono>
      </View>
      {(() => {
        const rowFor = (r: StandingsRow, label: string, leader: boolean) => {
          const d = Math.round((r.pf - r.pa) * 10) / 10;
          const me = r.roster_id === myRoster;
          return (
            <View key={r.roster_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
              <Mono size={9} tone="faint" style={{ width: 18 }}>{label}</Mono>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(12), color: me ? t.you : t.text, fontWeight: me ? '700' : '400' }}>
                {r.vampire ? '🧛 ' : ''}{r.team ?? `Roster ${r.roster_id}`}{leader ? ' ★' : ''}
              </Text>
              <Mono size={9.5} weight="700" style={{ width: 44, textAlign: 'right' }}>
                {r.wins}-{r.losses}{r.ties ? `-${r.ties}` : ''}
              </Mono>
              <Mono size={9.5} style={{ width: 48, textAlign: 'right' }}>{Math.round(r.pf * 10) / 10}</Mono>
              <Mono size={9.5} tone={d > 0 ? 'you' : d < 0 ? 'opp' : 'dim'} style={{ width: 48, textAlign: 'right' }}>
                {d > 0 ? '+' : ''}{d}
              </Mono>
            </View>
          );
        };
        if (!divisions) return sorted.map((r, i) => rowFor(r, String(i + 1), false));
        // Grouped: each division in the server's race order — the top row of a
        // group is its current winner (★), the seed the playoffs will protect.
        return divisions.map((g) => (
          <View key={g.name}>
            <Mono size={8} tone="dim" track={0.14} style={{ marginTop: 8, marginBottom: 2 }}>{g.name.toUpperCase()}</Mono>
            {g.teams.map((r, i) => rowFor(r, String(i + 1), i === 0))}
          </View>
        ));
      })()}
    </Card>
  );
}

// ── Cap sheet (0217–0220): every member's read of a contract league ──────────
// Renders NOTHING when the league plays without contracts, so it can mount
// unconditionally next to Standings. Payroll + room per team; tap a team to
// unfold its deals ($salary · years · how it was signed · the league's own
// market read), its retained-salary ghosts and its dead money. While the
// draft room is open, YOUR deals carry a length picker; in the OFFSEASON your
// expiring deals grow the front-office row — 🏷 TAG, ⤴ EXTEND, 🪧 TENDER —
// and open RFA tenders take rival bids and the owner's match-or-walk.
/** The cap sheet's compact chip (v0.354.6, founder: "These chips are a bit
 *  of a mess. we could make them smaller and aligned instead of wrapping") —
 *  the standard Chip at 15 deals × 9 chips wrapped into porridge. This one
 *  is sized so a deal's whole control set sits on ONE row each, and the
 *  fixed-width row label keeps every deal's chips in the same columns. */
function Mini({ label, on, disabled, onPress }: { label: string; on?: boolean; disabled?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable disabled={disabled} onPress={onPress} hitSlop={4}
      style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: on ? t.you : t.bd, backgroundColor: on ? t.you : 'transparent', borderRadius: 5, paddingHorizontal: 7, paddingVertical: 3, opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ fontFamily: MONO, fontSize: fs(8.5), fontWeight: '700', color: on ? t.onAccent : t.dim }}>{label}</Text>
    </Pressable>
  );
}

const CAP_ROW_LABEL_W = 84;

export function CapSheet({ leagueId, myRoster, isCommish = false }: { leagueId: string; myRoster: number | null; isCommish?: boolean }) {
  const t = useTheme();
  const [st, setSt] = useState<LeagueContracts | null>(null);
  const [names, setNames] = useState<Record<string, LeaguePoolPlayer>>({});
  const [open, setOpen] = useState<number | null>(myRoster);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [bidFor, setBidFor] = useState<string | null>(null);   // open bid form, by slug
  const [bidSalary, setBidSalary] = useState('');
  const [bidYears, setBidYears] = useState(1);

  const load = () => leagueContracts(leagueId).then((r) => {
    setSt(r);
    if (r.contracts) {
      leaguePool(leagueId)
        .then((ps) => setNames(Object.fromEntries(ps.map((p) => [p.slug, p]))))
        .catch(() => {});
    }
  }).catch(() => setSt({ contracts: false }));
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [leagueId]);

  const act = async (fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) => {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const r = await fn();
      if (r.ok) { commit(); if (done) setNote(done); await load(); }
      else { warn(); setNote(friendlyError(r.error ?? 'that didn’t work')); }
    } catch (e) { warn(); setNote(friendlyError(e)); }
    finally { setBusy(false); }
  };

  if (!st?.contracts) return null;
  const deals = st.deals ?? [];
  const yearsMax = st.years_max ?? 4;
  const canAssign = !st.locked;
  const offseason = !!st.offseason;
  const rules = st.rules;
  const tenders = st.tenders ?? [];
  const nameOf = (s: string) => names[s]?.full_name ?? s;
  const HOW: Record<string, string> = { auction: 'auction', rookie: 'rookie deal', draft: 'draft', waiver: 'waiver', fa: 'free agent', commish: 'commish' };
  return (
    <Card>
      <LabelInfo label="CAP SHEET"
        info={'How deals are born: auction wins sign at the exact bid, waiver wins at their FAAB bid, free agents at the $1 minimum, startup picks at the rookie scale. A move that would land a team over the cap is refused whole.\n\nWhile the draft room is open, tap your own deals to set each length; after it closes only the commissioner can change one (rookie-scale lengths are always fixed).\n\n"$X ghost" is salary a team retained on a player it traded away. Red lines are dead money from cuts, charged for the deal\'s remaining life. "mkt $N" is HIS market price — the league’s value curve at his pool rank, scaled to the cap. Extensions discount off his market; the 🏷 tag prices off the top-5 positional salary average instead (the NFL’s own tag formula), so tagging a star costs star money.\n\nIn the OFFSEASON your expiring deals grow 🏷 TAG (one per team, at the market or a raise), ⤴ EXTEND (1–3yr at a discount of market), and 🪧 TENDER (RFA: rivals bid, you match or let him walk). Multi-year deals carry into next season at a year less; expiring deals walk unless kept one of those ways.'} />
      <Mono size={9} tone="dim" style={{ marginTop: 5 }}>
        ${st.salary_cap} cap · deals up to {st.years_max}yr · {deals.length} signed
        {offseason ? ' · OFFSEASON — tags, extensions & RFA are live' : ''}
      </Mono>
      {/* ── 0229 LOCK-TO-PLAY (founder: "teams can make roster moves if they
          'lock' all their contracts") — after the room closes, the wire stays
          shut for a team until its manager confirms the lengths as written. */}
      {myRoster != null && !st.my_locked && st.lock_deadline != null && Date.parse(st.lock_deadline) > Date.now() && (
        <View style={{ marginTop: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: t.warn, borderRadius: 7, padding: 10, gap: 8 }}>
          <Mono size={9} tone="warn" style={{ lineHeight: 14 }}>
            🔒 Waivers & free agency are closed for your team until you lock your contract lengths. Set each deal below, then lock. Unset deals stay 1 year — everything auto-locks {new Date(st.lock_deadline).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.
          </Mono>
          <PrimaryButton label="🔒 LOCK MY CONTRACTS" disabled={busy}
            onPress={() => { tap(); void act(() => lockContracts(leagueId, myRoster), '✓ locked — your wire is open'); }} />
        </View>
      )}
      {!!note && <Mono size={9} tone={note.startsWith('✓') ? 'you' : 'opp'} style={{ marginTop: 4 }}>{note}</Mono>}
      <View style={{ marginTop: 8 }}>
        {(st.payrolls ?? []).map((p) => {
          const cap = p.cap ?? st.salary_cap ?? 0;
          const room = cap - p.payroll;
          const mine = p.roster_id === myRoster;
          const unfolded = open === p.roster_id;
          const team = deals.filter((d) => d.roster_id === p.roster_id);
          const ghosts = (st.retentions ?? []).filter((r) => r.roster_id === p.roster_id);
          const dead = (st.dead ?? []).filter((r) => r.roster_id === p.roster_id);
          const myTagUsed = team.some((d) => d.tagged);
          return (
            <View key={p.roster_id} style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
              <Pressable onPress={() => { tap(); setOpen(unfolded ? null : p.roster_id); }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: fs(12), color: mine ? t.you : t.text, fontWeight: mine ? '700' : '400' }}>
                    {p.team ?? `Roster ${p.roster_id}`}
                  </Text>
                  {!!p.cap_adjust && <Mono size={7.5} tone="faint">cap {p.cap_adjust > 0 ? '+' : ''}${p.cap_adjust} by trade</Mono>}
                </View>
                {(st.locks ?? []).some((l) => l.roster_id === p.roster_id && !l.locked) && (
                  <Mono size={8} tone="warn">🔓</Mono>
                )}
                <Mono size={9.5} weight="700" tone={room < 0 ? 'opp' : undefined} style={{ textAlign: 'right' }}>${p.payroll}/${cap}</Mono>
                <Mono size={8.5} tone={room < 0 ? 'opp' : 'faint'} style={{ width: 58, textAlign: 'right' }}>
                  {room < 0 ? `$${-room} over` : `$${room} room`}
                </Mono>
                <Mono size={9} tone="faint">{unfolded ? '▾' : '▸'}</Mono>
              </Pressable>
              {unfolded && team.map((d) => {
                // rookie-scale lengths are the scale's, never the manager's —
                // but the COMMISSIONER may correct any deal, any time (the
                // server has always allowed it; now the chips show for them)
                // 0233: rookie deals and LOCKED seats never show chips — the
                // commissioner's pen works only on unlocked veteran deals.
                const seatLocked = !!(st.locks ?? []).find((lk) => lk.roster_id === p.roster_id)?.locked;
                const pickable = d.acquired !== 'rookie' && !seatLocked && (mine ? canAssign : isCommish);
                const net = d.salary - (d.retained ?? 0);
                // the front office works EXPIRING deals in the offseason
                const frontOffice = offseason && mine && d.years === 1 && !d.tagged;
                const tendered = tenders.some((x) => x.slug === d.slug && x.status === 'open');
                const bargain = (d.mkt ?? 0) > d.salary;
                return (
                  <View key={d.slug} style={{ paddingVertical: 3, paddingLeft: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: fs(11), color: t.dim }}>
                          {d.tagged ? '🏷 ' : ''}{nameOf(d.slug)}{names[d.slug]?.pos ? ` · ${names[d.slug].pos}` : ''}
                        </Text>
                        <InjuryNow slug={d.slug} size={7.5} />
                      </View>
                      <Mono size={9} weight="700">${net}·{d.years}yr</Mono>
                      {/* the value read: the league's own market vs the deal */}
                      {d.mkt != null && <Mono size={7.5} tone={bargain ? 'you' : 'faint'}>mkt ${d.mkt}</Mono>}
                      <Mono size={8} tone="faint" style={{ width: 64, textAlign: 'right' }}>{HOW[d.acquired] ?? d.acquired}</Mono>
                    </View>
                    {!!d.retained && (
                      <Mono size={7.5} tone="faint">${d.retained} of ${d.salary} retained by a former team</Mono>
                    )}
                    {pickable && (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, marginBottom: 1 }}>
                        <View style={{ width: CAP_ROW_LABEL_W }}>
                          <LabelInfo label="LENGTH" title="Contract length"
                            info={'1YR is an expiring deal — after this season he walks unless tagged, extended or tendered. Expiring deals cut free: no dead money.\n\nA 2–4 year deal carries into next season at a year less, but cutting it early leaves part of the salary as dead money on your cap for the deal\u2019s remaining life (the % is a league setting).\n\nLonger deals are commitment: cheaper to keep, costlier to escape.'} />
                        </View>
                        {Array.from({ length: yearsMax }, (_, i) => i + 1).map((y) => (
                          <Mini key={y} label={`${y}YR`} on={d.years === y} disabled={busy}
                            onPress={() => { tap(); void act(() => setContractYears(leagueId, d.slug, y)); }} />
                        ))}
                      </View>
                    )}
                    {frontOffice && (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2, marginBottom: 2 }}>
                        <View style={{ width: CAP_ROW_LABEL_W }}>
                        <LabelInfo label="KEEP HIM" title="The front office"
                          info={'Three ways to keep an expiring player, all offseason-only:\n\n\ud83c\udff7 TAG — one per team per season. Signs him for one more year at the top-5 positional salary average (the NFL\u2019s own tag formula) or your salary plus the league\u2019s raise %, whichever is higher. Star money for star players.\n\n\u2934 EXTEND — 1\u20133 more years at a discount of HIS market (the value curve at his pool rank). Locking a bargain in before he reaches the open market is the whole play.\n\n\ud83e\udea7 RFA — tender him to restricted free agency: rivals bid a salary and length, and you keep the right to match their best offer exactly, or let him walk with it.'} />
                        </View>
                        {!myTagUsed && (
                          <Mini label="🏷 TAG" disabled={busy}
                            onPress={() => { tap(); void act(() => franchiseTag(leagueId, d.slug), `✓ ${nameOf(d.slug)} tagged`); }} />
                        )}
                        {!tendered && [1, 2, 3].map((y) => (
                          <Mini key={y} label={`+${y}YR`} disabled={busy}
                            onPress={() => { tap(); void act(() => extendContract(leagueId, d.slug, y), `✓ extended ${y}yr at ${rules?.ext_discount_pct ?? 85}% of market`); }} />
                        ))}
                        {rules?.rfa && !tendered && (
                          <Mini label="🪧 RFA" disabled={busy}
                            onPress={() => { tap(); void act(() => rfaTender(leagueId, d.slug), `✓ ${nameOf(d.slug)} tendered to RFA`); }} />
                        )}
                      </View>
                    )}
                  </View>
                );
              })}
              {unfolded && ghosts.map((g) => (
                <View key={`g-${g.slug}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2, paddingLeft: 10 }}>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(10.5), color: t.faint, fontStyle: 'italic' }}>
                    {nameOf(g.slug)} — retained on the way out
                  </Text>
                  <Mono size={8.5} tone="faint">${g.amount} ghost</Mono>
                </View>
              ))}
              {unfolded && dead.map((dm, i) => (
                <View key={`d-${dm.slug}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2, paddingLeft: 10 }}>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(10.5), color: t.opp, fontStyle: 'italic' }}>
                    {nameOf(dm.slug)} — dead money{dm.note ? ` (${dm.note})` : ''}
                  </Text>
                  <Mono size={8.5} tone="opp">${dm.amount}·{dm.years_left}yr</Mono>
                </View>
              ))}
              {unfolded && team.length === 0 && ghosts.length === 0 && dead.length === 0 && (
                <Mono size={8.5} tone="faint" style={{ paddingLeft: 10, paddingBottom: 5 }}>no deals on the books</Mono>
              )}
            </View>
          );
        })}
      </View>
      {/* ── The RFA board (0220): open tenders take bids; owners answer ── */}
      {offseason && tenders.filter((x) => x.status === 'open').length > 0 && (
        <View style={{ marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd, paddingTop: 8 }}>
          <LabelInfo label="🪧 RFA BOARD" title="Restricted free agency"
            info={'Tendered players take open bids: any rival offers a salary and a length. Bids must climb.\n\nWhen the owner answers, MATCH keeps the player at the best offer\u2019s exact terms (their cap must fit it) — LET WALK sends him to the bidder, deal and all.'} />
          {tenders.filter((x) => x.status === 'open').map((x) => {
            const ownerIsMe = x.roster_id === myRoster;
            const bidding = bidFor === x.slug;
            return (
              <View key={x.slug} style={{ paddingVertical: 5 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: fs(11.5), color: t.text }}>
                      {nameOf(x.slug)}
                    </Text>
                    <InjuryNow slug={x.slug} size={7.5} />
                  </View>
                  <Mono size={8.5} tone={x.offer_salary ? 'warn' : 'faint'}>
                    {x.offer_salary ? `best offer $${x.offer_salary}·${x.offer_years}yr` : 'no offers yet'}
                  </Mono>
                </View>
                {!ownerIsMe && myRoster != null && !bidding && (
                  <Chip label="💰 MAKE AN OFFER" disabled={busy}
                    onPress={() => { tap(); setBidFor(x.slug); setBidSalary(String((x.offer_salary ?? 0) + 1)); setBidYears(x.offer_years ?? 1); }} />
                )}
                {!ownerIsMe && bidding && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <Mono size={8} tone="faint">$</Mono>
                    <TextInput value={bidSalary} keyboardType="number-pad" maxLength={5}
                      onChangeText={(v) => setBidSalary(v.replace(/[^0-9]/g, ''))}
                      style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, fontSize: fs(12), color: t.text, backgroundColor: t.bg, width: 58 }} />
                    {Array.from({ length: yearsMax }, (_, i) => i + 1).map((y) => (
                      <Chip key={y} label={`${y}YR`} on={bidYears === y} onPress={() => { tap(); setBidYears(y); }} />
                    ))}
                    <Chip label="✓ BID" disabled={busy || !parseInt(bidSalary, 10)}
                      onPress={() => {
                        tap(); setBidFor(null);
                        void act(() => rfaBid(leagueId, myRoster!, x.slug, parseInt(bidSalary, 10), bidYears), '✓ offer in');
                      }} />
                  </View>
                )}
                {ownerIsMe && x.offer_salary != null && (
                  <View style={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
                    <Chip label="✓ MATCH" disabled={busy}
                      onPress={() => { tap(); void act(() => rfaResolve(leagueId, x.slug, true), `✓ matched — ${nameOf(x.slug)} stays`); }} />
                    <Chip label="👋 LET WALK" disabled={busy}
                      onPress={() => { tap(); void act(() => rfaResolve(leagueId, x.slug, false), `✓ walked — the deal moved with him`); }} />
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
      {/* only live STATE prints here — the rules live in the ⓘ */}
      {canAssign && (
        <Mono size={8.5} tone="dim" style={{ marginTop: 8 }}>
          The draft room is open — set each of your deals’ lengths above before it closes.
        </Mono>
      )}
    </Card>
  );
}

// ── 🔪 Guillotine (0221): the cutline, the fallen, the frenzy ────────────────
// Renders nothing outside guillotine leagues. Mounting POKES the blade — the
// tick is idempotent and any member's league load may run it (the
// autoGeneratePlayoffs pattern), so eliminations land without a cron.
export function GuillotineCard({ leagueId, myRoster }: { leagueId: string; myRoster: number | null }) {
  const t = useTheme();
  const [st, setSt] = useState<GuillotineState | null>(null);
  // THE WEEKS (0271, founder: "so you can select each week and it's result").
  // null = NOW (the live cutline); a number = that finaled week's field.
  const [week, setWeek] = useState<number | null>(null);

  // Poll, don't just load (v0.377.0): the founder watches the blade fall in a
  // SIM, where a whole week finals in minutes — a mount-once card is a lie
  // within one. The tick is idempotent, so re-poking each pass is free.
  useEffect(() => {
    let on = true;
    const load = () =>
      guillotineTick(leagueId).catch(() => {})
        .then(() => guillotineState(leagueId)).then((s) => { if (on) setSt(s); })
        .catch(() => { if (on) setSt((p) => p ?? { guillotine: false }); });
    void load();
    const id = setInterval(() => void load(), 20_000);
    return () => { on = false; clearInterval(id); };
  }, [leagueId]);

  if (!st?.guillotine) return null;
  const alive = st.alive ?? [];
  const fallen = st.fallen ?? [];
  const frenzy = st.frenzy ?? [];
  const history = st.history ?? [];
  const fmt1 = (n: number) => Math.round(n * 10) / 10;
  // A week that scrolled out of the answer must never strand the view on an
  // empty list — fall back to NOW.
  const past = week != null ? history.find((h) => h.week === week) ?? null : null;
  const showNow = week == null || !past;
  return (
    <Card>
      <LabelInfo label="🔪 THE CHOPPING BLOCK"
        info={'Guillotine rules: each week, the lowest-scoring team still alive is ELIMINATED — its whole roster is released to waivers (the frenzy), where the big FAAB budget decides who lands the spoils.\n\nThere are no head-to-head stakes; the only standing that matters is staying off the floor. A tie at the bottom dies by the weaker season. The last team standing wins.\n\nWhile a week is in flight the block shows LIVE totals (~) — the order is who falls if it ended now. Eliminated teams keep their seat at the table — chat, the pots — but can never add a player again.'} />
      {/* THE WEEKS (0271). Only drawn once there is a past to look at. */}
      {history.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 7 }}>
          <Chip label="NOW" on={showNow} onPress={() => { tap(); setWeek(null); }} />
          {history.map((h) => (
            <Chip key={h.week} label={`${weekLabel(h.week)}`} on={!showNow && week === h.week}
              onPress={() => { tap(); setWeek(h.week); }} />
          ))}
        </View>
      )}
      {!showNow && (
        <>
          {/* ONE WEEK, AS IT STOOD (0271) — the field that played it, the
              blade's own row flagged, everything final. */}
          <Mono size={9} tone="dim" style={{ marginTop: 6 }}>
            week {past!.week} · {past!.teams.length} in it · {past!.chopped != null
              ? `🪓 ${past!.chopped_team ?? `Roster ${past!.chopped}`} fell`
              : 'nobody fell'}
          </Mono>
          <View style={{ marginTop: 8 }}>
            {past!.teams.map((p) => {
              const mine = p.roster_id === myRoster;
              return (
                <View key={p.roster_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
                  <Text style={{ fontSize: fs(12), width: 18, textAlign: 'center' }}>{p.chopped ? '🪓' : ''}</Text>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(12), color: p.chopped ? t.opp : mine ? t.you : t.text, fontWeight: mine || p.chopped ? '700' : '400' }}>
                    {p.team ?? `Roster ${p.roster_id}`}
                  </Text>
                  <Mono size={9.5} weight="700" tone={p.chopped ? 'opp' : p.bye ? 'faint' : undefined}>
                    {p.bye ? 'BYE' : p.pts != null ? fmt1(p.pts) : '—'}
                  </Mono>
                </View>
              );
            })}
          </View>
        </>
      )}
      {showNow && (st.champion != null ? (
        <Mono size={11} weight="700" tone="you" style={{ marginTop: 6 }}>
          🏆 {alive[0]?.team ?? `Roster ${st.champion}`} — the last one standing
        </Mono>
      ) : (
        <Mono size={9} tone="dim" style={{ marginTop: 5 }}>
          {alive.length} left · week {st.week ?? '—'} · the lowest score falls
        </Mono>
      ))}
      {/* the survivors, nearest the blade first — the list itself shrinks as
          the season chops, so the view always scales to who's left */}
      <View style={{ marginTop: 8 }}>
        {showNow && alive.map((a, i) => {
          // 0247: a byed seat has no score and cannot fall this week, so it is
          // never the one under the blade — however the list happens to sort.
          const doomed = st.champion == null && i === 0 && !a.bye;
          const mine = a.roster_id === myRoster;
          const liveNow = a.pts == null && a.live != null;
          return (
            <View key={a.roster_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
              <Text style={{ fontSize: fs(12), width: 18, textAlign: 'center' }}>{doomed ? '🔪' : ''}</Text>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(12), color: mine ? t.you : doomed ? t.opp : t.text, fontWeight: mine || doomed ? '700' : '400' }}>
                {a.team ?? `Roster ${a.roster_id}`}
              </Text>
              <Mono size={9.5} weight="700" tone={doomed ? 'opp' : a.bye ? 'faint' : liveNow ? 'dim' : undefined}>
                {a.bye ? 'BYE'
                  : a.pts != null ? fmt1(a.pts)
                  : liveNow ? `~${fmt1(a.live!)}`
                  : '—'}
              </Mono>
            </View>
          );
        })}
      </View>
      {/* The frenzy and the season's blade-record belong to NOW: a past week
          shows its own casualty in the line above it. */}
      {showNow && frenzy.length > 0 && (
        <View style={{ marginTop: 10 }}>
          <Mono size={9} tone="warn" weight="700" track={0.12}>💰 THE FRENZY — released to waivers</Mono>
          {frenzy.slice(0, 12).map((p) => (
            <View key={p.slug} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 3 }}>
              <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: fs(11), color: t.text }}>{p.full_name} · {p.pos}</Text>
                <InjuryNow slug={p.slug} size={7.5} />
              </View>
              <Mono size={8} tone="faint">#{p.rank}</Mono>
            </View>
          ))}
          {frenzy.length > 12 && <Mono size={8.5} tone="faint">…and {frenzy.length - 12} more on the wire</Mono>}
        </View>
      )}
      {/* the chopped, week by week — the season's record of the blade, and a
          way into each of those weeks */}
      {showNow && fallen.length > 0 && (
        <View style={{ marginTop: 10 }}>
          <Mono size={9} tone="opp" weight="700" track={0.12}>🪓 CHOPPED</Mono>
          {[...fallen].reverse().map((f) => (
            <Pressable key={f.roster_id} onPress={() => { tap(); setWeek(f.week); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 3, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
              <Mono size={8.5} tone="faint" style={{ width: 38 }}>{weekLabel(f.week)}</Mono>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(11.5), color: f.roster_id === myRoster ? t.you : t.text }}>
                {f.team ?? `Roster ${f.roster_id}`}
              </Text>
              <Mono size={9} tone="faint">{f.pts != null ? fmt1(f.pts) : ''}</Mono>
            </Pressable>
          ))}
        </View>
      )}
    </Card>
  );
}

// ── 🧛 Vampire (0222): the steal window and the commissioner's ruling ────────
export function VampireCard({ leagueId, myRoster, isCommish }: { leagueId: string; myRoster: number | null; isCommish: boolean }) {
  const t = useTheme();
  const [st, setSt] = useState<VampireState | null>(null);
  const [names, setNames] = useState<Record<string, LeaguePoolPlayer>>({});
  const [rosters, setRosters] = useState<{ roster_id: number; slug: string }[]>([]);
  const [take, setTake] = useState<string | null>(null);
  const [give, setGive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = () => Promise.all([
    vampireState(leagueId).then(setSt),
    leaguePool(leagueId).then((ps) => setNames(Object.fromEntries(ps.map((p) => [p.slug, p])))).catch(() => {}),
    nativeRosters(leagueId).then((rs) => setRosters(rs.map((r) => ({ roster_id: r.roster_id, slug: r.slug })))).catch(() => {}),
  ]).catch(() => setSt({ vampire: false }));
  // Poll like the chopping block (v0.377.0): a SIM finals weeks in minutes,
  // and the feeding log should fill in while the founder watches.
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 20_000);
    return () => clearInterval(id);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [leagueId]);

  const act = async (fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) => {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const r = await fn();
      if (r.ok) { commit(); if (done) setNote(done); setTake(null); setGive(null); await load(); }
      else { warn(); setNote(friendlyError(r.error ?? 'that didn’t work')); }
    } catch (e) { warn(); setNote(friendlyError(e)); }
    finally { setBusy(false); }
  };

  if (!st?.vampire) return null;
  const nameOf = (s: string) => names[s]?.full_name ?? s;
  // The coven (0268): one chair per vampire. A pre-0268 answer has no
  // `vampires` — synthesize the single chair from the legacy fields.
  const chairs: VampireChair[] = st.vampires ?? (st.seat != null
    ? [{ seat: st.seat, seat_team: st.seat_team ?? null, won: !!st.won, victim: st.victim ?? null, fed: !!st.fed, record: st.record, weeks: st.weeks }]
    : []);
  const myChair = chairs.find((c) => c.seat === myRoster) ?? null;
  const windowOpen = !!myChair?.won && !myChair.fed;
  const pending = (st.steals ?? []).filter((s) => s.status === 'pending');
  const teamOf = (c: VampireChair) => c.seat_team ?? `Seat ${c.seat}`;
  return (
    <Card>
      <LabelInfo label={chairs.length > 1 ? '🧛 THE COVEN' : '🧛 THE VAMPIRE'}
        info={'Vampire rules: vampire seats DON\'T DRAFT — appointed before the draft, they sit it out and build their rosters from the leftover pool. When a vampire WINS its matchup, it steals one player from the beaten team\'s active roster, giving one of its own back.\n\nOne steal per win per vampire, and only while the win is fresh (the latest completed week). The league may LOCK THE WIRE so only vampires can make pickups, and the commissioner may require approval per steal.\n\nEvery bite prints in the league register.'} />
      <Mono size={9} tone="dim" style={{ marginTop: 5 }}>
        {chairs.length === 0 ? 'No vampire appointed yet — the commissioner picks the coven in ⚑ COMMISH.'
          : `${chairs.length > 1 ? `${chairs.length} vampires feed on wins` : `${teamOf(chairs[0])} feeds on wins`}${st.wire_lock ? ' · 🔒 the wire is locked to the coven' : ''}${st.steal_review ? ' · steals need the commissioner’s approval' : ''}`}
      </Mono>
      {!!note && <Mono size={9} tone={note.startsWith('✓') ? 'you' : 'opp'} style={{ marginTop: 4 }}>{note}</Mono>}
      {/* the bite: MY chair won the latest completed week and hasn't fed */}
      {myChair && windowOpen && (
        <View style={{ marginTop: 8 }}>
          <Mono size={9.5} weight="700" tone="you">🩸 Fresh blood — you beat seat {myChair.victim} in week {st.week}. Pick your steal:</Mono>
          <Mono size={8} tone="faint" style={{ marginTop: 5 }}>TAKE FROM THE BEATEN TEAM</Mono>
          <View style={{ flexDirection: 'row', gap: 5, marginTop: 3, flexWrap: 'wrap' }}>
            {rosters.filter((r) => r.roster_id === myChair.victim).map((r) => (
              <View key={r.slug} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Chip label={nameOf(r.slug)} on={take === r.slug} onPress={() => { tap(); setTake(r.slug); }} />
                <InjuryNow slug={r.slug} size={7.5} />
              </View>
            ))}
          </View>
          <Mono size={8} tone="faint" style={{ marginTop: 5 }}>GIVE BACK</Mono>
          <View style={{ flexDirection: 'row', gap: 5, marginTop: 3, flexWrap: 'wrap' }}>
            {rosters.filter((r) => r.roster_id === myChair.seat).map((r) => (
              <View key={r.slug} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Chip label={nameOf(r.slug)} on={give === r.slug} onPress={() => { tap(); setGive(r.slug); }} />
                <InjuryNow slug={r.slug} size={7.5} />
              </View>
            ))}
          </View>
          <View style={{ marginTop: 8 }}>
            <PrimaryButton label={busy ? '…' : '🧛 SINK THE TEETH'} disabled={busy || !take || !give}
              onPress={() => { if (take && give) void act(() => vampireSteal(leagueId, take, give, myChair.seat), st.steal_review ? '✓ declared — awaiting the ruling' : '✓ the steal is done'); }} />
          </View>
        </View>
      )}
      {myChair && !windowOpen && (
        <Mono size={8.5} tone="faint" style={{ marginTop: 6 }}>
          {myChair.fed ? 'This week’s win is already fed on.' : st.week == null ? 'No completed week yet.' : 'No fresh blood — win your matchup to steal.'}
        </Mono>
      )}
      {/* the commissioner's ruling (steal_review) */}
      {isCommish && pending.map((s) => (
        <View key={s.id} style={{ marginTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd, paddingTop: 6 }}>
          <Mono size={9} tone="warn" weight="700">⚑ PENDING STEAL — week {s.week}</Mono>
          <Mono size={9} tone="dim" style={{ marginTop: 2 }}>
            {s.vampire != null && chairs.length > 1 ? `${teamOf(chairs.find((c) => c.seat === s.vampire) ?? { seat: s.vampire } as VampireChair)} ` : ''}takes {nameOf(s.take)} from {s.victim_team ?? `seat ${s.victim}`}, gives back {nameOf(s.give)}
          </Mono>
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 5 }}>
            <Chip label="✓ APPROVE" on disabled={busy} onPress={() => { tap(); void act(() => commishRuleSteal(leagueId, s.id, true), '✓ approved'); }} />
            <Chip label="✕ VETO" disabled={busy} onPress={() => { tap(); void act(() => commishRuleSteal(leagueId, s.id, false), '✓ vetoed'); }} />
          </View>
        </View>
      ))}
      {/* 🩸 THE FEEDING LOG (v0.377.0; per-chair since 0268): every finaled
          week from each vampire's chair — the win, the victim, the bite. */}
      {chairs.filter((c) => (c.weeks ?? []).length > 0).map((c) => (
        <View key={c.seat} style={{ marginTop: 10 }}>
          <Mono size={9} tone="warn" weight="700" track={0.12}>
            🩸 {chairs.length > 1 ? `${teamOf(c).toUpperCase()} · ` : 'THE FEEDING LOG · '}{c.record ? `${c.record.wins}–${c.record.losses}` : ''}
          </Mono>
          {(c.weeks ?? []).map((w) => {
            const mine = (st.steals ?? []).filter((x) => x.vampire == null || x.vampire === c.seat);
            const s = mine.find((x) => x.week === w.week && x.status !== 'vetoed');
            const vetoed = mine.find((x) => x.week === w.week && x.status === 'vetoed');
            return (
              <View key={w.week} style={{ paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Mono size={8.5} tone="faint" style={{ width: 38 }}>{weekLabel(w.week)}</Mono>
                  <Mono size={9.5} weight="700" tone={w.won ? 'you' : 'opp'}>{w.won ? 'W' : 'L'}</Mono>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(11.5), color: t.text }}>
                    {Math.round(w.for * 10) / 10}–{Math.round(w.against * 10) / 10} vs {w.opp_team ?? `Roster ${w.opp}`}
                  </Text>
                </View>
                {s && (
                  <Mono size={8.5} tone="dim" style={{ marginTop: 2, marginLeft: 46 }}>
                    🧛 took {nameOf(s.take)} · gave {nameOf(s.give)}{s.status === 'pending' ? ' (awaiting the ruling)' : ''}
                  </Mono>
                )}
                {!s && vetoed && (
                  <Mono size={8.5} tone="faint" style={{ marginTop: 2, marginLeft: 46 }}>
                    steal vetoed — {nameOf(vetoed.take)} stays put
                  </Mono>
                )}
                {/* the latest week's open window is the bite UI's story, not
                    the log's — "never fed" is only true once the win expired */}
                {!s && !vetoed && w.won && w.week !== st.week && (
                  <Mono size={8.5} tone="faint" style={{ marginTop: 2, marginLeft: 46 }}>won, never fed</Mono>
                )}
              </View>
            );
          })}
        </View>
      ))}
    </Card>
  );
}

// ── Playoff controls — lives in the ⚑ League settings sheet ──────────────────
// Split from the bracket card below: editing is a settings decision, the
// bracket is a scoreboard. Both read the same playoff_state.
//
// The one explainer this card keeps; everything else it prints is state.
const PLAYOFF_INFO = `Bracket size, when it starts, and whether the league plays one at all.

OFF ends the season with the last regular-season week — the standings decide it. A guillotine league is off by construction: it runs all 17 weeks and the survivor is the champion.

Seeding comes from the standings: wins, then points-for (division winners first when the league has divisions). Higher seeds host. A 6-team bracket byes the top two. Use ↑↓ under SEEDING to seed by hand — that needs a reason, and the league is told. The bracket itself shows on the MY TEAM screen for everyone.`

export function PlayoffControls({ leagueId, onChanged }: { leagueId: string; onChanged: () => void }) {
  const t = useTheme();
  const [st, setSt] = useState<PlayoffState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // 0359: the commissioner's seeding. Starts from the bracket's seeds, else
  // the league's own order, which is what "custom" is measured against.
  const [dflt, setDflt] = useState<number[]>([]);
  const [order, setOrder] = useState<number[] | null>(null);
  const [why, setWhy] = useState('');
  const load = () => Promise.all([playoffState(leagueId), leagueDefaultSeeds(leagueId).catch(() => null)]).then(([s, d]) => {
    setSt(s);
    if (!s.ok) return;
    const def = d?.ok ? d.seeds ?? [] : s.standings.map((x) => x.roster_id);
    setDflt(def);
    setOrder(seedStart(def, s.generated ? s.seeds : null, s.standings.map((x) => x.roster_id)));
  }).catch(() => {});
  useEffect(() => {
    void load();
    // The season closes itself (0162): once the last regular-season game is
    // final, any member's visit here builds round 1 — the advance poke's twin.
    autoGeneratePlayoffs(leagueId).then((r) => { if (r.ok && r.generated !== false) void load(); }).catch(() => {});
    /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [leagueId]);
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const r = await fn();
      if (r.ok) { commit(); setNote(`✓ ${done}`); } else { warn(); setNote(friendlyError(r.error ?? 'failed')); }
    } catch (e) { warn(); setNote(friendlyError(e)); }
    finally { setBusy(false); void load(); onChanged(); }
  };
  if (!st || st.error) return null;
  const off = st.playoff_teams === 0;
  const n = st.playoff_teams;
  const seedList = order ?? seedStart(dflt, null, st.standings.map((x) => x.roster_id));
  const custom = n > 0 && seedsCustom(seedList, dflt, n);
  return (
    <View>
      {!!note && <Mono size={9.5} tone={note.startsWith('✓') ? 'you' : 'opp'} style={{ marginTop: 4 }}>{note}</Mono>}
      {st.underway ? (
        <Mono size={9} tone="faint" style={{ marginTop: 6 }}>The bracket is underway — size and start week are locked.</Mono>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            <LabelInfo label="BRACKET" title="Playoffs" info={PLAYOFF_INFO} />
            {/* 0246: OFF sits first, because it is the choice that decides
                whether the rest of this card means anything. */}
            <Chip label="OFF" on={off}
              onPress={() => { tap(); void run(() => setPlayoffRules(leagueId, 0, null), 'no playoffs'); }} />
            {[2, 4, 6, 8].map((n) => (
              <Chip key={n} label={`${n} TEAMS`} on={st.playoff_teams === n}
                onPress={() => { tap(); void run(() => setPlayoffRules(leagueId, n, null), `bracket of ${n}`); }} />
            ))}
          </View>
          {off ? (
            <Mono size={9} tone="faint" style={{ marginTop: 6 }}>
              No playoffs — the season ends with the final regular-season week and the standings settle it.
            </Mono>
          ) : (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                <Mono size={9} tone="faint">STARTS WK</Mono>
                {/* College-calendar leagues (0374) start their bracket late in the
                    college season or in bowl season (0375, board weeks 216+). */}
                {(st.playoff_start_week > 200 ? [212, 213, 216, 217] : [15, 16, 17]).map((w) => {
                  const lbl = w > 215 ? `BOWL ${w - 215}` : w > 200 ? `CFB ${w - 200}` : String(w);
                  // 0535: a week that still has regular-season games can't open the bracket.
                  const reg = regularLast({ ...st, playoff_start_week: w });
                  const taken = !st.generated && reg != null && w <= reg;
                  return (
                    <Chip key={w} label={lbl} on={st.playoff_start_week === w} disabled={taken}
                      onPress={() => { tap(); void run(() => setPlayoffRules(leagueId, null, w), `playoffs start ${w > 200 ? lbl : `week ${w}`}`); }} />
                  );
                })}
              </View>
              {startClashes(st) && (
                <Mono size={8.5} tone="warn" weight="700" style={{ marginTop: 4 }}>
                  {`⚠ week ${st.playoff_start_week} is regular season — start ${(regularLast(st) ?? 0) + 1}+`}
                </Mono>
              )}
              <View style={{ marginTop: 8 }}>
                <PrimaryButton label={busy ? '…' : st.generated ? 'REGENERATE ROUND 1' : 'GENERATE THE BRACKET'}
                  disabled={busy || (custom && !why.trim())} onPress={() => {
                    tap();
                    const go = () => void run(async () => {
                      const r = await commishSeedPlayoffs(leagueId, seedList.slice(0, n), custom ? why : null);
                      if (r.ok) setWhy('');
                      return r;
                    }, st.generated ? 'round 1 rebuilt' : 'bracket generated');
                    if (st.generated) {
                      Alert.alert('Regenerate round 1?', 'Rebuilds round 1 with the seeding below. Lineups already saved for the current round-1 games are cleared.', [
                        { text: 'cancel', style: 'cancel' },
                        { text: 'regenerate', style: 'destructive', onPress: go },
                      ]);
                    } else go();
                  }} />
                {custom && !why.trim() && <Mono size={8.5} tone="warn" style={{ marginTop: 4 }}>Custom seeding needs a reason — it is posted to the league.</Mono>}
              </View>
              <View style={{ marginTop: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Mono size={9} tone="faint" weight="700">SEEDING</Mono>
                  {custom && <Mono size={8.5} tone="warn" weight="700">CUSTOM ORDER</Mono>}
                  {custom && <Chip label="↺ LEAGUE ORDER" on={false} onPress={() => { tap(); setOrder(seedStart(dflt, null, st.standings.map((x) => x.roster_id))); }} />}
                </View>
                {seedList.map((rid, i) => {
                  const row = st.standings.find((x) => x.roster_id === rid);
                  const seeded = i < n;
                  return (
                    <View key={rid} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderColor: t.bd }}>
                      <Mono size={10} weight="700" tone={seeded ? 'you' : 'faint'} style={{ width: 24 }}>{seeded ? `#${i + 1}` : '—'}</Mono>
                      <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(12.5), color: t.text, fontWeight: seeded ? '700' : '400' }}>{row?.team ?? `Team ${rid}`}</Text>
                      <Mono size={9.5} tone="dim">{row ? `${row.wins}-${row.losses}${row.ties ? `-${row.ties}` : ''}` : ''}</Mono>
                      <Chip label="↑" on={false} disabled={i === 0} onPress={() => { tap(); setOrder(moveSeed(seedList, i, -1)); }} />
                      <Chip label="↓" on={false} disabled={i === seedList.length - 1} onPress={() => { tap(); setOrder(moveSeed(seedList, i, 1)); }} />
                    </View>
                  );
                })}
                {custom && (
                  <TextInput value={why} onChangeText={setWhy} maxLength={200} placeholderTextColor={t.faint}
                    placeholder="why the custom seeding — posted to the league"
                    style={{ marginTop: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd, borderRadius: 7, paddingHorizontal: 10, paddingVertical: 7, fontSize: fs(12.5), color: t.text }} />
                )}
              </View>
            </>
          )}
        </>
      )}
      {!off && st.generated && st.champion == null && (
        <View style={{ marginTop: 8 }}>
          <PrimaryButton label={busy ? '…' : 'ADVANCE THE BRACKET'} disabled={busy}
            onPress={() => { tap(); void run(() => advancePlayoffs(leagueId), 'advanced'); }} />
        </View>
      )}
    </View>
  );
}

// ── Playoffs: the bracket (view only — the levers live in ⚑ League settings) ──
// `hideEmpty` (v0.743.0): the LEAGUE tab carries the card above the standings
// table, where a "No bracket yet" line would sit there all regular season —
// so there it shows only once a bracket (or a champion) exists.
export function Playoffs({ leagueId, hideEmpty }: { leagueId: string; hideEmpty?: boolean }) {
  const t = useTheme();
  const [st, setSt] = useState<PlayoffState | null>(null);

  useEffect(() => {
    playoffState(leagueId).then(setSt).catch(() => {});
  }, [leagueId]);

  if (!st || st.error) return null;
  // 0246: a league that plays no playoffs shows no playoff card. A line saying
  // "there is no bracket" is the same nothing, with a heading on it.
  if (st.playoff_teams === 0) return null;
  if (hideEmpty && st.matchups.length === 0 && st.champion == null) return null;
  const teamOf = (rid: number) => st.standings.find((s) => s.roster_id === rid)?.team ?? `Roster ${rid}`;
  const seedOf = (rid: number) => {
    const i = (st.seeds ?? []).indexOf(rid);
    return i >= 0 ? `#${i + 1} ` : '';
  };

  return (
    <Card>
      <Mono size={9} tone="faint" track={0.12}>PLAYOFFS</Mono>

      {st.champion != null && (
        <Mono size={11} tone="you" weight="700" style={{ marginTop: 6 }}>
          {st.champion_team ?? teamOf(st.champion)} — league champion
        </Mono>
      )}

      {/* the bracket, round by round */}
      {st.matchups.length === 0 && (
        <Mono size={9.5} tone="faint" style={{ marginTop: 8 }}>
          No bracket yet — the commissioner generates it from ⚑ League settings when the regular season wraps.
        </Mono>
      )}
      {Array.from(new Set(st.matchups.map((m) => m.round))).sort((a, b) => a - b).map((round) => (
        <View key={round} style={{ marginTop: 8 }}>
          <Mono size={8.5} tone="faint" track={0.1}>ROUND {round}</Mono>
          {st.matchups.filter((m) => m.round === round).map((m) => (
            <View key={m.id} style={{ paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd, marginTop: 3 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: fs(11.5), color: t.text }}>
                  {seedOf(m.home)}{teamOf(m.home)} vs {seedOf(m.away)}{teamOf(m.away)}
                </Text>
                {m.home_final != null && m.away_final != null
                  ? <Mono size={9.5} weight="700">{m.home_final}–{m.away_final}</Mono>
                  : <Mono size={8} tone={m.status === 'live' ? 'you' : 'faint'} track={0.06}>{m.status.toUpperCase()}</Mono>}
              </View>
              {(m.label || m.consolation) && (
                <Mono size={8} tone="faint" style={{ marginTop: 1 }}>{m.consolation ? 'consolation' : m.label}</Mono>
              )}
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

// ── The bracket for a playoff week with no games yet (v0.745.0, founder) ────
// Stepping the LEAGUE tab's matchups into a playoff week shows the whole
// bracket, that week's round lit: the real one once it's built (later rounds
// read "winner of #4 v #5" until those games finish), else the bracket if the
// season ended today.
export function BracketPlanCard({ ps, defaultSeeds, week, myRoster }: {
  ps: PlayoffState; defaultSeeds: number[] | null; week: number; myRoster: number | null;
}) {
  const t = useTheme();
  const nameOf = (rid: number) => ps.standings.find((s) => s.roster_id === rid)?.team ?? `Roster ${rid}`;
  const b = showBracket(ps, defaultSeeds, nameOf);
  if (!b) return <Mono size={9.5} tone="faint" style={{ marginTop: 8 }}>Playoffs — the bracket shows here once the seeds are known.</Mono>;
  const sideText = (x: { rid: number | null; text: string }, won: boolean) => (
    <Text numberOfLines={1} style={{ fontSize: fs(12), fontWeight: won || x.rid === myRoster ? '700' : '500',
      color: x.rid != null && x.rid === myRoster ? t.you : x.rid == null ? t.faint : t.text }}>{x.text}</Text>
  );
  return (
    <View style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginTop: 8 }}>
      <Mono size={9} tone={b.real ? 'you' : 'dim'} weight="700" track={0.12}>{b.real ? 'PLAYOFF BRACKET' : 'PROJECTED BRACKET'}</Mono>
      {!b.real && <Mono size={8.5} tone="faint" style={{ marginTop: 2 }}>if the season ended today</Mono>}
      {b.rounds.map((r) => {
        const now = r.week === week;
        return (
          <View key={r.round} style={{ marginTop: 10, opacity: now ? 1 : 0.6 }}>
            <Mono size={8.5} tone={now ? 'you' : 'faint'} weight={now ? '700' : '400'} track={0.1}>
              {`${r.label.toUpperCase()} · WEEK ${r.week}`}
            </Mono>
            {r.games.map((g) => (
              <View key={g.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd, marginTop: 4 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  {sideText(g.home, g.winner != null && g.winner === g.home.rid)}
                  {sideText(g.away, g.winner != null && g.winner === g.away.rid)}
                </View>
                {g.final && <Mono size={9.5} weight="700">{g.final}</Mono>}
              </View>
            ))}
            {r.byes.length > 0 && (
              <Mono size={8.5} tone="faint" style={{ marginTop: 4 }}>{`bye: ${r.byes.map((x) => x.text).join(' · ')}`}</Mono>
            )}
          </View>
        );
      })}
    </View>
  );
}

// ── Commissioner player moves: any player, any roster, waivers, FA ───────────
export function CommishPlayers({ leagueId, onChanged }: { leagueId: string; onChanged: () => void }) {
  const t = useTheme();
  const [pool, setPool] = useState<LeaguePoolPlayer[]>([]);
  const [rosters, setRosters] = useState<{ roster_id: number; slug: string }[]>([]);
  const [teams, setTeams] = useState<Map<number, string>>(new Map());
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [moveFor, setMoveFor] = useState<{ p: LeaguePoolPlayer; rid?: number } | null>(null);
  /** The move/waive/cut awaiting a yes (v0.293.1). One at a time; null = none. */
  const [ask, setAsk] = useState<null | { p: LeaguePoolPlayer; act: 'move' | 'waive' | 'cut'; toRoster?: number; toName?: string; from: string; fromRid?: number }>(null);
  /** COPIES (0500): how many teams may hold the same player. */
  const [copies, setCopies] = useState(1);
  /** 'all' = everyone rostered · 'fa' = the waiver wire · a roster id = one team. */
  const [view, setView] = useState<'all' | 'fa' | number>('all');

  const load = async () => {
    const [p, r, s] = await Promise.all([
      leaguePool(leagueId), nativeRosters(leagueId),
      leagueStandings(leagueId).then((x) => (Array.isArray(x) ? x : [])).catch(() => [] as StandingsRow[]),
    ]);
    setPool(p); setRosters(r);
    setTeams(new Map(s.map((row) => [row.roster_id, row.team ?? `Roster ${row.roster_id}`])));
    gameModeRpc(leagueId).then((g) => { if (g.ok) setCopies(g.copies ?? 1); }).catch(() => {});
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [leagueId]);

  // COPIES (0500): one row per copy held; a free copy is a free agent row.
  const held = useMemo(() => holdersBySlug(rosters), [rosters]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const r = await fn();
      if (r.ok) { commit(); setNote(`✓ ${done}`); } else { warn(); setNote(friendlyError(r.error ?? 'failed')); }
    } catch (e) { warn(); setNote(friendlyError(e)); }
    finally { setBusy(false); await load(); onChanged(); }
  };

  // VIEW SELECTOR (v0.225.0, the web's v0.215.0 ported). A single flat list of
  // every rostered player meant answering "what does this manager actually
  // have" by reading a league-wide list and matching team names by eye, and
  // there was no way at all to browse who was AVAILABLE — a free agent could
  // only be reached by typing a name you already knew.
  //
  // SEARCH BEHAVIOUR IS PRESERVED DELIBERATELY: in the ALL view it still
  // reaches the whole pool, because that was the only route to a free agent
  // before this selector existed and muscle memory shouldn't break. Inside a
  // team or the wire it filters that set instead.
  const needle = q.trim().toLowerCase();
  const copyRows = (p: LeaguePoolPlayer) => (held.get(p.slug) ?? []).map((rid) => ({ p, rid: rid as number | undefined }));
  const faRow = (p: LeaguePoolPlayer) => (copyOpen(held, p.slug, copies) ? [{ p, rid: undefined as number | undefined }] : []);
  const rows = pool
    .filter((p) => !needle || p.full_name.toLowerCase().includes(needle))
    .flatMap((p) => view === 'all' ? (needle ? [...copyRows(p), ...faRow(p)] : copyRows(p))
      : view === 'fa' ? faRow(p)
      : copyRows(p).filter((x) => x.rid === view))
    .slice(0, 40);
  const rosteredCount = pool.filter((p) => held.has(p.slug)).length;
  const faCount = pool.filter((p) => copyOpen(held, p.slug, copies)).length;
  const teamIds = [...new Set(rosters.map((r) => r.roster_id))].sort((a, b) => a - b);

  return (
    <Card>
      <Mono size={9} tone="faint" track={0.12}>⚑ ROSTERS &amp; WAIVER WIRE</Mono>
      {!!note && <Mono size={9.5} tone={note.startsWith('✓') ? 'you' : 'opp'} style={{ marginTop: 4 }}>{note}</Mono>}
      <View style={{ flexDirection: 'row', gap: 5, flexWrap: 'wrap', marginTop: 7 }}>
        <Chip label="ALL ROSTERED" on={view === 'all'} onPress={() => { tap(); setView('all'); }} />
        <Chip label={`⏳ WAIVER WIRE (${faCount})`} on={view === 'fa'} onPress={() => { tap(); setView('fa'); }} />
        {teamIds.map((rid) => (
          <Chip key={rid} label={teams.get(rid) ?? `Roster ${rid}`} on={view === rid} onPress={() => { tap(); setView(rid); }} />
        ))}
      </View>
      <Mono size={8.5} tone="faint" style={{ marginTop: 6 }}>
        {view === 'all' ? `${rosteredCount} rostered across the league · search reaches free agents too`
          : view === 'fa' ? `${faCount} available — nobody's roster`
          : `${pool.filter((p) => (held.get(p.slug) ?? []).includes(view as number)).length} on ${teams.get(view as number) ?? `roster ${view}`}`}
      </Mono>
      <TextInput value={q} onChangeText={setQ}
        placeholder={view === 'all' ? 'Search the whole pool (free agents too)…' : 'Search this list…'}
        placeholderTextColor={t.faint}
        style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd, borderRadius: 7, paddingHorizontal: 10, paddingVertical: 8, fontSize: fs(12.5), color: t.text, backgroundColor: t.bg, marginTop: 8, marginBottom: 4 }} />
      {rows.length === 0 && (
        <Mono size={9.5} tone="faint" style={{ marginTop: 8 }}>
          {needle ? 'No player matches that search here.'
            : view === 'fa' ? 'Every player in the pool is on a roster.'
            : view === 'all' ? 'Nobody is rostered yet — the draft fills this.'
            : 'This team has no players yet.'}
        </Mono>
      )}
      {rows.map(({ p, rid }) => {
        return (
          <View key={`${rid ?? 'fa'}:${p.slug}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 5, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.bd }}>
            <PosPill pos={p.pos} size={8} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: fs(12), color: t.text }}>{p.full_name}</Text>
              <Mono size={8} tone={rid != null ? 'dim' : 'faint'}>
                {rid != null ? teams.get(rid) ?? `Roster ${rid}` : 'free agent'}
              </Mono>
            </View>
            {/* ASK FIRST (v0.293.1, founder). ⏳ and ✂ used to fire on the tap —
                two unlabelled glyphs, side by side, taking a player off SOMEBODY
                ELSE'S roster with no way back. The move picker already asked
                "to whom", which is not the same as asking "are you sure". */}
            <Chip label="⇄ MOVE" onPress={() => { tap(); setMoveFor({ p, rid }); }} />
            {rid != null && (
              <>
                <Chip label="⏳" onPress={() => { tap(); setAsk({ p, act: 'waive', from: teams.get(rid) ?? `Roster ${rid}`, fromRid: rid }); }} />
                <Chip label="✂" onPress={() => { tap(); setAsk({ p, act: 'cut', from: teams.get(rid) ?? `Roster ${rid}`, fromRid: rid }); }} />
              </>
            )}
          </View>
        );
      })}
      <Mono size={8.5} tone="faint" style={{ marginTop: 8, lineHeight: fs(13) }}>
        ⇄ move puts a player on any roster (clears waiver holds; position limits bypassed, roster size still enforced). ⏳ waives with the 24h claim hold; ✂ cuts straight to free agency.
      </Mono>

      <Overlay visible={!!moveFor} title={moveFor ? `Move ${moveFor.p.full_name} to…` : ''} onClose={() => setMoveFor(null)}>
        {[...teams.entries()].filter(([rid]) => !moveFor || !(held.get(moveFor.p.slug) ?? []).includes(rid)).map(([rid, name]) => (
          <Pressable key={rid} disabled={busy}
            onPress={() => {
              const m = moveFor; setMoveFor(null);
              if (m) setAsk({ p: m.p, act: 'move', toRoster: rid, toName: name, from: m.rid != null ? (teams.get(m.rid) ?? 'their team') : 'free agency', fromRid: m.rid });
            }}
            style={{ paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.bd }}>
            <Text style={{ fontFamily: MONO, fontSize: fs(12.5), fontWeight: '700', color: t.you }}>{name}</Text>
          </Pressable>
        ))}
      </Overlay>

      {/* It names the PLAYER, the team losing him and the team getting him —
          "are you sure?" over a list of forty names is not a question anyone
          can answer. */}
      <Overlay visible={!!ask}
        title={ask?.act === 'move' ? 'Move this player?' : ask?.act === 'waive' ? 'Waive this player?' : 'Cut this player?'}
        onClose={() => setAsk(null)}>
        <View style={{ padding: 14, gap: 10 }}>
          <Text style={{ fontFamily: MONO, fontSize: fs(11), color: t.dim, lineHeight: fs(17) }}>
            {ask?.act === 'move' ? <>
              <Text style={{ color: t.text, fontWeight: '700' }}>{ask?.p.full_name}</Text> moves from{' '}
              <Text style={{ color: t.text, fontWeight: '700' }}>{ask?.from}</Text> to{' '}
              <Text style={{ color: t.you, fontWeight: '700' }}>{ask?.toName}</Text>. Waiver holds clear and position limits are bypassed.
            </> : ask?.act === 'waive' ? <>
              <Text style={{ color: t.text, fontWeight: '700' }}>{ask?.p.full_name}</Text> comes off{' '}
              <Text style={{ color: t.text, fontWeight: '700' }}>{ask?.from}</Text> and sits on waivers for 24 hours — anyone in the league can claim him.
            </> : <>
              <Text style={{ color: t.text, fontWeight: '700' }}>{ask?.p.full_name}</Text> comes off{' '}
              <Text style={{ color: t.text, fontWeight: '700' }}>{ask?.from}</Text> and becomes a free agent{' '}
              <Text style={{ color: t.opp, fontWeight: '700' }}>immediately</Text> — first come, first served.
            </>}
          </Text>
          <Mono size={9} tone="faint" style={{ lineHeight: fs(13) }}>This is another manager's roster. They are not asked.</Mono>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
            <Pressable onPress={() => { tap(); setAsk(null); }}
              style={{ flex: 1, borderWidth: StyleSheet.hairlineWidth, borderColor: t.bd, borderRadius: 6, paddingVertical: 11, alignItems: 'center' }}>
              <Mono size={10} weight="700" tone="dim">CANCEL</Mono>
            </Pressable>
            <Pressable disabled={busy}
              onPress={() => {
                const a = ask; setAsk(null);
                if (!a) return;
                if (a.act === 'move' && a.toRoster != null) void run(() => commishMovePlayer(leagueId, a.p.slug, a.toRoster!, a.fromRid), `${a.p.full_name} → ${a.toName}`);
                else if (a.act !== 'move') void run(() => commishRemovePlayer(leagueId, a.p.slug, a.act === 'waive', a.fromRid), `${a.p.full_name} → ${a.act === 'waive' ? 'waivers (24h)' : 'free agent'}`);
              }}
              style={{ flex: 1, borderWidth: 1, borderColor: ask?.act === 'cut' ? t.opp : t.you, borderRadius: 6, paddingVertical: 11, alignItems: 'center', opacity: busy ? 0.5 : 1 }}>
              <Mono size={10} weight="700" tone={ask?.act === 'cut' ? 'opp' : 'you'}>
                {ask?.act === 'move' ? '⇄ MOVE HIM' : ask?.act === 'waive' ? '⏳ WAIVE HIM' : '✂ CUT HIM'}
              </Mono>
            </Pressable>
          </View>
        </View>
      </Overlay>
    </Card>
  );
}

/** THE DARTS BOARD (v0.644.0, docs/bullseye.md §9): in a bullseye league,
 *  the week's finals ranked by ring total — this league, or every league
 *  that played it. Nothing elsewhere. */
export function DartsBoard({ leagueId, myRoster, week }: { leagueId: string; myRoster: number | null; week: number | null }) {
  const t = useTheme();
  const [on, setOn] = useState<'slots' | 'total' | null>(null);
  const [scope, setScope] = useState<'league' | 'all'>('league');
  const [rows, setRows] = useState<{ rank: number; team: string | null; final: number; league?: string | null; mine?: boolean }[] | null>(null);
  useEffect(() => {
    gameModeRpc(leagueId).then((g) => setOn(g.ok && g.mode === 'classic' ? (g.bullseye ?? null) : null)).catch(() => setOn(null));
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
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Mono size={9} tone="faint" track={0.12}>{`🎯 DARTS BOARD · WK ${week}`}</Mono>
        <View style={{ flex: 1 }} />
        <Chip label="THIS LEAGUE" on={scope === 'league'} onPress={() => { tap(); setScope('league'); }} />
        <Chip label="ALL LEAGUES" on={scope === 'all'} onPress={() => { tap(); setScope('all'); }} />
      </View>
      <Mono size={8} tone="faint" style={{ marginTop: 4 }}>
        {`${on === 'total' ? 'One number for the lineup' : 'A number per spot'} — closest wins. Highest first.`}
      </Mono>
      {rows === null && <ActivityIndicator color={t.you} style={{ marginTop: 8 }} />}
      {rows?.length === 0 && <Mono size={9} tone="faint" style={{ marginTop: 8 }}>No finals yet this week.</Mono>}
      {!!rows?.length && rows.map((r, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: t.bd }}>
          <Mono size={9} tone="faint" style={{ width: 18 }}>{String(r.rank)}</Mono>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Mono size={10} tone={r.mine ? 'you' : 'text'} weight={r.mine ? '700' : '400'} numberOfLines={1}>{r.team ?? '—'}</Mono>
            {scope === 'all' && !!r.league && <Mono size={7.5} tone="faint" numberOfLines={1}>{r.league}</Mono>}
          </View>
          <Mono size={11} weight="700" tone="text" style={{ width: 52, textAlign: 'right' }}>{Number(r.final).toFixed(1)}</Mono>
        </View>
      ))}
    </Card>
  );
}
