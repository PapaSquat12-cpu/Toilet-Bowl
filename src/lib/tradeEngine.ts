import { SimPick, SimPlayer, SimTeam, TradeSimData } from '../types';

export const SLOTS = ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'C', 'UTIL'] as const;

export function allowsSlot(positions: string[], slot: string): boolean {
  if (slot === 'UTIL') return true;
  if (slot === 'G') return positions.some((p) => p === 'PG' || p === 'SG' || p === 'G');
  if (slot === 'F') return positions.some((p) => p === 'SF' || p === 'PF' || p === 'F');
  return positions.includes(slot);
}

export interface AssignmentResult {
  complete: boolean;
  filled: number;
  total: number;
  rows: { slot: string; id: string; name: string; value: number }[];
}

export function bestAssignment(
  players: { id: string; name: string; positions: string[]; value: number }[],
  slots: readonly string[] = SLOTS
): AssignmentResult {
  // Shortlist top 12 candidates per slot to keep 9-slot DP under ~0.2ms even for 20+ players
  const keepIds = new Set<string>();
  const sorted = [...players].sort((a, b) => b.value - a.value);
  for (const slot of slots) {
    let cnt = 0;
    for (const p of sorted) {
      if (allowsSlot(p.positions, slot)) {
        keepIds.add(p.id);
        cnt++;
        if (cnt >= 11) break;
      }
    }
  }
  const pool = sorted.filter((p) => keepIds.has(p.id));
  let states = new Map<number, { total: number; chosen: [number, number][] }>();
  states.set(0, { total: 0, chosen: [] });

  for (let pi = 0; pi < pool.length; pi++) {
    const p = pool[pi];
    const nxt = new Map(states);
    for (const [mask, st] of states.entries()) {
      for (let si = 0; si < slots.length; si++) {
        const bit = 1 << si;
        if ((mask & bit) !== 0 || !allowsSlot(p.positions, slots[si])) continue;
        const nm = mask | bit;
        const nv = st.total + p.value;
        const prev = nxt.get(nm);
        if (!prev || nv > prev.total + 1e-9) {
          nxt.set(nm, { total: nv, chosen: [...st.chosen, [si, pi]] });
        }
      }
    }
    states = nxt;
  }

  const full = (1 << slots.length) - 1;
  let bestMask = 0;
  let bestPop = -1;
  let bestTot = -1e12;
  if (states.has(full)) {
    bestMask = full;
  } else {
    for (const [mask, st] of states.entries()) {
      let pop = 0;
      let m = mask;
      while (m) {
        pop += m & 1;
        m >>= 1;
      }
      if (pop > bestPop || (pop === bestPop && st.total > bestTot)) {
        bestPop = pop;
        bestTot = st.total;
        bestMask = mask;
      }
    }
  }

  const res = states.get(bestMask) ?? { total: 0, chosen: [] };
  const rows = [...res.chosen]
    .sort((a, b) => a[0] - b[0])
    .map(([si, pi]) => ({
      slot: slots[si],
      id: pool[pi].id,
      name: pool[pi].name,
      value: pool[pi].value,
    }));

  return {
    complete: bestMask === full,
    filled: rows.length,
    total: Math.round(res.total * 100) / 100,
    rows,
  };
}

/**
 * Dynasty Consolidation Value:
 * Extra players in multi-for-1 packages incur a realistic slot consolidation tax (6.5 per extra player)
 * so 2 bench guys don't falsely add up to an MVP superstar. Picks don't incur roster-slot tax.
 */
export function packageDynastyScore(players: SimPlayer[], picks: SimPick[]): number {
  const pVals = players.map((p) => p.dynasty_value).sort((a, b) => b - a);
  let total = 0;
  for (let i = 0; i < pVals.length; i++) {
    if (i === 0) total += pVals[i];
    else total += Math.max(1.5, pVals[i] - 6.0);
  }
  const pkVals = picks.map((pk) => pk.value).sort((a, b) => b - a);
  for (let i = 0; i < pkVals.length; i++) {
    total += pkVals[i] * (i === 0 ? 1.0 : 0.92);
  }
  return Math.round(total * 100) / 100;
}

export function rawPackageSum(players: SimPlayer[], picks: SimPick[]): number {
  return (
    Math.round(
      (players.reduce((s, p) => s + p.dynasty_value, 0) +
        picks.reduce((s, pk) => s + pk.value, 0)) *
        100
    ) / 100
  );
}

export interface SuggestedTrade {
  id: string;
  sendAPlayers: SimPlayer[];
  sendAPicks: SimPick[];
  sendBPlayers: SimPlayer[];
  sendBPicks: SimPick[];
  valA: number;
  valB: number;
  fairnessGapPct: number;
  top9DeltaA: number;
  top9DeltaB: number;
  tag: string;
  score: number;
}

export function suggestFairTrades(
  teamA: SimTeam,
  teamB: SimTeam,
  lockedAPlayerIds: string[],
  lockedAPickIds: string[],
  lockedBPlayerIds: string[],
  lockedBPickIds: string[],
  maxSuggestions = 10
): SuggestedTrade[] {
  const activeA = teamA.players.filter((p) => p.storage !== 'taxi' || p.dynasty_value >= 14);
  const activeB = teamB.players.filter((p) => p.storage !== 'taxi' || p.dynasty_value >= 14);

  const lockA_P = teamA.players.filter((p) => lockedAPlayerIds.includes(p.id));
  const lockA_Pk = teamA.picks.filter((pk) => lockedAPickIds.includes(pk.id));
  const lockB_P = teamB.players.filter((p) => lockedBPlayerIds.includes(p.id));
  const lockB_Pk = teamB.picks.filter((pk) => lockedBPickIds.includes(pk.id));

  const freeA_P = activeA.filter((p) => !lockedAPlayerIds.includes(p.id) && p.dynasty_value >= 13).slice(0, 12);
  const freeB_P = activeB.filter((p) => !lockedBPlayerIds.includes(p.id) && p.dynasty_value >= 13).slice(0, 12);
  const freeA_Pk = teamA.picks.filter((pk) => !lockedAPickIds.includes(pk.id) && pk.round <= 2).slice(0, 4);
  const freeB_Pk = teamB.picks.filter((pk) => !lockedBPickIds.includes(pk.id) && pk.round <= 2).slice(0, 4);

  type SideCombo = { players: SimPlayer[]; picks: SimPick[]; score: number };
  function buildCombos(
    lockedP: SimPlayer[],
    lockedPk: SimPick[],
    freeP: SimPlayer[],
    freePk: SimPick[]
  ): SideCombo[] {
    const out: SideCombo[] = [];
    const seen = new Set<string>();
    const add = (ps: SimPlayer[], pks: SimPick[]) => {
      if (ps.length === 0 && pks.length === 0) return;
      if (ps.length > 3 || pks.length > 2) return;
      const key =
        ps.map((x) => x.id).sort().join(',') + '|' + pks.map((x) => x.id).sort().join(',');
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ players: ps, picks: pks, score: packageDynastyScore(ps, pks) });
    };

    if (lockedP.length || lockedPk.length) add(lockedP, lockedPk);
    // +1 player
    for (const p1 of freeP) add([...lockedP, p1], lockedPk);
    // +1 pick
    for (const pk1 of freePk) add(lockedP, [...lockedPk, pk1]);
    // +2 players (if small enough)
    if (lockedP.length <= 1) {
      for (let i = 0; i < freeP.length; i++) {
        for (let j = i + 1; j < freeP.length; j++) {
          add([...lockedP, freeP[i], freeP[j]], lockedPk);
        }
      }
    }
    // +1 player + 1 pick
    if (lockedP.length <= 1 && lockedPk.length <= 1) {
      for (const p1 of freeP) {
        for (const pk1 of freePk) {
          add([...lockedP, p1], [...lockedPk, pk1]);
        }
      }
    }
    return out;
  }

  const combosA = buildCombos(lockA_P, lockA_Pk, freeA_P, freeA_Pk);
  const combosB = buildCombos(lockB_P, lockB_Pk, freeB_P, freeB_Pk);

  const baseTop9A = bestAssignment(
    teamA.players.filter((p) => p.storage !== 'taxi').map((p) => ({ id: p.id, name: p.name, positions: p.positions, value: p.mu }))
  ).total;
  const baseTop9B = bestAssignment(
    teamB.players.filter((p) => p.storage !== 'taxi').map((p) => ({ id: p.id, name: p.name, positions: p.positions, value: p.mu }))
  ).total;

  const candidates: SuggestedTrade[] = [];
  for (const cA of combosA) {
    for (const cB of combosB) {
      if (cA.players.length === 0 && cB.players.length === 0) continue;
      // Avoid trivial identical swaps or pure-pick trades
      const avg = (cA.score + cB.score) / 2;
      if (avg < 18) continue;
      const gapPct = Math.abs(cA.score - cB.score) / avg;
      if (gapPct > 0.085) continue;
      // Avoid trading same-value filler 1-for-1s when nothing is locked
      if (!lockedAPlayerIds.length && !lockedBPlayerIds.length && cA.score < 22 && cB.score < 22) continue;

      const sendAIds = new Set(cA.players.map((p) => p.id));
      const sendBIds = new Set(cB.players.map((p) => p.id));
      const postA = [
        ...teamA.players.filter((p) => !sendAIds.has(p.id) && p.storage !== 'taxi'),
        ...cB.players,
      ].map((p) => ({ id: p.id, name: p.name, positions: p.positions, value: p.mu }));
      const postB = [
        ...teamB.players.filter((p) => !sendBIds.has(p.id) && p.storage !== 'taxi'),
        ...cA.players,
      ].map((p) => ({ id: p.id, name: p.name, positions: p.positions, value: p.mu }));

      const assA = bestAssignment(postA);
      const assB = bestAssignment(postB);
      if (!assA.complete || !assB.complete) continue;

      const d9A = Math.round((assA.total - baseTop9A) * 100) / 100;
      const d9B = Math.round((assB.total - baseTop9B) * 100) / 100;

      // Mutual synergy bonus: e.g. one side gets win-now top-9 lift, other side gets youth/picks or positional balance!
      const avgAgeA = cA.players.length ? cA.players.reduce((s, p) => s + (p.age ?? 26), 0) / cA.players.length : 26;
      const avgAgeB = cB.players.length ? cB.players.reduce((s, p) => s + (p.age ?? 26), 0) / cB.players.length : 26;
      const bothBetterTop9 = d9A > 0 && d9B > 0;
      const youthForWinNow =
        (d9A > 1.5 && (avgAgeB > avgAgeA || cA.picks.length > cB.picks.length)) ||
        (d9B > 1.5 && (avgAgeA > avgAgeB || cB.picks.length > cA.picks.length));

      let tag = 'Balanced Swap';
      if (bothBetterTop9) tag = 'Win-Win Lineup Fit';
      else if (d9A > 2 && cA.picks.length > cB.picks.length) tag = `${teamA.team_name.slice(0, 12)} Win-Now / Picks to ${teamB.team_name.slice(0, 12)}`;
      else if (d9B > 2 && cB.picks.length > cA.picks.length) tag = `${teamB.team_name.slice(0, 12)} Win-Now / Picks to ${teamA.team_name.slice(0, 12)}`;
      else if (youthForWinNow) tag = 'Contender vs Future Timeline Fit';

      const fitScore =
        (bothBetterTop9 ? 14 : 0) +
        (youthForWinNow ? 8 : 0) +
        (d9A + d9B) * 0.65 -
        gapPct * 120 -
        (cA.players.length + cB.players.length) * 0.8 +
        Math.min(avg, 55) * 0.12;

      candidates.push({
        id: cA.players.map((p) => p.id).join('+') + '_' + cA.picks.map((k) => k.id).join('+') + '->' + cB.players.map((p) => p.id).join('+') + '_' + cB.picks.map((k) => k.id).join('+'),
        sendAPlayers: cA.players,
        sendAPicks: cA.picks,
        sendBPlayers: cB.players,
        sendBPicks: cB.picks,
        valA: cA.score,
        valB: cB.score,
        fairnessGapPct: Math.round(gapPct * 1000) / 10,
        top9DeltaA: d9A,
        top9DeltaB: d9B,
        tag,
        score: fitScore,
      });
    }
  }

  // Deduplicate similar core packages and return top diverse set
  candidates.sort((a, b) => b.score - a.score);
  const picked: SuggestedTrade[] = [];
  const usedSignatures = new Set<string>();
  for (const c of candidates) {
    const sig = [...c.sendAPlayers.map((p) => p.id), ...c.sendBPlayers.map((p) => p.id)].sort().slice(0, 2).join('-');
    if (picked.length < 4 || !usedSignatures.has(sig)) {
      picked.push(c);
      usedSignatures.add(sig);
    }
    if (picked.length >= maxSuggestions) break;
  }
  return picked;
}

export interface TradeSimResult {
  teamA: {
    roster_id: number;
    beforePlayoff: number;
    afterPlayoff: number;
    beforeTop4: number;
    afterTop4: number;
    beforeTitle: number;
    afterTitle: number;
    beforeWins: number;
    afterWins: number;
  };
  teamB: {
    roster_id: number;
    beforePlayoff: number;
    afterPlayoff: number;
    beforeTop4: number;
    afterTop4: number;
    beforeTitle: number;
    afterTitle: number;
    beforeWins: number;
    afterWins: number;
  };
  sims: number;
}

export function buildWorkerPayload(data: TradeSimData) {
  return data;
}
