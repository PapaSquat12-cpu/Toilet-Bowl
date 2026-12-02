import React, { useMemo, useState } from 'react';
import { Calculator, CheckCircle2, Clock, Lock, XCircle } from 'lucide-react';
import { LockInData, LockInPlayer } from '../types';
import { lockDp, probBeatInRemaining } from '../lib/lockinMath';

interface Props {
  data: LockInData;
}

export const LockInPage: React.FC<Props> = ({ data }) => {
  const [selectedRid, setSelectedRid] = useState<number>(data.teams[0]?.roster_id ?? 1);
  const team = useMemo(
    () => data.teams.find((t) => t.roster_id === selectedRid) ?? data.teams[0],
    [data.teams, selectedRid]
  );

  const [calcPid, setCalcPid] = useState<string>(team?.players[0]?.id ?? '');
  const [testScore, setTestScore] = useState<string>('30');
  const [customRem, setCustomRem] = useState<number>(2);

  const activeCalcPlayer = useMemo(
    () => team?.players.find((p) => p.id === calcPid) ?? team?.players[0],
    [team, calcPid]
  );

  const handleSelectPlayerForCalc = (p: LockInPlayer) => {
    setCalcPid(p.id);
    setTestScore(p.latest_final_fp !== null ? String(p.latest_final_fp) : String(Math.round(p.mu + 4)));
    setCustomRem(Math.max(0, p.remaining_games.length));
  };

  const calcResult = useMemo(() => {
    if (!activeCalcPlayer) return null;
    const score = parseFloat(testScore);
    if (!Number.isFinite(score)) return null;
    const remK = Math.max(0, Math.min(4, customRem));
    const qs =
      remK === activeCalcPlayer.remaining_games.length && activeCalcPlayer.remaining_games.length > 0
        ? activeCalcPlayer.remaining_games.map((g) => g.play_prob)
        : new Array<number>(remK).fill(activeCalcPlayer.play_prob);
    const { ev } = lockDp(activeCalcPlayer.mu, activeCalcPlayer.sigma, qs);
    const pBeat = probBeatInRemaining(score, activeCalcPlayer.mu, activeCalcPlayer.sigma, qs);
    const edge = score - ev;
    return { score, remK, ev, pBeat, edge };
  }, [activeCalcPlayer, testScore, customRem]);

  const lockedCount = team ? team.players.filter((p) => p.locked !== null).length : 0;
  const lockedSum = team
    ? team.players.reduce((s, p) => s + (p.locked ? p.locked.score : 0), 0)
    : 0;

  const getAdvice = (p: LockInPlayer) => {
    if (p.locked) {
      return {
        label: `LOCKED ${p.locked.score.toFixed(1)}`,
        cls: 'badge-green',
        detail: `Locked from ${p.locked.date}`,
      };
    }
    if (p.storage === 'taxi') {
      return { label: 'TAXI', cls: 'badge-muted', detail: 'Not in active lineup' };
    }
    const remN = p.remaining_games.length;
    if (p.latest_final_fp !== null) {
      if (remN === 0) {
        return p.latest_final_fp >= team.weakest_starter_val * 0.92
          ? { label: 'KEEP / LOCK', cls: 'badge-green', detail: 'No games left; fits starter pace' }
          : { label: 'BENCH WATCH', cls: 'badge-gold', detail: `No games left; trails starter floor (${team.weakest_starter_val.toFixed(1)})` };
      }
      if (p.latest_final_fp >= p.dp_ev_remaining) {
        if (p.latest_final_fp < team.weakest_starter_val * 0.9) {
          return {
            label: 'SLOT WATCH',
            cls: 'badge-gold',
            detail: `Beats own EV (${p.dp_ev_remaining.toFixed(1)}), but trails 9-slot floor (${team.weakest_starter_val.toFixed(1)})`,
          };
        }
        return {
          label: 'CLEAR LOCK',
          cls: 'badge-green',
          detail: `Exceeds pass EV (${p.dp_ev_remaining.toFixed(1)}) across ${remN} left`,
        };
      }
      return {
        label: 'PASS',
        cls: 'badge-red',
        detail: `Pass (${p.latest_final_fp.toFixed(1)} < ${p.dp_ev_remaining.toFixed(1)} EV w/ ${remN} left)`,
      };
    }
    if (remN === 0) {
      return { label: 'NO GAMES', cls: 'badge-muted', detail: '0 games remaining' };
    }
    return {
      label: `LOCK ≥ ${(p.lock_threshold_next ?? p.dp_ev_remaining).toFixed(1)}`,
      cls: 'badge-blue',
      detail: `${remN} game${remN > 1 ? 's' : ''} left · Pass EV ${p.dp_ev_remaining.toFixed(1)}`,
    };
  };

  if (!team) return null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Lock-In Guidance — Week {data.current_week}</h1>
          <p className="page-sub">
            Select any franchise for Mon–Sun schedule counts, sequential Lock-In thresholds, and 9-slot starter floors ({data.week_start} to {data.week_end}).
          </p>
        </div>
        <select
          className="select"
          value={team.roster_id}
          onChange={(e) => {
            const nextRid = Number(e.target.value);
            setSelectedRid(nextRid);
            const nextT = data.teams.find((x) => x.roster_id === nextRid);
            if (nextT?.players[0]) handleSelectPlayerForCalc(nextT.players[0]);
          }}
        >
          {data.teams.map((t) => (
            <option key={t.roster_id} value={t.roster_id}>
              {t.team_name} ({t.owner})
            </option>
          ))}
        </select>
      </div>

      {/* Team KPIs */}
      <div className="stat-grid">
        <div className="card card-gold">
          <div className="kpi-label">Optimal 9-Slot Projected Week</div>
          <div className="kpi-val mono">{team.optimal_proj_total.toFixed(1)}</div>
          <div className="kpi-sub">Using current locks + optimal remaining Lock-In DP</div>
        </div>
        <div className="card">
          <div className="kpi-label">Locked So Far</div>
          <div className="kpi-val mono">{lockedSum.toFixed(1)}</div>
          <div className="kpi-sub">{lockedCount} of 9 starting slots locked</div>
        </div>
        <div className="card">
          <div className="kpi-label">9-Slot Starter Cutoff</div>
          <div className="kpi-val mono">{team.weakest_starter_val.toFixed(1)}</div>
          <div className="kpi-sub">9th-highest expected slot value on roster</div>
        </div>
        <div className="card">
          <div className="kpi-label">Guidance Note</div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 6, lineHeight: 1.45 }}>
            In Sleeper Lock-In, moving an unlocked player out of a starter spot or onto bench forfeits prior scores — always verify slot eligibility before tip.
          </div>
        </div>
      </div>

      {/* Interactive What-If Score Calculator */}
      <div className="card" style={{ marginBottom: 18 }}>
        <div className="card-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Calculator size={16} color="#f59e0b" />
            Interactive Lock / Pass Calculator
          </span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>Click any row below to load that player</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, alignItems: 'end' }}>
          <div>
            <label className="kpi-label" style={{ display: 'block', marginBottom: 5 }}>Player</label>
            <select
              className="select"
              style={{ width: '100%' }}
              value={activeCalcPlayer?.id ?? ''}
              onChange={(e) => {
                const p = team.players.find((x) => x.id === e.target.value);
                if (p) handleSelectPlayerForCalc(p);
              }}
            >
              {team.players.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (μ {p.mu.toFixed(1)}, {p.remaining_games.length} left)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="kpi-label" style={{ display: 'block', marginBottom: 5 }}>Candidate Score (FP)</label>
            <input
              type="number"
              step="0.5"
              className="input mono"
              style={{ width: '100%' }}
              value={testScore}
              onChange={(e) => setTestScore(e.target.value)}
            />
          </div>
          <div>
            <label className="kpi-label" style={{ display: 'block', marginBottom: 5 }}>Games Remaining</label>
            <select
              className="select"
              style={{ width: '100%' }}
              value={customRem}
              onChange={(e) => setCustomRem(Number(e.target.value))}
            >
              {[0, 1, 2, 3, 4].map((k) => (
                <option key={k} value={k}>{k} game{k === 1 ? '' : 's'} remaining</option>
              ))}
            </select>
          </div>
          {calcResult && activeCalcPlayer && (
            <div style={{ background: 'var(--bg-elev)', borderRadius: 10, padding: '8px 12px', border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span style={{ color: 'var(--muted)' }}>Pass EV ({calcResult.remK}g):</span>
                <strong className="mono">{calcResult.ev.toFixed(2)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span style={{ color: 'var(--muted)' }}>P(Beat {calcResult.score.toFixed(1)}):</span>
                <strong className="mono">{(calcResult.pBeat * 100).toFixed(1)}%</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginTop: 2 }}>
                <span style={{ fontWeight: 700 }}>Verdict:</span>
                <strong className={calcResult.edge >= 0 ? 'delta-pos' : 'delta-neg'}>
                  {calcResult.edge >= 0 ? `LOCK (+${calcResult.edge.toFixed(1)})` : `PASS (${calcResult.edge.toFixed(1)})`}
                </strong>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Team Roster Table */}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Slot</th>
              <th>Player</th>
              <th className="num">Proj μ ± σ</th>
              <th className="num">Szn Avg (Max)</th>
              <th>This Week Played</th>
              <th>Remaining Schedule</th>
              <th className="num">Pass EV</th>
              <th>Guidance</th>
            </tr>
          </thead>
          <tbody>
            {team.players.map((p) => {
              const adv = getAdvice(p);
              return (
                <tr
                  key={p.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => handleSelectPlayerForCalc(p)}
                >
                  <td>
                    <span className={`badge ${p.locked ? 'badge-green' : p.current_slot === 'BN' ? 'badge-muted' : p.current_slot === 'IR' || p.current_slot === 'TAXI' ? 'badge-red' : 'badge-gold'}`}>
                      {p.current_slot}
                    </span>
                  </td>
                  <td>
                    <div style={{ fontWeight: 700 }}>
                      {p.name}{' '}
                      <span style={{ color: 'var(--muted)', fontWeight: 500, fontSize: 11.5 }}>
                        {p.nba_team ?? 'FA'} · {p.positions.join('/')}
                      </span>
                    </div>
                    {p.injury_status && (
                      <span className="badge badge-red" style={{ fontSize: 10, marginTop: 2 }}>
                        {p.injury_status}
                      </span>
                    )}
                  </td>
                  <td className="num">
                    {p.mu.toFixed(1)} <span style={{ color: 'var(--dim)' }}>±{p.sigma.toFixed(1)}</span>
                  </td>
                  <td className="num" style={{ color: 'var(--muted)' }}>
                    {p.season_avg !== null ? `${p.season_avg.toFixed(1)} (${p.season_best?.toFixed(0)})` : '—'}
                  </td>
                  <td>
                    {p.played_games.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {p.played_games.map((g, i) => (
                          <span
                            key={i}
                            className={`badge mono ${i === p.played_games.length - 1 ? 'badge-gold' : 'badge-muted'}`}
                          >
                            {g.date.slice(5)}: {g.fp.toFixed(1)}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--dim)', fontSize: 12 }}>None yet</span>
                    )}
                  </td>
                  <td>
                    {p.remaining_games.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {p.remaining_games.map((g, i) => (
                          <span key={i} className="badge badge-muted" style={{ fontSize: 11 }}>
                            {g.day_label.split(' ')[0]} {g.home ? 'vs' : '@'} {g.opp}
                            {g.b2b ? ' B2B' : ''}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--dim)', fontSize: 12 }}>Done for week</span>
                    )}
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {p.dp_ev_remaining > 0 ? p.dp_ev_remaining.toFixed(1) : '—'}
                  </td>
                  <td>
                    <div>
                      <span className={`badge ${adv.cls}`}>{adv.label}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>{adv.detail}</div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
