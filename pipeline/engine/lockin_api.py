#!/usr/bin/env python3
"""Read Sleeper NBA Lock-In selections from the undocumented matchup_legs_raw query.

The public REST /matchups/{week} points are NOT reliable Lock-In totals in The
Toilet Bowl. This read-only GraphQL field maps fantasy player ID -> NBA game ID.
It matches known in-progress locks. In one user-reported Week 2 control, a
manually locked final game appeared in the map while two automatic defaults did
not. That is promising case evidence, not an independent click log or proof the
pattern holds universally. A null map contains no entries, but does not by itself
prove no manual choice. Missing/invalid/partial responses raise LockDataError
instead of being treated as an empty map. The undocumented endpoint may change
or require authentication.

Use `python3 manager_activity/lockin_api.py --week 2` for a live, read-only view.
Values are computed from Sleeper's per-game stat feed using the league settings;
a missing game score is unknown, never assumed zero.
"""
import argparse
import datetime as dt
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import json
import os
import sys
import requests

ENDPOINTS = ("https://sleeper.app/graphql", "https://api.sleeper.app/graphql")
REST = "https://api.sleeper.app/v1"
HEADERS = {"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
QUERY = """query LockInLegs($league_id: Snowflake!, $round: Int!) {
  matchup_legs_raw(league_id: $league_id, round: $round) {
    league_id roster_id matchup_id round leg points custom_points
    starters starters_games
  }
}"""


class LockDataError(RuntimeError):
    """Lock records are unavailable or incomplete; do not infer zero locks."""


def parse_response(payload, week, expected_rosters=None):
    """Validate and normalise a full league's raw response.

    Requires an explicit starters_games field on every returned roster. The field
    may be JSON null (no game entries) or an object mapping IDs
    to IDs. GraphQL errors or omitted rows/fields are treated as unavailable.
    """
    if not isinstance(payload, dict) or payload.get("errors"):
        raise LockDataError("GraphQL returned errors or invalid JSON")
    data = payload.get("data")
    rows = data.get("matchup_legs_raw") if isinstance(data, dict) else None
    if not isinstance(rows, list) or not rows:
        raise LockDataError("no matchup rows returned")
    result = {}
    for row in rows:
        if not isinstance(row, dict) or "roster_id" not in row or "starters_games" not in row:
            raise LockDataError("matchup row is missing lock fields")
        try:
            rid = int(row["roster_id"])
            rd = int(row.get("round"))
        except (TypeError, ValueError):
            raise LockDataError("invalid roster or round")
        if rid <= 0 or rid in result or rd != int(week):
            raise LockDataError("duplicate/invalid roster or incorrect week")
        raw_map = row["starters_games"]
        if raw_map is not None and not isinstance(raw_map, dict):
            raise LockDataError("invalid selected-game mapping")
        locks = {}
        for pid, gid in (raw_map or {}).items():
            if not str(pid).isdigit() or not str(gid or "").isdigit():
                raise LockDataError("invalid player/game ID in selected-game mapping")
            locks[str(pid)] = str(gid)
        starters = row.get("starters")
        if starters is not None and not isinstance(starters, list):
            raise LockDataError("invalid starting-lineup list")
        val = row.get("points")
        if val is not None:
            try:
                val = float(val)
                if not (-1e9 < val < 1e9): raise ValueError()
                val = round(val, 2)  # GraphQL returns binary floats, e.g. 156.4499969
            except (TypeError, ValueError):
                raise LockDataError("invalid finalized score")
        custom = row.get("custom_points")
        if custom is not None:
            try:
                custom = float(custom)
                if not (-1e9 < custom < 1e9): raise ValueError()
                custom = round(custom, 2)
            except (TypeError, ValueError):
                raise LockDataError("invalid matchup adjustment")
        result[rid] = dict(roster_id=rid, matchup_id=row.get("matchup_id"), week=rd,
                           points_final=val, custom_points=custom, starters=starters, locks=locks)
    if expected_rosters is not None and set(result) != {int(x) for x in expected_rosters}:
        raise LockDataError("partial or unexpected roster coverage")
    return result


def fetch_raw(league_id, week, expected_rosters=None, timeout=15, post=None):
    """Fetch once from each safe, unauthenticated endpoint if needed; never write."""
    if not str(league_id).isdigit() or not isinstance(week, int) or week < 1:
        raise ValueError("valid numeric league ID and positive integer week required")
    post = post or requests.post
    failures = []
    for endpoint in ENDPOINTS:
        try:
            r = post(endpoint, json={"query": QUERY, "variables": {"league_id": str(league_id), "round": week}},
                     headers=HEADERS, timeout=timeout)
            r.raise_for_status()
            return parse_response(r.json(), week, expected_rosters)
        except (requests.RequestException, ValueError, LockDataError) as e:
            failures.append(type(e).__name__ + ": " + str(e)[:120])
    raise LockDataError("cannot retrieve valid lock selections (" + "; ".join(failures) + ")")


def score_index(entries, scoring):
    """Map (player ID, game ID) to points and date from supplied game stats.

    Only an actual positive-minute game establishes a score. Duplicate rows with
    conflicting scores are marked unknown. This function does no network I/O.
    """
    if not isinstance(entries, list) or not isinstance(scoring, dict):
        raise LockDataError("game stats or scoring settings unavailable")
    out = {}
    for e in entries:
        if not isinstance(e, dict): continue
        pid, gid = str(e.get("player_id") or ""), str(e.get("game_id") or "")
        if not pid.isdigit() or not gid.isdigit() or (e.get("player") or {}).get("position") == "TEAM": continue
        stats = e.get("stats")
        if not isinstance(stats, dict): continue
        try:
            if Decimal(str(stats.get("min") or 0)) <= 0: continue
            value = sum((Decimal(str(w)) * Decimal(str(stats.get(k, 0) or 0)) for k, w in scoring.items()), Decimal(0))
            value = float(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
        except (InvalidOperation, ValueError, TypeError):
            continue
        key = (pid, gid); entry = dict(score=value, date=e.get("date"))
        if key in out and out[key] != entry: out[key] = None
        else: out[key] = entry
    return out


def resolve_locks(leg, game_index):
    """Return all game selections and their points; total is None if any are unknown."""
    if not isinstance(leg, dict) or not isinstance(leg.get("locks"), dict):
        raise LockDataError("missing validated selection map")
    details = []
    for pid, gid in sorted(leg["locks"].items()):
        game = game_index.get((str(pid), str(gid)))
        details.append(dict(player_id=str(pid), game_id=str(gid),
                            score=game.get("score") if isinstance(game, dict) else None,
                            date=game.get("date") if isinstance(game, dict) else None))
    complete = all(x["score"] is not None for x in details)
    return dict(count=len(details), games=details,
                locked_total=round(sum(x["score"] for x in details), 2) if complete else None,
                unresolved=[x["player_id"] for x in details if x["score"] is None])


def fetch_game_index(season, week, scoring, get=None, timeout=30):
    get = get or requests.get
    try:
        r = get(f"https://api.sleeper.com/stats/nba/{season}/{week}?season_type=regular", headers=HEADERS, timeout=timeout)
        r.raise_for_status(); return score_index(r.json(), scoring)
    except (requests.RequestException, ValueError) as e:
        raise LockDataError("could not retrieve game stats: " + str(e)[:150])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--week", type=int, help="Sleeper week; defaults to current week")
    parser.add_argument("--roster", type=int, help="show one roster instead of the whole league")
    parser.add_argument("--json", action="store_true", help="output a structured JSON snapshot")
    args = parser.parse_args()
    cfg = json.load(open(os.path.join(os.path.dirname(__file__), "..", "roster_of_week", "config.json")))
    league_id = cfg["league_id"]
    def get(url):
        r = requests.get(url, headers=HEADERS, timeout=30); r.raise_for_status(); return r.json()
    state = get(f"{REST}/state/nba"); season = str(state["season"]); week = args.week or int(state["week"])
    league = get(f"{REST}/league/{league_id}"); rosters = get(f"{REST}/league/{league_id}/rosters")
    users = {u["user_id"]: u for u in get(f"{REST}/league/{league_id}/users")}
    players = get(f"{REST}/players/nba")
    legs = fetch_raw(league_id, week, expected_rosters={r["roster_id"] for r in rosters})
    games = fetch_game_index(season, week, league["scoring_settings"])
    teams = []
    for roster in rosters:
        rid = roster["roster_id"]
        if args.roster is not None and rid != args.roster: continue
        resolved = resolve_locks(legs[rid], games); user = users.get(roster["owner_id"]) or {}
        for x in resolved["games"]:
            p = players.get(x["player_id"]) or {}
            x["name"] = (str(p.get("first_name") or "") + " " + str(p.get("last_name") or "")).strip() or x["player_id"]
        teams.append(dict(roster_id=rid, manager=user.get("display_name") or str(rid),
                          team=(user.get("metadata") or {}).get("team_name") or user.get("display_name") or str(rid),
                          points_final=legs[rid]["points_final"], **resolved))
    out = dict(league_id=league_id, season=season, week=week,
               observed_at=dt.datetime.now(dt.timezone.utc).isoformat(), teams=sorted(teams, key=lambda x:x["roster_id"]))
    if args.json: print(json.dumps(out, indent=2, ensure_ascii=False)); return
    print(f"Week {week} recorded player/game entries (API observation {out['observed_at']}; click times not exposed)")
    for x in out["teams"]:
        total = "unavailable" if x["locked_total"] is None else f"{x['locked_total']:.2f}"
        print(f"{x['manager']}: {x['count']} game entries, mapped-game point sum {total}")
        if x['points_final'] is not None:
            print(f"  Final matchup total including automatic defaults: {x['points_final']:.2f}")
        for g in x["games"]:
            s = "score unavailable" if g["score"] is None else f"{g['score']:.2f}"
            print(f"  {g['name']}: {s} ({g['date'] or 'date unavailable'}; game {g['game_id']})")
    print("One user-reported test showed a manual final-game lock mapped and two automatic defaults absent; this is not proof of the pattern for all cases. The field exposes no explicit lock type or click time. Missing stats are not zero. Mapped-game sums may exclude trade adjustments; confirm discrepancies in the app.")


if __name__ == "__main__":
    try:
        main()
    except (LockDataError, requests.RequestException) as e:
        print("Lock-in data unavailable:", e, file=sys.stderr); sys.exit(2)
