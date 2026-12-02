import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, History, Search, Trophy } from 'lucide-react';
import { NbaHistoryEstimatedData, NbaHistoryVerifiedData } from '../types';

type EraTab = 'verified' | 'estimated';
type VerifiedBoard = 'best' | 'seasons' | 'all_seasons' | 'all_games' | 'careers' | 'method';
type EstBoard = 'seasons' | 'all_seasons' | 'careers' | 'prime' | 'method';

let cachedVerified: NbaHistoryVerifiedData | null = null;
let cachedEstimated: NbaHistoryEstimatedData | null = null;

export const NbaHistoryPage: React.FC = () => {
  const [verified, setVerified] = useState<NbaHistoryVerifiedData | null>(cachedVerified);
  const [estimated, setEstimated] = useState<NbaHistoryEstimatedData | null>(cachedEstimated);
  const [loading, setLoading] = useState(!cachedVerified || !cachedEstimated);
  const [error, setError] = useState<string | null>(null);

  const [era, setEra] = useState<EraTab>('verified');
  const [vBoard, setVBoard] = useState<VerifiedBoard>('best');
  const [eBoard, setEBoard] = useState<EstBoard>('seasons');

  const [query, setQuery] = useState('');
  const [selectedVSeason, setSelectedVSeason] = useState('2025-26');
  const [selectedESeason, setSelectedESeason] = useState('1995-96');
  const [searchAllSeasons, setSearchAllSeasons] = useState(false);
  const [rowLimit, setRowLimit] = useState(100);

  useEffect(() => {
    if (cachedVerified && cachedEstimated) return;
    let active = true;
    setLoading(true);
    Promise.all([
      fetch('./data/nba_history_verified.json').then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading nba_history_verified.json`);
        return r.json() as Promise<NbaHistoryVerifiedData>;
      }),
      fetch('./data/nba_history_estimated.json').then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading nba_history_estimated.json`);
        return r.json() as Promise<NbaHistoryEstimatedData>;
      }),
    ])
      .then(([v, e]) => {
        cachedVerified = v;
        cachedEstimated = e;
        if (!active) return;
        setVerified(v);
        setEstimated(e);
        if (v.seasons.length && !v.seasons.includes(selectedVSeason)) {
          setSelectedVSeason(v.seasons[0]);
        }
        if (e.seasons.length && !e.seasons.includes(selectedESeason)) {
          setSelectedESeason(e.seasons[0]);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(String(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const normQ = query.trim().toLowerCase();

  const filteredBest = useMemo(() => {
    if (!verified) return [];
    const base = verified.best_players;
    const f = normQ
      ? base.filter(
          (r) =>
            r.player.toLowerCase().includes(normQ) ||
            r.best_season.toLowerCase().includes(normQ) ||
            r.window.toLowerCase().includes(normQ)
        )
      : base;
    return f.slice(0, rowLimit);
  }, [verified, normQ, rowLimit]);

  const filteredVSeasons = useMemo(() => {
    if (!verified) return [];
    const rows = verified.season_leaders;
    const f = rows.filter((r) => {
      const seasonOk = searchAllSeasons && normQ ? true : r[0] === selectedVSeason;
      const queryOk = !normQ || r[2].toLowerCase().includes(normQ) || r[0].toLowerCase().includes(normQ);
      return seasonOk && queryOk;
    });
    return f.slice(0, rowLimit);
  }, [verified, selectedVSeason, searchAllSeasons, normQ, rowLimit]);

  const filteredAllTimeSeasons = useMemo(() => {
    if (!verified) return [];
    const f = normQ
      ? verified.all_time_seasons.filter(
          (r) => r.player.toLowerCase().includes(normQ) || r.season.toLowerCase().includes(normQ)
        )
      : verified.all_time_seasons;
    return f.slice(0, rowLimit);
  }, [verified, normQ, rowLimit]);

  const filteredAllTimeGames = useMemo(() => {
    if (!verified) return [];
    const f = normQ
      ? verified.all_time_games.filter(
          (r) =>
            r.player.toLowerCase().includes(normQ) ||
            r.team.toLowerCase().includes(normQ) ||
            r.opp.toLowerCase().includes(normQ) ||
            r.season.toLowerCase().includes(normQ)
        )
      : verified.all_time_games;
    return f.slice(0, rowLimit);
  }, [verified, normQ, rowLimit]);

  const filteredCareers = useMemo(() => {
    if (!verified) return [];
    const f = normQ
      ? verified.career_leaders.filter((r) => r.player.toLowerCase().includes(normQ))
      : verified.career_leaders;
    return f.slice(0, rowLimit);
  }, [verified, normQ, rowLimit]);

  const filteredESeasons = useMemo(() => {
    if (!estimated) return [];
    const f = estimated.season_leaders.filter((r) => {
      const seasonOk = searchAllSeasons && normQ ? true : r[0] === selectedESeason;
      const queryOk = !normQ || r[2].toLowerCase().includes(normQ) || r[0].toLowerCase().includes(normQ);
      return seasonOk && queryOk;
    });
    return f.slice(0, rowLimit);
  }, [estimated, selectedESeason, searchAllSeasons, normQ, rowLimit]);

  const filteredEAllSeasons = useMemo(() => {
    if (!estimated) return [];
    const f = normQ
      ? estimated.all_time_seasons.filter(
          (r) => r.player.toLowerCase().includes(normQ) || r.window.toLowerCase().includes(normQ)
        )
      : estimated.all_time_seasons;
    return f.slice(0, rowLimit);
  }, [estimated, normQ, rowLimit]);

  const filteredECareers = useMemo(() => {
    if (!estimated) return [];
    const f = normQ
      ? estimated.career_leaders.filter((r) => r.player.toLowerCase().includes(normQ))
      : estimated.career_leaders;
    return f.slice(0, rowLimit);
  }, [estimated, normQ, rowLimit]);

  const filteredEPrime = useMemo(() => {
    if (!estimated) return [];
    const f = normQ
      ? estimated.prime_leaders.filter((r) => r.player.toLowerCase().includes(normQ))
      : estimated.prime_leaders;
    return f.slice(0, rowLimit);
  }, [estimated, normQ, rowLimit]);

  if (loading) {
    return (
      <div className="card" style={{ marginTop: 28, textAlign: 'center', padding: 48, color: 'var(--muted)' }}>
        Loading Historical NBA Fantasy Records (1979–80 through 2025–26)...
      </div>
    );
  }
  if (error || !verified || !estimated) {
    return (
      <div className="card" style={{ marginTop: 28, borderColor: 'var(--rose)' }}>
        <strong>Failed to load historical NBA records:</strong> {error || 'Missing dataset'}
      </div>
    );
  }

  const topSeasonAllTime = verified.all_time_seasons[0];
  const topGameAllTime = verified.all_time_games[0];
  const topPrime = verified.best_players[0];
  const topEstSeason = estimated.all_time_seasons[0];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Historical NBA Fantasy Records (1979–2026)</h1>
          <p className="page-sub">
            Compiled under Toilet Bowl 2026–27 scoring rules · Verified Play-by-Play Era (1996–2026) &amp; Pre-PBP Estimated Era (1979–1996)
          </p>
        </div>
        <div className="controls-bar" style={{ marginBottom: 0 }}>
          <button
            className={`btn ${era === 'verified' ? 'btn-primary' : ''}`}
            onClick={() => {
              setEra('verified');
              setRowLimit(100);
            }}
          >
            <CheckCircle2 size={15} />
            1996–97 to 2025–26 (Verified)
          </button>
          <button
            className={`btn ${era === 'estimated' ? 'btn-primary' : ''}`}
            onClick={() => {
              setEra('estimated');
              setRowLimit(100);
            }}
          >
            <AlertTriangle size={15} />
            1979–80 to 1995–96 (Estimated)
          </button>
        </div>
      </div>

      {/* Mandatory Era / Estimation Notice */}
      <div
        className="card"
        style={{
          marginBottom: 18,
          background: era === 'estimated' ? 'rgba(245, 158, 11, 0.11)' : 'rgba(56, 189, 248, 0.08)',
          borderColor: era === 'estimated' ? 'rgba(245, 158, 11, 0.45)' : 'rgba(56, 189, 248, 0.25)',
          padding: '12px 16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <AlertTriangle size={18} color="#f59e0b" style={{ marginTop: 2, flexShrink: 0 }} />
          <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--text)' }}>
            <strong>Note on Pre-1996–97 Seasons (1995–96 &amp; Earlier):</strong>{' '}
            Official NBA play-by-play data required by our current league scoring rules (plus/minus <span className="mono">+/-</span>,
            technical fouls <span className="mono">TF</span>, and flagrant fouls <span className="mono">FF</span>) was not recorded before the{' '}
            <strong>1996–97</strong> season. All seasons from <strong>1996–97 through 2025–26</strong> use verified official box scores &amp; PBP data,
            while <strong>1979–80 through 1995–96</strong> rows are <strong>modeled estimates</strong> (retaining all observed box-score stats as-is,
            predicting <span className="mono">+/-</span> via team-margin-constrained Ridge regression, and estimating TF/FF from 1997–2001 per-36 rates).
          </div>
        </div>
      </div>

      {/* Summary KPIs */}
      <div className="stat-grid">
        <div className="card card-gold">
          <div className="kpi-label">#1 Verified 5-Yr Prime (1996–2026)</div>
          <div className="kpi-val" style={{ fontSize: 21 }}>
            {topPrime.player}
          </div>
          <div className="kpi-sub">
            {topPrime.window} · Avg Rank #{topPrime.avg_rank?.toFixed(2)} · {topPrime.prime_ppg?.toFixed(2)} FP/G
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">#1 Verified Single Season</div>
          <div className="kpi-val mono">{topSeasonAllTime.fp.toFixed(1)}</div>
          <div className="kpi-sub">
            {topSeasonAllTime.player} ({topSeasonAllTime.season} · {topSeasonAllTime.ppg.toFixed(2)}/G)
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">#1 Verified Single Game</div>
          <div className="kpi-val mono" style={{ color: '#34d399' }}>
            {topGameAllTime.fp.toFixed(2)}
          </div>
          <div className="kpi-sub">
            {topGameAllTime.player} ({topGameAllTime.date} · {topGameAllTime.pts}p/{topGameAllTime.reb}r/{topGameAllTime.ast}a)
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">#1 Estimated Pre-1996 Season</div>
          <div className="kpi-val mono" style={{ color: '#fbbf24' }}>
            {topEstSeason.fp.toFixed(1)}
          </div>
          <div className="kpi-sub">
            {topEstSeason.player} ({topEstSeason.window} · Est. {topEstSeason.ppg.toFixed(2)}/G)
          </div>
        </div>
      </div>

      {/* Main Explorer Card */}
      <div className="card">
        <div className="card-title" style={{ flexWrap: 'wrap', gap: 10 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {era === 'verified' ? <Trophy size={17} color="#f59e0b" /> : <History size={17} color="#fbbf24" />}
            {era === 'verified' ? verified.title : estimated.title}
          </span>
          {era === 'verified' ? (
            <div className="controls-bar" style={{ marginBottom: 0 }}>
              <button className={`btn ${vBoard === 'best' ? 'btn-active' : ''}`} onClick={() => setVBoard('best')}>
                Best Players (Prime)
              </button>
              <button className={`btn ${vBoard === 'seasons' ? 'btn-active' : ''}`} onClick={() => setVBoard('seasons')}>
                Season Leaders (30 Yrs)
              </button>
              <button className={`btn ${vBoard === 'all_seasons' ? 'btn-active' : ''}`} onClick={() => setVBoard('all_seasons')}>
                All-Time Seasons
              </button>
              <button className={`btn ${vBoard === 'all_games' ? 'btn-active' : ''}`} onClick={() => setVBoard('all_games')}>
                All-Time Games
              </button>
              <button className={`btn ${vBoard === 'careers' ? 'btn-active' : ''}`} onClick={() => setVBoard('careers')}>
                Career Leaders
              </button>
              <button className={`btn ${vBoard === 'method' ? 'btn-active' : ''}`} onClick={() => setVBoard('method')}>
                <BookOpen size={14} /> Scoring &amp; Notes
              </button>
            </div>
          ) : (
            <div className="controls-bar" style={{ marginBottom: 0 }}>
              <button className={`btn ${eBoard === 'seasons' ? 'btn-active' : ''}`} onClick={() => setEBoard('seasons')}>
                Season Leaders (1979–96)
              </button>
              <button className={`btn ${eBoard === 'all_seasons' ? 'btn-active' : ''}`} onClick={() => setEBoard('all_seasons')}>
                All-Time Est. Seasons
              </button>
              <button className={`btn ${eBoard === 'careers' ? 'btn-active' : ''}`} onClick={() => setEBoard('careers')}>
                Est. Careers
              </button>
              <button className={`btn ${eBoard === 'prime' ? 'btn-active' : ''}`} onClick={() => setEBoard('prime')}>
                Est. 5-Yr Primes
              </button>
              <button className={`btn ${eBoard === 'method' ? 'btn-active' : ''}`} onClick={() => setEBoard('method')}>
                <BookOpen size={14} /> Est. Method
              </button>
            </div>
          )}
        </div>

        {/* Search & Season Filter Controls */}
        {((era === 'verified' && vBoard !== 'method') || (era === 'estimated' && eBoard !== 'method')) && (
          <div className="controls-bar">
            <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 340 }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' }}
              />
              <input
                className="input"
                style={{ width: '100%', paddingLeft: 30 }}
                placeholder="Search player, team, or season (e.g. Jokić, 1995-96)..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            {era === 'verified' && vBoard === 'seasons' && (
              <>
                <select
                  className="select"
                  value={selectedVSeason}
                  onChange={(e) => setSelectedVSeason(e.target.value)}
                  disabled={searchAllSeasons && Boolean(normQ)}
                >
                  {verified.seasons.map((s) => (
                    <option key={s} value={s}>
                      {s} Season
                    </option>
                  ))}
                </select>
                {normQ && (
                  <button
                    className={`btn ${searchAllSeasons ? 'btn-primary' : ''}`}
                    onClick={() => setSearchAllSeasons((v) => !v)}
                  >
                    {searchAllSeasons ? 'Searching All 30 Seasons' : 'Search All 30 Seasons'}
                  </button>
                )}
              </>
            )}

            {era === 'estimated' && eBoard === 'seasons' && (
              <>
                <select
                  className="select"
                  value={selectedESeason}
                  onChange={(e) => setSelectedESeason(e.target.value)}
                  disabled={searchAllSeasons && Boolean(normQ)}
                >
                  {estimated.seasons.map((s) => (
                    <option key={s} value={s}>
                      {s} (Est.)
                    </option>
                  ))}
                </select>
                {normQ && (
                  <button
                    className={`btn ${searchAllSeasons ? 'btn-primary' : ''}`}
                    onClick={() => setSearchAllSeasons((v) => !v)}
                  >
                    {searchAllSeasons ? 'Searching All 17 Seasons' : 'Search All 17 Seasons'}
                  </button>
                )}
              </>
            )}

            <select className="select" value={rowLimit} onChange={(e) => setRowLimit(Number(e.target.value))}>
              <option value={50}>Show 50</option>
              <option value={100}>Show 100</option>
              <option value={250}>Show 250</option>
              <option value={500}>Show 500</option>
            </select>
          </div>
        )}

        {/* VERIFIED BOARDS */}
        {era === 'verified' && vBoard === 'best' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Prime #</th>
                  <th>Player</th>
                  <th>5-Yr Prime Window</th>
                  <th className="num">Avg Rk</th>
                  <th className="num">Prime FP/G</th>
                  <th className="num">Prime FP</th>
                  <th className="num">Prime GP</th>
                  <th>Best Season</th>
                  <th className="num">Qual FP/G #</th>
                  <th className="num">Career FP/G</th>
                  <th>Coverage</th>
                </tr>
              </thead>
              <tbody>
                {filteredBest.map((r) => (
                  <tr key={r.prime_rank}>
                    <td className="mono" style={{ fontWeight: 800, color: r.prime_rank <= 10 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{r.prime_rank}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r.player}</td>
                    <td className="mono">{r.window || '—'}</td>
                    <td className="num">{r.avg_rank !== null ? r.avg_rank.toFixed(2) : '—'}</td>
                    <td className="num" style={{ fontWeight: 700, color: '#34d399' }}>
                      {r.prime_ppg !== null ? r.prime_ppg.toFixed(2) : '—'}
                    </td>
                    <td className="num">{r.prime_fp !== null ? r.prime_fp.toFixed(1) : '—'}</td>
                    <td className="num">{r.prime_gp ?? '—'}</td>
                    <td className="mono">
                      {r.best_season ? `${r.best_season} (#${r.best_rank ?? '—'})` : '—'}
                    </td>
                    <td className="num">{r.qual_ppg_rank ? `#${r.qual_ppg_rank}` : '—'}</td>
                    <td className="num">
                      {r.career_ppg !== null ? `${r.career_ppg.toFixed(2)}` : '—'}
                      {r.career_rank ? <span style={{ color: 'var(--dim)', fontSize: 11 }}> (#{r.career_rank})</span> : null}
                    </td>
                    <td>
                      <span className={`badge ${r.coverage === 'From debut' ? 'badge-green' : 'badge-muted'}`}>
                        {r.coverage || '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'verified' && vBoard === 'seasons' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Season</th>
                  <th>Rank</th>
                  <th>Player</th>
                  <th className="num">Total FP</th>
                  <th className="num">FP/G</th>
                  <th className="num">GP</th>
                </tr>
              </thead>
              <tbody>
                {filteredVSeasons.map((r, i) => (
                  <tr key={`${r[0]}-${r[1]}-${i}`}>
                    <td className="mono">{r[0]}</td>
                    <td className="mono" style={{ fontWeight: 800, color: r[1] <= 3 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{r[1]}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r[2]}</td>
                    <td className="num" style={{ fontWeight: 700 }}>
                      {r[3].toFixed(2)}
                    </td>
                    <td className="num" style={{ color: '#34d399' }}>
                      {r[4].toFixed(2)}
                    </td>
                    <td className="num">{r[5]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'verified' && vBoard === 'all_seasons' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Player</th>
                  <th>Season</th>
                  <th className="num">Total FP</th>
                  <th className="num">FP/G</th>
                  <th className="num">GP</th>
                </tr>
              </thead>
              <tbody>
                {filteredAllTimeSeasons.map((r) => (
                  <tr key={r.rank}>
                    <td className="mono" style={{ fontWeight: 800, color: r.rank <= 5 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{r.rank}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r.player}</td>
                    <td className="mono">{r.season}</td>
                    <td className="num" style={{ fontWeight: 800, color: 'var(--gold)' }}>
                      {r.fp.toFixed(2)}
                    </td>
                    <td className="num">{r.ppg.toFixed(2)}</td>
                    <td className="num">{r.gp}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'verified' && vBoard === 'all_games' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rk</th>
                  <th>Player</th>
                  <th>Date</th>
                  <th>Matchup</th>
                  <th className="num">FP</th>
                  <th className="num">PTS</th>
                  <th className="num">REB</th>
                  <th className="num">AST</th>
                  <th className="num">STL</th>
                  <th className="num">BLK</th>
                  <th className="num">TO</th>
                  <th className="num">+/-</th>
                  <th className="num">FG</th>
                  <th className="num">3PM</th>
                  <th className="num">FT</th>
                  <th className="num">PF/TF/FF</th>
                </tr>
              </thead>
              <tbody>
                {filteredAllTimeGames.map((g) => (
                  <tr key={g.rank}>
                    <td className="mono" style={{ fontWeight: 800, color: g.rank <= 5 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{g.rank}
                    </td>
                    <td style={{ fontWeight: 700 }}>{g.player}</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {g.date}
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {g.team} vs {g.opp}
                    </td>
                    <td className="num" style={{ fontWeight: 800, color: 'var(--gold)' }}>
                      {g.fp.toFixed(2)}
                    </td>
                    <td className="num">{g.pts}</td>
                    <td className="num">{g.reb}</td>
                    <td className="num">{g.ast}</td>
                    <td className="num">{g.stl}</td>
                    <td className="num">{g.blk}</td>
                    <td className="num" style={{ color: '#fb7185' }}>
                      {g.to}
                    </td>
                    <td className="num" style={{ color: g.pm >= 0 ? '#34d399' : '#fb7185' }}>
                      {g.pm >= 0 ? `+${g.pm}` : g.pm}
                    </td>
                    <td className="num">
                      {g.fgm}-{g.fga}
                    </td>
                    <td className="num">{g.tpm}</td>
                    <td className="num">
                      {g.ftm}-{g.fta}
                    </td>
                    <td className="num" style={{ color: 'var(--muted)' }}>
                      {g.pf}/{g.tf}/{g.ff}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'verified' && vBoard === 'careers' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Player</th>
                  <th className="num">Total FP</th>
                  <th className="num">FP/G</th>
                  <th className="num">GP</th>
                  <th>Covered Span</th>
                  <th className="num">Seasons</th>
                  <th>Coverage</th>
                </tr>
              </thead>
              <tbody>
                {filteredCareers.map((r) => (
                  <tr key={r.rank}>
                    <td className="mono" style={{ fontWeight: 800, color: r.rank <= 5 ? 'var(--gold)' : 'var(--muted)' }}>
                      #{r.rank}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r.player}</td>
                    <td className="num" style={{ fontWeight: 800, color: 'var(--gold)' }}>
                      {r.fp.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className="num">{r.ppg.toFixed(2)}</td>
                    <td className="num">{r.gp}</td>
                    <td className="mono">
                      {r.first} → {r.last}
                    </td>
                    <td className="num">{r.seasons}</td>
                    <td>
                      <span className={`badge ${r.coverage === 'From debut' ? 'badge-green' : 'badge-muted'}`}>
                        {r.coverage}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'verified' && vBoard === 'method' && (
          <div className="grid-2">
            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Official Toilet Bowl Scoring Weights</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Stat Category</th>
                      <th className="num">Fantasy Points</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verified.scoring_weights.map((w) => (
                      <tr key={w.stat}>
                        <td style={{ fontWeight: 600 }}>{w.stat}</td>
                        <td
                          className="num"
                          style={{
                            fontWeight: 700,
                            color: w.weight > 0 ? '#34d399' : w.weight < 0 ? '#fb7185' : 'var(--muted)',
                          }}
                        >
                          {w.weight > 0 ? `+${w.weight}` : w.weight}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Verified Era Notes (1996–97 to 2025–26)</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {verified.notes_verified.map((n) => (
                    <div
                      key={n.topic}
                      style={{
                        background: 'var(--bg-elev)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ fontWeight: 700, color: 'var(--gold)', marginBottom: 3 }}>{n.topic}</div>
                      <div style={{ color: 'var(--muted)', lineHeight: 1.5 }}>{n.detail}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Best Players Ranking Rules</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {verified.notes_best.map((n) => (
                    <div
                      key={n.topic}
                      style={{
                        background: 'var(--bg-elev)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ fontWeight: 700, color: '#38bdf8', marginBottom: 3 }}>{n.topic}</div>
                      <div style={{ color: 'var(--muted)', lineHeight: 1.5 }}>{n.detail}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ESTIMATED ERA BOARDS (1979-96) */}
        {era === 'estimated' && eBoard === 'seasons' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Season</th>
                  <th>Rk</th>
                  <th>Player</th>
                  <th className="num">Est. Total FP</th>
                  <th className="num">Est. FP/G</th>
                  <th className="num">GP</th>
                  <th className="num">Obs. Box FP</th>
                  <th className="num">Est. +/-</th>
                  <th className="num">Est. TF</th>
                  <th className="num">Est. FF</th>
                  <th className="num">Est. Foul Pen</th>
                </tr>
              </thead>
              <tbody>
                {filteredESeasons.map((r, i) => (
                  <tr key={`${r[0]}-${r[1]}-${i}`}>
                    <td className="mono">{r[0]}</td>
                    <td className="mono" style={{ fontWeight: 800, color: r[1] <= 3 ? '#fbbf24' : 'var(--muted)' }}>
                      #{r[1]}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r[2]}</td>
                    <td className="num" style={{ fontWeight: 800, color: '#fbbf24' }}>
                      {r[3].toFixed(2)}
                    </td>
                    <td className="num">{r[4].toFixed(2)}</td>
                    <td className="num">{r[5]}</td>
                    <td className="num" style={{ color: '#34d399' }}>
                      {r[9].toFixed(2)}
                    </td>
                    <td className="num">{r[6]}</td>
                    <td className="num">{r[7].toFixed(1)}</td>
                    <td className="num">{r[8].toFixed(1)}</td>
                    <td className="num" style={{ color: '#fb7185' }}>
                      {r[10].toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'estimated' && (eBoard === 'all_seasons' || eBoard === 'careers' || eBoard === 'prime') && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Player</th>
                  <th>{eBoard === 'all_seasons' ? 'Season' : '1979–96 Window'}</th>
                  <th className="num">Est. Total FP</th>
                  <th className="num">Est. FP/G</th>
                  <th className="num">GP</th>
                  {eBoard === 'prime' && <th className="num">Avg Rk</th>}
                  <th className="num">Obs. Box FP</th>
                  <th className="num">Est. +/-</th>
                  <th className="num">Est. TF / FF</th>
                  <th className="num">Est. Foul Pen</th>
                </tr>
              </thead>
              <tbody>
                {(eBoard === 'all_seasons'
                  ? filteredEAllSeasons
                  : eBoard === 'careers'
                  ? filteredECareers
                  : filteredEPrime
                ).map((r) => (
                  <tr key={`${r.rank}-${r.player}-${r.window}`}>
                    <td className="mono" style={{ fontWeight: 800, color: r.rank <= 5 ? '#fbbf24' : 'var(--muted)' }}>
                      #{r.rank}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r.player}</td>
                    <td className="mono">{r.window}</td>
                    <td className="num" style={{ fontWeight: 800, color: '#fbbf24' }}>
                      {r.fp.toFixed(2)}
                    </td>
                    <td className="num">{r.ppg.toFixed(2)}</td>
                    <td className="num">{r.gp}</td>
                    {eBoard === 'prime' && <td className="num">{r.avg_rank !== null ? r.avg_rank.toFixed(2) : '—'}</td>}
                    <td className="num" style={{ color: '#34d399' }}>
                      {r.obs_box_fp !== null ? r.obs_box_fp.toFixed(2) : '—'}
                    </td>
                    <td className="num">{r.est_pm ?? '—'}</td>
                    <td className="num">
                      {r.est_tf?.toFixed(1) ?? '—'} / {r.est_ff?.toFixed(1) ?? '—'}
                    </td>
                    <td className="num" style={{ color: '#fb7185' }}>
                      {r.est_foul_pen !== null ? r.est_foul_pen.toFixed(2) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {era === 'estimated' && eBoard === 'method' && (
          <div>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 0 }}>
              <strong>Dataset Coverage:</strong> {estimated.coverage}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {estimated.notes.map((n) => (
                <div
                  key={n.topic}
                  style={{
                    background: 'var(--bg-elev)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: '10px 14px',
                    fontSize: 13,
                  }}
                >
                  <div style={{ fontWeight: 700, color: '#fbbf24', marginBottom: 4 }}>{n.topic}</div>
                  <div style={{ color: 'var(--muted)', lineHeight: 1.55 }}>{n.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
