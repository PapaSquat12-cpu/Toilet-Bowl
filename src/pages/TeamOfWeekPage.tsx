import React, { useMemo, useState } from 'react';
import { Award, Crown } from 'lucide-react';
import { TeamOfWeekData } from '../types';

interface Props {
  data: TeamOfWeekData;
}

export const TeamOfWeekPage: React.FC<Props> = ({ data }) => {
  const [selectedWeek, setSelectedWeek] = useState<number>(data.weeks[0]?.week ?? 1);
  const [popMode, setPopMode] = useState<'all' | 'rostered'>('all');

  const weekObj = useMemo(
    () => data.weeks.find((w) => w.week === selectedWeek) ?? data.weeks[0],
    [data.weeks, selectedWeek]
  );

  const lineup = popMode === 'all' ? weekObj?.lineup ?? [] : weekObj?.lineup_rostered_only ?? [];
  const totalScore = popMode === 'all' ? weekObj?.total_best ?? 0 : weekObj?.total_rostered_only ?? 0;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Team of the Week</h1>
          <p className="page-sub">
            Optimal 9-slot Lock-In starting lineup (PG, SG, G, SF, PF, F, C, C, UTIL) for each completed week.
          </p>
        </div>
        <span className="badge badge-gold">Updated Weekly · Mondays</span>
      </div>

      {/* Week Selector & Mode Toggle */}
      <div className="card" style={{ marginBottom: 18 }}>
        <div className="controls-bar" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {data.weeks.map((w) => (
              <button
                key={w.week}
                className={`btn ${w.week === weekObj?.week ? 'btn-primary' : ''}`}
                onClick={() => setSelectedWeek(w.week)}
              >
                Week {w.week} ({w.total_best.toFixed(1)})
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className={`btn ${popMode === 'all' ? 'btn-active' : ''}`}
              onClick={() => setPopMode('all')}
            >
              All NBA Players
            </button>
            <button
              className={`btn ${popMode === 'rostered' ? 'btn-active' : ''}`}
              onClick={() => setPopMode('rostered')}
            >
              Rostered at Tip Only
            </button>
          </div>
        </div>
      </div>

      {weekObj && (
        <div className="card card-gold" style={{ marginBottom: 22 }}>
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Crown size={18} color="#f59e0b" />
              Week {weekObj.week} Optimal Lineup ({weekObj.first_date} to {weekObj.last_date})
            </span>
            <span className="mono" style={{ fontSize: 22, fontWeight: 800, color: 'var(--gold)' }}>
              {totalScore.toFixed(2)} pts
            </span>
          </div>

          <div className="grid-3">
            {lineup.map((row) => {
              const isFa = row.owner_rid === null;
              return (
                <div
                  key={row.slot + row.player_id}
                  style={{
                    background: 'var(--bg-elev)',
                    border: '1px solid var(--border)',
                    borderRadius: 12,
                    padding: '12px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="badge badge-gold">{row.slot}</span>
                    <span className="mono" style={{ fontSize: 19, fontWeight: 800, color: '#34d399' }}>
                      {row.score.toFixed(2)}
                    </span>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 15 }}>
                    {row.player}{' '}
                    <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--muted)' }}>
                      {row.team} · {row.pos}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--muted)' }}>
                    <span>
                      {isFa ? (
                        <span className="badge badge-muted">Free Agent</span>
                      ) : (
                        <strong style={{ color: 'var(--text)' }}>{row.team_name}</strong>
                      )}
                    </span>
                    <span className="mono">
                      {row.date} vs {row.opp}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--dim)' }}>
                    Weekly total across {row.games} games: <span className="mono">{row.total_fp.toFixed(1)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Leaderboards */}
      <div className="grid-2">
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Award size={16} color="#f59e0b" />
              Most Selected Players (Weeks 1–{data.last_completed_week})
            </span>
          </div>
          <div className="table-wrap" style={{ border: 'none' }}>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Player</th>
                  <th>NBA</th>
                  <th>Pos</th>
                  <th className="num">Appearances</th>
                </tr>
              </thead>
              <tbody>
                {data.player_leaders.slice(0, 15).map((p, idx) => (
                  <tr key={p.player_id}>
                    <td className="mono" style={{ color: 'var(--muted)' }}>{idx + 1}</td>
                    <td style={{ fontWeight: 700 }}>{p.player}</td>
                    <td style={{ color: 'var(--muted)' }}>{p.team}</td>
                    <td><span className="badge badge-muted">{p.pos}</span></td>
                    <td className="num">
                      <span className="badge badge-gold">{p.appearances}×</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <span>Franchise Appearances (Tip-Off Owners)</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            {data.franchise_leaders.map((f) => {
              const maxApp = Math.max(1, data.franchise_leaders[0]?.appearances ?? 1);
              const pct = (f.appearances / maxApp) * 100;
              return (
                <div key={f.roster_id}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                    <span>
                      <strong>{f.team_name}</strong>{' '}
                      <span style={{ color: 'var(--muted)', fontSize: 12 }}>({f.owner})</span>
                    </span>
                    <span className="mono" style={{ fontWeight: 700, color: 'var(--gold)' }}>
                      {f.appearances}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ width: `${pct}%`, background: 'linear-gradient(90deg, #f59e0b, #fbbf24)' }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
