import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Play, Sparkles, Wand2 } from 'lucide-react';
import { SimPick, SimPlayer, TradeSimData } from '../types';
import {
  bestAssignment,
  packageDynastyScore,
  rawPackageSum,
  SuggestedTrade,
  suggestFairTrades,
  TradeSimResult,
} from '../lib/tradeEngine';

interface Props {
  data: TradeSimData;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const deltaFmt = (d: number, isPct = true) => {
  const val = isPct ? d * 100 : d;
  if (Math.abs(val) < 0.05) return <span className="delta-flat">0.0{isPct ? '%' : ''}</span>;
  return (
    <span className={val > 0 ? 'delta-pos' : 'delta-neg'}>
      {val > 0 ? '+' : ''}
      {val.toFixed(1)}
      {isPct ? '%' : ''}
    </span>
  );
};

interface EnrichedSuggestion extends SuggestedTrade {
  simResult?: TradeSimResult;
}

export const TradeMachinePage: React.FC<Props> = ({ data }) => {
  const [teamAId, setTeamAId] = useState<number>(data.teams[0]?.roster_id ?? 1);
  const [teamBId, setTeamBId] = useState<number>(data.teams[1]?.roster_id ?? 2);
  const [sendAPlayerIds, setSendAPlayerIds] = useState<string[]>([]);
  const [sendAPickIds, setSendAPickIds] = useState<string[]>([]);
  const [sendBPlayerIds, setSendBPlayerIds] = useState<string[]>([]);
  const [sendBPickIds, setSendBPickIds] = useState<string[]>([]);

  const [simResult, setSimResult] = useState<TradeSimResult | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<EnrichedSuggestion[]>([]);
  const [sugBusy, setSugBusy] = useState(false);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef(0);
  const pendingResolvers = useRef<Map<number, (res: TradeSimResult) => void>>(new Map());

  useEffect(() => {
    const w = new Worker(new URL('../lib/tradeSimWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev) => {
      const { requestId, result } = ev.data as { requestId: number; result: TradeSimResult };
      const fn = pendingResolvers.current.get(requestId);
      if (fn) {
        pendingResolvers.current.delete(requestId);
        fn(result);
      }
    };
    workerRef.current = w;
    return () => w.terminate();
  }, []);

  const runSim = (
    aId: number,
    bId: number,
    aPIds: string[],
    bPIds: string[],
    sims = 2500
  ): Promise<TradeSimResult> => {
    return new Promise((resolve) => {
      if (!workerRef.current) return;
      const id = ++reqIdRef.current;
      pendingResolvers.current.set(id, resolve);
      workerRef.current.postMessage({
        data,
        teamAId: aId,
        teamBId: bId,
        sendAIds: aPIds,
        sendBIds: bPIds,
        sims,
        requestId: id,
      });
    });
  };

  const teamA = useMemo(() => data.teams.find((t) => t.roster_id === teamAId)!, [data.teams, teamAId]);
  const teamB = useMemo(() => data.teams.find((t) => t.roster_id === teamBId)!, [data.teams, teamBId]);

  // Clear selections when teams swap
  const handleSelectTeamA = (id: number) => {
    if (id === teamBId) setTeamBId(teamAId);
    setTeamAId(id);
    setSendAPlayerIds([]);
    setSendAPickIds([]);
    setSuggestions([]);
    setSimResult(null);
  };
  const handleSelectTeamB = (id: number) => {
    if (id === teamAId) setTeamAId(teamBId);
    setTeamBId(id);
    setSendBPlayerIds([]);
    setSendBPickIds([]);
    setSuggestions([]);
    setSimResult(null);
  };

  const toggle = (list: string[], setList: (v: string[]) => void, id: string) => {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const sendAPlayers = useMemo(() => teamA.players.filter((p) => sendAPlayerIds.includes(p.id)), [teamA, sendAPlayerIds]);
  const sendAPicks = useMemo(() => teamA.picks.filter((pk) => sendAPickIds.includes(pk.id)), [teamA, sendAPickIds]);
  const sendBPlayers = useMemo(() => teamB.players.filter((p) => sendBPlayerIds.includes(p.id)), [teamB, sendBPlayerIds]);
  const sendBPicks = useMemo(() => teamB.picks.filter((pk) => sendBPickIds.includes(pk.id)), [teamB, sendBPickIds]);

  const consA = packageDynastyScore(sendAPlayers, sendAPicks);
  const consB = packageDynastyScore(sendBPlayers, sendBPicks);
  const rawA = rawPackageSum(sendAPlayers, sendAPicks);
  const rawB = rawPackageSum(sendBPlayers, sendBPicks);
  const gapPct = consA + consB > 0 ? Math.abs(consA - consB) / ((consA + consB) / 2) : 0;

  // Compute immediate Top-9 lineup change
  const postTop9A = useMemo(() => {
    const rem = [...teamA.players.filter((p) => !sendAPlayerIds.includes(p.id) && p.storage !== 'taxi'), ...sendBPlayers];
    return bestAssignment(rem.map((p) => ({ id: p.id, name: p.name, positions: p.positions, value: p.mu })));
  }, [teamA, sendAPlayerIds, sendBPlayers]);

  const postTop9B = useMemo(() => {
    const rem = [...teamB.players.filter((p) => !sendBPlayerIds.includes(p.id) && p.storage !== 'taxi'), ...sendAPlayers];
    return bestAssignment(rem.map((p) => ({ id: p.id, name: p.name, positions: p.positions, value: p.mu })));
  }, [teamB, sendBPlayerIds, sendAPlayers]);

  // Trigger Monte Carlo automatically when players change
  useEffect(() => {
    if (sendAPlayerIds.length === 0 && sendBPlayerIds.length === 0) {
      setSimResult(null);
      return;
    }
    let cancelled = false;
    setSimBusy(true);
    const timer = setTimeout(async () => {
      const res = await runSim(teamAId, teamBId, sendAPlayerIds, sendBPlayerIds, 2500);
      if (!cancelled) {
        setSimResult(res);
        setSimBusy(false);
      }
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [teamAId, teamBId, sendAPlayerIds, sendBPlayerIds]);

  const handleSuggestFairTrades = async () => {
    setSugBusy(true);
    const rawSugs = suggestFairTrades(
      teamA,
      teamB,
      sendAPlayerIds,
      sendAPickIds,
      sendBPlayerIds,
      sendBPickIds,
      8
    );
    setSuggestions(rawSugs.map((s) => ({ ...s })));
    for (let idx = 0; idx < rawSugs.length; idx++) {
      const s = rawSugs[idx];
      const simRes = await runSim(
        teamAId,
        teamBId,
        s.sendAPlayers.map((p) => p.id),
        s.sendBPlayers.map((p) => p.id),
        1000
      );
      setSuggestions((prev) =>
        prev.map((item, i) => (i === idx ? { ...item, simResult: simRes } : item))
      );
    }
    setSugBusy(false);
  };

  const loadSuggestion = (s: SuggestedTrade) => {
    setSendAPlayerIds(s.sendAPlayers.map((p) => p.id));
    setSendAPickIds(s.sendAPicks.map((pk) => pk.id));
    setSendBPlayerIds(s.sendBPlayers.map((p) => p.id));
    setSendBPickIds(s.sendBPicks.map((pk) => pk.id));
  };

  const renderRosterColumn = (
    team: typeof teamA,
    selectedP: string[],
    setSelectedP: (v: string[]) => void,
    selectedPk: string[],
    setSelectedPk: (v: string[]) => void,
    label: string
  ) => (
    <div className="card">
      <div className="card-title">
        <span>{label}: {team.team_name}</span>
        <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
          {team.wins}-{team.losses} · Top9 {team.top9_mu.toFixed(1)}
        </span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
        Click players or draft picks to include in the deal (or anchor them before clicking Suggest Fair Trades).
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 360, overflowY: 'auto', paddingRight: 4 }}>
        {team.players.map((p) => {
          const on = selectedP.includes(p.id);
          return (
            <button
              key={p.id}
              className={`chip-btn ${on ? 'selected' : ''}`}
              onClick={() => toggle(selectedP, setSelectedP, p.id)}
            >
              <div>
                <span style={{ fontWeight: 700 }}>{p.name}</span>{' '}
                <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                  {p.positions.join('/')} · Age {p.age ?? '?'}
                </span>
                {p.injury_status && (
                  <span className="badge badge-red" style={{ marginLeft: 6, fontSize: 10 }}>
                    {p.injury_status}
                  </span>
                )}
                {p.storage === 'taxi' && (
                  <span className="badge badge-blue" style={{ marginLeft: 6, fontSize: 10 }}>
                    TAXI
                  </span>
                )}
              </div>
              <div className="mono" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <span style={{ color: 'var(--gold)', fontWeight: 700 }}>{p.dynasty_value.toFixed(1)}</span>{' '}
                <span style={{ color: 'var(--dim)', fontSize: 11 }}>({p.mu.toFixed(1)} μ)</span>
              </div>
            </button>
          );
        })}
      </div>

      <div style={{ marginTop: 12, fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
        Owned Future Draft Picks
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {team.picks.map((pk) => {
          const on = selectedPk.includes(pk.id);
          return (
            <button
              key={pk.id}
              className={`btn ${on ? 'btn-primary' : ''}`}
              style={{ fontSize: 11.5, padding: '5px 9px' }}
              onClick={() => toggle(selectedPk, setSelectedPk, pk.id)}
            >
              {pk.label} <span className="mono">({pk.value.toFixed(1)})</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Dynasty Trade Machine &amp; Playoff Simulator</h1>
          <p className="page-sub">
            Select two teams, test custom trades, or generate fair trade packages with live in-browser Monte Carlo Playoff &amp; Title odds impact for both teams.
          </p>
        </div>
        <div className="controls-bar" style={{ marginBottom: 0 }}>
          <button className="btn btn-primary" disabled={sugBusy} onClick={handleSuggestFairTrades}>
            <Wand2 size={15} />
            {sugBusy ? 'Simulating Fair Packages...' : 'Suggest Fair Trade Packages'}
          </button>
          {(sendAPlayerIds.length > 0 || sendBPlayerIds.length > 0 || sendAPickIds.length > 0 || sendBPickIds.length > 0) && (
            <button
              className="btn"
              onClick={() => {
                setSendAPlayerIds([]);
                setSendAPickIds([]);
                setSendBPlayerIds([]);
                setSendBPickIds([]);
                setSimResult(null);
              }}
            >
              Clear Deal
            </button>
          )}
        </div>
      </div>

      {/* Team Selectors */}
      <div className="card" style={{ marginBottom: 18 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: 14, alignItems: 'center' }}>
          <div>
            <label className="kpi-label" style={{ display: 'block', marginBottom: 6 }}>Team A</label>
            <select
              className="select"
              style={{ width: '100%' }}
              value={teamAId}
              onChange={(e) => handleSelectTeamA(Number(e.target.value))}
            >
              {data.teams.map((t) => (
                <option key={t.roster_id} value={t.roster_id}>
                  {t.team_name} ({t.owner} · {t.wins}-{t.losses})
                </option>
              ))}
            </select>
          </div>
          <button
            className="btn"
            title="Swap Teams"
            onClick={() => {
              const oldA = teamAId;
              setTeamAId(teamBId);
              setTeamBId(oldA);
              setSendAPlayerIds(sendBPlayerIds);
              setSendBPlayerIds(sendAPlayerIds);
              setSendAPickIds(sendBPickIds);
              setSendBPickIds(sendAPickIds);
            }}
          >
            <ArrowLeftRight size={16} />
          </button>
          <div>
            <label className="kpi-label" style={{ display: 'block', marginBottom: 6 }}>Team B</label>
            <select
              className="select"
              style={{ width: '100%' }}
              value={teamBId}
              onChange={(e) => handleSelectTeamB(Number(e.target.value))}
            >
              {data.teams.map((t) => (
                <option key={t.roster_id} value={t.roster_id}>
                  {t.team_name} ({t.owner} · {t.wins}-{t.losses})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Trade Summary & Live Playoff/Title Simulation Panel */}
      {(sendAPlayers.length > 0 || sendBPlayers.length > 0 || sendAPicks.length > 0 || sendBPicks.length > 0) && (
        <div className="card card-gold" style={{ marginBottom: 18 }}>
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={17} color="#f59e0b" />
              Trade Impact &amp; Dynasty Fairness Analysis
            </span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {gapPct <= 0.06 ? (
                <span className="badge badge-green">Fair Deal ({(gapPct * 100).toFixed(1)}% gap)</span>
              ) : gapPct <= 0.12 ? (
                <span className="badge badge-gold">
                  Slight Edge to {consA > consB ? teamB.team_name : teamA.team_name} ({(gapPct * 100).toFixed(1)}% gap)
                </span>
              ) : (
                <span className="badge badge-red">
                  Lopsided — Favors {consA > consB ? teamB.team_name : teamA.team_name} ({(gapPct * 100).toFixed(1)}% gap)
                </span>
              )}
              {simBusy && <span className="badge badge-blue">Simulating 2,500 seasons...</span>}
            </div>
          </div>

          <div className="grid-2">
            {/* Team A Impact */}
            <div style={{ background: 'var(--bg-elev)', borderRadius: 12, padding: 14, border: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 6 }}>
                {teamA.team_name} Sends ({consA.toFixed(1)} adj / {rawA.toFixed(1)} raw)
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12, minHeight: 22 }}>
                {[...sendAPlayers.map((p) => p.name), ...sendAPicks.map((pk) => pk.label)].join(', ') || 'Nothing selected'}
              </div>
              <div className="grid-2" style={{ gap: 10 }}>
                <div>
                  <div className="kpi-label">Playoff Odds</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                    {simResult ? `${pct(simResult.teamA.beforePlayoff)} → ${pct(simResult.teamA.afterPlayoff)}` : pct(teamA.base_playoff_prob)}{' '}
                    {simResult && deltaFmt(simResult.teamA.afterPlayoff - simResult.teamA.beforePlayoff)}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Championship Odds</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                    {simResult ? `${pct(simResult.teamA.beforeTitle)} → ${pct(simResult.teamA.afterTitle)}` : pct(teamA.base_title_prob)}{' '}
                    {simResult && deltaFmt(simResult.teamA.afterTitle - simResult.teamA.beforeTitle)}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Top-4 Seed Odds</div>
                  <div className="mono" style={{ fontSize: 14 }}>
                    {simResult ? `${pct(simResult.teamA.beforeTop4)} → ${pct(simResult.teamA.afterTop4)}` : pct(teamA.base_top4_prob)}{' '}
                    {simResult && deltaFmt(simResult.teamA.afterTop4 - simResult.teamA.beforeTop4)}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Top-9 Power (FP/G)</div>
                  <div className="mono" style={{ fontSize: 14 }}>
                    {teamA.top9_mu.toFixed(1)} → {postTop9A.total.toFixed(1)}{' '}
                    {deltaFmt(postTop9A.total - teamA.top9_mu, false)}
                  </div>
                </div>
              </div>
              {!postTop9A.complete && (
                <div className="badge badge-red" style={{ marginTop: 8 }}>
                  Warning: Post-trade active roster cannot legally fill all 9 slots!
                </div>
              )}
            </div>

            {/* Team B Impact */}
            <div style={{ background: 'var(--bg-elev)', borderRadius: 12, padding: 14, border: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 6 }}>
                {teamB.team_name} Sends ({consB.toFixed(1)} adj / {rawB.toFixed(1)} raw)
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12, minHeight: 22 }}>
                {[...sendBPlayers.map((p) => p.name), ...sendBPicks.map((pk) => pk.label)].join(', ') || 'Nothing selected'}
              </div>
              <div className="grid-2" style={{ gap: 10 }}>
                <div>
                  <div className="kpi-label">Playoff Odds</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                    {simResult ? `${pct(simResult.teamB.beforePlayoff)} → ${pct(simResult.teamB.afterPlayoff)}` : pct(teamB.base_playoff_prob)}{' '}
                    {simResult && deltaFmt(simResult.teamB.afterPlayoff - simResult.teamB.beforePlayoff)}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Championship Odds</div>
                  <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
                    {simResult ? `${pct(simResult.teamB.beforeTitle)} → ${pct(simResult.teamB.afterTitle)}` : pct(teamB.base_title_prob)}{' '}
                    {simResult && deltaFmt(simResult.teamB.afterTitle - simResult.teamB.beforeTitle)}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Top-4 Seed Odds</div>
                  <div className="mono" style={{ fontSize: 14 }}>
                    {simResult ? `${pct(simResult.teamB.beforeTop4)} → ${pct(simResult.teamB.afterTop4)}` : pct(teamB.base_top4_prob)}{' '}
                    {simResult && deltaFmt(simResult.teamB.afterTop4 - simResult.teamB.beforeTop4)}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Top-9 Power (FP/G)</div>
                  <div className="mono" style={{ fontSize: 14 }}>
                    {teamB.top9_mu.toFixed(1)} → {postTop9B.total.toFixed(1)}{' '}
                    {deltaFmt(postTop9B.total - teamB.top9_mu, false)}
                  </div>
                </div>
              </div>
              {!postTop9B.complete && (
                <div className="badge badge-red" style={{ marginTop: 8 }}>
                  Warning: Post-trade active roster cannot legally fill all 9 slots!
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Suggested Fair Trade Packages */}
      {suggestions.length > 0 && (
        <div className="card" style={{ marginBottom: 18 }}>
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Wand2 size={16} color="#f59e0b" />
              Suggested Fair Trade Packages ({teamA.team_name} ↔ {teamB.team_name})
            </span>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              Within ±8.5% consolidated dynasty value · Click any package to inspect
            </span>
          </div>

          <div className="grid-2">
            {suggestions.map((s) => (
              <div
                key={s.id}
                style={{
                  background: 'var(--bg-elev)',
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span className="badge badge-gold">{s.tag}</span>
                    <span className="badge badge-green">{s.fairnessGapPct}% gap</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12.5 }}>
                    <div>
                      <div style={{ color: 'var(--muted)', fontSize: 11 }}>{teamA.team_name} gives:</div>
                      <ul style={{ margin: '4px 0', paddingLeft: 16 }}>
                        {s.sendAPlayers.map((p) => (
                          <li key={p.id}>
                            <strong>{p.name}</strong> <span className="mono" style={{ color: 'var(--muted)' }}>({p.dynasty_value.toFixed(1)})</span>
                          </li>
                        ))}
                        {s.sendAPicks.map((pk) => (
                          <li key={pk.id}>
                            <strong>{pk.label}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div style={{ color: 'var(--muted)', fontSize: 11 }}>{teamB.team_name} gives:</div>
                      <ul style={{ margin: '4px 0', paddingLeft: 16 }}>
                        {s.sendBPlayers.map((p) => (
                          <li key={p.id}>
                            <strong>{p.name}</strong> <span className="mono" style={{ color: 'var(--muted)' }}>({p.dynasty_value.toFixed(1)})</span>
                          </li>
                        ))}
                        {s.sendBPicks.map((pk) => (
                          <li key={pk.id}>
                            <strong>{pk.label}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  {s.simResult ? (
                    <div className="mono" style={{ fontSize: 11.5 }}>
                      <div>
                        {teamA.team_name.slice(0, 12)}: PO {deltaFmt(s.simResult.teamA.afterPlayoff - s.simResult.teamA.beforePlayoff)} · Title{' '}
                        {deltaFmt(s.simResult.teamA.afterTitle - s.simResult.teamA.beforeTitle)}
                      </div>
                      <div>
                        {teamB.team_name.slice(0, 12)}: PO {deltaFmt(s.simResult.teamB.afterPlayoff - s.simResult.teamB.beforePlayoff)} · Title{' '}
                        {deltaFmt(s.simResult.teamB.afterTitle - s.simResult.teamB.beforeTitle)}
                      </div>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Simulating odds...</span>
                  )}
                  <button className="btn btn-active" onClick={() => loadSuggestion(s)}>
                    <Play size={13} /> Load Trade
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Two Roster Columns */}
      <div className="grid-2">
        {renderRosterColumn(teamA, sendAPlayerIds, setSendAPlayerIds, sendAPickIds, setSendAPickIds, 'Team A')}
        {renderRosterColumn(teamB, sendBPlayerIds, setSendBPlayerIds, sendBPickIds, setSendBPickIds, 'Team B')}
      </div>
    </div>
  );
};
