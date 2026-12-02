"""Live-ready MVP, ROY, and MIP race calculator & Monte Carlo simulator.

Implements:
- Clean regular-season game history (excludes non-NBA/All-Star & NBA Cup finals)
- Verified NBA two-way exclusion policy for ROY and MIP (MVP unchanged)
- Composite MIP metric sqrt(positive dFP/36 * positive dFP/G) with >=58 GP OR >=2,000 MIN
  eligibility and >5% display threshold (no Total Points column on MIP display)
- Joint vectorized Monte Carlo simulations + week-over-week delta tracking
"""
import collections
import datetime as dt
import json
import math
import re
from pathlib import Path

import numpy as np
import requests
from bs4 import BeautifulSoup

import clean_history
import data_fetch as D
import forecast_model as M
import mip_policy_v2 as MIP

HOOPSRUMORS_URL = "https://www.hoopsrumors.com/2026/07/2026-27-nba-two-way-contract-tracker.html"


def refresh_two_way_contracts(snapshot_path: Path, sleeper_db: dict, espn_teams: dict) -> dict:
    """Attempt live refresh of HoopsRumors two-way tracker; fall back cleanly to saved snapshot."""
    saved = json.loads(snapshot_path.read_text(encoding="utf8")) if snapshot_path.exists() else {}
    try:
        resp = requests.get(HOOPSRUMORS_URL, timeout=15, headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "html.parser")
        article = soup.select_one(".entry-content")
        if not article:
            raise ValueError("tracker article missing")
        m = re.search(r"Updated\s+(\d{1,2})-(\d{1,2})-(\d{2})", article.get_text(" ", strip=True), re.I)
        if not m:
            raise ValueError("tracker date missing")
        month, day, year = map(int, m.groups())
        upd_date = dt.date(2000 + year, month, day)

        keys = collections.defaultdict(list)
        for pid, z in sleeper_db.items():
            if z.get("full_name"):
                keys[D.canonical(z["full_name"])].append((pid, z))

        teams_raw = espn_teams["sports"][0]["leagues"][0]["teams"]
        teammap = {z["team"]["displayName"]: D.normalize_team(z["team"]["abbreviation"]) for z in teams_raw}
        teammap["Los Angeles Clippers"] = "LAC"

        players = []
        seen = []
        for header in article.find_all("h3"):
            title = header.get_text(" ", strip=True)
            if title not in teammap:
                raise ValueError(f"unknown team {title}")
            team = teammap[title]
            seen.append(team)
            ol = header.find_next_sibling("ol")
            if not ol:
                raise ValueError(f"no list for {title}")
            for li in ol.find_all("li", recursive=False):
                name = li.get_text(" ", strip=True).split(",")[0].replace(" *", "").strip()
                matches = keys[D.canonical(name)]
                if len(matches) != 1:
                    raise ValueError(f"ambiguous name {name}")
                pid, meta = matches[0]
                if D.normalize_team(meta.get("team")) != team:
                    raise ValueError(f"team mismatch for {name}")
                players.append({
                    "id": str(pid),
                    "name": name,
                    "team": team,
                    "sleeper_status": meta.get("status"),
                    "sleeper_name": meta.get("full_name"),
                })
        if len(seen) == 30 and len(set(seen)) == 30 and len(players) >= 60:
            fresh = {
                "source_url": HOOPSRUMORS_URL,
                "source_updated_date": upd_date.isoformat(),
                "captured_utc": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                "complete_team_list": True,
                "teams": sorted(seen),
                "players": players,
                "live_refresh_ok": True,
            }
            D.write_json_atomic(snapshot_path, fresh)
            return fresh
    except Exception as exc:
        if saved:
            saved = dict(saved)
            saved["live_refresh_ok"] = False
            saved["live_refresh_note"] = str(exc)
            return saved
    return saved


def _sample_total_winners(players, simulations: int, seed: int, asof_date: dt.date, schedule: dict):
    """Joint vectorized Monte Carlo over remaining schedule for cumulative FP awards (MVP / ROY)."""
    if not players:
        return {}
    rng = np.random.default_rng(seed)
    N = simulations
    best = np.full(N, -np.inf)
    winners = np.full(N, -1, dtype=int)
    for i, p in enumerate(players):
        future = [
            e for e in schedule.get(p["nba_team"], [])
            if e["state"] in ("pre", "in") and e["date_et"] >= asof_date.isoformat()
        ]
        if not future:
            residual = np.zeros(N)
        else:
            w = p["injury_window"]
            lo, mode, hi = [float(w.get(k, 0)) for k in ("low", "mode", "high")]
            wait = np.full(N, lo) if lo >= hi else rng.triangular(lo, min(max(mode, lo), hi), hi, N)
            dates = np.array([(dt.date.fromisoformat(x["date_et"]) - asof_date).days for x in future], dtype=float)
            neligible = np.sum(dates[None, :] >= wait[:, None], axis=1)
            proj = p["projection"]
            q = float(proj["play_probability_healthy"])
            qv = rng.beta(max(0.2, q * 18.0), max(0.2, (1.0 - q) * 18.0), N)
            played = rng.binomial(neligible, qv)
            skill = rng.normal(proj["mu"], proj["mu_uncertainty"], N)
            residual = played * skill + rng.normal(0.0, proj["sigma"] * np.sqrt(played), N)
        final = p["total"] + residual
        mask = final > best
        best[mask] = final[mask]
        winners[mask] = i
    counts = np.bincount(winners[winners >= 0], minlength=len(players))
    return {p["id"]: float(counts[i] / N) for i, p in enumerate(players)}


def _simulate_mip_v2(pool: list, simulations: int, seed: int, asof_date: dt.date, schedule: dict):
    """Simulate composite MIP winners using mip_policy_v2 primitives."""
    if not pool:
        return {}, 1.0
    rng = np.random.default_rng(seed)
    N = simulations
    M_cnt = len(pool)
    fg_arr = np.zeros((M_cnt, N), dtype=float)
    fm_arr = np.zeros((M_cnt, N), dtype=float)
    fp_arr = np.zeros((M_cnt, N), dtype=float)
    lg_arr = np.zeros((M_cnt, N), dtype=float)
    lm_arr = np.zeros((M_cnt, N), dtype=float)

    mip_objs = []
    for i, p in enumerate(pool):
        mip_objs.append(MIP.Player(
            player_id=p["id"],
            name=p["name"],
            prior_games=int(p["prior_games"]),
            prior_minutes=float(p["prior_minutes"]),
            prior_points=float(p["prior_total"]),
            games=int(p["gp"]),
            minutes=float(p["minutes"]),
            points=float(p["total"]),
            rookie=False,
            two_way=False,
        ))
        events = [
            e for e in schedule.get(p["nba_team"], [])
            if e["state"] in ("pre", "in") and e["date_et"] >= asof_date.isoformat()
        ]
        if not events:
            continue
        dates = np.array([(dt.date.fromisoformat(x["date_et"]) - asof_date).days for x in events], dtype=float)
        w = p["injury_window"]
        lo, mode, hi = [float(w.get(k, 0)) for k in ("low", "mode", "high")]
        wait = np.full(N, lo) if lo >= hi else rng.triangular(lo, min(max(mode, lo), hi), hi, N)
        not_injured = dates[None, :] >= wait[:, None]
        proj = p["projection"]
        q = float(proj["play_probability_healthy"])
        qv = rng.beta(max(0.2, q * 18.0), max(0.2, (1.0 - q) * 18.0), N)

        # Healthy participation draws for full remaining schedule, and injury-lost counts
        healthy_played = rng.binomial(len(events), qv)
        after_inj_played = rng.binomial(np.sum(not_injured, axis=1), qv)
        after_inj_played = np.minimum(after_inj_played, healthy_played)
        lost_g = healthy_played - after_inj_played

        ref = float(proj["median_minutes_reference"] or (p["prior_minutes"] / max(p["prior_games"], 1)))
        minutes_mu = (p["minutes"] + 8.0 * ref) / (p["gp"] + 8.0)
        minutes_role = np.clip(rng.normal(minutes_mu, 2.5, N), 0.0, 48.0)

        healthy_m = np.clip(healthy_played * minutes_role + rng.normal(0.0, 5.0 * np.sqrt(healthy_played), N), 0.0, 48.0 * healthy_played)
        healthy_m = np.where(healthy_played == 0, 0.0, np.maximum(healthy_m, 0.0))
        lost_m = np.where(healthy_played > 0, np.minimum(healthy_m, healthy_m * (lost_g / np.maximum(healthy_played, 1))), 0.0)
        lost_m = np.where(lost_g == 0, 0.0, lost_m)

        # Empirical Bayes shrinkage rate (per-minute): blend current observed rate with 500-min prior anchor
        prior_pm = p["prior_total"] / max(p["prior_minutes"], 1.0)
        shrink_pm = (p["total"] + 500.0 * prior_pm) / (p["minutes"] + 500.0)
        rate_sd = max(0.04, proj["mu_uncertainty"] / max(minutes_mu, 12.0))
        drawn_pm = np.maximum(0.05, rng.normal(shrink_pm, rate_sd, N))
        future_pts = drawn_pm * healthy_m + rng.normal(0.0, proj["sigma"] * np.sqrt(healthy_played), N)
        future_pts = np.where(healthy_played == 0, 0.0, future_pts)

        fg_arr[i] = healthy_played
        fm_arr[i] = healthy_m
        fp_arr[i] = future_pts
        lg_arr[i] = lost_g
        lm_arr[i] = lost_m

    sim_out = MIP.simulate(mip_objs, fg_arr, fm_arr, fp_arr, lg_arr, lm_arr)
    return sim_out["chance"], sim_out["no_winner_chance"]


def _assign_week_deltas(rows: list, prev_rows: list | None):
    prev_map = {r["id"]: r for r in (prev_rows or [])}
    for r in rows:
        old = prev_map.get(r["id"])
        r["rank_delta"] = (old["rank"] - r["rank"]) if old and old.get("rank") is not None and r.get("rank") is not None else None
        r["chance_delta"] = round(r["chance"] - old["chance"], 4) if old and old.get("chance") is not None else None


def build_awards_payload(
    *,
    snapshot: dict,
    cur: dict,
    prev_raw: dict,
    old_raw: dict,
    groups: dict,
    schedule: dict,
    asof: dt.datetime,
    cfg: dict,
    raw_overrides: dict,
    state_dir: Path,
    two_way_path: Path,
    sims: int = 25000,
):
    asof_date = asof.astimezone(D.TZ).date()
    asof_et = asof.astimezone(D.TZ).isoformat(timespec="seconds")
    season = int(snapshot["nba_state"]["season"])
    current_week = int(snapshot["nba_state"]["week"])
    last_completed_week = max(0, current_week - 1)
    db = snapshot["players"]

    # Clean prior seasons (removes All-Star & NBA Cup Finals)
    prev = clean_history.clean(prev_raw)
    old = clean_history.clean(old_raw)
    priorids = {r["pid"] for r in prev["rows"]} | {r["pid"] for r in old["rows"]}

    # Clean current regular season finalized games (30 NBA teams + ESPN regular season schedule)
    sched_team_dates = {(t, e["date_et"]) for t, evs in schedule.items() for e in evs}
    valid_cur_final = [
        r for r in cur["final"]
        if D.normalize_team(r.get("team")) in clean_history.NBA
        and D.normalize_team(r.get("opp")) in clean_history.NBA
        and ((D.normalize_team(r.get("team")), r.get("date")) in sched_team_dates or len(sched_team_dates) == 0)
    ]
    allrows = collections.defaultdict(list)
    for row in valid_cur_final:
        allrows[row["pid"]].append(row)

    # Fantasy team ownership across ALL slots (active, reserve, taxi)
    teams_rosters = D.rosters(snapshot, asof_date)
    fantasy_owner = {}
    for roster in teams_rosters:
        for player in roster["players"]:
            fantasy_owner[player["id"]] = roster["team_name"]

    # Two-way contract verification (tracker + Sleeper status check)
    tw_snap = refresh_two_way_contracts(two_way_path, db, snapshot["teams"])
    tracker_tw_ids = {str(x["id"]) for x in tw_snap.get("players", [])}
    sleeper_tw_ids = {
        str(pid) for pid, m in db.items()
        if str(m.get("status") or "").upper() == "TWO-WAY"
    }
    discrepancies = []
    for p in tw_snap.get("players", []):
        live_st = str((db.get(str(p["id"])) or {}).get("status") or "")
        if live_st.upper() != "TWO-WAY":
            discrepancies.append(f"{p['name']} ({p['team']}): tracker Two-Way, Sleeper status={live_st or 'Unknown'}")
    for pid in sorted(sleeper_tw_ids - tracker_tw_ids):
        m = db.get(pid) or {}
        nm = m.get("full_name") or pid
        tm = D.normalize_team(m.get("team")) or "FA"
        if tm in schedule:
            discrepancies.append(f"{nm} ({tm}): Sleeper TWO-WAY, absent from tracker snapshot")
    excluded_tw_ids = tracker_tw_ids | sleeper_tw_ids

    # Build active player entries
    pp = []
    rookie_uncertain = []
    for pid, rows in allrows.items():
        m = db.get(pid) or {}
        team = D.normalize_team(m.get("team")) or D.normalize_team(rows[-1].get("team"))
        name = m.get("full_name") or f"{m.get('first_name') or ''} {m.get('last_name') or ''}".strip() or pid
        exp = m.get("years_exp")
        rookie = (exp == 0 and pid not in priorids)
        if exp is None:
            rookie_uncertain.append(f"{name}: missing years_exp")
        elif exp == 0 and pid in priorids:
            rookie_uncertain.append(f"{name}: years_exp=0 contradicts prior games")
        tot_fp = round(sum(float(r["fp"]) for r in rows), 2)
        tot_min = round(sum(float(r["minutes"]) for r in rows), 1)
        gp = len(rows)
        pp.append({
            "id": pid,
            "name": name,
            "nba_team": team,
            "fantasy_team": fantasy_owner.get(pid, "Free Agent"),
            "positions": m.get("fantasy_positions") or ([m["position"]] if m.get("position") else ["UTIL"]),
            "age": m.get("age"),
            "injury_status": m.get("injury_status"),
            "roster_status": m.get("status"),
            "is_two_way": pid in excluded_tw_ids,
            "rookie": rookie,
            "gp": gp,
            "minutes": tot_min,
            "total": tot_fp,
            "ppg": round(tot_fp / gp, 2) if gp else 0.0,
            "chance": 0.0,
        })

    injuries = D.latest_injuries(snapshot["injuries"], snapshot["teams"], pp)
    end_date = max(dt.date.fromisoformat(e["date_et"]) for games in schedule.values() for e in games)
    for p in pp:
        inj = injuries.get(p["id"])
        ov = raw_overrides.get(p["id"])
        if ov and ov.get("review_by") and asof_date > dt.date.fromisoformat(ov["review_by"]):
            ov = None
        p["injury_window"] = M.injury_window(p, inj, asof_date, end_date, ov)
        p["projection"] = M.estimate_player(p, groups, schedule, asof_date, inj, cfg)

    # 1. MVP (includes all active NBA players regardless of contract type)
    mvp_pool = [p for p in pp if p["nba_team"] in schedule and p["roster_status"] not in ("FA", "NA")]
    mvp_seed = int(cfg.get("seed", 20261028)) + 101
    mvp_chances = _sample_total_winners(mvp_pool, sims, mvp_seed, asof_date, schedule)
    mvp_rows = sorted(pp, key=lambda p: (-p["total"], -p["ppg"], p["name"].casefold(), p["id"]))
    mvp_out = []
    for idx, p in enumerate(mvp_rows, 1):
        ch = round(mvp_chances.get(p["id"], 0.0), 4)
        mvp_out.append({
            "rank": idx,
            "id": p["id"],
            "name": p["name"],
            "nba_team": p["nba_team"],
            "positions": p["positions"],
            "fantasy_team": p["fantasy_team"],
            "injury_status": p["injury_status"],
            "is_two_way": p["is_two_way"],
            "gp": p["gp"],
            "ppg": p["ppg"],
            "total": p["total"],
            "chance": ch,
        })

    # 2. ROY (rookies excluding verified two-way contracts)
    excluded_roy = [p["name"] for p in pp if p["rookie"] and p["is_two_way"]]
    roy_all = [p for p in pp if p["rookie"] and not p["is_two_way"]]
    roy_pool = [p for p in roy_all if p["nba_team"] in schedule and p["roster_status"] not in ("FA", "NA")]
    roy_chances = _sample_total_winners(roy_pool, sims, mvp_seed + 1, asof_date, schedule)
    roy_rows = sorted(roy_all, key=lambda p: (-p["total"], -p["ppg"], p["name"].casefold(), p["id"]))
    roy_out = []
    for idx, p in enumerate(roy_rows, 1):
        ch = round(roy_chances.get(p["id"], 0.0), 4)
        roy_out.append({
            "rank": idx,
            "id": p["id"],
            "name": p["name"],
            "nba_team": p["nba_team"],
            "positions": p["positions"],
            "fantasy_team": p["fantasy_team"],
            "injury_status": p["injury_status"],
            "gp": p["gp"],
            "ppg": p["ppg"],
            "total": p["total"],
            "chance": ch,
        })

    # 3. MIP (prior >=58 GP OR >=2,000 MIN, non-rookie, non-two-way; combined_score = sqrt(d36 * dpg))
    prior_rows = collections.defaultdict(list)
    for row in prev["rows"]:
        prior_rows[row["pid"]].append(row)
    prior_eligible = {
        pid: rows for pid, rows in prior_rows.items()
        if MIP.qualifies(len(rows), sum(r["minutes"] for r in rows)) and sum(r["minutes"] for r in rows) > 0
    }
    current_by_id = {p["id"]: p for p in pp}
    extra_mip = []
    for pid in prior_eligible:
        if pid in current_by_id or pid in excluded_tw_ids:
            continue
        meta = db.get(pid) or {}
        team = D.normalize_team(meta.get("team"))
        name = meta.get("full_name") or f"{meta.get('first_name') or ''} {meta.get('last_name') or ''}".strip()
        if team not in schedule or meta.get("status") in ("FA", "NA") or not name:
            continue
        extra_mip.append({
            "id": pid,
            "name": name,
            "nba_team": team,
            "fantasy_team": fantasy_owner.get(pid, "Free Agent"),
            "positions": meta.get("fantasy_positions") or ([meta["position"]] if meta.get("position") else ["UTIL"]),
            "age": meta.get("age"),
            "injury_status": meta.get("injury_status"),
            "roster_status": meta.get("status"),
            "is_two_way": False,
            "rookie": meta.get("years_exp") == 0 and pid not in priorids,
            "gp": 0,
            "minutes": 0.0,
            "total": 0.0,
            "ppg": 0.0,
        })
    if extra_mip:
        extra_inj = D.latest_injuries(snapshot["injuries"], snapshot["teams"], extra_mip)
        for p in extra_mip:
            inj = extra_inj.get(p["id"])
            ov = raw_overrides.get(p["id"])
            if ov and ov.get("review_by") and asof_date > dt.date.fromisoformat(ov["review_by"]):
                ov = None
            p["injury_window"] = M.injury_window(p, inj, asof_date, end_date, ov)
            p["projection"] = M.estimate_player(p, groups, schedule, asof_date, inj, cfg)

    excluded_mip = []
    mip_candidates = []
    for orig in [*pp, *extra_mip]:
        pid = orig["id"]
        if pid not in prior_eligible:
            continue
        if orig["is_two_way"]:
            excluded_mip.append(orig["name"])
            continue
        if orig["rookie"]:
            continue
        pr = prior_eligible[pid]
        p_gp = len(pr)
        p_min = round(sum(r["minutes"] for r in pr), 1)
        p_tot = round(sum(r["fp"] for r in pr), 2)
        p_ppg = round(p_tot / p_gp, 2)
        p_36 = round(36.0 * p_tot / p_min, 2)
        team_elapsed = sum(1 for e in schedule.get(orig["nba_team"], []) if e["completed"] is True)
        on_pace = team_elapsed > 0 and (orig["gp"] * 82 >= 58 * team_elapsed or orig["minutes"] * 82 >= 2000 * team_elapsed)
        c_36 = round(36.0 * orig["total"] / orig["minutes"], 2) if orig["minutes"] > 0 else None
        c_ppg = round(orig["total"] / orig["gp"], 2) if orig["gp"] > 0 else None
        d36 = round(c_36 - p_36, 2) if c_36 is not None else None
        dpg = round(c_ppg - p_ppg, 2) if c_ppg is not None else None
        comb = round(math.sqrt(d36 * dpg), 2) if (d36 is not None and dpg is not None and d36 > 0 and dpg > 0) else None
        cand = dict(orig)
        cand.update({
            "prior_games": p_gp,
            "prior_minutes": p_min,
            "prior_total": p_tot,
            "prior_ppg": p_ppg,
            "prior_per36": p_36,
            "current_per36": c_36,
            "current_ppg": c_ppg,
            "gain_36": d36,
            "gain_pg": dpg,
            "combined_score": comb,
            "team_elapsed_gp": team_elapsed,
            "on_pace": on_pace,
        })
        mip_candidates.append(cand)

    mip_pool = [p for p in mip_candidates if p["nba_team"] in schedule and p["roster_status"] not in ("FA", "NA")]
    mip_chances, mip_no_winner = _simulate_mip_v2(mip_pool, sims, mvp_seed + 2, asof_date, schedule)

    # Note: MIP display rows intentionally exclude Total FP per league specification
    mip_on_pace_all = [p for p in mip_candidates if p["on_pace"]]
    mip_ranked = sorted(
        [p for p in mip_on_pace_all if p["combined_score"] is not None],
        key=lambda p: (-p["combined_score"], -(p["gain_36"] or -999), p["name"].casefold(), p["id"]),
    )
    mip_unranked = sorted(
        [p for p in mip_on_pace_all if p["combined_score"] is None],
        key=lambda p: (-mip_chances.get(p["id"], 0.0), -(p["gain_36"] or -999), p["name"].casefold()),
    )
    mip_out = []
    for idx, p in enumerate(mip_ranked, 1):
        ch = round(mip_chances.get(p["id"], 0.0), 4)
        mip_out.append({
            "rank": idx,
            "id": p["id"],
            "name": p["name"],
            "nba_team": p["nba_team"],
            "positions": p["positions"],
            "fantasy_team": p["fantasy_team"],
            "injury_status": p["injury_status"],
            "gp": p["gp"],
            "minutes": p["minutes"],
            "team_elapsed_gp": p["team_elapsed_gp"],
            "prior_gp": p["prior_games"],
            "prior_min": p["prior_minutes"],
            "prior_per36": p["prior_per36"],
            "current_per36": p["current_per36"],
            "gain_36": p["gain_36"],
            "prior_ppg": p["prior_ppg"],
            "current_ppg": p["current_ppg"],
            "gain_pg": p["gain_pg"],
            "combined_score": p["combined_score"],
            "chance": ch,
            "on_pace": True,
        })
    for p in mip_unranked:
        ch = round(mip_chances.get(p["id"], 0.0), 4)
        if ch > MIP.DISPLAY_CUTOFF:
            mip_out.append({
                "rank": None,
                "id": p["id"],
                "name": p["name"],
                "nba_team": p["nba_team"],
                "positions": p["positions"],
                "fantasy_team": p["fantasy_team"],
                "injury_status": p["injury_status"],
                "gp": p["gp"],
                "minutes": p["minutes"],
                "team_elapsed_gp": p["team_elapsed_gp"],
                "prior_gp": p["prior_games"],
                "prior_min": p["prior_minutes"],
                "prior_per36": p["prior_per36"],
                "current_per36": p["current_per36"],
                "gain_36": p["gain_36"],
                "prior_ppg": p["prior_ppg"],
                "current_ppg": p["current_ppg"],
                "gain_pg": p["gain_pg"],
                "combined_score": p["combined_score"],
                "chance": ch,
                "on_pace": True,
            })

    # Week-over-week delta history
    hist_path = state_dir / "awards_history.json"
    hist = json.loads(hist_path.read_text(encoding="utf8")) if hist_path.exists() else {}
    prev_wk_snap = hist.get(str(last_completed_week - 1)) or hist.get(str(last_completed_week))
    if str(last_completed_week) in hist and len(hist) > 1:
        earlier_keys = sorted([int(k) for k in hist if int(k) < current_week - 1])
        if earlier_keys:
            prev_wk_snap = hist[str(earlier_keys[-1])]
    if prev_wk_snap:
        _assign_week_deltas(mvp_out, prev_wk_snap.get("mvp"))
        _assign_week_deltas(roy_out, prev_wk_snap.get("roy"))
        _assign_week_deltas(mip_out, prev_wk_snap.get("mip"))
    else:
        for lst in (mvp_out, roy_out, mip_out):
            for r in lst:
                r["rank_delta"] = None
                r["chance_delta"] = None

    if last_completed_week >= 1:
        hist[str(last_completed_week)] = {
            "asof_et": asof_et,
            "mvp": [{"id": r["id"], "rank": r["rank"], "chance": r["chance"]} for r in mvp_out[:60]],
            "roy": [{"id": r["id"], "rank": r["rank"], "chance": r["chance"]} for r in roy_out[:40]],
            "mip": [{"id": r["id"], "rank": r["rank"], "chance": r["chance"]} for r in mip_out[:40]],
        }
        D.write_json_atomic(hist_path, hist)

    last_final_date = max((r["date"] for r in valid_cur_final), default=asof_date.isoformat())
    return {
        "asof_et": asof_et,
        "season": str(season),
        "current_week": current_week,
        "last_completed_week": last_completed_week,
        "last_final_date": last_final_date,
        "simulations": sims,
        "live_games_excluded": len(cur["live"]),
        "policy": {
            "two_way_source_updated": tw_snap.get("source_updated_date"),
            "two_way_source_url": tw_snap.get("source_url"),
            "two_way_live_refreshed": bool(tw_snap.get("live_refresh_ok")),
            "two_way_count": len(excluded_tw_ids),
            "excluded_from": ["ROY", "MIP"],
            "mvp_unchanged": True,
            "excluded_roy_players": sorted(excluded_roy),
            "excluded_mip_players": sorted(excluded_mip),
            "discrepancies": discrepancies,
            "rookie_uncertain": rookie_uncertain[:15],
            "mip_rule": (
                "Composite MIP score = sqrt(positive ΔFP/36 × positive ΔFP/G) vs. 2025–26 clean NBA regular season. "
                "Requires >=58 GP OR >=2,000 MIN in 2025–26 AND projected/final 2026–27 qualification (>=58 GP OR >=2,000 MIN). "
                "Excludes rookies and two-way contract players; displays on-pace contenders with >5% modeled win chance by default."
            ),
            "caveats": [
                "Custom Toilet Bowl league scoring applied to verified NBA regular-season games (All-Star & NBA Cup Championship finals excluded); not official NBA award voting.",
                "Win probabilities come from independent Monte Carlo season projections (with empirical rate shrinkage & team schedule/injury windows) — research estimates, NOT calibrated betting odds.",
                "Two-way contract players are excluded from ROY and MIP per league convention (reconsidered only upon verified standard NBA contract conversion); MVP remains open to all active NBA players.",
                "Team correlation, unannounced future trades, and mid-season role shifts beyond current injury windows are not explicitly correlated across teammates.",
            ],
        },
        "mvp": {
            "total_participants": len(mvp_out),
            "contenders": [r for r in mvp_out if r["chance"] > 0.001],
            "leaderboard": mvp_out[:35],
        },
        "roy": {
            "total_eligible": len(roy_out),
            "contenders": [r for r in roy_out if r["chance"] > 0.001],
            "leaderboard": roy_out[:30],
        },
        "mip": {
            "total_pool": len(mip_pool),
            "total_on_pace": len(mip_out),
            "no_winner_chance": round(mip_no_winner, 4),
            "contenders": [r for r in mip_out if r["chance"] > MIP.DISPLAY_CUTOFF],
            "leaderboard": mip_out[:30],
        },
    }
