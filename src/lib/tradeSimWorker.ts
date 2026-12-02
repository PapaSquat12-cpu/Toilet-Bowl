import { SimPlayer, SimTeam, TradeSimData } from '../types';
import { lockDp, normalCdf, normalPdf } from './lockinMath';
import { bestAssignment, SLOTS, TradeSimResult } from './tradeEngine';

// Deterministic fast PRNG (Mulberry32) + Box-Muller normal
function createRng(seed: number) {
  let a = seed >>> 0;
  let spare: number | null = null;
  function rand() {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function randn() {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u1 = Math.max(1e-12, rand());
    const u2 = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    spare = mag * Math.sin(2.0 * Math.PI * u2);
    return mag * Math.cos(2.0 * Math.PI * u2);
  }
  function triangular(low: number, mode: number, high: number) {
    if (high <= low) return low;
    const u = rand();
    const fc = (mode - low) / (high - low);
    if (u < fc) return low + Math.sqrt(u * (high - low) * (mode - low));
    return high - Math.sqrt((1 - u) * (high - low) * (high - mode));
  }
  return { rand, randn, triangular };
}

function approxLockWeekMeanSd(p: SimPlayer, k: number, qPlay: number): { mean: number; sd: number } {
  if (k <= 0 || qPlay <= 0.02) return { mean: 0, sd: 0 };
  const sigmaTot = Math.sqrt(p.sigma * p.sigma + p.mu_unc * p.mu_unc);
  const qs = new Array<number>(k).fill(qPlay);
  const { ev } = lockDp(p.mu, sigmaTot, qs);
  // Lock-in max of k games compresses lower tail slightly; compute realistic weekly SD
  const comp = k === 1 ? 1.0 : k === 2 ? 0.88 : k === 3 ? 0.81 : 0.76;
  const sd = Math.max(2.5, sigmaTot * comp * Math.sqrt(qPlay));
  return { mean: ev, sd };
}

function triangularCdf(x: number, a: number, m: number, b: number) {
  if (b <= a) return x >= b ? 1 : 0;
  if (x <= a) return 0;
  if (x >= b) return 1;
  if (x <= m && m > a) return ((x - a) * (x - a)) / ((b - a) * (m - a));
  if (b > m) return 1 - ((b - x) * (b - x)) / ((b - a) * (b - m));
  return ((x - a) * (x - a)) / ((b - a) * (m - a));
}

interface TeamWeekModel {
  // Memoized (mean, sd) per injury mask and week index (0 .. totalWeeks-1)
  injuredPlayers: SimPlayer[];
  healthyPlayers: SimPlayer[];
  table: Map<string, { mean: number; sd: number }>;
  rosterId: number;
  baseWins: number;
  baseTies: number;
  basePf: number;
  basePa: number;
  curLocksSum: number;
  lockedSet: Set<string>;
}

function buildTeamModel(
  team: SimTeam,
  players: SimPlayer[],
  data: TradeSimData,
  isPostTrade: boolean
): TeamWeekModel {
  const active = players.filter((p) => p.storage !== 'taxi');
  const injuredPlayers = active.filter((p) => p.inj.high > 0 && p.inj.mode < 900);
  const healthyPlayers = active.filter((p) => p.inj.high === 0);
  return {
    injuredPlayers: injuredPlayers.slice(0, 6), // cap bitmask at 64 states
    healthyPlayers,
    table: new Map(),
    rosterId: team.roster_id,
    baseWins: team.wins,
    baseTies: team.ties,
    basePf: team.pf,
    basePa: team.pa,
    curLocksSum: isPostTrade ? 0 : team.current_locks_sum,
    lockedSet: isPostTrade ? new Set() : new Set(team.locked_ids),
  };
}

function getTeamWeekMeanSd(
  tm: TeamWeekModel,
  mask: number,
  week: number,
  data: TradeSimData
): { mean: number; sd: number } {
  const key = `${mask}_${week}`;
  const cached = tm.table.get(key);
  if (cached) return cached;

  const isCur = week === data.current_week;
  const candPool: { id: string; name: string; positions: string[]; value: number; sd: number }[] = [];

  for (const p of tm.healthyPlayers) {
    if (isCur && tm.lockedSet.has(p.id)) continue;
    const k = (p.nba_team && data.nba_week_counts[p.nba_team]?.[String(week)]) || 0;
    const st = approxLockWeekMeanSd(p, k, p.play_prob * 0.96);
    if (st.mean > 0) candPool.push({ id: p.id, name: p.name, positions: p.positions, value: st.mean, sd: st.sd });
  }
  for (let i = 0; i < tm.injuredPlayers.length; i++) {
    if ((mask & (1 << i)) === 0) continue; // still out
    const p = tm.injuredPlayers[i];
    if (isCur && tm.lockedSet.has(p.id)) continue;
    const k = (p.nba_team && data.nba_week_counts[p.nba_team]?.[String(week)]) || 0;
    const st = approxLockWeekMeanSd(p, k, p.play_prob * 0.94);
    if (st.mean > 0) candPool.push({ id: p.id, name: p.name, positions: p.positions, value: st.mean, sd: st.sd });
  }

  // If current week has locked slots, fill open slots; otherwise full 9-slot DP
  const openSlotsCount = isCur ? Math.max(0, 9 - tm.lockedSet.size) : 9;
  const slotsToFill = SLOTS.slice(0, openSlotsCount);
  const ass = bestAssignment(candPool, slotsToFill);
  const sdById = new Map(candPool.map((c) => [c.id, c.sd]));
  let sumVar = 0;
  for (const r of ass.rows) {
    const s = sdById.get(r.id) ?? 6;
    sumVar += s * s;
  }
  // Add small team-level correlated form variance (~10 pts SD)
  const totalMean = (isCur ? tm.curLocksSum : 0) + ass.total;
  const totalSd = Math.sqrt(sumVar + 81);
  const out = { mean: totalMean, sd: totalSd };
  tm.table.set(key, out);
  return out;
}

function simulateLeague(
  teamModels: TeamWeekModel[],
  data: TradeSimData,
  sims: number,
  seed: number
) {
  const rng = createRng(seed);
  const T = teamModels.length;
  const curW = data.current_week;
  const playStart = data.playoff_start;
  const lastW = playStart + 2;
  const nWeeks = lastW - curW + 1;

  const ridToIdx = new Map<number, number>();
  teamModels.forEach((tm, idx) => ridToIdx.set(tm.rosterId, idx));

  const schedulePairs: [number, number][][] = [];
  for (let w = curW; w < playStart; w++) {
    const pairs = (data.fantasy_schedule[String(w)] || []).map(([a, b]) => [
      ridToIdx.get(a)!,
      ridToIdx.get(b)!,
    ] as [number, number]);
    schedulePairs.push(pairs);
  }

  const playoffCnt = new Int32Array(T);
  const top4Cnt = new Int32Array(T);
  const titleCnt = new Int32Array(T);
  const winsSum = new Float64Array(T);

  const weeklyScores = new Float64Array(T * nWeeks);
  const wins = new Int32Array(T);
  const pf = new Float64Array(T);
  const pa = new Float64Array(T);
  const indices = new Array<number>(T);
  for (let i = 0; i < T; i++) indices[i] = i;

  for (let s = 0; s < sims; s++) {
    for (let ti = 0; ti < T; ti++) {
      const tm = teamModels[ti];
      wins[ti] = tm.baseWins * 2 + tm.baseTies;
      pf[ti] = tm.basePf;
      pa[ti] = tm.basePa;

      // Sample injury return days for this season draw
      const retDays = tm.injuredPlayers.map((p) => rng.triangular(p.inj.low, p.inj.mode, p.inj.high));

      for (let wi = 0; wi < nWeeks; wi++) {
        const w = curW + wi;
        const weekMidDay = (w - curW) * 7 + 3;
        let mask = 0;
        for (let ii = 0; ii < tm.injuredPlayers.length; ii++) {
          if (retDays[ii] <= weekMidDay) mask |= 1 << ii;
        }
        const dist = getTeamWeekMeanSd(tm, mask, w, data);
        const sc = Math.max(40, Math.round((dist.mean + dist.sd * rng.randn()) * 20) / 20);
        weeklyScores[ti * nWeeks + wi] = sc;
      }
    }

    // Regular season weeks
    for (let wi = 0; wi < schedulePairs.length; wi++) {
      for (const [a, b] of schedulePairs[wi]) {
        const sa = weeklyScores[a * nWeeks + wi];
        const sb = weeklyScores[b * nWeeks + wi];
        pf[a] += sa;
        pf[b] += sb;
        pa[a] += sb;
        pa[b] += sa;
        if (sa > sb) wins[a] += 2;
        else if (sb > sa) wins[b] += 2;
        else {
          wins[a] += 1;
          wins[b] += 1;
        }
      }
    }

    for (let ti = 0; ti < T; ti++) winsSum[ti] += wins[ti] / 2;

    // Seed order
    indices.sort((a, b) => {
      if (wins[b] !== wins[a]) return wins[b] - wins[a];
      if (pf[b] !== pf[a]) return pf[b] - pf[a];
      return pa[b] - pa[a];
    });

    for (let rank = 0; rank < 8; rank++) playoffCnt[indices[rank]]++;
    for (let rank = 0; rank < 4; rank++) top4Cnt[indices[rank]]++;

    const duel = (a: number, b: number, wi: number) => {
      const sa = weeklyScores[a * nWeeks + wi];
      const sb = weeklyScores[b * nWeeks + wi];
      if (sa > sb) return a;
      if (sb > sa) return b;
      return indices.indexOf(a) < indices.indexOf(b) ? a : b;
    };
    const qfWi = playStart - curW;
    const sfWi = qfWi + 1;
    const fnWi = qfWi + 2;
    const q1 = duel(indices[0], indices[7], qfWi);
    const q2 = duel(indices[3], indices[4], qfWi);
    const q3 = duel(indices[2], indices[5], qfWi);
    const q4 = duel(indices[1], indices[6], qfWi);
    const s1 = duel(q1, q2, sfWi);
    const s2 = duel(q3, q4, sfWi);
    const champ = duel(s1, s2, fnWi);
    titleCnt[champ]++;
  }

  return teamModels.map((tm, ti) => ({
    roster_id: tm.rosterId,
    playoff: playoffCnt[ti] / sims,
    top4: top4Cnt[ti] / sims,
    title: titleCnt[ti] / sims,
    expWins: winsSum[ti] / sims,
  }));
}

self.onmessage = (ev: MessageEvent) => {
  const {
    data,
    teamAId,
    teamBId,
    sendAIds,
    sendBIds,
    sims = 2500,
    requestId,
  }: {
    data: TradeSimData;
    teamAId: number;
    teamBId: number;
    sendAIds: string[];
    sendBIds: string[];
    sims: number;
    requestId: number;
  } = ev.data;

  const baseModels = data.teams.map((t) => buildTeamModel(t, t.players, data, false));
  const baseRes = simulateLeague(baseModels, data, sims, 20261202);

  const setA = new Set(sendAIds);
  const setB = new Set(sendBIds);
  const tA = data.teams.find((t) => t.roster_id === teamAId)!;
  const tB = data.teams.find((t) => t.roster_id === teamBId)!;
  const movedFromA = tA.players.filter((p) => setA.has(p.id));
  const movedFromB = tB.players.filter((p) => setB.has(p.id));

  const postModels = data.teams.map((t) => {
    if (t.roster_id === teamAId) {
      const nextP = [...t.players.filter((p) => !setA.has(p.id)), ...movedFromB];
      return buildTeamModel(t, nextP, data, setA.size > 0 || setB.size > 0);
    }
    if (t.roster_id === teamBId) {
      const nextP = [...t.players.filter((p) => !setB.has(p.id)), ...movedFromA];
      return buildTeamModel(t, nextP, data, setA.size > 0 || setB.size > 0);
    }
    return buildTeamModel(t, t.players, data, false);
  });
  const postRes = simulateLeague(postModels, data, sims, 20261202);

  const findR = (arr: typeof baseRes, rid: number) => arr.find((r) => r.roster_id === rid)!;
  const bA = findR(baseRes, teamAId);
  const aA = findR(postRes, teamAId);
  const bB = findR(baseRes, teamBId);
  const aB = findR(postRes, teamBId);

  const result: TradeSimResult = {
    teamA: {
      roster_id: teamAId,
      beforePlayoff: bA.playoff,
      afterPlayoff: aA.playoff,
      beforeTop4: bA.top4,
      afterTop4: aA.top4,
      beforeTitle: bA.title,
      afterTitle: aA.title,
      beforeWins: bA.expWins,
      afterWins: aA.expWins,
    },
    teamB: {
      roster_id: teamBId,
      beforePlayoff: bB.playoff,
      afterPlayoff: aB.playoff,
      beforeTop4: bB.top4,
      afterTop4: aB.top4,
      beforeTitle: bB.title,
      afterTitle: aB.title,
      beforeWins: bB.expWins,
      afterWins: aB.expWins,
    },
    sims,
  };

  self.postMessage({ requestId, result });
};
