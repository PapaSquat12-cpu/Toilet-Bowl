import React, { useMemo, useState } from 'react';
import { Calendar, History, Trophy } from 'lucide-react';
import { HistoryData, MetaData, RosteredGamesData, StandingsData, TeamOfWeekData } from '../types';

interface Props {
  meta: MetaData;
  standings: StandingsData;
  history: HistoryData;
  totw: TeamOfWeekData;
  rosteredGames: RosteredGamesData;
  onNavigate: (tab: string) => void;
}

export const HomePage: React.FC<Props> = ({
  meta,
  standings,
  history,
  totw,
  rosteredGames,
  onNavigate,
}) => {
  const [histTab, setHistTab] = useState<'reports' | '2026' | 'records'>('reports');
  const [selectedReportWeek, setSelectedReportWeek] = useState<number>(
    history.current_season.weekly_reports[0]?.week ?? meta.last_completed_week
  );

  const report = useMemo(
    () =>
      history.current_season.weekly_reports.find((r) => r.week === selectedReportWeek) ??
      history.current_season.weekly_reports[0],
    [history, selectedReportWeek]
  );

  const latestTotw = totw.weeks[0];
  const topSeasonGame = rosteredGames.games[0];
  const allTimeHigh = history.all_time_single_week_highs[0];
  const leader = standings.standings[0];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{meta.league_name} — Dynasty Hub</h1>
          <p className="page-sub">
            Season {meta.season} · Week {meta.current_week} Live · Public stats, weekly reports &amp; 2026 scoring-era records (updated{' '}
            {new Date(meta.asof_et).toLocaleString()})
          </p>
        </div>
        <div className="controls-bar" style={{ marginBottom: 0 }}>
          <button className="btn btn-primary" onClick={() => onNavigate('trade')}>
            Open Trade Machine
          </button>
          <button className="btn" onClick={() => onNavigate('lockin')}>
            Lock-In Guidance
          </button>
          <button className="btn" onClick={() => onNavigate('awards')}>
            <Trophy size={14} /> Awards Race
          </button>
          <button className="btn" onClick={() => onNavigate('nba_history')}>
            <History size={14} /> NBA Records
          </button>
        </div>
      </div>

      {/* KPI Row */}
      <div className="stat-grid">
        <div className="card card-gold">
          <div className="kpi-label">Latest Team of the Week (Wk {latestTotw?.week})</div>
          <div className="kpi-val mono">{latestTotw ? latestTotw.total_best.toFixed(2) : '—'}</div>
          <div className="kpi-sub">
            Best 9-slot Lock-In · {latestTotw?.first_date} to {latestTotw?.last_date}
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Top Rostered Game ({meta.season})</div>
          <div className="kpi-val mono">{topSeasonGame ? topSeasonGame.fp.toFixed(2) : '—'}</div>
          <div className="kpi-sub">
            {topSeasonGame ? `${topSeasonGame.player} (${topSeasonGame.date})` : '—'}
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">2026 Single-Week Team High</div>
          <div className="kpi-val mono">{allTimeHigh ? allTimeHigh.points.toFixed(2) : '—'}</div>
          <div className="kpi-sub">
            {allTimeHigh ? `${allTimeHigh.team} · Wk ${allTimeHigh.week} vs ${allTimeHigh.opp}` : '—'}
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Current #1 Seed ({meta.season})</div>
          <div className="kpi-val" style={{ fontSize: 22 }}>
            {leader ? leader.team_name : '—'}
          </div>
          <div className="kpi-sub">
            {leader
              ? `${leader.wins}-${leader.losses}${leader.ties ? `-${leader.ties}` : ''} · ${leader.pf.toFixed(1)} PF · Top ${meta.playoff_teams} advance`
              : `${meta.playoff_teams}-Team Bracket`}
          </div>
        </div>
      </div>

      {/* Standings + Current Week Matchups */}
      <div className="grid-2" style={{ marginBottom: 24 }}>
        <div className="card">
          <div className="card-title">
            <span>2026 League Standings (Through Week {standings.last_completed_week})</span>
            <span className="badge badge-gold">Top 8 Make Playoffs</span>
          </div>
          <div className="table-wrap" style={{ border: 'none' }}>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Team</th>
                  <th className="num">W-L</th>
                  <th className="num">PF</th>
                  <th className="num">PA</th>
                  <th className="num">Strk</th>
                </tr>
              </thead>
              <tbody>
                {standings.standings.map((s, idx) => (
                  <tr key={s.roster_id} className={idx === 8 ? 'cutoff-row' : undefined}>
                    <td className="mono" style={{ color: idx < 8 ? 'var(--gold)' : 'var(--muted)' }}>
                      {idx + 1}
                    </td>
                    <td>
                      <div style={{ fontWeight: 700 }}>{s.team_name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{s.owner}</div>
                    </td>
                    <td className="num">
                      {s.wins}-{s.losses}
                      {s.ties > 0 ? `-${s.ties}` : ''}
                    </td>
                    <td className="num">{s.pf.toFixed(1)}</td>
                    <td className="num" style={{ color: 'var(--muted)' }}>
                      {s.pa.toFixed(1)}
                    </td>
                    <td className="num">
                      <span
                        className={`badge ${
                          s.streak.endsWith('W')
                            ? 'badge-green'
                            : s.streak.endsWith('L')
                            ? 'badge-red'
                            : 'badge-muted'
                        }`}
                      >
                        {s.streak}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <span>Week {standings.current_week} Live Matchups</span>
            <span className="badge badge-blue">Locked vs Optimal Proj</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {standings.current_matchups.map((m, idx) => (
              <div
                key={idx}
                style={{
                  background: 'var(--bg-elev)',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: '10px 14px',
                  display: 'grid',
                  gridTemplateColumns: '1fr auto 1fr',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{m.team1}</div>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Locked {m.locked1.toFixed(1)} ({m.n_locks1}/9) · Proj{' '}
                    <span style={{ color: 'var(--gold)', fontWeight: 700 }}>{m.proj1.toFixed(1)}</span>
                  </div>
                </div>
                <div style={{ color: 'var(--dim)', fontSize: 11, fontWeight: 700 }}>VS</div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{m.team2}</div>
                  <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Proj <span style={{ color: 'var(--gold)', fontWeight: 700 }}>{m.proj2.toFixed(1)}</span> ·{' '}
                    {m.locked2.toFixed(1)} ({m.n_locks2}/9)
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 2026 Weekly Reports & Single-Week Highs */}
      <div className="card">
        <div className="card-title" style={{ flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Calendar size={17} color="#f59e0b" />
            2026 Weekly Reports &amp; Scoring Records
          </span>
          <div className="controls-bar" style={{ marginBottom: 0 }}>
            <button
              className={`btn ${histTab === 'reports' ? 'btn-active' : ''}`}
              onClick={() => setHistTab('reports')}
            >
              2026 Weekly Reports
            </button>
            <button
              className={`btn ${histTab === '2026' ? 'btn-active' : ''}`}
              onClick={() => setHistTab('2026')}
            >
              2026 Season Log
            </button>
            <button
              className={`btn ${histTab === 'records' ? 'btn-active' : ''}`}
              onClick={() => setHistTab('records')}
            >
              2026 Weekly Highs
            </button>
          </div>
        </div>

        {history.scoring_era_note && (
          <p style={{ marginTop: 0, marginBottom: 14, fontSize: 12.5, color: 'var(--muted)' }}>
            {history.scoring_era_note} Looking for multi-decade NBA player benchmarks under current league rules? Visit the{' '}
            <button
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--gold)',
                cursor: 'pointer',
                padding: 0,
                fontWeight: 700,
                textDecoration: 'underline',
              }}
              onClick={() => onNavigate('nba_history')}
            >
              Historical NBA Records (1979–2026)
            </button>{' '}
            tab.
          </p>
        )}

        {histTab === 'reports' && report && (
          <div>
            <div className="controls-bar">
              <span style={{ color: 'var(--muted)', fontSize: 13 }}>Select Week:</span>
              {history.current_season.weekly_reports.map((r) => (
                <button
                  key={r.week}
                  className={`btn ${r.week === report.week ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedReportWeek(r.week)}
                >
                  Week {r.week}
                </button>
              ))}
            </div>
            <div className="stat-grid">
              <div className="card" style={{ background: 'var(--bg-elev)' }}>
                <div className="kpi-label">{report.title}</div>
                <div className="kpi-val mono">{report.league_avg_score?.toFixed(2) ?? '—'}</div>
                <div className="kpi-sub">League Avg Score · {report.date_range}</div>
              </div>
              <div className="card" style={{ background: 'var(--bg-elev)' }}>
                <div className="kpi-label">Team High Scorer</div>
                <div className="kpi-val mono" style={{ color: '#34d399' }}>
                  {report.high_team.points.toFixed(2)}
                </div>
                <div className="kpi-sub">{report.high_team.team_name}</div>
              </div>
              <div className="card" style={{ background: 'var(--bg-elev)' }}>
                <div className="kpi-label">Team Low Scorer</div>
                <div className="kpi-val mono" style={{ color: '#fb7185' }}>
                  {report.low_team.points.toFixed(2)}
                </div>
                <div className="kpi-sub">{report.low_team.team_name}</div>
              </div>
              <div className="card" style={{ background: 'var(--bg-elev)' }}>
                <div className="kpi-label">TOTW Score &amp; MVP</div>
                <div className="kpi-val mono" style={{ color: 'var(--gold)' }}>
                  {report.totw_score?.toFixed(2) ?? '—'}
                </div>
                <div className="kpi-sub">
                  {report.totw_mvp
                    ? `${report.totw_mvp.player} (${report.totw_mvp.score.toFixed(2)} · ${report.totw_mvp.team_name})`
                    : '—'}
                </div>
              </div>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Matchup</th>
                    <th>Team 1</th>
                    <th className="num">Score</th>
                    <th>Team 2</th>
                    <th className="num">Score</th>
                    <th className="num">Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {report.matchups.map((m) => {
                    const margin = Math.abs(m.p1 - m.p2);
                    return (
                      <tr key={m.matchup_id}>
                        <td className="mono" style={{ color: 'var(--muted)' }}>
                          #{m.matchup_id}
                        </td>
                        <td style={{ fontWeight: m.winner === m.r1 ? 800 : 500, color: m.winner === m.r1 ? '#34d399' : undefined }}>
                          {m.team1}
                        </td>
                        <td className="num" style={{ fontWeight: 700 }}>
                          {m.p1.toFixed(2)}
                        </td>
                        <td style={{ fontWeight: m.winner === m.r2 ? 800 : 500, color: m.winner === m.r2 ? '#34d399' : undefined }}>
                          {m.team2}
                        </td>
                        <td className="num" style={{ fontWeight: 700 }}>
                          {m.p2.toFixed(2)}
                        </td>
                        <td className="num" style={{ color: 'var(--muted)' }}>
                          +{margin.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {histTab === '2026' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Week</th>
                  <th>High Scorer</th>
                  <th className="num">High Pts</th>
                  <th>Low Scorer</th>
                  <th className="num">Low Pts</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {[...history.current_season.weeks].reverse().map((w) => (
                  <tr key={w.week}>
                    <td className="mono" style={{ fontWeight: 700 }}>
                      Week {w.week}
                    </td>
                    <td style={{ color: '#34d399', fontWeight: 600 }}>{w.high_scorer.team_name}</td>
                    <td className="num">{w.high_scorer.points.toFixed(2)}</td>
                    <td style={{ color: '#fb7185' }}>{w.low_scorer.team_name}</td>
                    <td className="num">{w.low_scorer.points.toFixed(2)}</td>
                    <td>
                      <span className="badge badge-muted">{w.source}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {histTab === 'records' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Season</th>
                  <th>Week</th>
                  <th>Team</th>
                  <th>Opponent</th>
                  <th className="num">Lock-In Score</th>
                </tr>
              </thead>
              <tbody>
                {history.all_time_single_week_highs.map((r, idx) => (
                  <tr key={idx}>
                    <td className="mono" style={{ color: idx < 3 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{idx + 1}
                    </td>
                    <td className="mono">{r.season}</td>
                    <td className="mono">Wk {r.week}</td>
                    <td style={{ fontWeight: 700 }}>{r.team}</td>
                    <td style={{ color: 'var(--muted)' }}>vs {r.opp}</td>
                    <td className="num" style={{ fontWeight: 800, color: 'var(--gold)' }}>
                      {r.points.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
