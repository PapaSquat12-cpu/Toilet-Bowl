import { lockDp } from "./lockinMath";
import type {
  LockInData,
  LockInPlayer,
  LockInRemainingGame,
  LockInTeam,
  MetaData,
  PlayerCatalogData,
  ScheduleWeekGame,
  SimPick,
  SimPlayer,
  StandingsData,
  TradeSimData,
} from "../types";

const SLEEPER_BASE = "https://api.sleeper.app/v1";
const SLEEPER_GQL = "https://api.sleeper.app/graphql";
const SLEEPER_STATS = "https://api.sleeper.com/stats/nba";
const ESPN_SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard";

const SLOTS = ["PG", "SG", "G", "SF", "PF", "F", "C", "C", "UTIL"] as const;
const FIVE = new Set(["PG", "SG", "SF", "PF", "C"]);
const SLOT_ELIG: Record<string, Set<string>> = {
  PG: new Set(["PG"]),
  SG: new Set(["SG"]),
  G: new Set(["PG", "SG"]),
  SF: new Set(["SF"]),
  PF: new Set(["PF"]),
  F: new Set(["SF", "PF"]),
  C: new Set(["C"]),
  UTIL: FIVE,
};
const POS_ALIAS: Record<string, string[]> = {
  G: ["PG", "SG"],
  F: ["SF", "PF"],
  GF: ["SG", "SF"],
  FC: ["PF", "C"],
};
const NBA_ALIAS: Record<string, string> = {
  GS: "GSW",
  NO: "NOP",
  NY: "NYK",
  SA: "SAS",
  UTAH: "UTA",
  WSH: "WAS",
};

const GQL_QUERY = `query LockInLegs($league_id: Snowflake!, $round: Int!) {
  matchup_legs_raw(league_id: $league_id, round: $round) {
    league_id roster_id matchup_id round leg points custom_points
    starters starters_games
  }
}`;

function etDateStr(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function nowEtIso(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hr = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hr}:${get("minute")}:${get("second")}`;
}

function formatEtTimeShort(): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date());
}

function expandPositions(positions: string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of positions) {
    const p = raw.toUpperCase();
    if (FIVE.has(p)) out.add(p);
    else if (POS_ALIAS[p]) POS_ALIAS[p].forEach((x) => out.add(x));
  }
  return out;
}

function bestNineSlots(
  pool: { id: string; name: string; positions: string[]; value: number }[]
): { total: number; rows: { slot: string; id: string; name: string; positions: string[]; value: number }[] } {
  const sorted = [...pool].sort((a, b) => b.value - a.value).slice(0, 18);
  const posSets = sorted.map((p) => expandPositions(p.positions));
  let bestVal = -1;
  let bestAssign = new Array<number>(SLOTS.length).fill(-1);
  const used = new Array<boolean>(sorted.length).fill(false);
  const cur = new Array<number>(SLOTS.length).fill(-1);

  // Quick upper bound suffix sums for fast branch-and-bound
  function dfs(slotIdx: number, acc: number) {
    if (slotIdx === SLOTS.length) {
      if (acc > bestVal) {
        bestVal = acc;
        bestAssign = [...cur];
      }
      return;
    }
    // Optimistic bound: sum top remaining unused
    let bound = acc;
    let rem = SLOTS.length - slotIdx;
    for (let i = 0; i < sorted.length && rem > 0; i++) {
      if (!used[i]) {
        bound += sorted[i].value;
        rem--;
      }
    }
    if (bound <= bestVal + 1e-6) return;

    const req = SLOT_ELIG[SLOTS[slotIdx]];
    let triedAny = false;
    for (let i = 0; i < sorted.length; i++) {
      if (used[i]) continue;
      let ok = false;
      for (const p of posSets[i]) {
        if (req.has(p)) {
          ok = true;
          break;
        }
      }
      if (!ok) continue;
      triedAny = true;
      used[i] = true;
      cur[slotIdx] = i;
      dfs(slotIdx + 1, acc + sorted[i].value);
      used[i] = false;
      cur[slotIdx] = -1;
    }
    if (!triedAny) {
      dfs(slotIdx + 1, acc);
    }
  }

  dfs(0, 0);
  const rows: { slot: string; id: string; name: string; positions: string[]; value: number }[] = [];
  for (let s = 0; s < SLOTS.length; s++) {
    const idx = bestAssign[s];
    if (idx >= 0) {
      const p = sorted[idx];
      rows.push({
        slot: SLOTS[s],
        id: p.id,
        name: p.name,
        positions: p.positions,
        value: Math.round(p.value * 100) / 100,
      });
    }
  }
  const total = Math.round(rows.reduce((sum, r) => sum + r.value, 0) * 100) / 100;
  return { total, rows };
}

interface RawStatEntry {
  player_id?: string | number;
  game_id?: string | number;
  date?: string;
  team?: string;
  opponent?: string;
  last_modified?: number;
  updated_at?: number;
  stats?: Record<string, number>;
  player?: { first_name?: string; last_name?: string; position?: string };
}

interface SleeperRosterRaw {
  roster_id: number;
  players?: string[];
  reserve?: string[];
  taxi?: string[];
  settings?: {
    wins?: number;
    losses?: number;
    ties?: number;
    fpts?: number;
    fpts_decimal?: number;
    fpts_against?: number;
    fpts_against_decimal?: number;
  };
}

interface SleeperTradedPick {
  season: string;
  round: number;
  roster_id: number;
  owner_id: number;
  previous_owner_id: number;
}

export interface LiveSyncResult {
  lockin: LockInData;
  standings: StandingsData;
  tradeSim: TradeSimData;
  summary: {
    syncedAtLabel: string;
    week: number;
    liveGamesCount: number;
    finalGamesUpdated: number;
    locksCount: number;
    rosterDiffs: number;
  };
}

export async function syncLiveLeagueData(params: {
  meta: MetaData;
  lockin: LockInData;
  standings: StandingsData;
  tradeSim: TradeSimData;
  catalog: PlayerCatalogData | null;
}): Promise<LiveSyncResult> {
  const { meta, lockin, standings, tradeSim, catalog } = params;
  const leagueId = meta.league_id;
  const now = new Date();
  const todayEt = etDateStr(now);
  const ydayEt = etDateStr(new Date(now.getTime() - 86400_000));
  const todayCompact = todayEt.replace(/-/g, "");
  const ydayCompact = ydayEt.replace(/-/g, "");

  // 1. Fetch NBA state + live rosters + traded picks + ESPN today/yesterday scoreboards
  const stateResp = await fetch(`${SLEEPER_BASE}/state/nba`);
  if (!stateResp.ok) throw new Error("Unable to reach Sleeper NBA state");
  const nbaState = await stateResp.json();
  const season = String(nbaState.season || meta.season);
  const week = Number(nbaState.week || lockin.current_week);

  const [rostersRes, gqlRes, statsRes, espnTodayRes, espnYdayRes, tradedRes, catRes] =
    await Promise.all([
      fetch(`${SLEEPER_BASE}/league/${leagueId}/rosters`).then((r) => {
        if (!r.ok) throw new Error("Sleeper rosters unavailable");
        return r.json() as Promise<SleeperRosterRaw[]>;
      }),
      fetch(SLEEPER_GQL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: GQL_QUERY,
          variables: { league_id: leagueId, round: week },
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`${SLEEPER_STATS}/${season}/${week}?season_type=regular`)
        .then((r) => (r.ok ? (r.json() as Promise<RawStatEntry[]>) : []))
        .catch(() => [] as RawStatEntry[]),
      fetch(`${ESPN_SCOREBOARD}?dates=${todayCompact}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`${ESPN_SCOREBOARD}?dates=${ydayCompact}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`${SLEEPER_BASE}/league/${leagueId}/traded_picks`)
        .then((r) => (r.ok ? (r.json() as Promise<SleeperTradedPick[]>) : null))
        .catch(() => null),
      catalog
        ? Promise.resolve(catalog)
        : fetch("data/player_catalog.json")
            .then((r) => (r.ok ? (r.json() as Promise<PlayerCatalogData>) : null))
            .catch(() => null),
    ]);

  // 2. Parse ESPN live / completed states keyed by `date|TEAM`
  const gameStates = new Map<string, { state: string; completed: boolean; opp: string }>();
  let liveGamesCount = 0;
  for (const [dateStr, sb] of [
    [ydayEt, espnYdayRes],
    [todayEt, espnTodayRes],
  ] as const) {
    const events = (sb?.events ?? []) as Array<{
      competitions?: Array<{
        status?: { type?: { state?: string; completed?: boolean } };
        competitors?: Array<{ team?: { abbreviation?: string } }>;
      }>;
    }>;
    for (const ev of events) {
      const comp = ev.competitions?.[0];
      if (!comp) continue;
      const st = comp.status?.type?.state || "pre";
      const completed = Boolean(comp.status?.type?.completed) || st === "post";
      const comps = comp.competitors || [];
      if (comps.length === 2) {
        const a0 = NBA_ALIAS[comps[0].team?.abbreviation || ""] || comps[0].team?.abbreviation || "";
        const a1 = NBA_ALIAS[comps[1].team?.abbreviation || ""] || comps[1].team?.abbreviation || "";
        if (st === "in" && dateStr === todayEt) liveGamesCount++;
        if (a0 && a1) {
          gameStates.set(`${dateStr}|${a0}`, { state: st, completed, opp: a1 });
          gameStates.set(`${dateStr}|${a1}`, { state: st, completed, opp: a0 });
        }
      }
    }
  }

  // 3. Parse Sleeper current-week player-game stats with exact custom league scoring
  const scoring = meta.scoring;
  const dedupStats = new Map<
    string,
    {
      ts: number;
      pid: string;
      gid: string;
      date: string;
      team: string;
      opp: string;
      fp: number;
      mins: number;
    }
  >();

  for (const e of statsRes || []) {
    const pid = String(e.player_id ?? "");
    const gid = String(e.game_id ?? "");
    if (!/^\d+$/.test(pid) || e.player?.position === "TEAM" || !e.date) continue;
    const s = e.stats || {};
    const mins = Number(s.min || 0) > 0 ? Number(s.min || 0) : Number(s.sp || 0) / 60;
    if (mins <= 0) continue;
    const ts = Number(e.last_modified || e.updated_at || 0);
    const key = `${pid}|${gid}`;
    const prev = dedupStats.get(key);
    if (!prev || ts >= prev.ts) {
      let fp = 0;
      for (const [k, w] of Object.entries(scoring)) {
        fp += Number(w) * Number(s[k] || 0);
      }
      const tm = NBA_ALIAS[e.team || ""] || e.team || "";
      const opp = NBA_ALIAS[e.opponent || ""] || e.opponent || "";
      dedupStats.set(key, {
        ts,
        pid,
        gid,
        date: String(e.date),
        team: tm,
        opp,
        fp: Math.round(fp * 100) / 100,
        mins,
      });
    }
  }

  const finalByPid = new Map<string, { date: string; fp: number; opp: string; gid: string }[]>();
  const liveByPid = new Map<string, { date: string; fp: number; opp: string; gid: string }>();
  const byPidGid = new Map<string, { date: string; fp: number; opp: string; gid: string }>();
  let finalGamesUpdated = 0;

  for (const g of dedupStats.values()) {
    const item = { date: g.date, fp: g.fp, opp: g.opp, gid: g.gid };
    byPidGid.set(`${g.pid}|${g.gid}`, item);
    if (g.date < lockin.week_start) continue;
    const st = gameStates.get(`${g.date}|${g.team}`);
    if (st?.state === "in") {
      liveByPid.set(g.pid, item);
    } else if (st?.completed || g.date < ydayEt) {
      const arr = finalByPid.get(g.pid) || [];
      arr.push(item);
      finalByPid.set(g.pid, arr);
      if (g.date >= ydayEt) finalGamesUpdated++;
    } else {
      // Fallback: if no ESPN entry exists for a date strictly before today, treat as final;
      // if today & not marked post yet, show as live if stats exist
      if (g.date === todayEt) liveByPid.set(g.pid, item);
      else {
        const arr = finalByPid.get(g.pid) || [];
        arr.push(item);
        finalByPid.set(g.pid, arr);
      }
    }
  }

  // 4. Parse Sleeper GraphQL `matchup_legs_raw` for live locks + starters
  const gqlRows = (gqlRes?.data?.matchup_legs_raw ?? []) as Array<{
    roster_id: number;
    starters?: string[];
    starters_games?: Record<string, string | null> | null;
  }>;
  const gqlByRid = new Map<number, { starters: string[]; locks: Record<string, string> }>();
  for (const row of gqlRows) {
    const rid = Number(row.roster_id);
    const locks: Record<string, string> = {};
    for (const [pid, gid] of Object.entries(row.starters_games || {})) {
      if (gid && /^\d+$/.test(String(pid)) && /^\d+$/.test(String(gid))) {
        locks[String(pid)] = String(gid);
      }
    }
    gqlByRid.set(rid, {
      starters: (row.starters || []).map(String),
      locks,
    });
  }

  // Lookup existing player data & catalog entries
  const existingLockPlayers = new Map<string, LockInPlayer>();
  for (const t of lockin.teams) {
    for (const p of t.players) existingLockPlayers.set(p.id, p);
  }
  const existingSimPlayers = new Map<string, SimPlayer>();
  for (const t of tradeSim.teams) {
    for (const p of t.players) existingSimPlayers.set(p.id, p);
  }

  const nowMs = now.getTime();
  const scheduleWeek = lockin.schedule_week || {};
  const asofEt = nowEtIso();
  let locksCount = 0;
  let rosterDiffs = 0;

  const rosterByRid = new Map<number, SleeperRosterRaw>();
  for (const r of rostersRes) rosterByRid.set(Number(r.roster_id), r);

  // 5. Rebuild LockInTeams
  const nextLockTeams: LockInTeam[] = lockin.teams.map((origTeam) => {
    const rid = origTeam.roster_id;
    const rawR = rosterByRid.get(rid);
    if (!rawR) return origTeam;

    const activeIds = new Set((rawR.players || []).map(String));
    const resIds = new Set((rawR.reserve || []).map(String));
    const taxiIds = new Set((rawR.taxi || []).map(String));
    const allIds = Array.from(new Set([...activeIds, ...resIds, ...taxiIds]));

    const oldIds = new Set(origTeam.players.map((p) => p.id));
    if (allIds.length !== oldIds.size || allIds.some((id) => !oldIds.has(id))) {
      rosterDiffs++;
    }

    const gqlInfo = gqlByRid.get(rid);
    const starterSlotByPid = new Map<string, string>();
    if (gqlInfo) {
      gqlInfo.starters.slice(0, SLOTS.length).forEach((spid, idx) => {
        if (spid && spid !== "0") starterSlotByPid.set(spid, SLOTS[idx]);
      });
    }

    const updatedPlayers: LockInPlayer[] = [];
    for (const pid of allIds) {
      const storage = taxiIds.has(pid) ? "taxi" : resIds.has(pid) ? "reserve" : "active";
      const oldP = existingLockPlayers.get(pid);
      const catP = catRes?.players?.[pid];
      if (!oldP && !catP) continue;

      const name = oldP?.name ?? catP!.name;
      const positions = oldP?.positions ?? catP!.pos;
      const nbaTeam = oldP?.nba_team ?? catP!.nba;
      const age = oldP?.age ?? catP!.age;
      const injSt = oldP?.injury_status ?? catP!.inj_st;
      const mu = oldP?.mu ?? catP!.mu;
      const sigma = oldP?.sigma ?? catP!.sigma;
      const playProb = oldP?.play_prob ?? catP!.pp;
      const currentSlot =
        gqlInfo
          ? starterSlotByPid.get(pid) ??
            (storage === "taxi" ? "TAXI" : storage === "reserve" ? "IR" : "BN")
          : oldP?.current_slot ?? (storage === "taxi" ? "TAXI" : storage === "reserve" ? "IR" : "BN");

      // Played & live games for current week
      const newlyFinal = (finalByPid.get(pid) || []).sort((a, b) => a.date.localeCompare(b.date));
      const mergedPlayedMap = new Map<string, { date: string; fp: number; opp: string | null }>();
      for (const pg of oldP?.played_games || []) mergedPlayedMap.set(pg.date, pg);
      for (const ng of newlyFinal) mergedPlayedMap.set(ng.date, { date: ng.date, fp: ng.fp, opp: ng.opp });
      const playedGames = Array.from(mergedPlayedMap.values()).sort((a, b) => a.date.localeCompare(b.date));
      const liveGame = liveByPid.get(pid);

      // Locked entry via GraphQL starters_games (or fallback to existing lock)
      let locked = oldP?.locked ?? null;
      if (gqlInfo) {
        const lockedGid = gqlInfo.locks[pid];
        if (lockedGid) {
          const statRow = byPidGid.get(`${pid}|${lockedGid}`);
          const slotIdx = gqlInfo.starters.indexOf(pid);
          if (statRow) {
            locked = {
              pid,
              gid: lockedGid,
              slot: slotIdx >= 0 ? slotIdx : locked?.slot ?? 8,
              score: statRow.fp,
              date: statRow.date,
            };
          } else if (locked && locked.gid === lockedGid) {
            // Keep existing score/date if same game ID
          } else {
            locked = {
              pid,
              gid: lockedGid,
              slot: slotIdx >= 0 ? slotIdx : 8,
              score: playedGames[playedGames.length - 1]?.fp ?? 0,
              date: playedGames[playedGames.length - 1]?.date ?? todayEt,
            };
          }
        } else {
          locked = null;
        }
      }
      if (locked) locksCount++;

      // Remaining future games for this NBA team in current week
      const weekSched: ScheduleWeekGame[] = nbaTeam ? scheduleWeek[nbaTeam] || [] : [];
      let remGames: LockInRemainingGame[] = [];
      let qs: number[] = [];
      let opps: number[] = [];

      if (weekSched.length > 0) {
        const up = weekSched.filter((ev) => {
          const evState = gameStates.get(`${ev.date_et}|${nbaTeam}`)?.state || ev.state;
          const evCompleted = gameStates.get(`${ev.date_et}|${nbaTeam}`)?.completed ?? ev.completed;
          const tipMs = Date.parse(ev.time_utc);
          return tipMs > nowMs && evState !== "in" && !evCompleted;
        });
        const injCode = String(injSt || "").toUpperCase();
        const injMult =
          injCode === "OUT" || injCode === "IR" || injCode === "SUS" || injCode === "DOUBTFUL"
            ? 0.25
            : injCode === "GTD" || injCode === "DTD" || injCode === "QUESTIONABLE"
            ? 0.72
            : 1.0;

        for (const ev of up) {
          const q = Math.round(playProb * (ev.b2b ? 0.92 : 1.0) * injMult * 1000) / 1000;
          qs.push(q);
          opps.push(ev.opp_adj ?? 0);
          remGames.push({
            date_et: ev.date_et,
            day_label: ev.day_label,
            time_et: ev.time_et,
            opp: ev.opp,
            home: ev.home,
            b2b: ev.b2b,
            play_prob: Math.round(q * 100) / 100,
          });
        }
      } else if (oldP) {
        remGames = oldP.remaining_games.filter((rg) => {
          const st = nbaTeam ? gameStates.get(`${rg.date_et}|${nbaTeam}`) : null;
          return rg.date_et >= todayEt && st?.state !== "in" && !st?.completed;
        });
        qs = remGames.map((rg) => rg.play_prob);
      }

      const dp = lockDp(mu, sigma, qs, opps);
      const latestFinalFp = playedGames.length ? playedGames[playedGames.length - 1].fp : null;

      updatedPlayers.push({
        id: pid,
        name,
        positions,
        nba_team: nbaTeam,
        age,
        storage,
        injury_status: injSt,
        current_slot: currentSlot,
        locked,
        mu,
        sigma,
        play_prob: playProb,
        season_n: oldP?.season_n ?? catP?.sn ?? playedGames.length,
        season_avg: oldP?.season_avg ?? catP?.sa ?? null,
        season_best: oldP?.season_best ?? catP?.sb ?? null,
        played_games: playedGames,
        latest_final_fp: latestFinalFp,
        live_fp: liveGame ? liveGame.fp : null,
        remaining_games: remGames,
        dp_ev_remaining: Math.round(dp.ev * 100) / 100,
        lock_threshold_next:
          dp.thresholds.length >= 2
            ? Math.round(dp.thresholds[0] * 100) / 100
            : remGames.length
            ? Math.round(dp.ev * 100) / 100
            : null,
        dp_thresholds: dp.thresholds.map((x) => Math.round(x * 100) / 100),
      });
    }

    // Recompute optimal 9-slot baseline
    const evalPool = updatedPlayers
      .filter((pr) => pr.storage !== "taxi")
      .map((pr) => {
        let val = pr.dp_ev_remaining;
        if (pr.locked) val = pr.locked.score;
        else if (pr.latest_final_fp !== null && pr.remaining_games.length > 0)
          val = Math.max(pr.latest_final_fp, pr.dp_ev_remaining);
        else if (pr.latest_final_fp !== null) val = pr.latest_final_fp;
        return { id: pr.id, name: pr.name, positions: pr.positions, value: Math.round(val * 100) / 100 };
      });
    const opt9 = bestNineSlots(evalPool);
    const starterVals = opt9.rows.map((r) => r.value).sort((a, b) => a - b);

    updatedPlayers.sort((a, b) => {
      const va = Math.max(a.dp_ev_remaining, a.latest_final_fp ?? 0, a.locked?.score ?? 0);
      const vb = Math.max(b.dp_ev_remaining, b.latest_final_fp ?? 0, b.locked?.score ?? 0);
      return vb - va || a.name.localeCompare(b.name);
    });

    return {
      ...origTeam,
      optimal_proj_total: opt9.total,
      weakest_starter_val: starterVals[0] ?? 0,
      optimal_lineup: opt9.rows,
      players: updatedPlayers,
    };
  });

  const nextLockIn: LockInData = {
    ...lockin,
    asof_et: asofEt,
    current_week: week,
    teams: nextLockTeams,
  };

  // 6. Update Standings + Live Matchups
  const nextStandingsRows = standings.standings.map((row) => {
    const rawR = rosterByRid.get(row.roster_id);
    if (!rawR?.settings) return row;
    const st = rawR.settings;
    const pf = Number(st.fpts || 0) + Number(st.fpts_decimal || 0) / 100;
    const pa = Number(st.fpts_against || 0) + Number(st.fpts_against_decimal || 0) / 100;
    return {
      ...row,
      wins: Number(st.wins ?? row.wins),
      losses: Number(st.losses ?? row.losses),
      ties: Number(st.ties ?? row.ties),
      pf: Math.round(pf * 100) / 100,
      pa: Math.round(pa * 100) / 100,
    };
  });
  nextStandingsRows.sort(
    (a, b) =>
      2 * b.wins + b.ties - (2 * a.wins + a.ties) ||
      b.pf - a.pf ||
      b.pa - a.pa ||
      a.roster_id - b.roster_id
  );

  const lockTeamByRid = new Map(nextLockTeams.map((t) => [t.roster_id, t]));
  const nextMatchups = standings.current_matchups.map((m) => {
    const t1 = lockTeamByRid.get(m.r1);
    const t2 = lockTeamByRid.get(m.r2);
    const l1 = t1 ? t1.players.filter((p) => p.locked !== null) : [];
    const l2 = t2 ? t2.players.filter((p) => p.locked !== null) : [];
    return {
      ...m,
      locked1: Math.round(l1.reduce((s, p) => s + (p.locked?.score || 0), 0) * 100) / 100,
      proj1: t1?.optimal_proj_total ?? m.proj1,
      n_locks1: l1.length,
      locked2: Math.round(l2.reduce((s, p) => s + (p.locked?.score || 0), 0) * 100) / 100,
      proj2: t2?.optimal_proj_total ?? m.proj2,
      n_locks2: l2.length,
    };
  });

  const nextStandings: StandingsData = {
    ...standings,
    asof_et: asofEt,
    current_week: week,
    standings: nextStandingsRows,
    current_matchups: nextMatchups,
  };

  // 7. Update TradeSim teams (live rosters + live traded picks!)
  const allExistingPicks = new Map<string, SimPick>();
  for (const t of tradeSim.teams) {
    for (const pk of t.picks) allExistingPicks.set(pk.id, pk);
  }
  const tradedOwnerByKey = new Map<string, number>();
  if (tradedRes) {
    for (const tp of tradedRes) {
      tradedOwnerByKey.set(`${tp.season}-R${tp.round}-${tp.roster_id}`, Number(tp.owner_id));
    }
  }
  const picksByRid = new Map<number, SimPick[]>();
  for (const t of tradeSim.teams) picksByRid.set(t.roster_id, []);
  if (tradedRes) {
    for (const [pickId, pk] of allExistingPicks.entries()) {
      const owner = tradedOwnerByKey.get(pickId) ?? pk.orig_rid;
      picksByRid.get(owner)?.push(pk);
    }
  }

  const nextSimTeams = tradeSim.teams.map((st) => {
    const rid = st.roster_id;
    const rawR = rosterByRid.get(rid);
    const lt = lockTeamByRid.get(rid);
    if (!rawR) return st;

    const activeIds = new Set((rawR.players || []).map(String));
    const resIds = new Set((rawR.reserve || []).map(String));
    const taxiIds = new Set((rawR.taxi || []).map(String));
    const allIds = Array.from(new Set([...activeIds, ...resIds, ...taxiIds]));

    const simPlayers: SimPlayer[] = [];
    for (const pid of allIds) {
      const storage = taxiIds.has(pid) ? "taxi" : resIds.has(pid) ? "reserve" : "active";
      const oldSp = existingSimPlayers.get(pid);
      const catP = catRes?.players?.[pid];
      if (oldSp) {
        simPlayers.push({ ...oldSp, storage });
      } else if (catP) {
        simPlayers.push({
          id: pid,
          name: catP.name,
          positions: catP.pos,
          nba_team: catP.nba,
          age: catP.age,
          storage,
          injury_status: catP.inj_st,
          mu: catP.mu,
          sigma: catP.sigma,
          mu_unc: catP.mu_unc,
          play_prob: catP.pp,
          inj: catP.iw,
          dynasty_value: catP.dv,
        });
      }
    }
    simPlayers.sort((a, b) => b.dynasty_value - a.dynasty_value || b.mu - a.mu);

    const top9 = bestNineSlots(
      simPlayers
        .filter((x) => x.storage !== "taxi")
        .map((x) => ({ id: x.id, name: x.name, positions: x.positions, value: x.mu }))
    );

    const stRow = nextStandingsRows.find((r) => r.roster_id === rid);
    const lockedPlayers = lt ? lt.players.filter((p) => p.locked !== null) : [];
    const nextPicks = tradedRes
      ? (picksByRid.get(rid) || []).sort(
          (a, b) => a.season.localeCompare(b.season) || a.round - b.round || a.orig_rid - b.orig_rid
        )
      : st.picks;

    return {
      ...st,
      wins: stRow?.wins ?? st.wins,
      losses: stRow?.losses ?? st.losses,
      ties: stRow?.ties ?? st.ties,
      pf: stRow?.pf ?? st.pf,
      pa: stRow?.pa ?? st.pa,
      top9_mu: top9.total,
      players: simPlayers,
      picks: nextPicks,
      current_locks_sum:
        Math.round(lockedPlayers.reduce((s, p) => s + (p.locked?.score || 0), 0) * 100) / 100,
      locked_ids: lockedPlayers.map((p) => p.id),
    };
  });

  const nextTradeSim: TradeSimData = {
    ...tradeSim,
    asof_et: asofEt,
    asof_date: todayEt,
    current_week: week,
    teams: nextSimTeams,
  };

  return {
    lockin: nextLockIn,
    standings: nextStandings,
    tradeSim: nextTradeSim,
    summary: {
      syncedAtLabel: formatEtTimeShort(),
      week,
      liveGamesCount,
      finalGamesUpdated,
      locksCount,
      rosterDiffs,
    },
  };
}
