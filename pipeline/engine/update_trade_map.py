#!/usr/bin/env python3
"""User-triggered The Toilet Bowl positional trade-planning report.

    python3 dynasty_trade_map/update_trade_map.py
    python3 dynasty_trade_map/update_trade_map.py --refresh-history

Read-only live league fetch. Never sends trade offers or changes rosters. Builds
all artifacts in a staging directory, validates them, then switches latest as a
unit. A required API failure leaves the previous good report in place.
"""
import argparse
import concurrent.futures
import csv
import datetime as dt
import hashlib
import importlib.util
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from zoneinfo import ZoneInfo

for _pip, _mod in (("requests", "requests"),):
    if importlib.util.find_spec(_mod) is None:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", _pip])
import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import trade_analysis as A

BASE = "https://api.sleeper.app/v1"
STATS = "https://api.sleeper.com/stats/nba"
ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
UA = {"User-Agent": "Mozilla/5.0"}


def get_json(url, tries=3):
    for i in range(tries):
        try:
            resp = requests.get(url, headers=UA, timeout=45)
            resp.raise_for_status()
            return resp.json()
        except (requests.RequestException, ValueError) as e:
            if i + 1 == tries: raise RuntimeError(f"Cannot read {url}: {e}") from e
            time.sleep(.5 * (i+1))


def fetch_week(season, week):
    data = get_json(f"{STATS}/{season}/{week}?season_type=regular")
    if not isinstance(data, list): raise ValueError(f"Sleeper season {season}, week {week}: expected player-game list")
    return data


def scoring_hash(scoring):
    return hashlib.sha256(json.dumps(scoring, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def has_minutes(stats):
    # 2025's archived feed reports seconds played as `sp` without `min`.
    # A genuine DNP has neither positive minutes nor positive seconds.
    try: return float(stats.get("min") or 0) > 0 or float(stats.get("sp") or 0) > 0
    except (TypeError, ValueError): return False


def stat_score(stats, scoring):
    try:
        value = sum(float(w) * float(stats.get(k) or 0) for k, w in scoring.items())
    except (TypeError, ValueError) as e: raise ValueError("Bad scoring stat in Sleeper feed") from e
    if not math.isfinite(value): raise ValueError("Nonfinite scored game")
    return round(value, 2)


def dedup_game_rows(weeks):
    """Retain latest version per player/game and reject unidentifiable entries."""
    rows = {}; discarded = 0
    for week, source in sorted(weeks.items()):
        for e in source:
            p, s = e.get("player") or {}, e.get("stats") or {}
            if not str(e.get("player_id", "")).isdigit() or p.get("position") == "TEAM" or not has_minutes(s): continue
            if not e.get("game_id") or not e.get("date"):
                discarded += 1; continue
            key = (str(e["player_id"]), str(e["game_id"]))
            old = rows.get(key)
            if old is None or int(e.get("last_modified") or e.get("updated_at") or 0) > int(old.get("last_modified") or old.get("updated_at") or 0):
                rows[key] = e
    return list(rows.values()), discarded


def aggregate(rows, scoring):
    players = {}
    for e in rows:
        pid = str(e["player_id"]); fp = stat_score(e.get("stats") or {}, scoring)
        agg = players.setdefault(pid, {"n":0,"sum":0.0})
        agg["n"] += 1; agg["sum"] += fp
    for agg in players.values(): agg["sum"] = round(agg["sum"], 2)
    return players


def write_atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    try:
        temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)+"\n", encoding="utf-8")
        os.replace(temp, path)
    finally:
        if temp.exists(): temp.unlink()


def historical_baseline(season, scoring, cfg, state_dir, refresh=False):
    fingerprint = scoring_hash(scoring)
    path = state_dir / f"prior_{season}_{fingerprint[:16]}.json"
    old = None
    if path.is_file():
        try:
            candidate = json.loads(path.read_text(encoding="utf-8"))
            if candidate.get("season") == str(season) and candidate.get("scoring_hash") == fingerprint and candidate.get("complete") is True:
                old = candidate
        except (OSError, ValueError): pass
    if old and not refresh: return old
    maxweek = int(cfg.get("previous_season_max_weeks", 27))
    try:
        weeks = {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=7) as ex:
            jobs = {ex.submit(fetch_week, season, w):w for w in range(1, maxweek+1)}
            for job in concurrent.futures.as_completed(jobs): weeks[jobs[job]] = job.result()
        rows, discarded = dedup_game_rows(weeks)
        if not rows or discarded:
            raise ValueError(f"Prior-season baseline incomplete: {len(rows)} usable games; {discarded} unidentified player-games")
        dates = sorted({e["date"] for e in rows})
        result = {"schema":1, "season":str(season), "scoring_hash":fingerprint, "complete":True,
                  "fetched_utc":dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                  "first_date":dates[0], "last_date":dates[-1], "weeks_checked":maxweek,
                  "nonempty_weeks":[w for w in sorted(weeks) if weeks[w]],
                  "player_games":len(rows), "players":aggregate(rows, scoring),
                  "notes":"Completed previous regular season; minutes from min or sp (seconds played)."}
        write_atomic_json(path, result)
        return result
    except Exception as e:
        if old:
            print(f"Historical refresh failed; retaining labelled cached baseline: {e}", file=sys.stderr)
            old = dict(old); old["refresh_warning"] = str(e); return old
        raise RuntimeError(f"Cannot construct a complete previous-season baseline; report not updated: {e}") from e


def schedule_index(dates):
    """Index verified ESPN status by date, Sleeper-normalized team and opponent.

    A failed date, malformed matchup, duplicate key or missing completion flag
    is unknown, never assumed final. In-progress games are also excluded.
    """
    index, warnings = {}, []
    for date in sorted(set(dates)):
        try:
            result = get_json(f"{ESPN}?dates={date.replace('-', '')}&limit=60")
            if not isinstance(result, dict) or not isinstance(result.get("events"), list):
                raise ValueError("invalid ESPN scoreboard shape")
            if not result["events"]: warnings.append(f"ESPN returned no games for {date}")
            for event in result["events"]:
                comps = event.get("competitions") or []
                competitors = (comps[0].get("competitors") or []) if comps else []
                status = ((event.get("status") or {}).get("type") or {}).get("completed")
                if len(competitors) != 2 or not isinstance(status, bool): continue
                names = [A.ALIASES.get((c.get("team") or {}).get("abbreviation"), (c.get("team") or {}).get("abbreviation")) for c in competitors]
                if not all(names): continue
                for team, opp in ((names[0], names[1]), (names[1], names[0])):
                    key = (date, team, opp)
                    if key in index: index[key] = None
                    else: index[key] = status
        except Exception as e:
            warnings.append(f"Cannot verify ESPN game status on {date}: {type(e).__name__}")
    return index, warnings


def current_baseline(season, week, scoring):
    weeks = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        jobs = {ex.submit(fetch_week, season, w):w for w in range(1, week+1)}
        for job in concurrent.futures.as_completed(jobs): weeks[jobs[job]] = job.result()
    rows, discarded = dedup_game_rows(weeks)
    index, warnings = schedule_index([e["date"] for e in rows])
    final, live, unknown = [], 0, 0
    for e in rows:
        team = A.ALIASES.get(e.get("team"), e.get("team"))
        opp = A.ALIASES.get(e.get("opponent"), e.get("opponent"))
        is_final = index.get((e["date"], team, opp))
        if is_final is True: final.append(e)
        elif is_final is False: live += 1
        else: unknown += 1
    if discarded: warnings.append(f"{discarded} current player-games lacked an identifying date or game ID")
    if unknown: warnings.append(f"{unknown} player-games with unverified ESPN status were excluded")
    return {"season":str(season), "through_week":week, "player_games":len(final),
            "nba_games":len({str(e['game_id']) for e in final}),
            "live_player_games_excluded":live, "unknown_player_games_excluded":unknown + discarded,
            "last_final_date":max((e["date"] for e in final), default=None),
            "warnings":warnings, "players":aggregate(final, scoring)}


def collect_live(cfg):
    league_id = cfg["league_id"]
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        jobs = {"league":ex.submit(get_json,f"{BASE}/league/{league_id}"),
                "state":ex.submit(get_json,f"{BASE}/state/nba"),
                "users":ex.submit(get_json,f"{BASE}/league/{league_id}/users"),
                "rosters":ex.submit(get_json,f"{BASE}/league/{league_id}/rosters"),
                "players":ex.submit(get_json,f"{BASE}/players/nba")}
        result = {key:job.result() for key,job in jobs.items()}
    l, state = result["league"], result["state"]
    if not isinstance(l,dict) or not isinstance(state,dict) or not isinstance(result["players"],dict):
        raise ValueError("Sleeper league, NBA state or player metadata missing")
    if not isinstance(result["users"],list) or not isinstance(result["rosters"],list) or len(result["rosters"]) != int(l.get("total_rosters") or l.get("settings",{}).get("num_teams", 0)):
        raise ValueError("Sleeper returned an incomplete manager/roster list")
    if str(l.get("season")) != str(state.get("season")):
        raise ValueError("League season and NBA season do not match; refusing to mix statistics")
    if not l.get("scoring_settings") or not l.get("roster_positions"):
        raise ValueError("Missing live scoring settings or lineup positions")
    slots = [s for s in l["roster_positions"] if s not in {"BN", "IR", "TAXI"}]
    if not slots or any(s not in {*A.FIVE,"G","F","UTIL"} for s in slots) or len(slots) > 12:
        raise ValueError(f"Unsupported live starting slots: {slots}")
    result["slots"] = slots
    return result


def make_teams(live, prior, current, goals, cfg, asof_date):
    users = {str(u.get("user_id")):u for u in live["users"]}
    players = live["players"]; seen = set(); teams = []
    for r in sorted(live["rosters"], key=lambda a:int(a["roster_id"])):
        rid = int(r["roster_id"]); u = users.get(str(r.get("owner_id"))) or {}
        manager = u.get("display_name") or f"Roster {rid}"
        team_name = ((u.get("metadata") or {}).get("team_name") or "").strip() or manager
        reserve = {str(p) for p in (r.get("reserve") or [])}; taxi = {str(p) for p in (r.get("taxi") or [])}
        if reserve & taxi: raise ValueError(f"Roster {rid} has a player both on IR and taxi")
        ids = list(dict.fromkeys(str(p) for p in (r.get("players") or []) + (r.get("reserve") or []) + (r.get("taxi") or [])))
        roster = []
        for pid in ids:
            if pid in seen: raise ValueError(f"Player {pid} appears on multiple rosters")
            seen.add(pid)
            m = players.get(pid) or {}
            status = "taxi" if pid in taxi else "reserve" if pid in reserve else "active"
            est = A.estimate(prior["players"].get(pid), current["players"].get(pid), cfg)
            name = m.get("full_name") or " ".join(x for x in (m.get("first_name"),m.get("last_name")) if x) or f"Unknown player {pid}"
            p = {"id":pid, "name":name, "positions":A.positions(m), "nba_team":m.get("team"),
                 "roster_status":m.get("status"), "injury_status":m.get("injury_status"),
                 "injury_body_part":m.get("injury_body_part"), "injury_notes":m.get("injury_notes"),
                 "age":A.age_on(m.get("birth_date"), asof_date), "storage":status, **est}
            p["currently_usable"] = A.current_usable(p)
            roster.append(p)
        sett = r.get("settings") or {}
        wins, losses, ties = [int(sett.get(k,0) or 0) for k in ("wins","losses","ties")]
        completed = wins + losses + ties
        pts = float(sett.get("fpts") or 0) + float(sett.get("fpts_decimal") or 0)/100
        teams.append({"roster_id":rid, "manager":manager, "team_name":team_name, "players":roster,
                      "wins":wins, "losses":losses, "ties":ties, "completed_weeks":completed,
                      "points_for":round(pts,2), "points_per_completed_week":round(pts/completed,2) if completed else None})
    A.apply_overrides(teams, goals)
    threshold = A.league_benchmarks(teams)
    for t in teams: t["analysis"] = A.assess_depth(t, live["slots"], threshold, cfg)
    A.assign_profiles(teams, cfg); A.attach_trade_fits(teams)
    return teams, threshold


def validate_report(report):
    teams = report.get("teams") or []
    if len(teams) != report["league"]["team_count"]: raise ValueError("Report team count does not match league")
    if not teams: raise ValueError("No teams")
    for t in teams:
        for key in ("current","hypothetical"):
            assignment = t["analysis"][key]
            ids = assignment["ids"]
            if len(ids) != len(set(ids)) or len(ids) != assignment["filled"]:
                raise ValueError(f"Repeated player in roster {t['roster_id']} {key} assignment")
            if assignment["filled"] > len(report["league"]["slots"]): raise ValueError("Too many assigned players")
        if t["profile_rank"] is not None and not t["analysis"]["hypothetical"]["complete"]:
            raise ValueError("A roster without nine known positions was ranked")


def switch_latest(staged, latest):
    """Replace whole directory; restore previous directory if switch fails."""
    backup = latest.with_name(".latest-previous")
    if backup.exists(): raise RuntimeError(f"Resolve leftover prior-report backup before updating: {backup}")
    had_old = latest.exists()
    try:
        if had_old: os.replace(latest, backup)
        try: os.replace(staged, latest)
        except Exception:
            if had_old: os.replace(backup, latest)
            raise
        if had_old:
            try: shutil.rmtree(backup)
            except OSError as e:
                # The new directory is already committed. Do not falsely report
                # failure and claim the old latest was preserved.
                print(f"Warning: remove old report backup {backup} before the next refresh: {e}", file=sys.stderr)
    except Exception: raise


def build_report(cfg, goals, state_dir, refresh=False):
    now_utc = dt.datetime.now(dt.timezone.utc)
    now_et = now_utc.astimezone(ZoneInfo(cfg.get("timezone", "America/New_York")))
    live = collect_live(cfg)
    state, league = live["state"], live["league"]
    season, prior_season = str(state["season"]), str(state.get("previous_season") or int(state["season"])-1)
    current_week = max(int(state.get("week") or 1), int(state.get("display_week") or 1))
    scoring = league["scoring_settings"]
    prior = historical_baseline(prior_season, scoring, cfg, state_dir, refresh)
    current = current_baseline(season, current_week, scoring)
    teams, thresholds = make_teams(live, prior, current, goals, cfg, now_et.date())
    # Label time at the END of the live fetch, not just when it started.
    finished = dt.datetime.now(dt.timezone.utc)
    report = {"schema":"toilet-bowl-trade-map-v1", "as_of_utc":finished.isoformat(timespec="seconds"),
              "as_of_et":finished.astimezone(ZoneInfo(cfg.get("timezone", "America/New_York"))).isoformat(timespec="seconds"),
              "fetch_started_utc":now_utc.isoformat(timespec="seconds"),
              "league":{"id":cfg["league_id"], "name":league.get("name") or cfg["league_name"],
                        "season":season, "week":current_week, "team_count":len(teams),
                        "current_week_completed":int(league.get("settings",{}).get("last_scored_leg") or 0) >= current_week,
                        "slots":live["slots"], "playoff_teams":league.get("settings",{}).get("playoff_teams"),
                        "scoring_hash":scoring_hash(scoring)},
              "historical":{"season":prior_season, "fetched_utc":prior["fetched_utc"], "first_date":prior["first_date"],
                            "last_date":prior["last_date"], "player_games":prior["player_games"],
                            "refresh_warning":prior.get("refresh_warning")},
              "current_games":{k:v for k,v in current.items() if k != "players"},
              "thresholds":thresholds, "teams":teams,
              "method":{"prior_weight_cap":cfg.get("previous_season_weight_cap", 12),
                        "spare_marginal_loss_fp":cfg.get("spare_marginal_loss_fp", 3.0),
                        "goal_source":"Public neutral league-wide modeling only."}}
    return report
