"""Read-only external data collection; prior game caches are scoring-specific."""
import concurrent.futures
import datetime as dt
import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import update_trade_map as Trade
import trade_analysis as Eligibility
import lockin_api as Locks

BASE="https://api.sleeper.app/v1"
ESPN="https://site.api.espn.com/apis/site/v2/sports/basketball/nba"
ALIASES=Eligibility.ALIASES
TZ=ZoneInfo("America/New_York")


def get(url): return Trade.get_json(url)

def iso_utc_now(): return dt.datetime.now(dt.timezone.utc)

def score_hash(scoring): return Trade.scoring_hash(scoring)


def write_json_atomic(path, value):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_name(path.name+'.tmp')
    try:
        tmp.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')
        os.replace(tmp,path)
    finally:
        if tmp.exists():tmp.unlink()


def minutes(stats):
    try:
        n=float(stats.get('min') or 0)
        return n if n>0 else float(stats.get('sp') or 0)/60
    except (TypeError,ValueError):return 0.0


def nba_week(date,monday): return (date-monday).days//7+1

def normalize_team(s): return ALIASES.get(s,s)

def canonical(name):
    s=''.join(c for c in unicodedata.normalize('NFKD',name or '').casefold() if not unicodedata.combining(c))
    return re.sub(r'[^a-z0-9]+','',s)


def league_snapshot(cfg):
    L=cfg['league_id']
    targets={'league':f'{BASE}/league/{L}','nba_state':f'{BASE}/state/nba','rosters':f'{BASE}/league/{L}/rosters',
             'users':f'{BASE}/league/{L}/users','players':f'{BASE}/players/nba',
             'teams':f'{ESPN}/teams?limit=50','injuries':f'{ESPN}/injuries',
             'bracket':f'{BASE}/league/{L}/winners_bracket'}
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as ex:
        jobs={k:ex.submit(get,url) for k,url in targets.items()};out={k:f.result() for k,f in jobs.items()}
    l=out['league'];st=out['nba_state'];settings=l.get('settings') or {}
    if str(l.get('season'))!=str(st.get('season')):raise ValueError('League/NBA seasons differ; refusing to mix data')
    if len(out['rosters'])!=int(l.get('total_rosters') or settings.get('num_teams',0)):raise ValueError('Incomplete Sleeper roster list')
    slots=[s for s in l.get('roster_positions',[]) if s not in {'BN','IR','TAXI'}]
    if slots != ['PG','SG','G','SF','PF','F','C','C','UTIL']:raise ValueError(f'Unsupported or changed starting lineup: {slots}')
    if int(settings.get('playoff_teams') or 0)!=8 or len(out['rosters'])!=12:raise ValueError('Current engine requires 12 teams and exactly eight playoff teams')
    if int(settings.get('playoff_round_type',-1))!=0:raise ValueError('Unsupported playoff round length; verify the league rules')
    if int(settings.get('playoff_seed_type',-1))!=0:raise ValueError('Unsupported changed playoff seeding rule; current fixed bracket must be re-verified')
    if not isinstance(out['bracket'],list) or not any(x.get('r')==3 and x.get('p')==1 for x in out['bracket']):
        raise ValueError('Unable to verify the eight-team, three-round winners bracket')
    return out


def get_fantasy_schedule(league_id, first, last, expected_roster_ids):
    def week_data(w):
        data=get(f'{BASE}/league/{league_id}/matchups/{w}')
        if not isinstance(data,list) or {int(x.get('roster_id',0)) for x in data}!={int(x) for x in expected_roster_ids}:
            raise ValueError(f'Incomplete fantasy matchups in week {w}')
        grouped=defaultdict(list)
        for e in data:
            if e.get('matchup_id') is None:raise ValueError(f'Missing matchup ID in week {w}')
            grouped[int(e['matchup_id'])].append(int(e['roster_id']))
        if len(grouped)!=6 or any(len(group)!=2 for group in grouped.values()):raise ValueError(f'Invalid head-to-head pairs in week {w}')
        return [tuple(v) for _,v in sorted(grouped.items())]
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        jobs={w:ex.submit(week_data,w) for w in range(first,last+1)}
        return {str(w):job.result() for w,job in jobs.items()}


def get_nba_schedule(team_list, season, monday):
    """Fetch 30 NBA-team season schedules once. Missing team schedule fails closed."""
    try:
        teams=team_list['sports'][0]['leagues'][0]['teams']
    except (TypeError,KeyError,IndexError):raise ValueError('ESPN team list missing')
    if len(teams)!=30:raise ValueError(f'Incomplete NBA team list ({len(teams)})')
    definitions=[(str(x['team']['id']), normalize_team(x['team']['abbreviation'])) for x in teams]
    if len({x[1] for x in definitions})!=30:raise ValueError('Duplicate NBA team codes')
    def fetch(one):
        tid,abbr=one
        data=get(f'{ESPN}/teams/{tid}/schedule?season={int(season)+1}&seasontype=2')
        ev=data.get('events') if isinstance(data,dict) else None
        if not isinstance(ev,list) or len(ev)<55:raise ValueError(f'NBA schedule unavailable/incomplete for {abbr}')
        rows=[]
        for e in ev:
            comps=e.get('competitions') or []
            c=comps[0] if comps else {}
            entries=c.get('competitors') or []
            if len(entries)!=2 or not e.get('date'):raise ValueError(f'Malformed NBA schedule event for {abbr}')
            found=[q for q in entries if normalize_team((q.get('team') or {}).get('abbreviation'))==abbr]
            opp=[q for q in entries if normalize_team((q.get('team') or {}).get('abbreviation'))!=abbr]
            if len(found)!=1 or len(opp)!=1:raise ValueError(f'Cannot map NBA schedule event for {abbr}')
            ts=dt.datetime.fromisoformat(e['date'].replace('Z','+00:00'))
            if ts.tzinfo is None:raise ValueError('NBA schedule lacks timezone')
            local=ts.astimezone(TZ);status=c.get('status') or {};typ=status.get('type') or {}
            completed=typ.get('completed') if isinstance(typ.get('completed'),bool) else None
            rows.append({'id':str(e.get('id') or ''),'time_utc':ts.astimezone(dt.timezone.utc).isoformat(),
                         'date_et':local.date().isoformat(),'week':nba_week(local.date(),monday),
                         'team':abbr,'opp':normalize_team((opp[0].get('team') or {}).get('abbreviation')),
                         'home':found[0].get('homeAway')=='home','completed':completed,
                         'state':typ.get('state'),'period':status.get('period'),
                         'clock':status.get('displayClock')})
        rows.sort(key=lambda r:r['time_utc'])
        for i,r in enumerate(rows):
            prev=dt.date.fromisoformat(rows[i-1]['date_et']) if i else None
            r['back_to_back']=bool(prev and (dt.date.fromisoformat(r['date_et'])-prev).days==1)
        return abbr,rows
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        results=list(ex.map(fetch,definitions))
    by_team=dict(results)
    # Every scheduled game should appear from each side. Reject partial/truncated schedules.
    event_index=defaultdict(list)
    for team,rows in by_team.items():
        for row in rows:event_index[row['id']].append(row)
    bad=[gid for gid,entries in event_index.items() if not gid or len(entries)!=2 or entries[0]['team']!=entries[1]['opp'] or entries[1]['team']!=entries[0]['opp']]
    if bad:raise ValueError(f'ESPN NBA schedule has {len(bad)} unmatched team-events')
    return by_team


def _historical_rows(season,scoring,maxweeks):
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as ex:
        jobs={w:ex.submit(Trade.fetch_week,season,w) for w in range(1,maxweeks+1)}
        weeks={w:f.result() for w,f in jobs.items()}
    rows,missing=Trade.dedup_game_rows(weeks)
    if not rows or missing:raise ValueError(f'Historical season {season} has {missing} unidentified player-games')
    compact=[]
    for e in rows:
        s=e.get('stats') or {}
        compact.append({'pid':str(e['player_id']),'gid':str(e['game_id']),'date':e['date'],
                        'team':normalize_team(e.get('team')),'opp':normalize_team(e.get('opponent')),
                        'minutes':round(minutes(s),2),'fp':Trade.stat_score(s,scoring)})
    return {'schema':1,'season':str(season),'scoring_hash':score_hash(scoring),'complete':True,
            'fetched_utc':iso_utc_now().isoformat(timespec='seconds'),'player_games':len(compact),
            'first_date':min(r['date'] for r in compact),'last_date':max(r['date'] for r in compact),
            'weeks_checked':maxweeks,'nonempty_weeks':[w for w in sorted(weeks) if weeks[w]],'rows':compact}


def history(season,scoring,maxweeks,state_dir,refresh=False):
    fp=score_hash(scoring);path=Path(state_dir)/f'games_{season}_{fp[:16]}.json';old=None
    if path.is_file():
        try:
            x=json.loads(path.read_text(encoding='utf8'))
            if x.get('scoring_hash')==fp and x.get('season')==str(season) and x.get('complete') is True:old=x
        except (ValueError,OSError):pass
    if old and not refresh:return old
    try:
        result=_historical_rows(season,scoring,maxweeks);write_json_atomic(path,result);return result
    except Exception as e:
        if old:
            x=dict(old);x['refresh_warning']=str(e);return x
        raise RuntimeError(f'Historical player-games for {season} unavailable; previous report preserved: {e}') from e


def current_games(season,week,scoring,schedule):
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        jobs={w:ex.submit(Trade.fetch_week,season,w) for w in range(1,week+1)}
        weeks={w:f.result() for w,f in jobs.items()}
    entries,unidentified=Trade.dedup_game_rows(weeks)
    # (date, team, opponent) must uniquely identify an ESPN game.
    events={}
    for team,rows in schedule.items():
        for e in rows:
            key=(e['date_et'],team,e['opp'])
            events[key]=e if key not in events else None
    final=[];live=[];unknown=0
    for e in entries:
        s=e.get('stats') or {};team=normalize_team(e.get('team'));opp=normalize_team(e.get('opponent'))
        ev=events.get((e['date'],team,opp))
        record={'pid':str(e['player_id']),'gid':str(e['game_id']),'date':e['date'],'team':team,'opp':opp,
                'minutes':round(minutes(s),2),'fp':Trade.stat_score(s,scoring),'event_id':ev.get('id') if ev else None,
                'state':ev.get('state') if ev else None}
        if ev and ev['completed'] is True:final.append(record)
        elif ev and ev['completed'] is False and ev.get('state')=='in':live.append(record)
        else:unknown+=1
    return {'final':final,'live':live,'unverified':unknown+unidentified,'source':entries}


def latest_injuries(payload, team_definitions, players):
    """Match normalized name AND NBA team; ambiguous identities remain unknown."""
    groups=(payload or {}).get('injuries') if isinstance(payload,dict) else None
    if not isinstance(groups,list):raise ValueError('ESPN injury data unavailable')
    id_to_abbr={str(x['team']['id']):normalize_team(x['team']['abbreviation']) for x in team_definitions['sports'][0]['leagues'][0]['teams']}
    by_key=defaultdict(list)
    for group in groups:
        team=id_to_abbr.get(str(group.get('id')))
        for row in group.get('injuries') or []:
            name=(row.get('athlete') or {}).get('displayName');key=(canonical(name),team)
            if name and team:by_key[key].append(row)
    # Refuse identity matches if two rostered people share a normalized name/team.
    owned_keys=defaultdict(list)
    for p in players:owned_keys[(canonical(p['name']),p.get('nba_team'))].append(p['id'])
    result={}
    for p in players:
        key=(canonical(p['name']),p.get('nba_team'))
        if len(owned_keys[key])!=1:continue
        candidates=by_key.get(key,[])
        if not candidates:continue
        row=max(candidates,key=lambda x:str(x.get('date') or ''))
        details=row.get('details') or {}
        result[p['id']]={'athlete':(row.get('athlete') or {}).get('displayName'),'team':p.get('nba_team'),
                         'status':row.get('status'),'reported_at':row.get('date'),'source':'ESPN injury report',
                         'source_url':f'{ESPN}/injuries','estimated_return_date':details.get('returnDate'),
                         'short':row.get('shortComment') or '', 'long':row.get('longComment') or '',
                         'type':details.get('type'),'detail':details.get('detail')}
    return result


def rosters(snapshot,asof_date):
    users={str(u['user_id']):u for u in snapshot['users']};db=snapshot['players'];teams=[];seen=set()
    for roster in sorted(snapshot['rosters'],key=lambda r:int(r['roster_id'])):
        rid=int(roster['roster_id']);user=users.get(str(roster.get('owner_id'))) or {}
        manager=user.get('display_name') or f'Roster {rid}';name=((user.get('metadata') or {}).get('team_name') or '').strip() or manager
        reserve={str(x) for x in roster.get('reserve') or []};taxi={str(x) for x in roster.get('taxi') or []}
        if reserve&taxi:raise ValueError('Player listed both on IR and taxi')
        ids=list(dict.fromkeys(str(x) for x in (roster.get('players') or [])+(roster.get('reserve') or [])+(roster.get('taxi') or [])))
        own=[]
        for pid in ids:
            if pid in seen:raise ValueError(f'Player {pid} appears on multiple rosters')
            seen.add(pid);m=db.get(pid) or {};fname=m.get('full_name') or ' '.join(x for x in [m.get('first_name'),m.get('last_name')] if x) or f'Unknown player {pid}'
            own.append({'id':pid,'name':fname,'positions':Eligibility.positions(m),'nba_team':normalize_team(m.get('team')),
                        'age':Eligibility.age_on(m.get('birth_date'),asof_date),'injury_status':m.get('injury_status'),
                        'injury_body_part':m.get('injury_body_part'),'injury_notes':m.get('injury_notes'),
                        'roster_status':m.get('status'),'storage':'taxi' if pid in taxi else 'reserve' if pid in reserve else 'active'})
        s=roster.get('settings') or {};wins,losses,ties=[int(s.get(k,0) or 0) for k in ('wins','losses','ties')]
        points=float(s.get('fpts') or 0)+float(s.get('fpts_decimal') or 0)/100
        against=float(s.get('fpts_against') or 0)+float(s.get('fpts_against_decimal') or 0)/100
        teams.append({'roster_id':rid,'manager':manager,'team_name':name,'players':own,'wins':wins,'losses':losses,'ties':ties,
                      'points_for':round(points,2),'points_against':round(against,2),'completed':wins+losses+ties})
    return teams


def verified_current_locks(league_id,week,teams,current,schedule,scoring):
    """Use only mapped games with positive stats and ESPN-confirmed FINAL status."""
    leg=Locks.fetch_raw(league_id,week,expected_rosters={t['roster_id'] for t in teams})
    final_keys={(r['pid'],r['gid']):r for r in current['final']}
    fixed={}; notes=[]
    for t in teams:
        rid=t['roster_id'];l=leg[rid];starters=[str(x) for x in (l['starters'] or [])]
        if len(starters)!=9:raise ValueError(f'Roster {rid} current starters unavailable; cannot allocate current locked slots')
        items=[]
        for pid,gid in l['locks'].items():
            if starters.count(pid)!=1:raise ValueError(f'Roster {rid} has an unassigned/ambiguous recorded lock {pid}; verify in app')
            match=final_keys.get((pid,gid))
            if match is None:raise ValueError(f'Roster {rid} has an unverified/nonfinal mapped game {pid}/{gid}; prior report preserved')
            items.append({'pid':pid,'gid':gid,'slot':starters.index(pid),'score':match['fp'],'date':match['date']})
        if len({a['slot'] for a in items})!=len(items):raise ValueError('Two recorded locks occupy the same position')
        custom=l.get('custom_points')
        if custom not in (None,0,0.0):raise ValueError('Current matchup has a manual score adjustment that must be verified')
        fixed[rid]={'starters':starters,'locks':items,'locked_sum':round(sum(q['score'] for q in items),2),
                    'points_final':l['points_final']}
    return fixed


def validate_official(teams,current_week,snapshot_path):
    """Use persisted commissioner-verified cumulative official scores when present."""
    saved=json.loads(Path(snapshot_path).read_text(encoding='utf8')) if Path(snapshot_path).exists() else {}
    previous=current_week-1
    snap=(saved.get(str(previous)) or {}).get('fpts') if previous>=1 else {}
    if previous>=1:
        if not isinstance(snap,dict) or {str(t['roster_id']) for t in teams}!={str(x) for x in snap}:
            raise ValueError(f'No complete frozen official cumulative-score snapshot through Week {previous}')
        for t in teams:
            if t['completed']!=previous:raise ValueError('Standings are not yet finalized through the previous fantasy week')
            if abs(t['points_for']-float(snap[str(t['roster_id'])]))>.011:
                raise ValueError(f'Official standings and frozen Week {previous} score disagree for roster {t["roster_id"]}')
    return {'through_week':previous,'source':str(snapshot_path),'fpts':snap}
