"""Season Monte Carlo with legal lineups and prospective sequential Lock-In."""
import datetime as dt
import math
from collections import defaultdict

import numpy as np
from scipy.optimize import linear_sum_assignment
from scipy.special import ndtr

import data_fetch as D
from forecast_model import standard_normal_pdf

SLOTS=['PG','SG','G','SF','PF','F','C','C','UTIL']


def triangular_cdf(x,a,m,b):
    if b<=a:return float(x>=b)
    if x<=a:return 0.0
    if x>=b:return 1.0
    if x<=m and m>a:return ((x-a)**2)/((b-a)*(m-a))
    if b>m:return 1-((b-x)**2)/((b-a)*(b-m))
    return ((x-a)**2)/((b-a)*(m-a))


def scenario_window(window,scenario):
    a=float(window['low']);m=float(window['mode']);b=float(window['high'])
    if scenario=='fast':return a,a,max(a,m)
    if scenario=='slow':return min(m,b),b,b
    return a,m,b


def sample_return(rng,window,n,scenario):
    a,m,b=scenario_window(window,scenario)
    if b<=a:return np.full(n,a,dtype=float)
    return rng.triangular(a,m,b,n)


def return_probability_if_still_out(window,scenario,weekstart,day):
    a,m,b=scenario_window(window,scenario)
    # We know the player is still out at the start, not their sampled future return date.
    f0=triangular_cdf(weekstart,a,m,b);f1=triangular_cdf(day,a,m,b)
    if f0>=1-1e-10:return 0.0
    return float(np.clip((f1-f0)/(1-f0),0,1))


def lock_dp(mu,sigma,qs,opps):
    """Expected score and thresholds using future expectations only."""
    n=len(qs)
    if not n:return 0.0,[]
    value=0.;thresholds=[0.]*n
    for i in reversed(range(n)):
        thresholds[i]=value;q=float(np.clip(qs[i],0,1));mean=mu+opps[i]
        if i==n-1:value=q*mean # Last-game DNP defaults to zero; do not clamp a negative score.
        else:
            z=(value-mean)/max(sigma,1e-8);cdf=float(ndtr(z));phi=standard_normal_pdf(z)
            # If player plays, accept iff above the continuation value.
            value=q*(mean*(1-cdf)+sigma*phi+value*cdf)+(1-q)*value
    return float(value),thresholds


def expected_max_normal(mu,sigma,continuation):
    z=(continuation-mu)/max(sigma,1e-8)
    cdf=float(ndtr(z))
    return mu*(1-cdf)+sigma*standard_normal_pdf(z)+continuation*cdf


def current_opportunities(teams,locks,current,schedule,now):
    """Current-starter candidates only; starter-at-tip is NOT verified.

    Eligibility is a clearly disclosed scenario assumption. Live scores are
    only partial and are projected to final, never treated as completed games.
    """
    fin={(r['pid'],r['event_id']):r for r in current['final'] if r.get('event_id')}
    live={(r['pid'],r['event_id']):r for r in current['live'] if r.get('event_id')}
    result={};totals={'finished':0,'live':0}
    for team in teams:
        rid=team['roster_id']; fixed={x['pid'] for x in locks[rid]['locks']}; byid={p['id']:p for p in team['players']}
        options={}
        for slot,pid in enumerate(locks[rid]['starters']):
            if pid in fixed or pid not in byid:continue
            player=byid[pid];events=[e for e in schedule.get(player.get('nba_team'),[]) if e['week']==current['week']
                and dt.datetime.fromisoformat(e['time_utc'].replace('Z','+00:00'))<=now]
            if not events:continue
            last=max(events,key=lambda e:e['time_utc']);key=(pid,last['id'])
            if last['completed'] is True and key in fin:
                row=fin[key];options[pid]={'kind':'final','slot':slot,'score':row['fp'],'date':row['date'],'event':last['id']};totals['finished']+=1
            elif last['state']=='in' and key in live:
                row=live[key];period=last.get('period');clock=last.get('clock') or '12:00'
                try:
                    mm,ss=[int(v) for v in clock.split(':')];remaining=mm+ss/60
                    fraction=((int(period)-1)+(12-remaining)/12)/4
                    fraction=float(np.clip(fraction,.05,.99))
                except (TypeError,ValueError):fraction=.5
                options[pid]={'kind':'live','slot':slot,'partial_score':row['fp'],'elapsed_fraction':fraction,'date':row['date'],'event':last['id']};totals['live']+=1
        result[rid]=options
    return result,totals


def make_team_state(team,n,rng,scenario):
    players=[p for p in team['players'] if p['storage']!='taxi']
    if len(players)>21:raise ValueError('This simulation implementation supports at most 21 non-taxi players per roster')
    for p in players:
        proj=p['projection'];p['_sim_mu']=np.clip(rng.normal(proj['mu'],proj['mu_uncertainty'],n),-8,95)
        p['_sim_return']=sample_return(rng,p['injury_window'],n,scenario)
        p['_future_start']=np.full(n,-9999.,dtype=float);p['_future_end']=np.full(n,-9998.,dtype=float)
    return players


def events_for_player(p,schedule,week,current_week,now):
    events=[e for e in schedule.get(p.get('nba_team'),[]) if e['week']==week]
    if week==current_week:
        events=[e for e in events if dt.datetime.fromisoformat(e['time_utc'].replace('Z','+00:00'))>now and e['state']!='in' and e['completed'] is not True]
    return events


def manager_policies(player,events,weekstart,asof,scenario,opponent_adjustments,hazard):
    proj=player['projection'];baseq=proj['play_probability_healthy'];sigma=math.sqrt(proj['sigma']**2+proj['mu_uncertainty']**2)
    opps=[opponent_adjustments.get(e['opp'],0.) for e in events]
    result=[]
    for status in range(3): # 0 healthy at lineup decision; 1 current injury; 2 future injury
        qs=[]
        for e in events:
            day=(dt.date.fromisoformat(e['date_et'])-asof).days
            q=baseq*(.92 if e.get('back_to_back') else 1.)
            if status==1:q*=return_probability_if_still_out(player['injury_window'],scenario,weekstart,day)
            elif status==2:q*=.15 # known new injury, no perfect knowledge of exact return
            else:q*=1-.5*hazard
            qs.append(q)
        value,thresholds=lock_dp(proj['mu'],sigma,qs,opps)
        result.append({'value':value,'thresholds':thresholds})
    return result


def candidate_value(candidate,proj,cont,has_future):
    if candidate['kind']=='final':
        score=float(candidate['score']);return max(score,cont) if has_future else score
    fraction=candidate['elapsed_fraction'];mean=candidate['partial_score']+proj['mu']*(1-fraction)
    sigma=max(2.,proj['sigma']*math.sqrt(1-fraction)*.8)
    return expected_max_normal(mean,sigma,cont) if has_future else mean


def choose_assignments(players,statuses,policies,candidates,candidate_eligible,fixed,n):
    """Solve exact unique-player assignments, grouped by observable status.

    Decisions use expected values and current observed/candidate data only.
    Candidate data are allowed only at the (unverified-at-tip) current slot.
    """
    nplayers=len(players);codes=np.zeros(n,dtype=np.uint64)
    for i in range(nplayers):
        codes|=(statuses[i]==1).astype(np.uint64)<<np.uint64(i)
        codes|=(statuses[i]==2).astype(np.uint64)<<np.uint64(nplayers+i)
        if i in candidate_eligible:codes|=candidate_eligible[i].astype(np.uint64)<<np.uint64(2*nplayers+i)
    uniq,inverse=np.unique(codes,return_inverse=True)
    assignment=np.full((n,len(SLOTS)),-1,dtype=np.int16);free=[s for s in range(len(SLOTS)) if s not in fixed]
    forbidden=-1e6
    for k,key0 in enumerate(uniq):
        key=int(key0);weights=np.full((len(free),nplayers+len(free)),forbidden,dtype=float)
        if free:weights[:,nplayers:]=0.0
        for j,p in enumerate(players):
            out=bool((key>>j)&1);fut=bool((key>>(nplayers+j))&1);st=1 if out else 2 if fut else 0
            if p['storage']=='reserve' and st!=0:continue
            val=policies[j][st]['value']
            cand=candidates.get(p['id']);cand_ok=bool((key>>(2*nplayers+j))&1)
            for si,slot_index in enumerate(free):
                if not D.Eligibility.allows(p,SLOTS[slot_index]):continue
                w=val
                if cand and cand_ok and cand['slot']==slot_index:
                    w=candidate_value(cand,p['projection'],val,bool(p['_events']))
                weights[si,j]=w
        if not free:continue
        ri,ci=linear_sum_assignment(weights,maximize=True)
        m=inverse==k
        for r,c in zip(ri,ci):
            if c<nplayers and weights[r,c]>forbidden/2:assignment[m,free[r]]=c
    return assignment,len(uniq)


def simulate_week(team,players,locks,candidates,week,current_week,monday,asof,now,schedule,opp,n,rng,cfg,scenario,candidate_probability):
    week_monday=monday+dt.timedelta(days=7*(week-1))
    weekstart=max(0,(week_monday-asof).days) if week==current_week else (week_monday-asof).days
    fixed={x['slot']:x for x in locks['locks']} if week==current_week else {}
    fixed_ids={x['pid'] for x in fixed.values()}
    # A previously locked player cannot be reassigned.
    active=[p for p in players if p['id'] not in fixed_ids];nplayers=len(active)
    statuses=[];policies=[];eligible={};team_states=0
    for j,p in enumerate(active):
        ret=p['_sim_return'];fstart=p['_future_start'];fend=p['_future_end'];curout=ret>weekstart;futout=(fstart<=weekstart)&(fend>weekstart)&~curout
        status=np.where(curout,1,np.where(futout,2,0)).astype(np.int8);statuses.append(status)
        hazard=cfg.get('weekly_new_injury_rate_veteran',.025) if (p.get('age') or 0)>=32 else cfg.get('weekly_new_injury_rate',.018)
        p['_events']=events_for_player(p,schedule,week,current_week,now)
        policies.append(manager_policies(p,p['_events'],weekstart,asof,scenario,opp,hazard))
        # Future injury onset is drawn after the lineup decision. It is not visible
        # to the manager until it occurs; actual event availability uses it.
        may=(status==0)&(rng.random(n)<hazard)
        if np.any(may):
            start=weekstart+rng.random(np.count_nonzero(may))*7
            duration=np.minimum(rng.geometric(1/14,size=np.count_nonzero(may)),56)
            fstart[may]=start;fend[may]=start+duration
        if week==current_week and p['id'] in candidates:
            eligible[j]=rng.random(n)<candidate_probability
    assignment,nstates=choose_assignments(active,statuses,policies,candidates if week==current_week else {},eligible,fixed,n)
    total=np.full(n,sum(x['score'] for x in fixed.values()),dtype=float)
    for j,p in enumerate(active):
        ii,si=np.where(assignment==j)
        if not len(ii):continue
        # Unique-player assignment guarantees at most one row per simulated team.
        if len(np.unique(ii))!=len(ii):raise AssertionError('Player assigned to multiple slots')
        st=statuses[j][ii];pol=policies[j];events=p['_events'];scored=np.zeros(len(ii));done=np.zeros(len(ii),dtype=bool)
        cand=candidates.get(p['id']) if week==current_week else None
        use=np.zeros(len(ii),dtype=bool)
        if cand is not None and j in eligible:
            use=eligible[j][ii] & (si==cand['slot'])
            cont=np.array([pol[z]['value'] for z in st])
            if cand['kind']=='final':possible=np.full(len(ii),float(cand['score']))
            else:
                f=cand['elapsed_fraction'];mu=cand['partial_score']+p['projection']['mu']*(1-f);sd=max(2.,p['projection']['sigma']*math.sqrt(1-f)*.8)
                possible=np.round(rng.normal(mu,sd,len(ii))*20)/20
            take=use & ((possible>=cont) if events else np.ones(len(ii),dtype=bool))
            scored[take]=possible[take];done|=take
        # Form is correlated across this player's games in the same fantasy week.
        weekform=rng.normal(0,3.,len(ii));sd=math.sqrt(max(1.,p['projection']['sigma']**2-3.**2))
        for ei,e in enumerate(events):
            remaining=~done
            if not np.any(remaining):break
            day=(dt.date.fromisoformat(e['date_et'])-asof).days
            actual_available=(p['_sim_return'][ii]<=day)&~((p['_future_start'][ii]<=day)&(p['_future_end'][ii]>day))
            q=p['projection']['play_probability_healthy']*(.92 if e.get('back_to_back') else 1.)
            played=remaining&actual_available&(rng.random(len(ii))<q)
            mean=p['_sim_mu'][ii]+weekform+opp.get(e['opp'],0.)
            game=np.round(rng.normal(mean,sd)*20)/20
            if ei==len(events)-1:
                # Final game defaults, including a negative played score or zero DNP.
                scored[remaining]=np.where(played[remaining],game[remaining],0.);done[remaining]=True
            else:
                threshold=np.array([pol[z]['thresholds'][ei] for z in st])
                take=played&(game>=threshold);scored[take]=game[take];done|=take
        total[ii]+=scored
    return total,nstates


def simulate_season(data,n,seed,scenario='baseline',candidate_probability=.5):
    """One report draw; all records and title outcomes sum consistently."""
    rng=np.random.default_rng(seed);teams=data['teams'];T=len(teams);ids=[t['roster_id'] for t in teams];index={r:i for i,r in enumerate(ids)}
    current_week=data['current_week'];last_reg=data['playoff_start']-1;last_week=data['playoff_start']+2
    asof=dt.date.fromisoformat(data['asof_date']);now=dt.datetime.fromisoformat(data['asof_utc'].replace('Z','+00:00'));monday=dt.date.fromisoformat(data['season_monday'])
    # Store float32 to reduce memory; scoring is rounded to .05 before aggregating.
    weekly=np.zeros((n,T,last_week-current_week+1),dtype=np.float32);state_count=[]
    for ti,t in enumerate(teams):
        players=make_team_state(t,n,rng,scenario)
        for week in range(current_week,last_week+1):
            vals,states=simulate_week(t,players,data['locks'][t['roster_id']],data['candidates'][t['roster_id']],week,current_week,monday,asof,now,
                                       data['nba_schedule'],data['opponent_adjustments'],n,rng,data['config'],scenario,candidate_probability)
            weekly[:,ti,week-current_week]=vals;state_count.append(states)
        # Mutable per-run arrays are implementation details, never serialized.
        for p in players:
            for key in ('_sim_mu','_sim_return','_future_start','_future_end','_events'):p.pop(key,None)
    wins=np.tile(np.array([t['wins'] for t in teams],dtype=np.int16),(n,1));ties=np.tile(np.array([t['ties'] for t in teams],dtype=np.int16),(n,1))
    pf=np.tile(np.rint(np.array([t['points_for'] for t in teams],dtype=float)*20).astype(np.int32),(n,1))
    pa=np.tile(np.rint(np.array([t['points_against'] for t in teams],dtype=float)*20).astype(np.int32),(n,1))
    w2prob={}
    for week in range(current_week,last_reg+1):
        scores=weekly[:,:,week-current_week].astype(float)
        for rid_a,rid_b in data['fantasy_schedule'][str(week)]:
            a=index[rid_a];b=index[rid_b];sa=scores[:,a];sb=scores[:,b]
            # Simulated player scores use .05 increments; compare integer ticks
            # rather than allowing float32 summation artifacts to break ties.
            ta=np.rint(sa*20).astype(np.int32);tb=np.rint(sb*20).astype(np.int32)
            win=ta>tb;lose=ta<tb;tie=~(win|lose)
            wins[:,a]+=win;wins[:,b]+=lose;ties[:,a]+=tie;ties[:,b]+=tie
            pf[:,a]+=ta;pf[:,b]+=tb;pa[:,a]+=tb;pa[:,b]+=ta
            if week==current_week:w2prob[(rid_a,rid_b)]=float(np.mean(win)+.5*np.mean(tie))
    # Sleeper default standings: wins/ties, points for, points against. Stable
    # roster index is only the ultimate tie fallback for an exact three-way tie.
    order=np.lexsort((-pa,-pf,-(wins*2+ties)),axis=1)
    qualified=np.zeros((n,T),dtype=bool);qualified[np.arange(n)[:,None],order[:,:8]]=True
    seed_matrix=np.empty((n,T),dtype=np.int16);seed_matrix[np.arange(n)[:,None],order]=np.arange(1,T+1)
    rows=np.arange(n)
    def duel(a,b,week):
        vals=weekly[:,:,week-current_week];sa=np.rint(vals[rows,a]*20).astype(np.int32);sb=np.rint(vals[rows,b]*20).astype(np.int32)
        return np.where(sa>sb,a,np.where(sb>sa,b,np.where(seed_matrix[rows,a]<seed_matrix[rows,b],a,b)))
    first=data['playoff_start']
    if current_week>last_reg:raise ValueError('Playoff-in-progress forecasts require actual bracket integration; regular-season report preserved')
    q1=duel(order[:,0],order[:,7],first);q2=duel(order[:,3],order[:,4],first)
    q3=duel(order[:,2],order[:,5],first);q4=duel(order[:,1],order[:,6],first)
    s1=duel(q1,q2,first+1);s2=duel(q3,q4,first+1);champ=duel(s1,s2,first+2)
    summaries=[]
    for i,t in enumerate(teams):
        remaining_opponents=[]
        for week in range(current_week,last_reg+1):
            pair=next(x for x in data['fantasy_schedule'][str(week)] if ids[i] in x)
            other=pair[1] if pair[0]==ids[i] else pair[0]
            remaining_opponents.append(float(np.mean(weekly[:,index[other],week-current_week])))
        next4=weekly[:,i,:min(4,last_reg-current_week+1)]
        late_start=max(0,last_reg-current_week-3)
        late=weekly[:,i,late_start:last_reg-current_week+1]
        pair=next(x for x in data['fantasy_schedule'][str(current_week)] if ids[i] in x);prob=w2prob[pair] if pair[0]==ids[i] else 1-w2prob[pair]
        summaries.append({'roster_id':ids[i],'playoff_probability':float(np.mean(qualified[:,i])),
            'title_probability':float(np.mean(champ==i)),'top_four_probability':float(np.mean(seed_matrix[:,i]<=4)),
            'expected_regular_wins':float(np.mean(wins[:,i])),'expected_seed':float(np.mean(seed_matrix[:,i])),
            'current_week_win_probability_including_half_ties':prob,'current_week_mean_score':float(np.mean(weekly[:,i,0])),
            'next_four_regular_week_average':float(np.mean(next4)),'late_regular_week_average':float(np.mean(late)),
            'remaining_opponent_mean_score':float(np.mean(remaining_opponents)) if remaining_opponents else None,
            'mean_regular_points_for':float(np.mean(pf[:,i]))/20})
    total_playoffs=sum(x['playoff_probability'] for x in summaries);total_titles=sum(x['title_probability'] for x in summaries)
    if abs(total_playoffs-8)>1e-8 or abs(total_titles-1)>1e-8:raise AssertionError('Simulation probability conservation failed')
    return {'simulations':n,'seed':int(seed),
            'scenario':scenario,'candidate_probability':candidate_probability,'teams':summaries,
            'probability_sums':{'playoffs':total_playoffs,'champion':total_titles},
            'diagnostics':{'min_lineup_states':int(min(state_count)),'max_lineup_states':int(max(state_count)),
                           'mean_lineup_states':float(np.mean(state_count))}}
