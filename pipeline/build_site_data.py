#!/usr/bin/env python3
"""Self-contained public site data pipeline for The Toilet Bowl.

Generates static JSON bundles under public/data/ for GitHub Pages and local dev.
No private owner strategy, personal audits, or credentials are read or emitted.

Usage:
  python3 pipeline/build_site_data.py --mode all --sims 5000
  python3 pipeline/build_site_data.py --mode daily
  python3 pipeline/build_site_data.py --mode weekly --sims 10000
"""
import argparse
import collections
import concurrent.futures
import datetime as dt
import hashlib
import itertools
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
import requests

PIPE_DIR = Path(__file__).resolve().parent
ROOT_DIR = PIPE_DIR.parent
ENGINE_DIR = PIPE_DIR / "engine"
STATE_DIR = PIPE_DIR / "state"
DATA_DIR = ROOT_DIR / "public" / "data"
STATE_DIR.mkdir(parents=True, exist_ok=True)
DATA_DIR.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(ENGINE_DIR))
import data_fetch as D
import forecast_model as M
import simulator as S
import lockin_api as Locks
import trade_analysis as TA
import update_trade_map as Trade
import awards_engine as Awards

BASE = "https://api.sleeper.app/v1"
STATS = "https://api.sleeper.com/stats/nba"
ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
UA = {"User-Agent": "Mozilla/5.0"}
ALIAS = {"GS": "GSW", "NO": "NOP", "NY": "NYK", "SA": "SAS", "UTAH": "UTA", "WSH": "WAS"}
SLOTS = ["PG", "SG", "G", "SF", "PF", "F", "C", "C", "UTIL"]
FIVE = ("PG", "SG", "SF", "PF", "C")
SLOT_ELIG = {
    "PG": {"PG"}, "SG": {"SG"}, "G": {"PG", "SG"},
    "SF": {"SF"}, "PF": {"PF"}, "F": {"SF", "PF"},
    "C": {"C"}, "UTIL": set(FIVE),
}
POS_ALIAS = {"G": {"PG", "SG"}, "F": {"SF", "PF"}, "GF": {"SG", "SF"}, "FC": {"PF", "C"}}


def write_json(path: Path, obj):
    D.write_json_atomic(path, obj)
    print(f"  wrote {path.relative_to(ROOT_DIR)} ({path.stat().st_size / 1024:.1f} KB)")


def safe_get(url, tries=4):
    for i in range(tries):
        try:
            r = requests.get(url, headers=UA, timeout=45)
            r.raise_for_status()
            return r.json()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(1.0 * (i + 1))


def load_or_fetch_season_stats(season: str, scoring: dict, max_weeks: int, current_week: int):
    """Fetch per-game NBA stats for season; cache completed prior seasons."""
    fhash = D.score_hash(scoring)[:16]
    cache_path = STATE_DIR / f"season_games_{season}_{fhash}.json"
    is_current = False
    if cache_path.exists() and season != "2026":
        try:
            c = json.loads(cache_path.read_text(encoding="utf8"))
            if c.get("complete"):
                return c["rows"]
        except Exception:
            pass

    def pull_w(wk):
        data = safe_get(f"{STATS}/{season}/{wk}?season_type=regular")
        return wk, (data if isinstance(data, list) else [])

    weeks_to_pull = list(range(1, (current_week if is_current else max_weeks) + 1))
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as ex:
        res = list(ex.map(pull_w, weeks_to_pull))

    dedup = {}
    for wk, entries in sorted(res):
        for e in entries:
            s = e.get("stats") or {}
            p = e.get("player") or {}
            if not str(e.get("player_id", "")).isdigit() or p.get("position") == "TEAM" or not e.get("date"):
                continue
            mins = D.minutes(s)
            if mins <= 0:
                continue
            key = (str(e["player_id"]), str(e["game_id"]))
            old = dedup.get(key)
            ts = int(e.get("last_modified") or e.get("updated_at") or 0)
            if old is None or ts > old["_ts"]:
                fp = round(sum(float(w) * float(s.get(k) or 0) for k, w in scoring.items()), 2)
                raw_pos = p.get("fantasy_positions") or ([p["position"]] if p.get("position") else [])
                pos_str = "/".join(x for x in raw_pos if x) or "UTIL"
                dedup[key] = {
                    "_ts": ts,
                    "week": int(wk),
                    "date": str(e["date"]),
                    "game_id": str(e["game_id"]),
                    "player_id": str(e["player_id"]),
                    "player": f"{p.get('first_name', '')} {p.get('last_name', '')}".strip(),
                    "pos": pos_str,
                    "team": ALIAS.get(e.get("team"), e.get("team")),
                    "opp": ALIAS.get(e.get("opponent"), e.get("opponent")),
                    "min": round(mins, 1),
                    "fp": fp,
                    "pts": round(float(s.get("pts") or 0), 1),
                    "reb": round(float(s.get("reb") or 0), 1),
                    "ast": round(float(s.get("ast") or 0), 1),
                    "stl": round(float(s.get("stl") or 0), 1),
                    "blk": round(float(s.get("blk") or 0), 1),
                    "to": round(float(s.get("to") or 0), 1),
                    "tpm": round(float(s.get("tpm") or 0), 1),
                    "fgm": round(float(s.get("fgm") or 0), 1),
                    "fga": round(float(s.get("fga") or 0), 1),
                    "ftm": round(float(s.get("ftm") or 0), 1),
                    "fta": round(float(s.get("fta") or 0), 1),
                    "dd": int(float(s.get("dd") or 0) > 0),
                    "td": int(float(s.get("td") or 0) > 0),
                }
    rows = list(dedup.values())
    for r in rows:
        r.pop("_ts", None)
    return rows


def pull_tipoffs_cached(dates):
    path = STATE_DIR / "tipoffs.json"
    cache = json.loads(path.read_text(encoding="utf8")) if path.exists() else {}
    tip, final, home_map = {}, {}, {}
    missing_dates = sorted({d for d in dates if d not in cache})
    for d in dates:
        if d in cache:
            for t, val in cache[d].items():
                if isinstance(val, dict):
                    tip[(d, t)] = val["ts"]
                    home_map[(d, t)] = val.get("home")
                else:
                    tip[(d, t)] = val
                final[(d, t)] = True

    def fetch_day(d):
        return d, safe_get(f"{ESPN}?dates={d.replace('-', '')}&limit=60")

    if missing_dates:
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            for d, j in ex.map(fetch_day, missing_dates):
                day, all_final = {}, True
                for ev in j.get("events", []):
                    ts = int(dt.datetime.fromisoformat(ev["date"].replace("Z", "+00:00")).timestamp() * 1000)
                    done = bool(ev["status"]["type"]["completed"])
                    all_final &= done
                    for c in ev["competitions"][0]["competitors"]:
                        ab = ALIAS.get(c["team"]["abbreviation"], c["team"]["abbreviation"])
                        is_home = c.get("homeAway") == "home"
                        tip[(d, ab)] = ts
                        final[(d, ab)] = done
                        home_map[(d, ab)] = is_home
                        day[ab] = {"ts": ts, "home": is_home}
                if day and all_final:
                    cache[d] = day
        write_json(path, cache)
    return tip, final, home_map


def pull_owner_timeline(league_id: str, max_round: int):
    users = {u["user_id"]: u for u in safe_get(f"{BASE}/league/{league_id}/users")}
    rosters = safe_get(f"{BASE}/league/{league_id}/rosters")
    who = {}
    for r in rosters:
        u = users.get(r.get("owner_id")) or {}
        tname = ((u.get("metadata") or {}).get("team_name") or "").strip()
        uname = u.get("display_name") or f"Team {r['roster_id']}"
        avatar = u.get("avatar")
        who[int(r["roster_id"])] = {
            "roster_id": int(r["roster_id"]),
            "owner": uname,
            "team_name": tname or uname,
            "avatar": f"https://sleepercdn.com/avatars/thumbs/{avatar}" if avatar else None,
        }
    cur = {}
    for r in rosters:
        rid = int(r["roster_id"])
        for p in set((r.get("players") or []) + (r.get("reserve") or []) + (r.get("taxi") or [])):
            cur[str(p)] = rid
    ev = {}
    def fetch_tx(rnd):
        return safe_get(f"{BASE}/league/{league_id}/transactions/{rnd}")
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for j in ex.map(fetch_tx, range(1, max_round + 2)):
            for t in (j if isinstance(j, list) else []):
                if t.get("status") != "complete":
                    continue
                ts = t.get("status_updated") or t.get("created") or 0
                for pid, rid in (t.get("drops") or {}).items():
                    ev.setdefault(str(pid), []).append((ts, 0, None, int(rid)))
                for pid, rid in (t.get("adds") or {}).items():
                    ev.setdefault(str(pid), []).append((ts, 1, int(rid), None))
    for k in ev:
        ev[k].sort(key=lambda x: (x[0], x[1]))
    return who, cur, ev


def owner_at(pid: str, ts: int, cur: dict, ev: dict):
    e = ev.get(pid)
    if not e:
        return cur.get(pid)
    prior = [x for x in e if x[0] <= ts]
    if prior:
        return prior[-1][2]
    return e[0][3]


def expand_pos(pos_str: str):
    out = set()
    for p in str(pos_str or "").replace(",", "/").split("/"):
        p = p.strip().upper()
        if p in FIVE:
            out.add(p)
        elif p in POS_ALIAS:
            out |= POS_ALIAS[p]
    return out


def optimal_9slot_from_games(rows: list, who: dict, mode: str = "best"):
    """Exact 9-slot DP for Team of the Week given candidate player rows."""
    by_player = {}
    for r in rows:
        pid = str(r["player_id"])
        b = by_player.setdefault(pid, {
            "player_id": pid,
            "player": r["player"],
            "team": r["team"],
            "pos": r["pos"],
            "games": 0,
            "total_fp": 0.0,
            "best": None,
        })
        b["games"] += 1
        b["total_fp"] = round(b["total_fp"] + float(r["fp"]), 2)
        if b["best"] is None or (r["fp"], -r["tip_ms"], r["date"]) > (b["best"]["fp"], -b["best"]["tip_ms"], b["best"]["date"]):
            b["best"] = r

    cands = []
    for pid, b in by_player.items():
        elig = expand_pos(b["pos"])
        score = float(b["best"]["fp"]) if mode == "best" else float(b["total_fp"])
        cands.append({
            "player_id": pid,
            "player": b["player"],
            "team": b["team"],
            "pos": b["pos"],
            "elig": elig,
            "score": round(score, 2),
            "fp": round(float(b["best"]["fp"]), 2),
            "total_fp": b["total_fp"],
            "games": b["games"],
            "date": b["best"]["date"],
            "opp": b["best"]["opp"],
            "owner": who[b["best"]["tip_owner_rid"]]["owner"] if b["best"]["tip_owner_rid"] in who else "Free Agent",
            "team_name": who[b["best"]["tip_owner_rid"]]["team_name"] if b["best"]["tip_owner_rid"] in who else "Free Agent",
            "owner_rid": b["best"]["tip_owner_rid"],
        })

    # For each slot, only top 18 candidates at that slot can ever be needed in an exact 9-slot lineup
    shortlisted_ids = set()
    for slot in SLOTS:
        allowed = SLOT_ELIG[slot]
        top_slot = sorted([c for c in cands if c["elig"] & allowed], key=lambda x: (-x["score"], x["player"]))[:12]
        for c in top_slot:
            shortlisted_ids.add(c["player_id"])
    pool = sorted([c for c in cands if c["player_id"] in shortlisted_ids], key=lambda x: (-x["score"], x["player"]))

    states = {0: (0.0, ())}
    for pi, p in enumerate(pool):
        nxt = dict(states)
        for mask, (tot, picks) in states.items():
            for si, slot in enumerate(SLOTS):
                bit = 1 << si
                if mask & bit:
                    continue
                if slot != "UTIL" and not (p["elig"] & SLOT_ELIG[slot]):
                    continue
                nv = tot + p["score"]
                nm = mask | bit
                prev = nxt.get(nm)
                if prev is None or nv > prev[0] + 1e-9:
                    nxt[nm] = (nv, picks + ((si, pi),))
        states = nxt
    full = (1 << 9) - 1
    best_mask = full if full in states else max(states, key=lambda k: (k.bit_count(), states[k][0]))
    total, chosen = states[best_mask]
    lineup = []
    for si, pi in sorted(chosen):
        p = dict(pool[pi])
        p.pop("elig", None)
        p["slot"] = SLOTS[si]
        lineup.append(p)
    return round(total, 2), lineup


def fetch_official_week_scores(league_id: str, weeks: list, expected_rids: set):
    """Fetch official Lock-In scores via Sleeper GraphQL with REST fallback."""
    out = {}
    def pull_one(w):
        try:
            gql = Locks.fetch_raw(str(league_id), w, expected_rosters=expected_rids)
            return w, gql, "graphql"
        except Exception:
            rest = safe_get(f"{BASE}/league/{league_id}/matchups/{w}")
            res = {}
            for row in (rest if isinstance(rest, list) else []):
                rid = int(row["roster_id"])
                res[rid] = {
                    "roster_id": rid,
                    "matchup_id": row.get("matchup_id"),
                    "points_final": round(float(row.get("points") or 0), 2),
                    "starters": row.get("starters") or [],
                    "locks": {},
                }
            return w, res, "rest_fallback"

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for w, data, src in ex.map(pull_one, weeks):
            out[w] = {"rows": data, "source": src}
    return out


def compute_dynasty_value(p: dict):
    """Public neutral dynasty value balancing current projection, ceiling, age, and C scarcity."""
    proj = p["projection"]
    mu = float(proj["mu"])
    sd = float(proj["sigma"])
    age = p.get("age") or 26
    pos = p.get("positions") or []
    # Lock-In rewards high weekly variance/spike games
    spike = 0.25 * max(0.0, sd - 6.0)
    # Age curve centered around prime 25-26
    if age <= 24:
        age_adj = (25 - age) * (1.25 if mu >= 26 else 0.75 if mu >= 18 else 0.35)
    elif age >= 29:
        age_adj = -((age - 28) * (1.05 if age <= 32 else 1.45))
    else:
        age_adj = 0.3
    # Injury penalty for multi-week / long-term misses (gentle in dynasty)
    win = p.get("injury_window") or {}
    mode_days = float(win.get("mode") or 0)
    inj_pen = min(4.5, mode_days / 28.0) if mode_days > 14 else 0.0
    if win.get("kind") == "no NBA team / roster status":
        inj_pen = max(inj_pen, 6.0)
    pos_bonus = 0.9 if "C" in pos else 0.0
    val = max(1.0, round(mu + spike + age_adj + pos_bonus - inj_pen, 2))
    return val


def build_draft_picks_by_team(league_id: str, teams: list, current_season: int):
    tp = safe_get(f"{BASE}/league/{league_id}/traded_picks")
    rosters_by_rid = {t["roster_id"]: t for t in teams}
    # Current standings rough draft order (reverse standings, worst -> 1st)
    ordered = sorted(teams, key=lambda t: ((2 * t["wins"] + t["ties"]), t["points_for"], t["roster_id"]))
    orig_rank = {t["roster_id"]: idx + 1 for idx, t in enumerate(ordered)}

    # Base ownership: every team owns its own round 1-3 for next two seasons unless traded
    picks = {t["roster_id"]: [] for t in teams}
    seasons = [str(current_season + 1), str(current_season + 2)]
    override = {}
    for x in (tp if isinstance(tp, list) else []):
        if str(x.get("season")) in seasons and 1 <= int(x.get("round", 99)) <= 3:
            override[(str(x["season"]), int(x["round"]), int(x["roster_id"]))] = int(x["owner_id"])

    for s in seasons:
        for rnd in (1, 2, 3):
            for orig_rid in rosters_by_rid:
                owner_rid = override.get((s, rnd, orig_rid), orig_rid)
                rk = orig_rank[orig_rid]
                tier = "Early" if rk <= 4 else "Mid" if rk <= 8 else "Late"
                # Dynasty pick value on the same scale as player dynasty_value
                if s == str(current_season + 1):
                    base_val = {1: (28.0 if rk <= 2 else 23.0 if rk <= 4 else 18.0 if rk <= 8 else 14.5),
                                2: (12.0 if rk <= 4 else 9.5 if rk <= 8 else 7.5),
                                3: (5.5 if rk <= 4 else 4.5)}[rnd]
                else:
                    base_val = {1: (22.0 if rk <= 4 else 17.0 if rk <= 8 else 13.5), 2: 8.5, 3: 4.0}[rnd]
                orig_name = rosters_by_rid[orig_rid]["team_name"]
                picks[owner_rid].append({
                    "id": f"PK_{s}_{rnd}_{orig_rid}",
                    "season": s,
                    "round": rnd,
                    "orig_rid": orig_rid,
                    "orig_team": orig_name,
                    "tier": tier,
                    "label": f"{s} Rd {rnd} ({tier} · {orig_name[:12]})" if owner_rid != orig_rid else f"{s} Rd {rnd} (Own · {tier})",
                    "value": round(base_val, 2),
                })
    for rid in picks:
        picks[rid].sort(key=lambda x: (x["season"], x["round"], -x["value"]))
    return picks


def build_season_history(league_id: str, season_label: str, scoring: dict, playoff_start: int):
    users = {u["user_id"]: u for u in safe_get(f"{BASE}/league/{league_id}/users")}
    rosters = safe_get(f"{BASE}/league/{league_id}/rosters")
    lg = safe_get(f"{BASE}/league/{league_id}")
    bracket = safe_get(f"{BASE}/league/{league_id}/winners_bracket")
    who = {}
    for r in rosters:
        u = users.get(r.get("owner_id")) or {}
        tname = ((u.get("metadata") or {}).get("team_name") or "").strip()
        uname = u.get("display_name") or f"Team {r['roster_id']}"
        who[int(r["roster_id"])] = {"roster_id": int(r["roster_id"]), "owner": uname, "team_name": tname or uname}

    max_w = playoff_start + 2
    expected = set(who.keys())
    official = fetch_official_week_scores(league_id, list(range(1, max_w + 1)), expected)

    weeks_out = []
    standings_agg = {rid: {"w": 0, "l": 0, "t": 0, "pf": 0.0, "pa": 0.0} for rid in expected}
    for w in range(1, max_w + 1):
        rows = official[w]["rows"]
        # Check if week actually has non-zero points
        pts_sum = sum(float(v.get("points_final") or 0) for v in rows.values())
        if pts_sum <= 0:
            continue
        by_mid = collections.defaultdict(list)
        for rid, row in rows.items():
            mid = row.get("matchup_id")
            if mid is not None:
                by_mid[int(mid)].append((rid, float(row.get("points_final") or 0)))
        matchups = []
        for mid, pair in sorted(by_mid.items()):
            if len(pair) != 2:
                continue
            (r1, p1), (r2, p2) = sorted(pair)
            if w < playoff_start:
                if p1 > p2:
                    standings_agg[r1]["w"] += 1; standings_agg[r2]["l"] += 1
                elif p2 > p1:
                    standings_agg[r2]["w"] += 1; standings_agg[r1]["l"] += 1
                else:
                    standings_agg[r1]["t"] += 1; standings_agg[r2]["t"] += 1
                standings_agg[r1]["pf"] += p1; standings_agg[r1]["pa"] += p2
                standings_agg[r2]["pf"] += p2; standings_agg[r2]["pa"] += p1
            matchups.append({
                "matchup_id": mid,
                "r1": r1, "team1": who[r1]["team_name"], "p1": round(p1, 2),
                "r2": r2, "team2": who[r2]["team_name"], "p2": round(p2, 2),
                "winner": r1 if p1 > p2 else r2 if p2 > p1 else None,
            })
        if matchups:
            top_pair = max([(r1, p) for m in matchups for r1, p in ((m["r1"], m["p1"]), (m["r2"], m["p2"]))], key=lambda x: x[1])
            low_pair = min([(r1, p) for m in matchups for r1, p in ((m["r1"], m["p1"]), (m["r2"], m["p2"]))], key=lambda x: x[1])
            weeks_out.append({
                "week": w,
                "is_playoff": w >= playoff_start,
                "source": official[w]["source"],
                "matchups": matchups,
                "high_scorer": {"roster_id": top_pair[0], "team_name": who[top_pair[0]]["team_name"], "points": top_pair[1]},
                "low_scorer": {"roster_id": low_pair[0], "team_name": who[low_pair[0]]["team_name"], "points": low_pair[1]},
            })

    # Find champion from bracket if complete
    champ_rid = None
    for b in (bracket if isinstance(bracket, list) else []):
        if b.get("r") == 3 and b.get("p") == 1 and b.get("w"):
            champ_rid = int(b["w"])

    table = []
    for rid, st in standings_agg.items():
        table.append({
            "roster_id": rid,
            "team_name": who[rid]["team_name"],
            "owner": who[rid]["owner"],
            "wins": st["w"], "losses": st["l"], "ties": st["t"],
            "pf": round(st["pf"], 2), "pa": round(st["pa"], 2),
            "is_champion": rid == champ_rid,
        })
    table.sort(key=lambda x: (-(2 * x["wins"] + x["ties"]), -x["pf"], -x["pa"]))
    return {
        "season": season_label,
        "league_id": league_id,
        "status": lg.get("status"),
        "champion": who[champ_rid]["team_name"] if champ_rid in who else None,
        "standings": table,
        "weeks": weeks_out,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["daily", "weekly", "all"], default="all")
    ap.add_argument("--sims", type=int, default=6000)
    args = ap.parse_args()

    cfg = json.loads((PIPE_DIR / "config.json").read_text(encoding="utf8"))
    print(f"[1/6] Fetching Sleeper snapshot & ESPN schedule ({args.mode})...")
    snapshot = D.league_snapshot(cfg)
    league = snapshot["league"]
    state = snapshot["nba_state"]
    current_week = int(state["week"])
    last_completed_week = max(0, current_week - 1)
    start = int(league["settings"]["playoff_week_start"])
    asof = D.iso_utc_now()
    asofdate = asof.astimezone(D.TZ).date()
    monday = dt.date.fromisoformat(state["season_start_date"])
    monday -= dt.timedelta(days=monday.weekday())
    scoring = {k: float(v) for k, v in league["scoring_settings"].items() if float(v) != 0}
    season = int(state["season"])

    teams = D.rosters(snapshot, asofdate)
    expected_rids = {t["roster_id"] for t in teams}
    who, cur_owners, owner_events = pull_owner_timeline(cfg["league_id"], current_week)

    print(f"[2/6] Fetching current-season NBA games (Weeks 1..{current_week}) & tip-offs...")
    all_cur_games = load_or_fetch_season_stats(str(season), scoring, current_week, current_week)
    # Only include rows for current season weeks 1..current_week
    all_cur_games = [g for g in all_cur_games if 1 <= g["week"] <= current_week]
    unique_dates = sorted({g["date"] for g in all_cur_games})
    tip, final_map, home_map = pull_tipoffs_cached(unique_dates)

    finalized_games = []
    live_or_unverified = 0
    for g in all_cur_games:
        key = (g["date"], g["team"])
        if final_map.get(key) is True and key in tip:
            ts = tip[key]
            tip_rid = owner_at(g["player_id"], ts, cur_owners, owner_events)
            cur_rid = cur_owners.get(g["player_id"])
            g_out = dict(g)
            g_out["tip_ms"] = ts
            g_out["home"] = bool(home_map.get(key, False))
            g_out["tip_owner_rid"] = tip_rid
            g_out["cur_owner_rid"] = cur_rid
            finalized_games.append(g_out)
        else:
            live_or_unverified += 1

    # Wait: pass `who` into optimal_9slot_from_games or set owner fields cleanly
    # Let's resolve owner strings inside totw loop right below instead of failing scope
    rostered_games = [g for g in finalized_games if g["tip_owner_rid"] is not None or g["cur_owner_rid"] is not None]
    rostered_games.sort(key=lambda g: (-g["fp"], g["date"], g["player"]))
    for idx, g in enumerate(rostered_games, 1):
        g["rank"] = idx

    fa_games = [g for g in finalized_games if g["tip_owner_rid"] is None]
    fa_20m = [g["fp"] for g in fa_games if g["min"] >= 20.0]
    repl_med = round(float(np.median(fa_20m)), 2) if fa_20m else None
    all_nba_top = sorted(finalized_games, key=lambda g: (-g["fp"], g["date"], g["player"]))[:100]
    for idx, g in enumerate(all_nba_top, 1):
        g["nba_rank"] = idx

    through_date = max((g["date"] for g in finalized_games), default=asofdate.isoformat())
    write_json(DATA_DIR / "rostered_games.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "through_date": through_date,
        "current_week": current_week,
        "total_rostered_games": len(rostered_games),
        "total_tipoff_owned_games": sum(1 for g in rostered_games if g["tip_owner_rid"] is not None),
        "total_all_nba_games": len(finalized_games),
        "replacement_median_20m": repl_med,
        "cutoff_50_rostered": rostered_games[49]["fp"] if len(rostered_games) >= 50 else None,
        "cutoff_50_all_nba": all_nba_top[49]["fp"] if len(all_nba_top) >= 50 else None,
        "games": rostered_games,
        "all_nba_top100": all_nba_top,
    })

    # [3/6] Team of the Week for ALL completed weeks (1..last_completed_week)
    print(f"[3/6] Computing Team of the Week (Weeks 1..{last_completed_week})...")
    totw_weeks = []
    player_apps = collections.Counter()
    team_apps = collections.Counter()
    player_meta = {}
    for wk in range(1, last_completed_week + 1):
        wk_games = [g for g in finalized_games if g["week"] == wk]
        if not wk_games:
            continue
        tot_all, lineup_all = optimal_9slot_from_games(wk_games, who, mode="best")
        wk_ros = [g for g in wk_games if g["tip_owner_rid"] is not None]
        tot_ros, lineup_ros = optimal_9slot_from_games(wk_ros, who, mode="best")
        for row in lineup_all:
            player_apps[row["player_id"]] += 1
            player_meta[row["player_id"]] = {"player_id": row["player_id"], "player": row["player"], "pos": row["pos"], "team": row["team"]}
            if row["owner_rid"] is not None:
                team_apps[row["owner_rid"]] += 1
        totw_weeks.append({
            "week": wk,
            "first_date": min(g["date"] for g in wk_games),
            "last_date": max(g["date"] for g in wk_games),
            "total_best": tot_all,
            "total_rostered_only": tot_ros,
            "n_player_games": len(wk_games),
            "lineup": lineup_all,
            "lineup_rostered_only": lineup_ros,
        })
    app_players = [
        {**player_meta[pid], "appearances": cnt}
        for pid, cnt in sorted(player_apps.items(), key=lambda x: (-x[1], player_meta[x[0]]["player"]))
    ]
    app_teams = [
        {"roster_id": rid, "team_name": who[rid]["team_name"], "owner": who[rid]["owner"], "appearances": team_apps.get(rid, 0)}
        for rid in sorted(expected_rids, key=lambda r: (-team_apps.get(r, 0), who[r]["team_name"]))
    ]
    write_json(DATA_DIR / "team_of_week.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "last_completed_week": last_completed_week,
        "weeks": list(reversed(totw_weeks)),
        "player_leaders": app_players,
        "franchise_leaders": app_teams,
    })

    # [4/6] Build Forecast Model, Lock-In Guidance & Trade Sim Data
    print("[4/6] Running projections, Lock-In thresholds, and NBA schedule sync...")
    schedule = D.get_nba_schedule(snapshot["teams"], state["season"], monday)
    fantasy_schedule = D.get_fantasy_schedule(cfg["league_id"], current_week, start - 1, [t["roster_id"] for t in teams])
    prev = D.history(str(season - 1), scoring, int(cfg.get("historical_max_weeks", 27)), STATE_DIR)
    old = D.history(str(season - 2), scoring, int(cfg.get("historical_max_weeks", 27)), STATE_DIR)
    cur = D.current_games(str(season), current_week, scoring, schedule)
    cur["week"] = current_week
    locks = D.verified_current_locks(cfg["league_id"], current_week, teams, cur, schedule, scoring)
    injuries = D.latest_injuries(snapshot["injuries"], snapshot["teams"], [p for t in teams for p in t["players"]])
    groups = M.build_groups(prev, old, cur)
    opp_adj = M.opponent_adjustments(prev)

    raw_overrides = json.loads((PIPE_DIR / "injury_overrides.json").read_text(encoding="utf8")).get("players") or {}
    pids_all = {p["id"] for t in teams for p in t["players"]}
    fantasy_end = monday + dt.timedelta(days=7 * (start + 2 - 1) + 6)
    for t in teams:
        for p in t["players"]:
            src = injuries.get(p["id"])
            ov = raw_overrides.get(p["id"])
            if ov and ov.get("review_by") and asofdate > dt.date.fromisoformat(ov["review_by"]):
                ov = None  # Gracefully ignore expired manual override
            p["injury_window"] = M.injury_window(p, src, asofdate, fantasy_end, ov)
            p["injury_source"] = src
            p["projection"] = M.estimate_player(p, groups, schedule, asofdate, src, cfg)
            p["dynasty_value"] = compute_dynasty_value(p)

    # Lock-In Guidance for ALL 12 teams (current week)
    cur_week_start = monday + dt.timedelta(days=7 * (current_week - 1))
    cur_week_end = cur_week_start + dt.timedelta(days=6)
    fin_by_pid = collections.defaultdict(list)
    for r in cur["final"]:
        fin_by_pid[r["pid"]].append(r)
    live_by_pid = {r["pid"]: r for r in cur["live"]}

    # Also build raw Sleeper matchups current week to see starter positions/order
    cur_matchups_raw = safe_get(f"{BASE}/league/{cfg['league_id']}/matchups/{current_week}")
    sleeper_starters_by_rid = {int(m["roster_id"]): (m.get("starters") or []) for m in cur_matchups_raw if isinstance(m, dict)}

    lockin_teams = []
    for t in teams:
        rid = t["roster_id"]
        lk_info = locks[rid]
        locked_map = {x["pid"]: x for x in lk_info["locks"]}
        starter_list = lk_info.get("starters") or sleeper_starters_by_rid.get(rid) or []
        starter_slot_by_pid = {}
        for idx_s, spid in enumerate(starter_list[:9]):
            if spid and str(spid) != "0":
                starter_slot_by_pid[str(spid)] = SLOTS[idx_s]

        player_rows = []
        for p in t["players"]:
            pid = p["id"]
            proj = p["projection"]
            sigma_tot = round(math.sqrt(proj["sigma"] ** 2 + proj["mu_uncertainty"] ** 2), 2)
            events_week = [e for e in schedule.get(p.get("nba_team"), []) if e["week"] == current_week]
            rem_events = [
                e for e in events_week
                if dt.datetime.fromisoformat(e["time_utc"].replace("Z", "+00:00")) > asof and e["state"] != "in" and e["completed"] is not True
            ]
            # Calculate lock_dp thresholds across remaining events
            qs = []
            opps = []
            rem_formatted = []
            for e in rem_events:
                q = proj["play_probability_healthy"] * (0.92 if e.get("back_to_back") else 1.0)
                if str(p.get("injury_status") or "").upper() in {"OUT", "IR", "SUS", "DOUBTFUL"}:
                    day = (dt.date.fromisoformat(e["date_et"]) - asofdate).days
                    q *= S.return_probability_if_still_out(p["injury_window"], "baseline", max(0, (cur_week_start - asofdate).days), day)
                elif str(p.get("injury_status") or "").upper() in {"GTD", "DTD", "QUESTIONABLE"}:
                    q *= 0.72
                qs.append(round(float(q), 3))
                opps.append(float(opp_adj.get(e["opp"], 0.0)))
                ts_et = dt.datetime.fromisoformat(e["time_utc"].replace("Z", "+00:00")).astimezone(D.TZ)
                rem_formatted.append({
                    "date_et": e["date_et"],
                    "day_label": ts_et.strftime("%a %b %-d"),
                    "time_et": ts_et.strftime("%-I:%M %p ET"),
                    "opp": e["opp"],
                    "home": e["home"],
                    "b2b": e["back_to_back"],
                    "play_prob": round(float(q), 2),
                })
            dp_ev, dp_thresholds = S.lock_dp(proj["mu"], sigma_tot, qs, opps)
            all_season_games = sorted(fin_by_pid.get(pid, []), key=lambda x: x["date"])
            week_played = [g for g in all_season_games if g["date"] >= cur_week_start.isoformat()]
            live_game = live_by_pid.get(pid)
            season_fps = [float(g["fp"]) for g in all_season_games]
            player_rows.append({
                "id": pid,
                "name": p["name"],
                "positions": p["positions"],
                "nba_team": p.get("nba_team"),
                "age": p.get("age"),
                "storage": p["storage"],
                "injury_status": p.get("injury_status"),
                "current_slot": starter_slot_by_pid.get(pid, "TAXI" if p["storage"] == "taxi" else "IR" if p["storage"] == "reserve" else "BN"),
                "locked": locked_map.get(pid),
                "mu": round(proj["mu"], 2),
                "sigma": sigma_tot,
                "play_prob": round(proj["play_probability_healthy"], 2),
                "season_n": len(season_fps),
                "season_avg": round(sum(season_fps) / len(season_fps), 2) if season_fps else None,
                "season_best": round(max(season_fps), 2) if season_fps else None,
                "played_games": [{"date": g["date"], "fp": g["fp"], "opp": g.get("opp")} for g in week_played],
                "latest_final_fp": week_played[-1]["fp"] if week_played else None,
                "live_fp": live_game["fp"] if live_game else None,
                "remaining_games": rem_formatted,
                "dp_ev_remaining": round(dp_ev, 2),
                "lock_threshold_next": round(dp_thresholds[0], 2) if len(dp_thresholds) >= 2 else (round(dp_ev, 2) if rem_formatted else None),
                "dp_thresholds": [round(x, 2) for x in dp_thresholds],
            })

        # Compute optimal 9-slot team baseline score & weakest active starter threshold
        eval_pool = []
        for pr in player_rows:
            if pr["storage"] == "taxi":
                continue
            if pr["locked"]:
                val = float(pr["locked"]["score"])
            elif pr["latest_final_fp"] is not None and len(pr["remaining_games"]) > 0:
                val = max(float(pr["latest_final_fp"]), float(pr["dp_ev_remaining"]))
            elif pr["latest_final_fp"] is not None:
                val = float(pr["latest_final_fp"])
            else:
                val = float(pr["dp_ev_remaining"])
            eval_pool.append({"id": pr["id"], "name": pr["name"], "positions": pr["positions"], "value": round(val, 2), "storage": pr["storage"]})
        opt9 = TA.best_assignment(eval_pool, SLOTS)
        starter_vals = sorted([r["value"] for r in opt9["rows"]])
        lockin_teams.append({
            "roster_id": rid,
            "team_name": who[rid]["team_name"],
            "owner": who[rid]["owner"],
            "optimal_proj_total": opt9["total"],
            "weakest_starter_val": starter_vals[0] if starter_vals else 0.0,
            "optimal_lineup": opt9["rows"],
            "players": sorted(player_rows, key=lambda x: (-max(x["dp_ev_remaining"], x["latest_final_fp"] or 0, (x["locked"] or {}).get("score") or 0), x["name"])),
        })

    schedule_week = {}
    for abbr, events in schedule.items():
        w_evs = []
        for e in sorted([ev for ev in events if ev["week"] == current_week], key=lambda x: x["time_utc"]):
            ts_et = dt.datetime.fromisoformat(e["time_utc"].replace("Z", "+00:00")).astimezone(D.TZ)
            w_evs.append({
                "date_et": e["date_et"],
                "time_utc": e["time_utc"],
                "day_label": ts_et.strftime("%a %b %-d"),
                "time_et": ts_et.strftime("%-I:%M %p ET"),
                "opp": e["opp"],
                "home": bool(e["home"]),
                "b2b": bool(e["back_to_back"]),
                "opp_adj": round(float(opp_adj.get(e["opp"], 0.0)), 3),
                "completed": bool(e["completed"]),
                "state": e["state"],
            })
        schedule_week[abbr] = w_evs

    write_json(DATA_DIR / "lockin.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "current_week": current_week,
        "week_start": cur_week_start.isoformat(),
        "week_end": cur_week_end.isoformat(),
        "schedule_week": schedule_week,
        "teams": lockin_teams,
    })

    # [5/7] Standings + Official 2026 League History (2025 omitted due to scoring change)
    print("[5/7] Building standings & 2026 league history (excluding 2025 due to scoring rule change)...")
    official_cur = fetch_official_week_scores(cfg["league_id"], list(range(1, current_week + 1)), expected_rids)
    # Build verified streaks for 2026
    pairs_26, scores_26 = {}, {}
    for w in range(1, last_completed_week + 1):
        rows = official_cur[w]["rows"]
        grp = collections.defaultdict(list)
        ws = {}
        for rid, r in rows.items():
            if r.get("matchup_id") is not None:
                grp[int(r["matchup_id"])].append(rid)
            ws[str(rid)] = float(r.get("points_final") or 0)
        pairs_26[str(w)] = list(grp.values())
        scores_26[str(w)] = ws

    try:
        from streaks import calculate as calc_streaks
        streak_labels = calc_streaks(teams, pairs_26, scores_26, last_completed_week)
    except Exception:
        streak_labels = {str(t["roster_id"]): "—" for t in teams}

    standings_rows = []
    for t in sorted(teams, key=lambda x: (-(2 * x["wins"] + x["ties"]), -x["points_for"], -x["points_against"], x["roster_id"])):
        rid = t["roster_id"]
        standings_rows.append({
            "roster_id": rid,
            "team_name": who[rid]["team_name"],
            "owner": who[rid]["owner"],
            "avatar": who[rid]["avatar"],
            "wins": t["wins"], "losses": t["losses"], "ties": t["ties"],
            "pf": round(t["points_for"], 2), "pa": round(t["points_against"], 2),
            "streak": streak_labels.get(str(rid), "—"),
        })

    # Current week live matchups
    cur_pairs = fantasy_schedule.get(str(current_week), [])
    cur_matchups = []
    for r1, r2 in cur_pairs:
        s1 = round(sum(x["score"] for x in locks[r1]["locks"]), 2)
        s2 = round(sum(x["score"] for x in locks[r2]["locks"]), 2)
        l1 = next((x for x in lockin_teams if x["roster_id"] == r1), None)
        l2 = next((x for x in lockin_teams if x["roster_id"] == r2), None)
        cur_matchups.append({
            "r1": r1, "team1": who[r1]["team_name"], "locked1": s1, "proj1": l1["optimal_proj_total"] if l1 else s1, "n_locks1": len(locks[r1]["locks"]),
            "r2": r2, "team2": who[r2]["team_name"], "locked2": s2, "proj2": l2["optimal_proj_total"] if l2 else s2, "n_locks2": len(locks[r2]["locks"]),
        })

    write_json(DATA_DIR / "standings.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "current_week": current_week,
        "last_completed_week": last_completed_week,
        "standings": standings_rows,
        "current_matchups": cur_matchups,
    })

    weeks_2026 = []
    weekly_reports = []
    totw_by_wk = {w["week"]: w for w in totw_weeks}
    for w in range(1, last_completed_week + 1):
        rows = official_cur[w]["rows"]
        by_mid = collections.defaultdict(list)
        for rid, r in rows.items():
            if r.get("matchup_id") is not None:
                by_mid[int(r["matchup_id"])].append((rid, float(r.get("points_final") or 0)))
        matchups = []
        for mid, pair in sorted(by_mid.items()):
            if len(pair) != 2:
                continue
            (r1, p1), (r2, p2) = sorted(pair)
            matchups.append({
                "matchup_id": mid,
                "r1": r1, "team1": who[r1]["team_name"], "p1": round(p1, 2),
                "r2": r2, "team2": who[r2]["team_name"], "p2": round(p2, 2),
                "winner": r1 if p1 > p2 else r2 if p2 > p1 else None,
            })
        top_p = max([(r1, p) for m in matchups for r1, p in ((m["r1"], m["p1"]), (m["r2"], m["p2"]))], key=lambda x: x[1])
        low_p = min([(r1, p) for m in matchups for r1, p in ((m["r1"], m["p1"]), (m["r2"], m["p2"]))], key=lambda x: x[1])
        weeks_2026.append({
            "week": w,
            "source": official_cur[w]["source"],
            "matchups": matchups,
            "high_scorer": {"roster_id": top_p[0], "team_name": who[top_p[0]]["team_name"], "points": top_p[1]},
            "low_scorer": {"roster_id": low_p[0], "team_name": who[low_p[0]]["team_name"], "points": low_p[1]},
        })
        tw = totw_by_wk.get(w)
        weekly_reports.append({
            "week": w,
            "title": f"Week {w} League Report",
            "date_range": f"{tw['first_date']} to {tw['last_date']}" if tw else f"Week {w}",
            "totw_score": tw["total_best"] if tw else None,
            "totw_mvp": max(tw["lineup"], key=lambda x: x["score"]) if tw and tw["lineup"] else None,
            "high_team": {"team_name": who[top_p[0]]["team_name"], "points": top_p[1]},
            "low_team": {"team_name": who[low_p[0]]["team_name"], "points": low_p[1]},
            "league_avg_score": round(float(np.mean([p for m in matchups for p in (m["p1"], m["p2"])])), 2) if matchups else None,
            "matchups": matchups,
        })

    # 2026 single-week team highs only (2025 excluded due to scoring system change)
    all_week_scores = []
    for wobj in weeks_2026:
        for m in wobj["matchups"]:
            all_week_scores.append({"season": "2026", "week": wobj["week"], "team": m["team1"], "points": m["p1"], "opp": m["team2"]})
            all_week_scores.append({"season": "2026", "week": wobj["week"], "team": m["team2"], "points": m["p2"], "opp": m["team1"]})
    all_week_scores.sort(key=lambda x: -x["points"])

    write_json(DATA_DIR / "history.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "scoring_era_note": "2026 league scoring records only; the 2025 league season used a different scoring system and is excluded.",
        "current_season": {
            "season": str(season),
            "weeks": weeks_2026,
            "weekly_reports": list(reversed(weekly_reports)),
        },
        "all_time_single_week_highs": all_week_scores[:25],
    })

    # [6/7] Forecast + Trade Sim Payload
    if args.mode in ("weekly", "all") or not (DATA_DIR / "forecast.json").exists():
        print(f"[6/7] Running Playoff & Championship Monte Carlo ({args.sims} sims baseline + sensitivities)...")
        candidates, _ = S.current_opportunities(teams, locks, cur, schedule, asof)
        sim_input = {
            "schema": 1,
            "asof_utc": asof.isoformat(timespec="seconds"),
            "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
            "asof_date": asofdate.isoformat(),
            "league_id": cfg["league_id"],
            "league_name": league["name"],
            "season": str(season),
            "current_week": current_week,
            "playoff_start": start,
            "season_monday": monday.isoformat(),
            "teams": teams,
            "nba_schedule": schedule,
            "fantasy_schedule": fantasy_schedule,
            "locks": locks,
            "candidates": candidates,
            "config": cfg,
            "opponent_adjustments": opp_adj,
        }
        nsims = int(args.sims)
        n_sens = min(nsims, int(cfg.get("sensitivity_simulations", 2500)))
        tip_prob = float(cfg.get("unknown_current_starter_at_tip_probability", 0.5))
        base_res = S.simulate_season(sim_input, nsims, int(cfg.get("seed", 20261028)), "baseline", tip_prob)
        fast_res = S.simulate_season(sim_input, n_sens, int(cfg.get("seed", 20261028)) + 1, "fast", tip_prob)
        slow_res = S.simulate_season(sim_input, n_sens, int(cfg.get("seed", 20261028)) + 2, "slow", tip_prob)

        # Save week-over-week history
        fhist_path = STATE_DIR / "forecast_history.json"
        fhist = json.loads(fhist_path.read_text(encoding="utf8")) if fhist_path.exists() else {}
        prev_wk_entry = fhist.get(str(current_week - 1)) or {}
        prev_by_rid = {str(r["roster_id"]): r for r in prev_wk_entry.get("teams", [])}

        fast_map = {r["roster_id"]: r for r in fast_res["teams"]}
        slow_map = {r["roster_id"]: r for r in slow_res["teams"]}
        forecast_teams = []
        for r in base_res["teams"]:
            rid = r["roster_id"]
            t_obj = next(x for x in teams if x["roster_id"] == rid)
            prev_r = prev_by_rid.get(str(rid))
            forecast_teams.append({
                "roster_id": rid,
                "team_name": who[rid]["team_name"],
                "owner": who[rid]["owner"],
                "wins": t_obj["wins"],
                "losses": t_obj["losses"],
                "ties": t_obj["ties"],
                "pf": round(t_obj["points_for"], 2),
                "streak": streak_labels.get(str(rid), "—"),
                "playoff_prob": round(r["playoff_probability"], 4),
                "top4_prob": round(r["top_four_probability"], 4),
                "title_prob": round(r["title_probability"], 4),
                "exp_wins": round(r["expected_regular_wins"], 2),
                "exp_seed": round(r["expected_seed"], 2),
                "cur_wk_win_prob": round(r["current_week_win_probability_including_half_ties"], 4),
                "cur_wk_mean": round(r["current_week_mean_score"], 1),
                "next4_avg": round(r["next_four_regular_week_average"], 1),
                "late_avg": round(r["late_regular_week_average"], 1),
                "rem_sos": round(r["remaining_opponent_mean_score"] or 0.0, 1),
                "mean_pf": round(r["mean_regular_points_for"], 1),
                "playoff_delta": round(r["playoff_probability"] - prev_r["playoff_prob"], 4) if prev_r else None,
                "title_delta": round(r["title_probability"] - prev_r["title_prob"], 4) if prev_r else None,
                "fast_title_prob": round(fast_map[rid]["title_probability"], 4),
                "slow_title_prob": round(slow_map[rid]["title_probability"], 4),
                "fast_playoff_prob": round(fast_map[rid]["playoff_probability"], 4),
                "slow_playoff_prob": round(slow_map[rid]["playoff_probability"], 4),
            })
        forecast_teams.sort(key=lambda x: (-x["title_prob"], -x["playoff_prob"], -x["exp_wins"]))
        fhist[str(current_week)] = {"asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"), "teams": forecast_teams}
        write_json(fhist_path, fhist)

        write_json(DATA_DIR / "forecast.json", {
            "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
            "current_week": current_week,
            "playoff_start": start,
            "simulations": nsims,
            "sensitivity_simulations": n_sens,
            "teams": forecast_teams,
        })
    else:
        print("[6/7] Daily mode: refreshing trade_sim payload with live rosters/picks (keeping weekly forecast intact)...")
        forecast_teams = json.loads((DATA_DIR / "forecast.json").read_text(encoding="utf8"))["teams"]

    # Always refresh trade_sim.json daily so rosters & traded picks are current!
    draft_picks = build_draft_picks_by_team(cfg["league_id"], teams, season)
    # Schedule games count per NBA team per fantasy week (current_week .. playoff_start + 2)
    nba_week_counts = {}
    for abbr, events in schedule.items():
        wc = collections.Counter()
        for e in events:
            w = int(e["week"])
            if current_week <= w <= start + 2:
                # For current week, only remaining future events count for unplayed weeks/slots
                if w == current_week:
                    if dt.datetime.fromisoformat(e["time_utc"].replace("Z", "+00:00")) > asof and e["completed"] is not True:
                        wc[str(w)] += 1
                else:
                    wc[str(w)] += 1
        nba_week_counts[abbr] = dict(wc)

    base_odds_map = {t["roster_id"]: t for t in forecast_teams}
    trade_teams = []
    for t in teams:
        rid = t["roster_id"]
        players_compact = []
        for p in t["players"]:
            proj = p["projection"]
            players_compact.append({
                "id": p["id"],
                "name": p["name"],
                "positions": p["positions"],
                "nba_team": p.get("nba_team"),
                "age": p.get("age"),
                "storage": p["storage"],
                "injury_status": p.get("injury_status"),
                "mu": round(proj["mu"], 2),
                "sigma": round(proj["sigma"], 2),
                "mu_unc": round(proj["mu_uncertainty"], 2),
                "play_prob": round(proj["play_probability_healthy"], 3),
                "inj": {
                    "low": int(p["injury_window"]["low"]),
                    "mode": int(p["injury_window"]["mode"]),
                    "high": int(p["injury_window"]["high"]),
                    "kind": p["injury_window"]["kind"],
                },
                "dynasty_value": p["dynasty_value"],
            })
        players_compact.sort(key=lambda x: (-x["dynasty_value"], -x["mu"]))
        top9 = TA.best_assignment(
            [{"id": x["id"], "name": x["name"], "positions": x["positions"], "value": x["mu"], "storage": x["storage"]} for x in players_compact if x["storage"] != "taxi"],
            SLOTS
        )
        bo = base_odds_map.get(rid, {})
        trade_teams.append({
            "roster_id": rid,
            "team_name": who[rid]["team_name"],
            "owner": who[rid]["owner"],
            "wins": t["wins"],
            "losses": t["losses"],
            "ties": t["ties"],
            "pf": round(t["points_for"], 2),
            "pa": round(t["points_against"], 2),
            "top9_mu": top9["total"],
            "base_playoff_prob": bo.get("playoff_prob", 0.5),
            "base_top4_prob": bo.get("top4_prob", 0.25),
            "base_title_prob": bo.get("title_prob", 0.08),
            "base_exp_wins": bo.get("exp_wins", 10.0),
            "players": players_compact,
            "picks": draft_picks[rid],
            "current_locks_sum": round(sum(x["score"] for x in locks[rid]["locks"]), 2),
            "locked_ids": [x["pid"] for x in locks[rid]["locks"]],
        })

    write_json(DATA_DIR / "trade_sim.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "asof_date": asofdate.isoformat(),
        "season_monday": monday.isoformat(),
        "current_week": current_week,
        "playoff_start": start,
        "teams": trade_teams,
        "nba_week_counts": nba_week_counts,
        "fantasy_schedule": {str(w): pairs for w, pairs in fantasy_schedule.items()},
    })

    # Emit slim active NBA player catalog so browser Live Refresh handles any FA pickup/waiver claim
    roster_p_by_id = {p["id"]: p for t in teams for p in t["players"]}
    catalog = {}
    for pid, meta in snapshot["players"].items():
        nba_tm = D.normalize_team(meta.get("team"))
        if pid not in roster_p_by_id and nba_tm not in schedule and pid not in fin_by_pid:
            continue
        if pid in roster_p_by_id:
            rp = roster_p_by_id[pid]
            proj = rp["projection"]
            iw = rp["injury_window"]
            dv = rp["dynasty_value"]
            nm = rp["name"]
            pos = rp["positions"]
            age = rp.get("age")
            ist = rp.get("injury_status")
        else:
            nm = meta.get("full_name") or f"{meta.get('first_name') or ''} {meta.get('last_name') or ''}".strip()
            if not nm:
                continue
            pos = meta.get("fantasy_positions") or ([meta["position"]] if meta.get("position") else ["UTIL"])
            age = meta.get("age")
            ist = meta.get("injury_status")
            tmp_p = {
                "id": pid, "name": nm, "positions": pos, "nba_team": nba_tm,
                "age": age, "injury_status": ist, "storage": "active",
            }
            src_inj = injuries.get(pid)
            iw = M.injury_window(tmp_p, src_inj, asofdate, fantasy_end, raw_overrides.get(pid))
            proj = M.estimate_player(tmp_p, groups, schedule, asofdate, src_inj, cfg)
            tmp_p["projection"] = proj
            dv = compute_dynasty_value(tmp_p)
        sigma_tot = round(math.sqrt(proj["sigma"] ** 2 + proj["mu_uncertainty"] ** 2), 2)
        season_fps = [float(g["fp"]) for g in sorted(fin_by_pid.get(pid, []), key=lambda x: x["date"])]
        catalog[pid] = {
            "id": pid,
            "name": nm,
            "pos": pos,
            "nba": nba_tm,
            "age": age,
            "inj_st": ist,
            "mu": round(proj["mu"], 2),
            "sigma": sigma_tot,
            "mu_unc": round(proj["mu_uncertainty"], 2),
            "pp": round(proj["play_probability_healthy"], 3),
            "iw": {"low": int(iw["low"]), "mode": int(iw["mode"]), "high": int(iw["high"]), "kind": iw["kind"]},
            "dv": dv,
            "sn": len(season_fps),
            "sa": round(sum(season_fps) / len(season_fps), 2) if season_fps else None,
            "sb": round(max(season_fps), 2) if season_fps else None,
        }
    write_json(DATA_DIR / "player_catalog.json", {
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "players": catalog,
    })

    # [7/7] MVP, ROY, and MIP Races
    award_sims = 60000 if args.mode in ("weekly", "all") else 25000
    print(f"[7/7] Computing MVP, ROY, and MIP Races ({award_sims:,} sims; two-way exclusion policy active)...")
    awards_payload = Awards.build_awards_payload(
        snapshot=snapshot,
        cur=cur,
        prev_raw=prev,
        old_raw=old,
        groups=groups,
        schedule=schedule,
        asof=asof,
        cfg=cfg,
        raw_overrides=raw_overrides,
        state_dir=STATE_DIR,
        two_way_path=PIPE_DIR / "two_way_contracts.json",
        sims=award_sims,
    )
    write_json(DATA_DIR / "awards.json", awards_payload)

    # Write meta.json last
    write_json(DATA_DIR / "meta.json", {
        "league_id": cfg["league_id"],
        "league_name": league["name"],
        "season": str(season),
        "current_week": current_week,
        "last_completed_week": last_completed_week,
        "playoff_teams": int(league["settings"]["playoff_teams"]),
        "playoff_week_start": start,
        "asof_et": asof.astimezone(D.TZ).isoformat(timespec="seconds"),
        "through_date": through_date,
        "mode": args.mode,
        "scoring": scoring,
        "teams": [who[rid] for rid in sorted(expected_rids)],
    })
    print("Done! All site data bundles generated successfully.")


if __name__ == "__main__":
    main()
