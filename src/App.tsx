import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Award,
  BarChart3,
  Flame,
  History,
  Home,
  Lock,
  RefreshCw,
  Trophy,
} from 'lucide-react';
import {
  AwardsData,
  ForecastData,
  HistoryData,
  LockInData,
  MetaData,
  PlayerCatalogData,
  RosteredGamesData,
  StandingsData,
  TeamOfWeekData,
  TradeSimData,
} from './types';
import { LiveSyncResult, syncLiveLeagueData } from './lib/liveSync';
import { HomePage } from './pages/HomePage';
import { NbaHistoryPage } from './pages/NbaHistoryPage';
import { AwardsPage } from './pages/AwardsPage';
import { RosteredGamesPage } from './pages/RosteredGamesPage';
import { TeamOfWeekPage } from './pages/TeamOfWeekPage';
import { ForecastPage } from './pages/ForecastPage';
import { TradeMachinePage } from './pages/TradeMachinePage';
import { LockInPage } from './pages/LockInPage';

type TabKey = 'home' | 'nba_history' | 'awards' | 'games' | 'totw' | 'forecast' | 'trade' | 'lockin';

interface AppData {
  meta: MetaData;
  standings: StandingsData;
  rosteredGames: RosteredGamesData;
  totw: TeamOfWeekData;
  forecast: ForecastData;
  tradeSim: TradeSimData;
  lockin: LockInData;
  history: HistoryData;
  awards: AwardsData;
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('home');
  const [data, setData] = useState<AppData | null>(null);
  const [catalog, setCatalog] = useState<PlayerCatalogData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<LiveSyncResult['summary'] | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    const fetchJson = async <T,>(file: string): Promise<T> => {
      const res = await fetch(`./data/${file}`);
      if (!res.ok) throw new Error(`Failed to load ./data/${file} (${res.status})`);
      return res.json();
    };
    Promise.all([
      fetchJson<MetaData>('meta.json'),
      fetchJson<StandingsData>('standings.json'),
      fetchJson<RosteredGamesData>('rostered_games.json'),
      fetchJson<TeamOfWeekData>('team_of_week.json'),
      fetchJson<ForecastData>('forecast.json'),
      fetchJson<TradeSimData>('trade_sim.json'),
      fetchJson<LockInData>('lockin.json'),
      fetchJson<HistoryData>('history.json'),
      fetchJson<AwardsData>('awards.json'),
    ])
      .then(([meta, standings, rosteredGames, totw, forecast, tradeSim, lockin, history, awards]) => {
        setData({ meta, standings, rosteredGames, totw, forecast, tradeSim, lockin, history, awards });
      })
      .catch((e) => setError(String(e)));
  }, []);

  const handleRefreshLive = async () => {
    if (!data || syncing) return;
    setSyncing(true);
    setSyncError(null);
    try {
      let activeCatalog = catalog;
      if (!activeCatalog) {
        try {
          const catResp = await fetch('./data/player_catalog.json');
          if (catResp.ok) {
            activeCatalog = (await catResp.json()) as PlayerCatalogData;
            setCatalog(activeCatalog);
          }
        } catch {
          // Optional catalog fallback
        }
      }
      const res = await syncLiveLeagueData({
        meta: data.meta,
        lockin: data.lockin,
        standings: data.standings,
        tradeSim: data.tradeSim,
        catalog: activeCatalog,
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              meta: { ...prev.meta, asof_et: res.lockin.asof_et, current_week: res.summary.week },
              lockin: res.lockin,
              standings: res.standings,
              tradeSim: res.tradeSim,
            }
          : prev
      );
      setSyncNotice(res.summary);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const navItems: { key: TabKey; label: string; icon: React.ReactNode }[] = [
    { key: 'home', label: 'Hub & History', icon: <Home size={14} /> },
    { key: 'nba_history', label: 'NBA Records', icon: <History size={14} /> },
    { key: 'awards', label: 'Awards Race', icon: <Trophy size={14} /> },
    { key: 'games', label: 'Rostered Games', icon: <Flame size={14} /> },
    { key: 'totw', label: 'Team of Week', icon: <Award size={14} /> },
    { key: 'forecast', label: 'Playoff Odds', icon: <BarChart3 size={14} /> },
    { key: 'trade', label: 'Trade Machine', icon: <ArrowLeftRight size={14} /> },
    { key: 'lockin', label: 'Lock-In Guide', icon: <Lock size={14} /> },
  ];

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand" style={{ cursor: 'pointer' }} onClick={() => setTab('home')}>
            <div className="brand-badge">TB</div>
            <div>
              <div className="brand-title">{data?.meta.league_name ?? 'The Toilet Bowl'}</div>
              <div className="brand-sub">
                Dynasty ·{' '}
                {data
                  ? syncNotice
                    ? `Week ${data.meta.current_week} · Live ${syncNotice.syncedAtLabel} ET`
                    : `Season ${data.meta.season} · Week ${data.meta.current_week}`
                  : 'Loading...'}
              </div>
            </div>
          </div>

          <nav className="nav-pills">
            {navItems.map((item) => (
              <button
                key={item.key}
                className={`nav-btn ${tab === item.key ? 'active' : ''}`}
                onClick={() => setTab(item.key)}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </nav>

          <button
            className="btn btn-live"
            onClick={handleRefreshLive}
            disabled={!data || syncing}
            title="Pull live Sleeper rosters, Lock-In selections, NBA game scores & ESPN scoreboard directly in-browser"
          >
            <RefreshCw size={14} className={syncing ? 'spin' : undefined} />
            {syncing ? 'Syncing...' : 'Refresh Live'}
          </button>
        </div>
      </header>

      <main className="container">
        {syncNotice && (
          <div
            style={{
              marginTop: 14,
              padding: '9px 14px',
              borderRadius: 10,
              background: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              fontSize: 12.5,
              color: '#34d399',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span>
              <strong>Live Sleeper &amp; NBA Sync Complete ({syncNotice.syncedAtLabel} ET):</strong> Week {syncNotice.week} ·{' '}
              {syncNotice.locksCount} active Lock-In selections · {syncNotice.liveGamesCount} live NBA game(s) in progress ·{' '}
              {syncNotice.rosterDiffs} roster change(s) applied
            </span>
            <button
              onClick={() => setSyncNotice(null)}
              style={{
                background: 'none',
                border: 'none',
                color: '#34d399',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {syncError && (
          <div
            style={{
              marginTop: 14,
              padding: '9px 14px',
              borderRadius: 10,
              background: 'rgba(244, 63, 94, 0.1)',
              border: '1px solid rgba(244, 63, 94, 0.35)',
              fontSize: 12.5,
              color: '#fb7185',
              display: 'flex',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span>
              <strong>Live sync notice:</strong> {syncError} (showing latest scheduled snapshot)
            </span>
            <button
              onClick={() => setSyncError(null)}
              style={{ background: 'none', border: 'none', color: '#fb7185', cursor: 'pointer', fontWeight: 700 }}
            >
              Dismiss
            </button>
          </div>
        )}

        {error && (
          <div className="card" style={{ marginTop: 28, borderColor: 'var(--rose)' }}>
            <strong>Failed to load league data:</strong> {error}
          </div>
        )}
        {!data && !error && (
          <div className="card" style={{ marginTop: 28, textAlign: 'center', color: 'var(--muted)', padding: 48 }}>
            Loading Toilet Bowl analytics &amp; historical datasets...
          </div>
        )}
        {data && (
          <>
            {tab === 'home' && (
              <HomePage
                meta={data.meta}
                standings={data.standings}
                history={data.history}
                totw={data.totw}
                rosteredGames={data.rosteredGames}
                onNavigate={(k) => setTab(k as TabKey)}
              />
            )}
            {tab === 'nba_history' && <NbaHistoryPage />}
            {tab === 'awards' && <AwardsPage data={data.awards} />}
            {tab === 'games' && <RosteredGamesPage meta={data.meta} data={data.rosteredGames} />}
            {tab === 'totw' && <TeamOfWeekPage data={data.totw} />}
            {tab === 'forecast' && <ForecastPage data={data.forecast} />}
            {tab === 'trade' && <TradeMachinePage data={data.tradeSim} />}
            {tab === 'lockin' && <LockInPage data={data.lockin} />}
          </>
        )}
      </main>
    </div>
  );
}
