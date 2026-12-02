"""Projection and injury assumptions; no league mutations or network I/O."""
import datetime as dt
import math
import re
import statistics
from collections import defaultdict

import numpy as np
from scipy.special import ndtr

import data_fetch as D

WORDS={'one':1,'two':2,'three':3,'four':4,'five':5,'six':6,'seven':7,'eight':8,'nine':9,'ten':10,'eleven':11,'twelve':12}
NUM=r'(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)'
PERIOD=re.compile(r'\b('+NUM+r')(?:\s+to\s+('+NUM+r'))?\s+(?:more\s+)?(day|days|week|weeks|month|months)\b',re.I)


def integer(s): return int(s) if s.isdigit() else WORDS[s.lower()]


def parse_duration(text):
    """Extract an explicit reported time window, NOT a medical prediction."""
    text=(text or '').lower()
    text=re.sub(r'\s*[-–—]\s*to\s*[-–—]\s*', ' to ', text)
    text=re.sub(r'(?<=\w)\s*[-–—]\s*(?=\w)', ' to ', text)
    m=PERIOD.search(text)
    if not m:return None
    a=integer(m.group(1));b=integer(m.group(2)) if m.group(2) else a
    unit=m.group(3);scale=1 if unit.startswith('day') else 7 if unit.startswith('week') else 30
    return a*scale,b*scale


def injury_window(player, source, asof, fantasy_end, override=None):
    """Low/mode/high days until possible play; inputs are uncertain reports.

    ESPN returnDate often denotes a next opportunity or re-evaluation and is
    never represented as a confirmed medical return. Windows are modelling
    assumptions. Unknown or indefinite is deliberately wide.
    """
    status=str(player.get('injury_status') or '').upper()
    rawstatus=str(player.get('roster_status') or '').upper()
    has_team=bool(player.get('nba_team')) and player.get('nba_team')!='FA'
    if not has_team or rawstatus in {'FA','NA','SUS','SUSPENDED','DNR'}:
        return {'low':0,'mode':999,'high':999,'kind':'no NBA team / roster status','label':'No NBA team or eligible roster status',
                'source_url':None,'reported_at':None,'estimated_date':None,'note':'Assumed unavailable in the baseline; future signing is not predicted.'}
    if override:
        try:a=dt.date.fromisoformat(override['earliest_return']);b=dt.date.fromisoformat(override['latest_return'])
        except (ValueError,TypeError,KeyError):raise ValueError(f'Invalid injury date override for {player["name"]}')
        if b<a or not str(override.get('source') or '').strip():raise ValueError(f'Injury override for {player["name"]} needs ordered dates and an attributed source')
        try:
            expiry=dt.date.fromisoformat(override['review_by']) if override.get('review_by') else None
            mid=dt.date.fromisoformat(override['mode_return']) if override.get('mode_return') else a+(b-a)//2
        except (TypeError,ValueError):raise ValueError(f'Invalid override review/mode date for {player["name"]}')
        if expiry and asof>expiry:raise ValueError(f'Injury override for {player["name"]} requires fresh review (expired {expiry})')
        if not a<=mid<=b:raise ValueError(f'Injury override mode outside bounds for {player["name"]}')
        low=max(0,(a-asof).days);high=max(low,(b-asof).days);mode=max(low,min(high,(mid-asof).days))
        return {'low':low,'mode':mode,'high':high,'kind':'attributed scenario override','label':'Attributed manual scenario bounds',
                'source_url':override.get('source'),'reported_at':override.get('reported_at'),'estimated_date':None,'note':override.get('note','')}
    s=source or {};short=s.get('short') or '';long=s.get('long') or '';text=(short+' '+long).lower()
    # Only the named player's own short report, not a teammate mentioned in a
    # long article, can establish a reported season-ending absence. Neither an
    # evaluation date nor a serious injury alone proves the player is out.
    season_absence=re.search(r'\b(?:season[- ]ending|out for (?:the )?season|(?:will|expected to) miss (?:the )?(?:remainder of the |entire |regular )?(?:20\d\d[-–/]\d\d )?season)\b',short.lower())
    uncertain_season=re.search(r'\b(?:possible|potential|potentially|possibly|might|may|could|risk of|not)\b.{0,55}\b(?:season[- ]ending|miss (?:the )?(?:remainder of the |entire )?season)\b',short.lower())
    if season_absence and not uncertain_season and status in {'OUT','IR','DOUBTFUL','GTD','DTD','QUESTIONABLE'}:
        low=max(1,(fantasy_end-asof).days+1)
        return {'low':low,'mode':low+60,'high':low+60,'kind':'reported season absence',
                'label':'Reported unavailable for season','source_url':s.get('source_url'),
                'reported_at':s.get('reported_at'),'estimated_date':s.get('estimated_return_date'),
                'note':short}
    if status not in {'OUT','IR','DOUBTFUL','GTD','DTD','QUESTIONABLE','SUS','SUSPENDED','DNR'}:
        return {'low':0,'mode':0,'high':0,'kind':'no current Out tag','label':'No current exclusion tag',
                'source_url':None,'reported_at':None,'estimated_date':None,'note':'Not a guarantee of health.'}
    if status in {'SUS','SUSPENDED','DNR'}:
        return {'low':0,'mode':999,'high':999,'kind':'unavailable status','label':status,
                'source_url':None,'reported_at':None,'estimated_date':None,'note':'No return timeline inferred.'}
    if status in {'GTD','DTD','QUESTIONABLE'}:
        return {'low':0,'mode':0,'high':6,'kind':'day-to-day','label':'Day-to-day / uncertain',
                'source_url':(source or {}).get('source_url'),'reported_at':(source or {}).get('reported_at'),
                'estimated_date':(source or {}).get('estimated_return_date'),'note':'Current availability uncertain.'}
    try:reported=dt.datetime.fromisoformat(str(s.get('reported_at')).replace('Z','+00:00')).date()
    except (TypeError,ValueError):reported=asof
    try:target=dt.date.fromisoformat(str(s.get('estimated_return_date')))
    except (TypeError,ValueError):target=None
    target_day=max(0,(target-asof).days) if target else None
    note=short or 'Sleeper Out/IR designation has no matching ESPN timeline.'
    if re.search(r're[ -]?evaluat\w*\s+before\s+(?:the\s+)?end\s+of\s+(?:the\s+)?regular season',text):
        # The exact reevaluation date is not announced. The ESPN field is an
        # approximate anchor, not a hard minimum; include a much earlier and
        # much later tail, including no contribution during fantasy playoffs.
        low=max(0,min(60,(target_day-30) if target_day is not None else 60))
        mode=max(low,(target_day+28) if target_day is not None else (fantasy_end-asof).days)
        high=max(mode+35,(fantasy_end-asof).days+60);kind='late re-evaluation / unknown return'
    elif re.search(r'\b(indefinitely|stepping away from basketball|stepping away from the game|without (?:a )?(?:clear |firm )?(?:return )?(?:timetable|timeline)|no timetable for (?:his |a )?return|no timeline for (?:his |a )?return)\b',short.lower()):
        # Unknown means unknown: explicitly allow sampled return after the
        # fantasy playoffs, especially for an indefinite absence.
        low=0;mode=max(14,min(42,target_day or 21))
        high=max(mode+21,(fantasy_end-asof).days+(120 if 'indefinitely' in text else 60));kind='no published timetable'
    else:
        duration=parse_duration(short)
        if re.search(r'between january and february',short.lower()):
            year=reported.year+1 if reported.month>=7 else reported.year
            a,b=dt.date(year,1,1),dt.date(year,2,28)
            low=max(0,(a-asof).days);high=max(low,(b-asof).days);mode=(low+high)//2;kind='reported possible month range'
        elif duration:
            x,y=duration;lo_date=reported+dt.timedelta(days=x);hi_date=reported+dt.timedelta(days=y)
            low=max(0,(lo_date-asof).days);high=max(low,(hi_date-asof).days)
            if 're-evaluat' in short.lower() or 'reevaluat' in short.lower():
                mode=low+7;high=max(high,low+21);kind='reported re-evaluation, not return'
            elif re.search(r'\bat least\b',short.lower()):
                mode=low+7;high=max(high,low+21);kind='reported minimum absence'
            elif re.search(r'\bup to\b',short.lower()):
                # The report states an upper duration, not a minimum. The early
                # bound and extra tail are deliberate uncertainty assumptions.
                early=reported+dt.timedelta(days=int(x*.45));low=max(0,(early-asof).days)
                mode=max(low,(hi_date-asof).days);high=mode+max(7,x//4);kind='reported up-to duration / uncertain'
            elif x==y:
                mode=max(low,target_day if target_day is not None else low);high=max(high,mode+max(7,x//3));kind='reported approximate duration'
            else:
                mode=(low+high)//2;kind='reported duration range'
        elif re.search(r'\b(significant time|extended period|multiple weeks)\b',short.lower()) and target_day is not None:
            low=max(0,target_day-45);mode=target_day;high=target_day+45;kind='imprecise extended absence'
        elif target_day is not None:
            low=max(0,target_day-1);mode=target_day;high=target_day+max(4,min(28,target_day//2+3));kind='ESPN estimate / next opportunity'
        else:
            low,mode,high=0,7,42;kind='Out; no usable return information'
    low=int(max(0,low));mode=int(max(low,mode));high=int(max(mode,high))
    return {'low':low,'mode':mode,'high':high,'kind':kind,'label':kind,'source_url':s.get('source_url'),
            'reported_at':s.get('reported_at'),'estimated_date':s.get('estimated_return_date'),'note':note}


def estimate_player(player, groups, schedule, asof, injury, cfg):
    """Bayesian-style shrinkage to recent/older output and role priors."""
    seasons=groups.get(player['id'],{})
    cur=seasons.get('cur',[]);prev=seasons.get('prev',[]);old=seasons.get('old',[])
    ncur,nprev,nold=len(cur),len(prev),len(old)
    means=lambda rows: float(np.mean([x['fp'] for x in rows])) if rows else None
    median_min=lambda rows: float(np.median([x['minutes'] for x in rows])) if rows else None
    mcur,mprev,mold=means(cur),means(prev),means(old)
    prior_weight=0.; prior_sum=0.
    if nprev>=5:
        w=min(float(cfg.get('recent_weight',12)),nprev);prior_weight+=w;prior_sum+=w*mprev
        if nold>=10:
            w2=float(cfg.get('second_prior_weight',3));prior_weight+=w2;prior_sum+=w2*mold
    elif nold>=10:
        w2=8.;prior_weight+=w2;prior_sum+=w2*mold
        if nprev:
            w=min(nprev,3);prior_weight+=w;prior_sum+=w*mprev
    elif nprev:
        w=min(nprev,3);prior_weight+=w;prior_sum+=w*mprev
    # New players without useful old seasons get a conservative playing-time
    # prior rather than a zero or a one-game score treated as an established mean.
    if prior_weight<5:
        avgmin=median_min(cur) or median_min(prev) or median_min(old)
        prior_role=max(6.,min(30.,.75*avgmin)) if avgmin else 10.
        w=6.;prior_weight+=w;prior_sum+=w*prior_role
    denom=prior_weight+ncur
    mu=(prior_sum+sum(x['fp'] for x in cur))/denom
    history=(prev+old[-30:]+cur)
    obs=np.array([x['fp'] for x in history],dtype=float)
    observed=float(np.std(obs,ddof=1)) if len(obs)>2 else 10.0
    sigma=math.sqrt((len(obs)*observed**2+12*10.0**2)/(len(obs)+12))
    sigma=float(np.clip(sigma,7,22))
    mu_se=float(np.clip(sigma/math.sqrt(max(denom,1)),1.5,7.0))
    rolemin=median_min(prev) or median_min(old) or median_min(cur) or 0
    if nprev>=45:q_prior=float(np.clip((nprev+12*.85)/(82+12),.60,.95))
    elif rolemin>=23:q_prior=.78
    elif rolemin>=16:q_prior=.67
    elif rolemin>=10:q_prior=.52
    else:q_prior=.38
    nba=player.get('nba_team');team_events=schedule.get(nba,[])
    injury_date=None
    if player.get('injury_status') in {'Out','Doubtful'} and injury and injury.get('reported_at'):
        try:injury_date=dt.datetime.fromisoformat(injury['reported_at'].replace('Z','+00:00')).astimezone(D.TZ).date()
        except (ValueError,TypeError):pass
    played=[r for r in cur if not injury_date or dt.date.fromisoformat(r['date'])<=injury_date]
    team_finals=[e for e in team_events if e['completed'] is True and (not injury_date or dt.date.fromisoformat(e['date_et'])<=injury_date)]
    team_n=max(len(team_finals),len(played))
    q=(8*q_prior+len(played))/(8+team_n) if team_n else q_prior
    q=float(np.clip(q,cfg.get('healthy_game_probability_floor',.30),cfg.get('healthy_game_probability_ceiling',.97)))
    confidence='high' if nprev>=30 else 'medium' if nprev>=5 or nold>=15 else 'low'
    return {'mu':round(mu,3),'sigma':round(sigma,3),'mu_uncertainty':round(mu_se,3),'play_probability_healthy':round(q,4),
            'prior_games':nprev,'older_games':nold,'current_final_games':ncur,
            'prior_average':None if mprev is None else round(mprev,2),'current_average':None if mcur is None else round(mcur,2),
            'sample_confidence':confidence,'median_minutes_reference':round(rolemin,1),
            'historical_team_game_denominator':team_n}


def build_groups(history_prev,history_old,current):
    grouped=defaultdict(lambda:{'prev':[],'old':[],'cur':[]})
    for kind,rows in [('prev',history_prev['rows']),('old',history_old['rows']),('cur',current['final'])]:
        for row in rows:grouped[row['pid']][kind].append(row)
    for d in grouped.values():
        for rows in d.values():rows.sort(key=lambda e:e['date'])
    return grouped


def opponent_adjustments(historical):
    """Small shrinkage of last-season defensive residuals, capped at ±2 FP."""
    per=defaultdict(list)
    for r in historical['rows']:
        if r['minutes']>=8 and r.get('opp'):per[r['pid']].append(r)
    accum=defaultdict(list)
    for rows in per.values():
        if len(rows)<15:continue
        avg=statistics.fmean(r['fp'] for r in rows)
        for r in rows:accum[r['opp']].append(r['fp']-avg)
    return {team:round(float(np.clip((sum(values)/(len(values)+500))*.5,-2,2)),3) for team,values in accum.items()}


def backtest_player_means(prev):
    """Time-split check of a prior player mean; does not validate title odds."""
    rows=prev['rows'];dates=sorted({r['date'] for r in rows});cutoff=dates[int(len(dates)*.60)]
    train=defaultdict(list);test=defaultdict(list)
    for r in rows:
        if r['minutes']<5:continue
        (train if r['date']<cutoff else test)[r['pid']].append(r['fp'])
    errs=[];covered=[];players=0
    for pid,values in test.items():
        tr=train.get(pid,[])
        if len(tr)<15 or len(values)<5:continue
        players+=1;mu=statistics.fmean(tr);sd=statistics.stdev(tr)
        sd=float(np.clip(sd,7,22))
        for v in values:errs.append(abs(v-mu));covered.append(mu-1.645*sd<=v<=mu+1.645*sd)
    return {'type':'retrospective player-game time split only','season':prev['season'],'train_before':cutoff,
            'holdout_player_games':len(errs),'players':players,
            'mean_absolute_error_fp':round(statistics.fmean(errs),2) if errs else None,
            'normal_90pct_interval_coverage':round(statistics.fmean(covered)*100,1) if covered else None,
            'limitations':'This checks a simple historical player mean, not roster decisions, week win probabilities, playoff odds or title calibration; eligibility requires appearances in both periods and creates survivor/selection bias.'}


def standard_normal_pdf(x): return math.exp(-.5*x*x)/math.sqrt(2*math.pi)


def expected_lock_value(mu,sigma,q,n):
    """Expected one-game selected score for a no-hindsight stop/wait policy.

    The last scheduled game defaults, including a modeled zero for DNP. Before
    then, a completed game's score is compared with expected continuation, not
    with actual unobserved future outcomes.
    """
    if n<=0:return 0.0
    expected=q*mu
    for _ in range(2,n+1):
        threshold=expected;z=(threshold-mu)/max(sigma,1e-6)
        cdf=float(ndtr(z));expected=q*(mu*(1-cdf)+sigma*standard_normal_pdf(z)+threshold*cdf)+(1-q)*threshold
    return expected
