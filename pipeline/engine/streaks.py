"""Presentation-only, verified win/loss streaks through a forecast snapshot.

Use finished-week official Lock-In scores and matching GraphQL head-to-head
pairs, never REST matchup points. Any missing/conflicting evidence yields no
streaks rather than inventing a result; ties form neutral T streaks.
"""
import json
from pathlib import Path

import data_fetch as D

ROOT=Path(__file__).resolve().parent.parent


def calculate(teams, weekly_pairs, weekly_scores, through_week):
    ids={int(t['roster_id']) for t in teams}; history={rid:[] for rid in ids}
    for week in range(1,through_week+1):
        pairs=weekly_pairs.get(str(week)); scores=weekly_scores.get(str(week))
        if not isinstance(pairs,list) or not isinstance(scores,dict): raise ValueError(f'Missing Week {week} streak data')
        seen=set()
        for pair in pairs:
            if len(pair)!=2: raise ValueError('Invalid matchup pair')
            a,b=map(int,pair)
            if a==b or a in seen or b in seen or a not in ids or b not in ids: raise ValueError('Incomplete or duplicate matchup')
            seen.update((a,b)); ap=scores.get(str(a));bp=scores.get(str(b))
            if not isinstance(ap,(int,float)) or not isinstance(bp,(int,float)): raise ValueError('Missing official points')
            # Compare to hundredths to avoid binary-float noise.
            ai,bi=round(ap*100),round(bp*100)
            history[a].append('W' if ai>bi else 'L' if ai<bi else 'T')
            history[b].append('W' if bi>ai else 'L' if bi<ai else 'T')
        if seen!=ids: raise ValueError('Not every team has one matchup')
    labels={}
    for t in teams:
        rid=int(t['roster_id']); h=history[rid]
        if (h.count('W'),h.count('L'),h.count('T')) != (t['wins'],t['losses'],t['ties']):
            raise ValueError(f'Week-by-week results do not reconcile to record for roster {rid}')
        if h:
            suffix=h[-1]; count=0
            for x in reversed(h):
                if x!=suffix:break
                count+=1
            labels[str(rid)]=f'{count}{suffix}'
        else: labels[str(rid)]='—'
    return labels


def fetch_for_snapshot(data):
    through=int(data['official_standings_snapshot']['through_week']);ids={int(t['roster_id']) for t in data['teams']}
    pairs={};scores={}
    for w in range(1,through+1):
        path=ROOT/'manager_activity/state/weeks'/f'week_{w:02d}.json'
        record=json.loads(path.read_text(encoding='utf8'))
        if record.get('week')!=w or not record.get('schedule_complete') or set(map(int,record['rosters']))!=ids:
            raise ValueError(f'Week {w} frozen results incomplete')
        fetched=D.Locks.fetch_raw(str(data['league_id']),w,expected_rosters=ids)
        grouped={}; ws={}
        for rid in ids:
            observed=fetched[rid]; saved=record['rosters'][str(rid)]; official=saved.get('official');final=observed.get('points_final');mid=observed.get('matchup_id')
            if official is None or final is None or mid is None or round(float(official)*100)!=round(float(final)*100):
                raise ValueError(f'Week {w} score or matchup unverified for roster {rid}')
            grouped.setdefault(str(mid),[]).append(rid);ws[str(rid)]=float(official)
        pairs[str(w)]=list(grouped.values());scores[str(w)]=ws
    labels=calculate(data['teams'],pairs,scores,through)
    return {'through_week':through,'labels':labels,'matchups':pairs,'official_scores':scores,
            'source':'Frozen official week scores, cross-checked with Sleeper matchup_legs_raw final points and matchup IDs'}
