"""Filter Sleeper historical stats to NBA regular-season games.
Source feeds mislabel All-Star and NBA Cup championship games as regular.
NBA Cup championship dates/team pairs checked against ESPN scoreboard notes.
2019-20 feed through Aug 4 2020 is incomplete and must not be used.
"""
NBA=set('ATL BKN BOS CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split())
CUP_FINALS={'2023-12-09':frozenset(('IND','LAL')),'2024-12-17':frozenset(('MIL','OKC')),'2025-12-16':frozenset(('SAS','NYK'))}
def clean(x):
 year=int(x['season'])
 if year==2019:raise ValueError('2019–20 cache ends Aug 4 before season ended; incomplete; must not use as outcome or baseline.')
 if year>=2026:raise ValueError('NBA Cup championship exclusion has not been verified for this season; update CUP_FINALS first.')
 rows=[];excluded={'non_nba_team_or_opponent':0,'nba_cup_championship':0}
 for r in x['rows']:
  if r['team'] not in NBA or r['opp'] not in NBA:
   excluded['non_nba_team_or_opponent']+=1;continue
  if r['date'] in CUP_FINALS and frozenset((r['team'],r['opp']))==CUP_FINALS[r['date']]:
   excluded['nba_cup_championship']+=1;continue
  rows.append(r)
 return dict(x,rows=rows,player_games=len(rows),first_date=min(r['date'] for r in rows),last_date=max(r['date'] for r in rows),cleaning_counts=excluded)
