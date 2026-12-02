import React, { useState } from 'react';
import { BarChart3, ShieldAlert, TrendingUp } from 'lucide-react';
import { ForecastData } from '../types';

interface Props {
  data: ForecastData;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const deltaBadge = (d: number | null) => {
  if (d === null || Math.abs(d) < 0.0005) return <span className="delta-flat">—</span>;
  const cls = d > 0 ? 'delta-pos' : 'delta-neg';
  return (
    <span className={cls}>
      {d > 0 ? '+' : ''}
      {(d * 100).toFixed(1)}%
    </span>
  );
};

export const ForecastPage: React.FC<Props> = ({ data }) => {
  const [scenario, setScenario] = useState<'baseline' | 'fast' | 'slow'>('baseline');

  const sorted = [...data.teams].sort((a, b) => {
    const tA = scenario === 'fast' ? a.fast_title_prob : scenario === 'slow' ? a.slow_title_prob : a.title_prob;
    const tB = scenario === 'fast' ? b.fast_title_prob : scenario === 'slow' ? b.slow_title_prob : b.title_prob;
    const pA = scenario === 'fast' ? a.fast_playoff_prob : scenario === 'slow' ? a.slow_playoff_prob : a.playoff_prob;
    const pB = scenario === 'fast' ? b.fast_playoff_prob : scenario === 'slow' ? b.slow_playoff_prob : b.playoff_prob;
    if (tB !== tA) return tB - tA;
    if (pB !== pA) return pB - pA;
    return b.exp_wins - a.exp_wins;
  });

  const maxTitle = Math.max(0.05, ...sorted.map((t) => t.title_prob));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Playoff &amp; Championship Forecast</h1>
          <p className="page-sub">
            {data.simulations.toLocaleString()} Monte Carlo full-season simulations (Week {data.current_week}–20 regular season + 8-team Weeks {data.playoff_start}–{data.playoff_start + 2} bracket).
          </p>
        </div>
        <span className="badge badge-gold">Updated Weekly · Mondays</span>
      </div>

      {/* Scenario Switcher */}
      <div className="card" style={{ marginBottom: 18 }}>
        <div className="controls-bar" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldAlert size={16} color="#f59e0b" />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>Injury Return Scenario:</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className={`btn ${scenario === 'baseline' ? 'btn-primary' : ''}`} onClick={() => setScenario('baseline')}>
              Baseline ({data.simulations.toLocaleString()} sims)
            </button>
            <button className={`btn ${scenario === 'fast' ? 'btn-primary' : ''}`} onClick={() => setScenario('fast')}>
              Optimistic Return ({data.sensitivity_simulations.toLocaleString()} sims)
            </button>
            <button className={`btn ${scenario === 'slow' ? 'btn-primary' : ''}`} onClick={() => setScenario('slow')}>
              Cautious / Slow Return ({data.sensitivity_simulations.toLocaleString()} sims)
            </button>
          </div>
        </div>
      </div>

      {/* Title & Playoff Visual Bars */}
      <div className="grid-2" style={{ marginBottom: 20 }}>
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <TrendingUp size={16} color="#f59e0b" />
              Championship Probability ({scenario})
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {sorted.map((t) => {
              const tv = scenario === 'fast' ? t.fast_title_prob : scenario === 'slow' ? t.slow_title_prob : t.title_prob;
              return (
                <div key={t.roster_id}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                    <span>
                      <strong>{t.team_name}</strong>{' '}
                      <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                        ({t.wins}-{t.losses})
                      </span>
                    </span>
                    <span className="mono" style={{ fontWeight: 800, color: tv >= 0.1 ? 'var(--gold)' : 'var(--text)' }}>
                      {pct(tv)}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${Math.min(100, (tv / maxTitle) * 100)}%`,
                        background: 'linear-gradient(90deg, #f59e0b, #fbbf24)',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <BarChart3 size={16} color="#34d399" />
              Playoff Odds (Top 8 Advance)
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[...sorted]
              .sort((a, b) => {
                const pA = scenario === 'fast' ? a.fast_playoff_prob : scenario === 'slow' ? a.slow_playoff_prob : a.playoff_prob;
                const pB = scenario === 'fast' ? b.fast_playoff_prob : scenario === 'slow' ? b.slow_playoff_prob : b.playoff_prob;
                return pB - pA;
              })
              .map((t) => {
                const pv = scenario === 'fast' ? t.fast_playoff_prob : scenario === 'slow' ? t.slow_playoff_prob : t.playoff_prob;
                return (
                  <div key={t.roster_id}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                      <span>
                        <strong>{t.team_name}</strong>{' '}
                        <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                          Exp Seed {t.exp_seed.toFixed(1)}
                        </span>
                      </span>
                      <span className="mono" style={{ fontWeight: 700, color: pv >= 0.75 ? '#34d399' : pv >= 0.35 ? 'var(--gold)' : '#fb7185' }}>
                        {pct(pv)}
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{
                          width: `${pv * 100}%`,
                          background: pv >= 0.75 ? '#10b981' : pv >= 0.35 ? '#f59e0b' : '#f43f5e',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* Full Forecast Table */}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Team</th>
              <th className="num">Rec</th>
              <th className="num">Playoff %</th>
              <th className="num">WoW Δ</th>
              <th className="num">Top 4 %</th>
              <th className="num">Title %</th>
              <th className="num">Exp W</th>
              <th className="num">Wk {data.current_week} Win%</th>
              <th className="num">Next-4 Avg</th>
              <th className="num">Late Avg</th>
              <th className="num">Rem SOS</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((t, idx) => {
              const pProb = scenario === 'fast' ? t.fast_playoff_prob : scenario === 'slow' ? t.slow_playoff_prob : t.playoff_prob;
              const tProb = scenario === 'fast' ? t.fast_title_prob : scenario === 'slow' ? t.slow_title_prob : t.title_prob;
              return (
                <tr key={t.roster_id} className={idx === 8 ? 'cutoff-row' : undefined}>
                  <td className="mono" style={{ color: 'var(--muted)' }}>{idx + 1}</td>
                  <td>
                    <div style={{ fontWeight: 700 }}>{t.team_name}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{t.owner} · {t.streak}</div>
                  </td>
                  <td className="num">{t.wins}-{t.losses}</td>
                  <td className="num" style={{ fontWeight: 700 }}>{pct(pProb)}</td>
                  <td className="num">{deltaBadge(t.playoff_delta)}</td>
                  <td className="num">{pct(t.top4_prob)}</td>
                  <td className="num" style={{ fontWeight: 800, color: tProb >= 0.1 ? 'var(--gold)' : undefined }}>
                    {pct(tProb)}
                  </td>
                  <td className="num">{t.exp_wins.toFixed(1)}</td>
                  <td className="num">{pct(t.cur_wk_win_prob)}</td>
                  <td className="num">{t.next4_avg.toFixed(1)}</td>
                  <td className="num">{t.late_avg.toFixed(1)}</td>
                  <td className="num" style={{ color: 'var(--muted)' }}>{t.rem_sos.toFixed(1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
