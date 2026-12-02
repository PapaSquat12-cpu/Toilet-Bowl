import React, { useMemo, useState } from 'react';
import { AlertTriangle, Award, Info, ShieldAlert, Trophy } from 'lucide-react';
import { AwardMipRow, AwardsData, AwardTotalRow } from '../types';

interface Props {
  data: AwardsData;
}

type AwardTab = 'mvp' | 'roy' | 'mip';

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function DeltaBadge({ rankDelta, chanceDelta }: { rankDelta: number | null; chanceDelta: number | null }) {
  if (rankDelta === null && chanceDelta === null) {
    return <span style={{ color: 'var(--dim)' }}>—</span>;
  }
  const cd = chanceDelta !== null ? chanceDelta * 100 : 0;
  const color =
    (rankDelta ?? 0) > 0 || cd > 0.25
      ? '#34d399'
      : (rankDelta ?? 0) < 0 || cd < -0.25
      ? '#fb7185'
      : 'var(--muted)';
  const rTxt = rankDelta === null || rankDelta === 0 ? '—' : rankDelta > 0 ? `▲${rankDelta}` : `▼${Math.abs(rankDelta)}`;
  const cTxt = chanceDelta === null ? '' : ` (${cd >= 0 ? '+' : ''}${cd.toFixed(1)}%)`;
  return (
    <span className="mono" style={{ fontSize: 12, color, fontWeight: 600 }}>
      {rTxt}
      {cTxt}
    </span>
  );
}

export const AwardsPage: React.FC<Props> = ({ data }) => {
  const [race, setRace] = useState<AwardTab>('mvp');
  const [showFullPool, setShowFullPool] = useState(false);

  const mvpFav = useMemo(
    () => [...data.mvp.contenders].sort((a, b) => b.chance - a.chance)[0] ?? data.mvp.leaderboard[0],
    [data]
  );
  const royFav = useMemo(
    () => [...data.roy.contenders].sort((a, b) => b.chance - a.chance)[0] ?? data.roy.leaderboard[0],
    [data]
  );
  const mipFav = useMemo(
    () => [...data.mip.contenders].sort((a, b) => b.chance - a.chance)[0] ?? data.mip.leaderboard[0],
    [data]
  );

  const mvpRows: AwardTotalRow[] = showFullPool ? data.mvp.leaderboard : data.mvp.contenders;
  const royRows: AwardTotalRow[] = showFullPool ? data.roy.leaderboard : data.roy.contenders;
  const mipRows: AwardMipRow[] = showFullPool ? data.mip.leaderboard : data.mip.contenders;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Fantasy Awards Race — MVP, ROY &amp; MIP</h1>
          <p className="page-sub">
            Season {data.season}–{String(Number(data.season) + 1).slice(-2)} · Verified NBA regular-season stats through{' '}
            <span className="mono">{data.last_final_date}</span> · {data.simulations.toLocaleString()} joint Monte Carlo projections
          </p>
        </div>
        <div className="controls-bar" style={{ marginBottom: 0 }}>
          <button
            className={`btn ${race === 'mvp' ? 'btn-primary' : ''}`}
            onClick={() => {
              setRace('mvp');
              setShowFullPool(false);
            }}
          >
            MVP Race ({data.mvp.contenders.length})
          </button>
          <button
            className={`btn ${race === 'roy' ? 'btn-primary' : ''}`}
            onClick={() => {
              setRace('roy');
              setShowFullPool(false);
            }}
          >
            ROY Race ({data.roy.contenders.length})
          </button>
          <button
            className={`btn ${race === 'mip' ? 'btn-primary' : ''}`}
            onClick={() => {
              setRace('mip');
              setShowFullPool(false);
            }}
          >
            MIP Race ({data.mip.contenders.length})
          </button>
        </div>
      </div>

      {/* Overview KPI Cards */}
      <div className="stat-grid">
        <div className="card card-gold" style={{ cursor: 'pointer' }} onClick={() => setRace('mvp')}>
          <div className="kpi-label">MVP Odds Favorite · Points Leader</div>
          <div className="kpi-val" style={{ fontSize: 20 }}>
            {mvpFav ? mvpFav.name : '—'}
          </div>
          <div className="kpi-sub">
            {mvpFav
              ? `${pct(mvpFav.chance)} modeled · ${mvpFav.total.toFixed(1)} FP (${mvpFav.ppg.toFixed(1)}/G) · ${mvpFav.fantasy_team}`
              : '—'}
          </div>
        </div>

        <div className="card" style={{ cursor: 'pointer' }} onClick={() => setRace('roy')}>
          <div className="kpi-label">ROY Favorite (Excl. Two-Ways)</div>
          <div className="kpi-val" style={{ fontSize: 20, color: '#38bdf8' }}>
            {royFav ? royFav.name : '—'}
          </div>
          <div className="kpi-sub">
            {royFav
              ? `${pct(royFav.chance)} modeled · ${royFav.total.toFixed(1)} FP (${royFav.ppg.toFixed(1)}/G) · ${royFav.fantasy_team}`
              : '—'}
          </div>
        </div>

        <div className="card" style={{ cursor: 'pointer' }} onClick={() => setRace('mip')}>
          <div className="kpi-label">MIP Favorite (Composite √Δ36×ΔG)</div>
          <div className="kpi-val" style={{ fontSize: 20, color: '#34d399' }}>
            {mipFav ? mipFav.name : '—'}
          </div>
          <div className="kpi-sub">
            {mipFav
              ? `${pct(mipFav.chance)} modeled · Score ${mipFav.combined_score?.toFixed(2) ?? '—'} (${(mipFav.gain_36 ?? 0) >= 0 ? '+' : ''}${mipFav.gain_36?.toFixed(1)}/36) · ${mipFav.fantasy_team}`
              : '—'}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Two-Way Eligibility Policy</div>
          <div className="kpi-val mono" style={{ fontSize: 22 }}>
            {data.policy.two_way_count} Excluded
          </div>
          <div className="kpi-sub">
            Removed from ROY ({data.policy.excluded_roy_players.length}) &amp; MIP ({data.policy.excluded_mip_players.length}) · Snapshot{' '}
            {data.policy.two_way_source_updated ?? '—'}
          </div>
        </div>
      </div>

      {/* Main Race Card */}
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-title" style={{ flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {race === 'mvp' && <Trophy size={18} color="#f59e0b" />}
            {race === 'roy' && <Award size={18} color="#38bdf8" />}
            {race === 'mip' && <Award size={18} color="#34d399" />}
            {race === 'mvp'
              ? `MVP Race — Cumulative League Fantasy Points (${data.mvp.total_participants} players)`
              : race === 'roy'
              ? `Rookie of the Year Race — Verified Standard-Contract Rookies (${data.roy.total_eligible} eligible)`
              : `Most Improved Player Race — Composite Score √(ΔFP/36 × ΔFP/G) (${data.mip.total_on_pace} on pace · ${data.mip.total_pool} simulated)`}
          </span>
          <div className="controls-bar" style={{ marginBottom: 0 }}>
            <button
              className={`btn ${!showFullPool ? 'btn-active' : ''}`}
              onClick={() => setShowFullPool(false)}
            >
              {race === 'mip' ? 'Contenders (>5% Win %)' : 'Contenders (>0.1% Win %)'}
            </button>
            <button
              className={`btn ${showFullPool ? 'btn-active' : ''}`}
              onClick={() => setShowFullPool(true)}
            >
              {race === 'mvp'
                ? 'Top 35 Total FP Leaders'
                : race === 'roy'
                ? 'Top 30 Eligible Rookies'
                : 'All On-Pace Leaders (Top 30)'}
            </button>
          </div>
        </div>

        {/* Policy Note Strip */}
        <div
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 10,
            background: 'var(--bg-elev)',
            border: '1px solid var(--border)',
            fontSize: 12.5,
            color: 'var(--muted)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <Info size={16} color="#38bdf8" style={{ flexShrink: 0 }} />
          <div>
            {race === 'mvp' && (
              <span>
                <strong>MVP Eligibility:</strong> Open to all active NBA players regardless of contract type. Ranked by cumulative verified
                regular-season Toilet Bowl fantasy points; Win % models remaining team schedule, availability, and injury windows.
              </span>
            )}
            {race === 'roy' && (
              <span>
                <strong>ROY Policy:</strong> Requires zero prior NBA regular-season experience (<span className="mono">years_exp = 0</span>) and
                excludes verified NBA two-way contracts ({data.policy.excluded_roy_players.length} two-way rookies excluded unless converted to a
                standard contract).
              </span>
            )}
            {race === 'mip' && (
              <span>
                <strong>MIP Policy:</strong> {data.policy.mip_rule}
                {data.mip.no_winner_chance > 0.005 && (
                  <>
                    {' '}
                    (<span className="mono">{pct(data.mip.no_winner_chance)}</span> of sims produced no qualified positive-gain winner.)
                  </>
                )}
              </span>
            )}
          </div>
        </div>

        {(race === 'mvp' || race === 'roy') && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Wk Δ</th>
                  <th>Player</th>
                  <th>NBA</th>
                  <th>Status</th>
                  <th>Fantasy Team</th>
                  <th className="num">GP</th>
                  <th className="num">FP/G</th>
                  <th className="num">Total FP</th>
                  <th className="num">Win %</th>
                  <th className="num">Odds Δ</th>
                </tr>
              </thead>
              <tbody>
                {(race === 'mvp' ? mvpRows : royRows).map((r) => (
                  <tr key={r.id}>
                    <td className="mono" style={{ fontWeight: 800, color: r.rank <= 3 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{r.rank}
                    </td>
                    <td>
                      <DeltaBadge rankDelta={r.rank_delta} chanceDelta={null} />
                    </td>
                    <td>
                      <span style={{ fontWeight: 700 }}>{r.name}</span>{' '}
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>{r.positions.join('/')}</span>
                    </td>
                    <td className="mono">{r.nba_team}</td>
                    <td>
                      {r.injury_status ? (
                        <span className="badge badge-red">{r.injury_status}</span>
                      ) : (
                        <span className="badge badge-green">ACT</span>
                      )}
                    </td>
                    <td style={{ color: r.fantasy_team === 'Free Agent' ? 'var(--dim)' : 'var(--text)' }}>{r.fantasy_team}</td>
                    <td className="num">{r.gp}</td>
                    <td className="num">{r.ppg.toFixed(2)}</td>
                    <td className="num" style={{ fontWeight: 700 }}>
                      {r.total.toFixed(2)}
                    </td>
                    <td className="num" style={{ fontWeight: 800, color: r.chance >= 0.1 ? 'var(--gold)' : '#38bdf8' }}>
                      {r.chance >= 0.001 ? pct(r.chance) : '<0.1%'}
                    </td>
                    <td className="num">
                      <DeltaBadge rankDelta={null} chanceDelta={r.chance_delta} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {race === 'mip' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Wk Δ</th>
                  <th>Player</th>
                  <th>NBA</th>
                  <th>Status</th>
                  <th>Fantasy Team</th>
                  <th className="num">GP</th>
                  <th className="num">MIN</th>
                  <th className="num">FP/36 (Prior → Cur)</th>
                  <th className="num">ΔFP/36</th>
                  <th className="num">FP/G (Prior → Cur)</th>
                  <th className="num">ΔFP/G</th>
                  <th className="num">Combined √</th>
                  <th className="num">Win %</th>
                  <th className="num">Odds Δ</th>
                </tr>
              </thead>
              <tbody>
                {mipRows.length === 0 ? (
                  <tr>
                    <td colSpan={15} style={{ textAlign: 'center', color: 'var(--muted)', padding: 28 }}>
                      No on-pace MIP candidates currently exceed the 5% win probability display cutoff. Click &ldquo;All On-Pace Leaders&rdquo; above to inspect the full table.
                    </td>
                  </tr>
                ) : (
                  mipRows.map((r) => (
                    <tr key={r.id}>
                      <td className="mono" style={{ fontWeight: 800, color: r.rank && r.rank <= 3 ? '#34d399' : 'var(--muted)' }}>
                        {r.rank ? `#${r.rank}` : '—'}
                      </td>
                      <td>
                        <DeltaBadge rankDelta={r.rank_delta} chanceDelta={null} />
                      </td>
                      <td>
                        <span style={{ fontWeight: 700 }}>{r.name}</span>{' '}
                        <span style={{ fontSize: 11, color: 'var(--dim)' }}>{r.positions.join('/')}</span>
                      </td>
                      <td className="mono">{r.nba_team}</td>
                      <td>
                        {r.injury_status ? (
                          <span className="badge badge-red">{r.injury_status}</span>
                        ) : (
                          <span className="badge badge-green">ACT</span>
                        )}
                      </td>
                      <td style={{ color: r.fantasy_team === 'Free Agent' ? 'var(--dim)' : 'var(--text)' }}>{r.fantasy_team}</td>
                      <td className="num">
                        {r.gp}/{r.team_elapsed_gp}
                      </td>
                      <td className="num">{r.minutes.toFixed(0)}</td>
                      <td className="num" style={{ color: 'var(--muted)' }}>
                        {r.prior_per36.toFixed(1)} → <strong style={{ color: 'var(--text)' }}>{r.current_per36?.toFixed(1) ?? '—'}</strong>
                      </td>
                      <td
                        className="num"
                        style={{
                          fontWeight: 700,
                          color: (r.gain_36 ?? 0) > 0 ? '#34d399' : '#fb7185',
                        }}
                      >
                        {r.gain_36 !== null ? `${r.gain_36 >= 0 ? '+' : ''}${r.gain_36.toFixed(2)}` : '—'}
                      </td>
                      <td className="num" style={{ color: 'var(--muted)' }}>
                        {r.prior_ppg.toFixed(1)} → <strong style={{ color: 'var(--text)' }}>{r.current_ppg?.toFixed(1) ?? '—'}</strong>
                      </td>
                      <td
                        className="num"
                        style={{
                          fontWeight: 700,
                          color: (r.gain_pg ?? 0) > 0 ? '#34d399' : '#fb7185',
                        }}
                      >
                        {r.gain_pg !== null ? `${r.gain_pg >= 0 ? '+' : ''}${r.gain_pg.toFixed(2)}` : '—'}
                      </td>
                      <td className="num" style={{ fontWeight: 800, color: 'var(--gold)' }}>
                        {r.combined_score !== null ? r.combined_score.toFixed(2) : '—'}
                      </td>
                      <td className="num" style={{ fontWeight: 800, color: r.chance >= 0.05 ? '#34d399' : 'var(--muted)' }}>
                        {r.chance >= 0.001 ? pct(r.chance) : '<0.1%'}
                      </td>
                      <td className="num">
                        <DeltaBadge rankDelta={null} chanceDelta={r.chance_delta} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Policy, Two-Way Exclusions & Simulation Caveats */}
      <div className="grid-2">
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ShieldAlert size={17} color="#f59e0b" />
              Eligibility Rules &amp; Simulation Caveats
            </span>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--muted)', fontSize: 13, lineHeight: 1.65 }}>
            {data.policy.caveats.map((c, idx) => (
              <li key={idx} style={{ marginBottom: 6 }}>
                {c}
              </li>
            ))}
          </ul>
        </div>

        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={17} color="#38bdf8" />
              Two-Way Contract Audit ({data.policy.two_way_source_updated ?? 'Snapshot'})
            </span>
            {data.policy.two_way_live_refreshed && <span className="badge badge-green">Live Verified</span>}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.6 }}>
            <p style={{ marginTop: 0 }}>
              <strong>Excluded from ROY ({data.policy.excluded_roy_players.length}):</strong>{' '}
              {data.policy.excluded_roy_players.length > 0 ? data.policy.excluded_roy_players.join(', ') : 'None'}
            </p>
            <p>
              <strong>Excluded from MIP ({data.policy.excluded_mip_players.length}):</strong>{' '}
              {data.policy.excluded_mip_players.length > 0 ? data.policy.excluded_mip_players.join(', ') : 'None'}
            </p>
            {data.policy.discrepancies.length > 0 && (
              <div
                style={{
                  marginTop: 10,
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: 'rgba(245, 158, 11, 0.08)',
                  border: '1px solid rgba(245, 158, 11, 0.25)',
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--gold)', marginBottom: 4 }}>
                  Tracker vs. Sleeper Status Discrepancies (Conservatively Excluded Pending Conversion Check):
                </div>
                {data.policy.discrepancies.map((d, i) => (
                  <div key={i} className="mono" style={{ fontSize: 11.5 }}>
                    • {d}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
