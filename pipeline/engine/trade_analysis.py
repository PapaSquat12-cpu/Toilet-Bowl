"""Pure analysis for the trade-planning report. Never calls an API.

The output is deliberately a discussion aid, not a dynasty trade value chart.
A player is assigned to at most one actual starting slot by an exact DP.
Single-position depth counts may overlap and must never be added together.
"""
import datetime as dt
import math
import statistics

FIVE = ("PG", "SG", "SF", "PF", "C")
ALIASES = {"GS": "GSW", "NO": "NOP", "NY": "NYK", "SA": "SAS", "UTAH": "UTA", "WSH": "WAS"}


def positions(meta):
    raw = meta.get("fantasy_positions") or ([meta["position"]] if meta.get("position") else [])
    # A generic G/F by itself supports the flexible G/F slot, not automatically
    # both specific positions. Unknown position still permits UTIL.
    return sorted({str(x).upper() for x in raw if str(x).upper() in {*FIVE, "G", "F"}})


def allows(p, slot):
    pos = set(p.get("positions") or [])
    if slot == "UTIL": return True
    if slot == "G": return bool(pos & {"PG", "SG", "G"})
    if slot == "F": return bool(pos & {"SF", "PF", "F"})
    return slot in pos


def age_on(raw, asof):
    try:
        born = dt.date.fromisoformat(raw)
        if born > asof: return None
        age = asof.year - born.year - ((asof.month, asof.day) < (born.month, born.day))
        return age if 16 <= age <= 70 else None
    except (ValueError, TypeError):
        return None


def estimate(prior, current, cfg):
    """Blend final current games with a capped prior-season average.

    Missing history is unknown, not a zero. A current-only one-game estimate is
    permitted but explicitly low confidence. Historical one-to-four-game-only
    players are unknown rather than falsely precise. The value is not a weekly
    projection, ceiling, injury-adjusted projection or dynasty trade value.
    """
    prior, current = prior or {}, current or {}
    pn, cn = int(prior.get("n", 0)), int(current.get("n", 0))
    if pn < 0 or cn < 0: raise ValueError("negative sample size")
    if not cn and pn < int(cfg.get("minimum_prior_games_without_current", 5)):
        return {"value": None, "prior_n": pn, "current_n": cn, "prior_avg": None if not pn else round(float(prior["sum"]) / pn, 2),
                "current_avg": None, "confidence": "unknown"}
    prior_avg = float(prior["sum"]) / pn if pn else None
    current_avg = float(current["sum"]) / cn if cn else None
    weight = min(pn, int(cfg.get("previous_season_weight_cap", 12)))
    denom = weight + cn
    value = ((prior_avg or 0) * weight + float(current.get("sum", 0))) / denom if denom else None
    if value is not None and not math.isfinite(value): raise ValueError("nonfinite player estimate")
    # Confidence describes sample coverage only. It says nothing about roles,
    # health, future growth or accuracy of the historical proxy.
    confidence = "high" if pn >= 30 or cn >= 12 else "medium" if pn >= 10 or cn >= 5 else "low"
    if cn == 0 and confidence == "high": confidence = "medium"  # no current-season game
    return {"value": None if value is None else round(value, 2), "prior_n": pn, "current_n": cn,
            "prior_avg": None if prior_avg is None else round(prior_avg, 2),
            "current_avg": None if current_avg is None else round(current_avg, 2), "confidence": confidence}


def current_usable(p):
    """Conservative snapshot proxy; 'Out' can be a one-game designation."""
    if p.get("storage") != "active": return False
    if not p.get("nba_team") or str(p.get("nba_team")).upper() == "FA": return False
    if str(p.get("roster_status") or "").upper() in {"FA", "SUS", "SUSP", "SUSPENDED", "NA", "OUT", "DNR"}: return False
    if str(p.get("injury_status") or "").upper() in {"OUT", "IR", "SUS", "SUSPENDED", "DOUBTFUL", "DNR"}: return False
    return True


def optimistic_usable(p):
    # This is intentionally a *health hypothetical*, not a prediction that an
    # Out/IR player is returning. A taxi or unsigned player is not included.
    return p.get("storage") != "taxi" and bool(p.get("nba_team")) and str(p.get("nba_team")).upper() != "FA"


def best_assignment(players, slots):
    """Exact DP over occupied slot masks; no player may occupy two slots.

    If a complete valued lineup cannot be built, return the best maximum-slot
    partial assignment, explicitly marked incomplete. Unknown values are not 0.
    """
    pool = sorted((p for p in players if p.get("value") is not None), key=lambda p: str(p["id"]))
    states = {0: (0.0, ())}
    for pi, player in enumerate(pool):
        score = float(player["value"])
        if not math.isfinite(score): raise ValueError("invalid player value")
        nxt = dict(states)
        for mask, (total, chosen) in states.items():
            for si, slot in enumerate(slots):
                bit = 1 << si
                if mask & bit or not allows(player, slot): continue
                newmask, value = mask | bit, total + score
                prev = nxt.get(newmask)
                if prev is None or value > prev[0] + 1e-9:
                    nxt[newmask] = (value, chosen + ((si, pi),))
        states = nxt
    full = (1 << len(slots)) - 1
    mask = full if full in states else max(states, key=lambda k: (k.bit_count(), states[k][0]))
    score, picks = states[mask]
    rows = [{"slot": slots[si], "id": pool[pi]["id"], "name": pool[pi]["name"],
             "positions": pool[pi].get("positions", []), "value": pool[pi]["value"],
             "age": pool[pi].get("age"), "confidence": pool[pi].get("confidence", "unknown"),
             "injury_status": pool[pi].get("injury_status"), "storage": pool[pi].get("storage")}
            for si, pi in sorted(picks)]
    return {"complete": mask == full, "filled": mask.bit_count(), "slots": len(slots),
            "total": round(score, 2), "rows": rows, "ids": [p["id"] for p in rows]}


def league_benchmarks(teams):
    """Approximate rostered-player starter cut lines; *not* a value model.

    Position overlaps mean these are independent reference bands. The 12th
    eligible PG/SG/SF/PF and 24th eligible C approximate one/two per team.
    Actual assignments elsewhere are computed uniquely. All current-eligible
    known players are included, not inferred/injured/taxi players.
    """
    nteams = len(teams)
    available = [p for t in teams for p in t["players"] if current_usable(p) and p.get("value") is not None]
    result = {}
    for pos in FIVE:
        values = sorted((p["value"] for p in available if pos in p.get("positions", [])), reverse=True)
        desired = nteams * (2 if pos == "C" else 1)
        result[pos] = {"available_rated": len(values), "rank": desired,
                       "value": round(values[desired - 1], 2) if len(values) >= desired else None}
    return result


def _qualifies_spare(p, loss, pos, thresholds, cfg):
    benchmark = thresholds[pos]["value"]
    floor = max(float(cfg.get("discussion_candidate_minimum_fp", 12)), (benchmark or 0) * 0.70)
    return (p.get("value") is not None and p["value"] >= floor and
            loss is not None and loss <= float(cfg.get("spare_marginal_loss_fp", 3.0)))


def assess_depth(team, slots, thresholds, cfg):
    """Classify need/surplus cautiously, using available unique-player slots."""
    available = [p for p in team["players"] if current_usable(p)]
    rated = [p for p in available if p.get("value") is not None]
    current = best_assignment(available, slots)
    hypothetical = best_assignment([p for p in team["players"] if optimistic_usable(p)], slots)
    ids = set(current["ids"])
    # Removing an unselected player has exactly zero impact. Recalculate when
    # a selected player is removed; never infer an exchange from slot counts.
    losses = {}
    for p in rated:
        if not current["complete"]: losses[p["id"]] = None
        elif p["id"] not in ids: losses[p["id"]] = 0.0
        else:
            without = best_assignment([q for q in rated if q["id"] != p["id"]], slots)
            losses[p["id"]] = round(max(0.0, current["total"] - without["total"]), 2) if without["complete"] else None
    # Capacity check uses every physically eligible player, even if their
    # production is unknown: missing stats are not an empty roster slot.
    capacity_pool = [dict(p, value=1.0) for p in available]
    capacity = best_assignment(capacity_pool, slots)
    flex_repairs = {}
    if not capacity["complete"] and len(available) >= len(slots):
        for group, eligible in (("G", ["PG", "SG"]), ("F", ["SF", "PF"]), ("C", ["C"])):
            hypothetical_add = {"id":f"__coverage_{group}__", "name":"hypothetical", "positions":eligible, "value":1.0}
            repair = best_assignment(capacity_pool + [hypothetical_add], slots)
            flex_repairs[group] = repair["filled"] > capacity["filled"]
    else:
        flex_repairs = {"G":False, "F":False, "C":False}
    depth = {}
    for pos in FIVE:
        all_eligible = [p for p in available if pos in p["positions"]]
        known = sorted((p for p in all_eligible if p.get("value") is not None), key=lambda p:(-p["value"], p["name"]))
        unknown = [p for p in all_eligible if p.get("value") is None]
        need_count = 2 if pos == "C" else 1
        benchmark = thresholds[pos]["value"]
        weakest = known[need_count - 1]["value"] if len(known) >= need_count else None
        candidates = [dict(id=p["id"], name=p["name"], value=p["value"], age=p.get("age"),
                           confidence=p.get("confidence"), loss=losses[p["id"]], positions=p["positions"])
                      for p in known if _qualifies_spare(p, losses[p["id"]], pos, thresholds, cfg)]
        candidates.sort(key=lambda p:(p["loss"], -p["value"], p["name"]))
        # Incomplete numeric history is uncertainty, not evidence of weakness.
        if len(all_eligible) < need_count:
            label, reason, priority = "NEED", "Only %d currently available for %d required %s slot%s." % (len(all_eligible), need_count, pos, "s" if need_count != 1 else ""), 8.0 + need_count - len(all_eligible)
        elif len(known) < need_count:
            label, reason, priority = "UNCERTAIN", "Depth has unvalued players; evidence is incomplete.", 0.0
        elif benchmark is not None and weakest < benchmark - 1.5 and not unknown:
            gap = round(benchmark - weakest, 1)
            label, reason, priority = "NEED", f"Starter depth trails the independent league reference by {gap:.1f} historical FP/game.", 3.0 + min(gap, 15)/5
        elif candidates and len(known) > need_count:
            label, reason, priority = "EXCESS", "At least one rated player has a low removal impact in a nine-slot assignment.", 0.0
        elif len(all_eligible) == need_count:
            label, reason, priority = "THIN", "Meets the minimum, but has no same-position available cover.", 1.0
        else:
            label, reason, priority = "BALANCED", "No strong immediate imbalance detected in this snapshot.", 0.0
        # Unknown players can affect BOTH the apparent need and apparent excess;
        # preserve their names and avoid an unqualified weak-starter assertion.
        depth[pos] = {"position": pos, "label": label, "reason": reason, "priority": priority,
                      "available_count": len(all_eligible), "known_count": len(known), "unknown_names": [p["name"] for p in unknown],
                      "league_reference": benchmark, "need_slots": need_count,
                      "weakest_required": weakest,
                      "leaders": [dict(name=p["name"], id=p["id"], value=p["value"], age=p.get("age"), confidence=p.get("confidence")) for p in known[:max(2, need_count)]],
                      "candidates": candidates[:5]}
    # A pair of strong SF/PF players can fill the two named positions but not
    # the third F slot. Detect these shared-flex shortages with actual matching,
    # and let either position supply a group need. Groups overlap the specific
    # labels and may NEVER be added to them as separate people.
    for group, members in (("G", ("PG", "SG")), ("F", ("SF", "PF"))):
        all_eligible = [p for p in available if set(p["positions"]) & set(members)]
        known = sorted((p for p in all_eligible if p.get("value") is not None), key=lambda p:(-p["value"],p["name"]))
        unknown_group = [p for p in all_eligible if p.get("value") is None]
        candidates = [dict(id=p["id"], name=p["name"], value=p["value"], age=p.get("age"),
                           confidence=p.get("confidence"), loss=losses[p["id"]], positions=p["positions"])
                      for p in known if any(_qualifies_spare(p, losses[p["id"]], pos, thresholds, cfg)
                                            for pos in members if pos in p["positions"])]
        candidates.sort(key=lambda p:(p["loss"], -p["value"], p["name"]))
        if flex_repairs[group]:
            label, reason, priority = "NEED", f"A {group}-eligible addition can fill an otherwise unfillable nine-slot lineup.", 10.0
        elif candidates and len(known) > 3:
            label, reason, priority = "EXCESS", f"{group} depth contains a rated low-removal-impact player.", 0.0
        elif len(all_eligible) == 3:
            label, reason, priority = "THIN", f"Exactly three currently available players for three {group}-group starting slots.", 1.0
        else:
            label, reason, priority = "BALANCED", "No strong flexible-slot imbalance detected in this snapshot.", 0.0
        depth[group] = {"position":group, "label":label, "reason":reason, "priority":priority,
                        "available_count":len(all_eligible), "known_count":len(known),
                        "unknown_names":[p["name"] for p in unknown_group], "league_reference":None,
                        "need_slots":3, "weakest_required":None,
                        "leaders":[dict(name=p["name"], id=p["id"], value=p["value"], age=p.get("age"), confidence=p.get("confidence")) for p in known[:2]],
                        "candidates":candidates[:5]}
    if flex_repairs["C"] and depth["C"]["label"] != "NEED":
        depth["C"].update(label="NEED", priority=10.0,
                          reason="A C-eligible addition can fill an otherwise unfillable nine-slot lineup.")
    order = ("G", "PG", "SG", "F", "SF", "PF", "C")
    def need_sort(item):
        pos, d = item
        return (-d["priority"], order.index(pos))
    needs = [pos for pos, d in sorted(depth.items(), key=need_sort) if d["label"] == "NEED"]
    thin = [pos for pos in order if depth[pos]["label"] == "THIN"]
    excess = [pos for pos in order if depth[pos]["label"] == "EXCESS"]
    # Is each need likely to be a snapshot availability gap? No return date is
    # inferred. Prospects with missing data cannot prove or disprove a need.
    for pos, d in depth.items():
        members = {"G":{"PG","SG"}, "F":{"SF","PF"}}.get(pos, {pos})
        help_on_shelf = [p for p in team["players"] if not current_usable(p) and p["storage"] != "taxi"
                         and p.get("nba_team") and set(p["positions"]) & members]
        d["unavailable_help"] = [{"name":p["name"], "injury_status":p.get("injury_status"), "storage":p["storage"]} for p in help_on_shelf]
        d["need_scope"] = "availability-sensitive" if help_on_shelf else "roster-depth watch"
    unknown = [p["name"] for p in available if p.get("value") is None]
    return {"current": current, "hypothetical": hypothetical, "capacity":capacity, "depth": depth,
            "needs": needs, "thin": thin, "excess": excess, "unvalued_available": unknown,
            "available_count": len(available), "rated_available": len(rated), "removal_losses": losses}


def assign_profiles(teams, cfg):
    """Label output profile, not manager intent. Early W1 results have low weight."""
    eligible = [t for t in teams if t["analysis"]["hypothetical"]["complete"]]
    # Directional ranking, not an exact projection; ties receive competition rank.
    ordered = sorted(eligible, key=lambda t:(-t["analysis"]["hypothetical"]["total"], t["manager"]))
    scored_order = sorted([t for t in teams if t["completed_weeks"]], key=lambda t:(-t["points_per_completed_week"], t["manager"]))
    scored_rank = {t["roster_id"]: i + 1 for i, t in enumerate(scored_order)}
    model_rank = {}
    last_val, last_rank = None, 0
    for i,t in enumerate(ordered):
        val = t["analysis"]["hypothetical"]["total"]
        if last_val is None or val != last_val: last_rank = i + 1
        model_rank[t["roster_id"]] = last_rank; last_val = val
    # Through 2 completed weeks, roster output is 95% of the ordering; official
    # points-for rank is 5% of a directional profile. Later it is 85%/15%.
    n = max(1, len(eligible))
    for t in teams:
        ages = [p["age"] for p in t["players"] if p.get("age") is not None]
        core_ages = [r["age"] for r in t["analysis"]["hypothetical"]["rows"] if r.get("age") is not None]
        t["age_summary"] = {"known": len(ages), "owned": len(t["players"]),
                            "median": round(statistics.median(ages), 1) if ages else None,
                            "young": sum(a <= int(cfg.get("young_age_max", 24)) for a in ages),
                            "veteran": sum(a >= int(cfg.get("veteran_age_min", 30)) for a in ages),
                            "core_median": round(statistics.median(core_ages), 1) if core_ages else None}
        t["raw_strength_rank"] = model_rank.get(t["roster_id"])
        t["profile_index"] = None
        if t["raw_strength_rank"] is not None:
            raw_percentile = (n - t["raw_strength_rank"]) / max(n-1, 1)
            actual_pct = (len(scored_order) - scored_rank[t["roster_id"]]) / max(len(scored_order)-1, 1) if t["roster_id"] in scored_rank else raw_percentile
            weight = .05 if t["completed_weeks"] <= 2 else .15
            t["profile_index"] = raw_percentile * (1-weight) + actual_pct * weight
    ranked = sorted((t for t in teams if t["profile_index"] is not None), key=lambda t:(-t["profile_index"], t["manager"]))
    for i,t in enumerate(ranked):
        t["profile_rank"] = i + 1
        # Fractional bands work even when some incomplete rosters cannot be ranked.
        q = (i + .5)/len(ranked)
        if q <= 1/3: inferred = "Contend-leaning"
        elif q <= 2/3: inferred = "Competitive / retool"
        else:
            a = t["age_summary"]
            inferred = "Development / rebuild-leaning" if a["known"] >= 8 and a["young"] / a["known"] >= .40 else "Retool / rebuild watch"
        t["inferred_profile"] = inferred
    for t in teams:
        if t.get("profile_index") is None:
            t["profile_rank"] = None; t["inferred_profile"] = "Uncertain — incomplete lineup data"
        override = t.get("goal_override")
        if override and override.get("goal") not in {"contend", "retool", "rebuild", "balanced", "unknown"}:
            raise ValueError(f"invalid goal for roster {t['roster_id']}")
        t["display_profile"] = (f"Owner-confirmed: {override['goal'].title()}" if override and override["goal"] != "unknown" else t["inferred_profile"])
        t["profile_basis"] = "owner-confirmed" if override and override["goal"] != "unknown" else "inferred; not manager intent"
        low = sum(r["confidence"] == "low" for r in t["analysis"]["hypothetical"]["rows"])
        t["profile_confidence"] = "low" if t["completed_weeks"] <= 2 or low >= 2 or not t["analysis"]["hypothetical"]["complete"] else "directional"
        t["low_sample_core"] = low
    return teams


def apply_overrides(teams, raw):
    overrides = (raw or {}).get("goals") or {}
    valid_ids = {str(t["roster_id"]) for t in teams}
    for rid, o in overrides.items():
        if rid not in valid_ids: raise ValueError(f"goal override refers to unknown roster_id {rid}")
        if not isinstance(o, dict) or o.get("goal") not in {"contend", "retool", "rebuild", "balanced", "unknown"}:
            raise ValueError(f"invalid owner goal entry for roster {rid}")
        if o.get("goal") != "unknown" and not str(o.get("source") or "").strip():
            raise ValueError(f"confirmed goal for roster {rid} requires an attributed source")
    for t in teams: t["goal_override"] = overrides.get(str(t["roster_id"]))


def preferred_candidate(candidates, receiver):
    """Select an example with a gentle, explicitly provisional window lens.

    Rebuild-confirmed or young development-leaning receivers see younger
    examples first. Contend-leaning receivers see better-sampled examples first.
    This is a discussion ordering, not an assertion of intent or dynasty value.
    """
    if not candidates: return None
    override = (receiver.get("goal_override") or {}).get("goal")
    inferred = receiver.get("inferred_profile")
    if override in {"contend", "rebuild", "retool", "balanced"}:
        mode = override
    elif inferred == "Development / rebuild-leaning": mode = "rebuild"
    elif inferred == "Contend-leaning": mode = "contend"
    else: mode = "neutral"
    def key(p):
        loss = p.get("loss") if p.get("loss") is not None else 999
        val = p.get("value") if p.get("value") is not None else -999
        if mode == "rebuild":
            age = p.get("age")
            young = 0 if age is not None and age <= 24 else (1 if age is not None else 2)
            return (young, loss, -val, p["name"])
        if mode == "contend":
            return (1 if p.get("confidence") == "low" else 0, loss, -val, p["name"])
        return (loss, -val, p["name"])
    return min(candidates, key=key)


def attach_trade_fits(teams):
    """Mutual needs + low-marginal-loss candidates; suggestions not offers."""
    for t in teams:
        a = t["analysis"]
        fits = []
        for other in teams:
            if t["roster_id"] == other["roster_id"]: continue
            b = other["analysis"]
            for need in a["needs"] + a["thin"]:
                bd = b["depth"][need]
                if bd["label"] != "EXCESS" or not bd["candidates"]: continue
                get = preferred_candidate(bd["candidates"], t)
                reverse = []
                for bneed in b["needs"] + b["thin"]:
                    ad = a["depth"][bneed]
                    if ad["label"] == "EXCESS" and ad["candidates"]:
                        reverse.append((bneed, preferred_candidate(ad["candidates"], other)))
                if reverse:
                    outpos, give = reverse[0]
                    quality = (2 if need in a["needs"] else 1) + (2 if outpos in b["needs"] else 1)
                    fits.append({"type":"mutual", "priority":quality, "other_id":other["roster_id"], "other_manager":other["manager"],
                                 "other_team":other["team_name"], "need":need, "ask_about":get,
                                 "other_need":outpos, "offer_discussion":give})
                else:
                    fits.append({"type":"one-way", "priority":1 if need in a["needs"] else 0, "other_id":other["roster_id"],
                                 "other_manager":other["manager"], "other_team":other["team_name"], "need":need,
                                 "ask_about":get, "other_need":None, "offer_discussion":None})
        fits.sort(key=lambda f:(-f["priority"], 0 if f["type"] == "mutual" else 1,
                                f["ask_about"]["loss"], f["other_manager"], f["need"]))
        # Cover distinct incoming need categories first, then add other strong
        # fits, while avoiding repeated managers. This prevents three C ideas
        # from crowding out a useful PF conversation for a team needing both.
        seen, seen_needs, chosen = set(), set(), []
        for f in fits:
            if f["other_id"] in seen or f["need"] in seen_needs: continue
            chosen.append(f); seen.add(f["other_id"]); seen_needs.add(f["need"])
            if len(chosen) == 3: break
        if len(chosen) < 3:
            for f in fits:
                if f["other_id"] in seen: continue
                chosen.append(f); seen.add(f["other_id"])
                if len(chosen) == 3: break
        # Teams without a clear incoming need still get useful *outgoing* depth
        # conversations instead of a blank page. No offer or willingness implied.
        if len(chosen) < 3:
            supplies = []
            for other in teams:
                if other["roster_id"] == t["roster_id"] or other["roster_id"] in seen: continue
                b = other["analysis"]
                for other_need in b["needs"] + b["thin"]:
                    ad = a["depth"][other_need]
                    if ad["label"] == "EXCESS" and ad["candidates"]:
                        supplies.append({"type":"supply", "priority":1 if other_need in b["needs"] else 0,
                                         "other_id":other["roster_id"], "other_manager":other["manager"],
                                         "other_team":other["team_name"], "need":None, "ask_about":None,
                                         "other_need":other_need, "offer_discussion":preferred_candidate(ad["candidates"], other)})
            supplies.sort(key=lambda f:(-f["priority"], f["offer_discussion"]["loss"], f["other_manager"]))
            for f in supplies:
                if f["other_id"] in seen: continue
                chosen.append(f); seen.add(f["other_id"])
                if len(chosen) == 3: break
        t["trade_fits"] = chosen
    return teams
