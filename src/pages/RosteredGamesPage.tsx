import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Search, Sparkles } from 'lucide-react';
import { GameRow, MetaData, RosteredGamesData } from '../types';

interface Props {
  meta: MetaData;
  data: RosteredGamesData;
}

export const RosteredGamesPage: React.FC<Props> = ({ meta, data }) => {
  const [scope, setScope] = useState<'tipoff' | 'all_rostered' | 'all_nba'>('tipoff');
  const [search, setSearch] = useState('');
  const [ownerFilter, setOwnerFilter] = useState<string>('ALL');
  const [posFilter, setPosFilter] = useState<string>('ALL');
  const [weekFilter, setWeekFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const pageSize = 50;

  const teamByRid = useMemo(() => {
    const m = new Map<number, { team_name: string; owner: string }>();
    for (const t of meta.teams) m.set(t.roster_id, t);
    return m;
  }, [meta.teams]);

  const weekOptions = useMemo(() => {
    const wks = new Set<number>();
    for (const g of data.games) wks.add(g.week);
    return Array.from(wks).sort((a, b) => b - a);
  }, [data.games]);

  const filtered = useMemo(() => {
    let base: GameRow[];
    if (scope === 'tipoff') base = data.games.filter((g) => g.tip_owner_rid !== null);
    else if (scope === 'all_rostered') base = data.games;
    else base = data.all_nba_top100;

    const q = search.trim().toLowerCase();
    return base.filter((g) => {
      if (q && !g.player.toLowerCase().includes(q) && !g.team.toLowerCase().includes(q) && !g.opp.toLowerCase().includes(q)) {
        return false;
      }
      if (ownerFilter !== 'ALL') {
        const rid = Number(ownerFilter);
        if (g.tip_owner_rid !== rid && g.cur_owner_rid !== rid) return false;
      }
      if (posFilter !== 'ALL' && !g.pos.split('/').includes(posFilter)) return false;
      if (weekFilter !== 'ALL' && g.week !== Number(weekFilter)) return false;
      return true;
    });
  }, [data, scope, search, ownerFilter, posFilter, weekFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  // Per-franchise Top-50 counts
  const top50Counts = useMemo(() => {
    const cnt = new Map<number, number>();
    const top50 = data.games.filter((g) => g.tip_owner_rid !== null).slice(0, 50);
    for (const g of top50) {
      if (g.tip_owner_rid !== null) cnt.set(g.tip_owner_rid, (cnt.get(g.tip_owner_rid) ?? 0) + 1);
    }
    return [...cnt.entries()]
      .map(([rid, n]) => ({ rid, name: teamByRid.get(rid)?.team_name ?? `Team ${rid}`, n }))
      .sort((a, b) => b.n - a.n);
  }, [data.games, teamByRid]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Season Rostered Games Leaderboard</h1>
          <p className="page-sub">
            Every finalized {meta.season} NBA game by rostered players, ranked by total fantasy points scored (through {data.through_date}).
          </p>
        </div>
        <span className="badge badge-gold">Updated Daily · Final Games Only</span>
      </div>

      <div className="stat-grid">
        <div className="card card-gold">
          <div className="kpi-label">Tip-Off Owned Games</div>
          <div className="kpi-val mono">{data.total_tipoff_owned_games.toLocaleString()}</div>
          <div className="kpi-sub">
            {data.total_rostered_games.toLocaleString()} incl. currently rostered players
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Top-50 Rostered Cutoff</div>
          <div className="kpi-val mono">{data.cutoff_50_rostered?.toFixed(2) ?? '—'}</div>
          <div className="kpi-sub">50th best single game owned at tip-off</div>
        </div>
        <div className="card">
          <div className="kpi-label">Waiver Replacement Baseline</div>
          <div className="kpi-val mono">{data.replacement_median_20m?.toFixed(2) ?? '—'}</div>
          <div className="kpi-sub">Median score by Free Agents (20+ min)</div>
        </div>
        <div className="card">
          <div className="kpi-label">Top-50 Franchise Leaders</div>
          <div style={{ marginTop: 6, fontSize: 12.5, lineHeight: 1.55 }}>
            {top50Counts.slice(0, 3).map((x, i) => (
              <div key={x.rid} style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>
                  {i + 1}. {x.name}
                </span>
                <span className="mono" style={{ color: 'var(--gold)', fontWeight: 700 }}>
                  {x.n}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="controls-bar" style={{ marginBottom: 0 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              className={`btn ${scope === 'tipoff' ? 'btn-primary' : ''}`}
              onClick={() => { setScope('tipoff'); setPage(1); }}
            >
              Owned at Tip-Off ({data.total_tipoff_owned_games.toLocaleString()})
            </button>
            <button
              className={`btn ${scope === 'all_rostered' ? 'btn-primary' : ''}`}
              onClick={() => { setScope('all_rostered'); setPage(1); }}
            >
              All Rostered ({data.total_rostered_games.toLocaleString()})
            </button>
            <button
              className={`btn ${scope === 'all_nba' ? 'btn-primary' : ''}`}
              onClick={() => { setScope('all_nba'); setPage(1); }}
            >
              All-NBA Top 100
            </button>
          </div>

          <div style={{ position: 'relative', flex: '1 1 200px' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--muted)' }} />
            <input
              className="input"
              style={{ width: '100%', paddingLeft: 30 }}
              placeholder="Search player, NBA team, or opp..."
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </div>

          <select
            className="select"
            value={ownerFilter}
            onChange={(e) => { setOwnerFilter(e.target.value); setPage(1); }}
          >
            <option value="ALL">All Fantasy Teams</option>
            {meta.teams.map((t) => (
              <option key={t.roster_id} value={String(t.roster_id)}>
                {t.team_name} ({t.owner})
              </option>
            ))}
          </select>

          <select
            className="select"
            value={posFilter}
            onChange={(e) => { setPosFilter(e.target.value); setPage(1); }}
          >
            <option value="ALL">All Pos</option>
            {['PG', 'SG', 'SF', 'PF', 'C'].map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          <select
            className="select"
            value={weekFilter}
            onChange={(e) => { setWeekFilter(e.target.value); setPage(1); }}
          >
            <option value="ALL">All Weeks</option>
            {weekOptions.map((w) => (
              <option key={w} value={String(w)}>Week {w}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Results Table */}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th>Pos</th>
              <th>Date / Wk</th>
              <th>Matchup</th>
              <th>Owner at Tip-Off</th>
              <th className="num">MIN</th>
              <th className="num">PTS / REB / AST</th>
              <th className="num">STL / BLK</th>
              <th className="num">Fantasy Pts</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((g, idx) => {
              const globalRank = (safePage - 1) * pageSize + idx + 1;
              const rowKey = `${g.player_id}_${g.game_id}`;
              const isOpen = expandedKey === rowKey;
              const tipTeam = g.tip_owner_rid !== null ? teamByRid.get(g.tip_owner_rid) : null;
              const curTeam = g.cur_owner_rid !== null ? teamByRid.get(g.cur_owner_rid) : null;
              return (
                <React.Fragment key={rowKey}>
                  <tr
                    style={{ cursor: 'pointer' }}
                    onClick={() => setExpandedKey(isOpen ? null : rowKey)}
                  >
                    <td className="mono" style={{ color: globalRank <= 10 ? 'var(--gold)' : 'var(--muted)', fontWeight: 700 }}>
                      {globalRank}
                    </td>
                    <td>
                      <span style={{ fontWeight: 700 }}>{g.player}</span>{' '}
                      <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{g.team}</span>
                      {g.td > 0 && <span className="badge badge-gold" style={{ marginLeft: 6 }}>TD</span>}
                      {!g.td && g.dd > 0 && <span className="badge badge-blue" style={{ marginLeft: 6 }}>DD</span>}
                    </td>
                    <td>
                      <span className="badge badge-muted">{g.pos}</span>
                    </td>
                    <td className="mono" style={{ fontSize: 12.5 }}>
                      {g.date} <span style={{ color: 'var(--muted)' }}>W{g.week}</span>
                    </td>
                    <td className="mono" style={{ fontSize: 12.5 }}>
                      {g.home ? 'vs' : '@'} {g.opp}
                    </td>
                    <td>
                      {tipTeam ? (
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{tipTeam.team_name}</div>
                          {curTeam && g.cur_owner_rid !== g.tip_owner_rid && (
                            <div style={{ fontSize: 11, color: 'var(--muted)' }}>Now: {curTeam.team_name}</div>
                          )}
                        </div>
                      ) : (
                        <div>
                          <span className="badge badge-muted">Free Agent at Tip</span>
                          {curTeam && <div style={{ fontSize: 11, color: '#38bdf8' }}>Now: {curTeam.team_name}</div>}
                        </div>
                      )}
                    </td>
                    <td className="num" style={{ color: 'var(--muted)' }}>{g.min.toFixed(0)}</td>
                    <td className="num">
                      {g.pts}/{g.reb}/{g.ast}
                    </td>
                    <td className="num" style={{ color: 'var(--muted)' }}>
                      {g.stl}/{g.blk}
                    </td>
                    <td className="num" style={{ fontWeight: 800, fontSize: 15, color: g.fp >= 50 ? 'var(--gold)' : '#34d399' }}>
                      {g.fp.toFixed(2)}
                    </td>
                    <td style={{ color: 'var(--muted)' }}>
                      {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={11} style={{ background: 'var(--bg-elev)', padding: '12px 18px' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, fontSize: 13 }}>
                          <span><strong>FG:</strong> <span className="mono">{g.fgm}/{g.fga}</span></span>
                          <span><strong>3PM:</strong> <span className="mono">{g.tpm}</span></span>
                          <span><strong>FT:</strong> <span className="mono">{g.ftm}/{g.fta}</span></span>
                          <span><strong>TO:</strong> <span className="mono">{g.to}</span></span>
                          <span><strong>PTS:</strong> <span className="mono">{g.pts}</span></span>
                          <span><strong>REB:</strong> <span className="mono">{g.reb}</span></span>
                          <span><strong>AST:</strong> <span className="mono">{g.ast}</span></span>
                          <span><strong>STL:</strong> <span className="mono">{g.stl}</span></span>
                          <span><strong>BLK:</strong> <span className="mono">{g.blk}</span></span>
                          <span><strong>Current Owner:</strong> {curTeam ? curTeam.team_name : 'Free Agent'}</span>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {pageRows.length === 0 && (
              <tr>
                <td colSpan={11} style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>
                  No games match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="controls-bar" style={{ justifyContent: 'space-between', marginTop: 14 }}>
        <span style={{ color: 'var(--muted)', fontSize: 13 }}>
          Showing {filtered.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–
          {Math.min(safePage * pageSize, filtered.length)} of {filtered.length.toLocaleString()} games
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button className="btn" disabled={safePage <= 1} onClick={() => setPage(1)}>First</button>
          <button className="btn" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Prev</button>
          <span className="mono" style={{ fontSize: 13, padding: '0 8px' }}>
            Page {safePage} / {totalPages}
          </span>
          <button className="btn" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</button>
          <button className="btn" disabled={safePage >= totalPages} onClick={() => setPage(totalPages)}>Last</button>
        </div>
      </div>
    </div>
  );
};
