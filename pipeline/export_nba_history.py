#!/usr/bin/env python3
"""Export static verified (1996-97..2025-26) and estimated (1979-80..1995-96)
NBA Historical Fantasy Records from the compiled workbook into public/data/.
"""
import datetime as dt
import json
from pathlib import Path
import openpyxl

PIPE_DIR = Path(__file__).resolve().parent
XLSX = PIPE_DIR / "data" / "Toilet_Bowl_Historical_Records.xlsx"
DATA_DIR = PIPE_DIR.parent / "public" / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)


def rnum(v, nd=2):
    if v is None or v == "":
        return None
    f = float(v)
    return round(f, nd)


def rint(v):
    if v is None or v == "":
        return None
    return int(round(float(v)))


def iso_date(v):
    if isinstance(v, (dt.datetime, dt.date)):
        return v.date().isoformat() if isinstance(v, dt.datetime) else v.isoformat()
    return str(v) if v is not None else ""


def main():
    wb = openpyxl.load_workbook(XLSX, read_only=True, data_only=True)

    # 1. Scoring & Notes
    ws_notes = wb["Scoring & Notes"]
    scoring_weights = []
    notes_verified = []
    notes_best = []
    notes_estimated = []
    section = "verified"
    for r in ws_notes.iter_rows(values_only=True):
        if not any(r):
            continue
        label = str(r[0] or "").strip()
        val = r[1] if len(r) > 1 else None
        if label == "SCORING WEIGHTS":
            section = "weights"
            continue
        if label == "DELIVERY & VERIFICATION":
            section = "delivery"
            continue
        if label == "BEST PLAYERS METHOD":
            section = "best"
            continue
        if label.startswith("ESTIMATED ERA METHOD"):
            section = "estimated"
            continue
        if section == "weights" and val is not None:
            if str(val).strip() == "Fantasy points awarded per stat":
                continue
            try:
                scoring_weights.append({"stat": label, "weight": float(val)})
            except (TypeError, ValueError):
                notes_verified.append({"topic": label, "detail": str(val)})
        elif section == "verified" and val is not None:
            notes_verified.append({"topic": label, "detail": str(val)})
        elif section == "best" and val is not None:
            notes_best.append({"topic": label, "detail": str(val)})
        elif section == "estimated" and val is not None:
            notes_estimated.append({"topic": label, "detail": str(val)})

    # 2. All-Time Seasons (250 rows)
    all_time_seasons = []
    for i, r in enumerate(wb["All-Time Seasons"].iter_rows(values_only=True)):
        if i == 0 or len(r) < 7 or not r[1]:
            continue
        all_time_seasons.append({
            "rank": rint(r[0]),
            "player": str(r[1]),
            "season": str(r[2]),
            "fp": rnum(r[3]),
            "ppg": rnum(r[4]),
            "gp": rint(r[5]),
            "nba_id": rint(r[6]),
        })

    # 3. All-Time Games (1,000 rows)
    all_time_games = []
    for i, r in enumerate(wb["All-Time Games"].iter_rows(values_only=True)):
        if i == 0 or len(r) < 24 or not r[1]:
            continue
        all_time_games.append({
            "rank": rint(r[0]),
            "player": str(r[1]),
            "date": iso_date(r[2]),
            "season": str(r[3]),
            "team": str(r[4]),
            "opp": str(r[5]),
            "fp": rnum(r[6]),
            "pts": rint(r[7]),
            "reb": rint(r[8]),
            "ast": rint(r[9]),
            "stl": rint(r[10]),
            "blk": rint(r[11]),
            "to": rint(r[12]),
            "pm": rint(r[13]),
            "fgm": rint(r[14]),
            "fga": rint(r[15]),
            "tpm": rint(r[16]),
            "ftm": rint(r[17]),
            "fta": rint(r[18]),
            "pf": rint(r[19]),
            "tf": rint(r[20]),
            "ff": rint(r[21]),
            "src": str(r[22] or ""),
            "pm_src": str(r[23] or ""),
        })

    # 4. Career Leaders (250 rows)
    career_leaders = []
    for i, r in enumerate(wb["Career Leaders"].iter_rows(values_only=True)):
        if i == 0 or len(r) < 9 or not r[1]:
            continue
        career_leaders.append({
            "rank": rint(r[0]),
            "player": str(r[1]),
            "fp": rnum(r[2]),
            "ppg": rnum(r[3]),
            "gp": rint(r[4]),
            "first": str(r[5]),
            "last": str(r[6]),
            "seasons": rint(r[7]),
            "coverage": str(r[8]),
        })

    # 5. Best Players (1,203 rows)
    best_players = []
    for i, r in enumerate(wb["Best Players"].iter_rows(values_only=True)):
        if i == 0 or len(r) < 21 or not r[1]:
            continue
        best_players.append({
            "prime_rank": rint(r[0]),
            "player": str(r[1]),
            "window": str(r[2] or ""),
            "avg_rank": rnum(r[3], 2),
            "prime_ppg": rnum(r[4]),
            "prime_gp": rint(r[5]),
            "best_rank": rint(r[6]),
            "best_season": str(r[7] or ""),
            "qual_ppg_rank": rint(r[8]),
            "career_ppg": rnum(r[9]),
            "career_rank": rint(r[10]),
            "coverage": str(r[11] or ""),
            "prime_fp": rnum(r[12]),
            "avail": rnum(r[13], 3),
            "career_fp": rnum(r[14]),
            "career_gp": rint(r[15]),
            "best_fp": rnum(r[20]),
        })

    # 6. Season Leaders (7,500 rows: compact tuple [season, rank, player, fp, ppg, gp])
    season_leaders = []
    seasons_list = []
    seen_seasons = set()
    for i, r in enumerate(wb["Season Leaders"].iter_rows(values_only=True)):
        if i == 0 or len(r) < 6 or not r[0]:
            continue
        sn = str(r[0])
        if sn not in seen_seasons:
            seen_seasons.add(sn)
            seasons_list.append(sn)
        season_leaders.append([sn, rint(r[1]), str(r[2]), rnum(r[3]), rnum(r[4]), rint(r[5])])

    verified_out = {
        "title": "The Toilet Bowl — Historical NBA Fantasy Records (1996–97 to 2025–26)",
        "era": "1996–97 to 2025–26 (30 completed seasons · Verified NBA + PBP + Sleeper data)",
        "seasons": seasons_list,
        "scoring_weights": scoring_weights,
        "notes_verified": notes_verified,
        "notes_best": notes_best,
        "all_time_seasons": all_time_seasons,
        "all_time_games": all_time_games,
        "career_leaders": career_leaders,
        "best_players": best_players,
        "season_leaders": season_leaders,
    }
    p1 = DATA_DIR / "nba_history_verified.json"
    p1.write_text(json.dumps(verified_out, ensure_ascii=False, separators=(",", ":")), encoding="utf8")

    # 7. 1979-96 Estimated Era (5,000 rows split cleanly by board)
    est_seasons_list = []
    seen_est = set()
    est_season = []
    est_all_time = []
    est_career = []
    est_prime = []
    for i, r in enumerate(wb["1979-96 Estimated"].iter_rows(values_only=True)):
        if i <= 4 or len(r) < 13 or not r[0]:
            continue
        board = str(r[0])
        if board == "Season":
            sn = str(r[1])
            if sn not in seen_est:
                seen_est.add(sn)
                est_seasons_list.append(sn)
            est_season.append([
                sn, rint(r[2]), str(r[3]), rnum(r[4]), rnum(r[5]), rint(r[6]),
                rnum(r[8], 0), rnum(r[9], 2), rnum(r[10], 2), rnum(r[11], 2), rnum(r[12], 2),
            ])
        else:
            row_obj = {
                "window": str(r[1]),
                "rank": rint(r[2]),
                "player": str(r[3]),
                "fp": rnum(r[4]),
                "ppg": rnum(r[5]),
                "gp": rint(r[6]),
                "avg_rank": rnum(r[7], 2),
                "est_pm": rnum(r[8], 0),
                "est_tf": rnum(r[9], 2),
                "est_ff": rnum(r[10], 2),
                "obs_box_fp": rnum(r[11], 2),
                "est_foul_pen": rnum(r[12], 2),
            }
            if board == "All-Time Season":
                est_all_time.append(row_obj)
            elif board == "Career":
                est_career.append(row_obj)
            elif board == "Prime":
                est_prime.append(row_obj)

    est_out = {
        "title": "Estimated Era — 1979–80 to 1995–96 (Pre-Play-by-Play Modeled Estimates)",
        "banner_warning": (
            "IMPORTANT — ESTIMATED ERA (1995–96 & EARLIER): Play-by-play +/-, technical fouls, and flagrant fouls "
            "are missing from official NBA box scores prior to 1996–97. Observed box-score stats (FGM, FGA, 3PM, FTM, FTA, REB, AST, STL, BLK, TO, PF) "
            "are preserved as-is; missing +/- is predicted via Ridge regression (constrained to 5 × official team margin) and technical/flagrant fouls "
            "are estimated using per-36 rates (flagrant fouls = 0 before 1990–91). Career and prime totals reflect the 1979–96 estimated window only (pre-1979 careers truncated)."
        ),
        "coverage": "17,168 NBA games · 348,556 player appearances · 1,367 players · 134 source-discrepant games excluded",
        "seasons": est_seasons_list,
        "notes": notes_estimated,
        "season_leaders": est_season,
        "all_time_seasons": est_all_time,
        "career_leaders": est_career,
        "prime_leaders": est_prime,
    }
    p2 = DATA_DIR / "nba_history_estimated.json"
    p2.write_text(json.dumps(est_out, ensure_ascii=False, separators=(",", ":")), encoding="utf8")

    print(f"Wrote {p1} ({p1.stat().st_size / 1024:.1f} KB)")
    print(f"Wrote {p2} ({p2.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
