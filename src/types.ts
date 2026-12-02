export interface TeamMeta {
  roster_id: number;
  owner: string;
  team_name: string;
  avatar: string | null;
}

export interface MetaData {
  league_id: string;
  league_name: string;
  season: string;
  current_week: number;
  last_completed_week: number;
  playoff_teams: number;
  playoff_week_start: number;
  asof_et: string;
  through_date: string;
  mode: string;
  scoring: Record<string, number>;
  teams: TeamMeta[];
}

export interface StandingRow {
  roster_id: number;
  team_name: string;
  owner: string;
  avatar: string | null;
  wins: number;
  losses: number;
  ties: number;
  pf: number;
  pa: number;
  streak: string;
}

export interface CurrentMatchup {
  r1: number;
  team1: string;
  locked1: number;
  proj1: number;
  n_locks1: number;
  r2: number;
  team2: string;
  locked2: number;
  proj2: number;
  n_locks2: number;
}

export interface StandingsData {
  asof_et: string;
  current_week: number;
  last_completed_week: number;
  standings: StandingRow[];
  current_matchups: CurrentMatchup[];
}

export interface GameRow {
  rank?: number;
  nba_rank?: number;
  week: number;
  date: string;
  game_id: string;
  player_id: string;
  player: string;
  pos: string;
  team: string;
  opp: string;
  home: boolean;
  min: number;
  fp: number;
  pts: number;
  reb: number;
  ast: number;
  stl: number;
  blk: number;
  to: number;
  tpm: number;
  fgm: number;
  fga: number;
  ftm: number;
  fta: number;
  dd: number;
  td: number;
  tip_ms: number;
  tip_owner_rid: number | null;
  cur_owner_rid: number | null;
}

export interface RosteredGamesData {
  asof_et: string;
  through_date: string;
  current_week: number;
  total_rostered_games: number;
  total_tipoff_owned_games: number;
  total_all_nba_games: number;
  replacement_median_20m: number | null;
  cutoff_50_rostered: number | null;
  cutoff_50_all_nba: number | null;
  games: GameRow[];
  all_nba_top100: GameRow[];
}

export interface TotwSlotRow {
  slot: string;
  player_id: string;
  player: string;
  team: string;
  pos: string;
  score: number;
  fp: number;
  total_fp: number;
  games: number;
  date: string;
  opp: string;
  owner: string;
  team_name: string;
  owner_rid: number | null;
}

export interface TotwWeek {
  week: number;
  first_date: string;
  last_date: string;
  total_best: number;
  total_rostered_only: number;
  n_player_games: number;
  lineup: TotwSlotRow[];
  lineup_rostered_only: TotwSlotRow[];
}

export interface TeamOfWeekData {
  asof_et: string;
  last_completed_week: number;
  weeks: TotwWeek[];
  player_leaders: { player_id: string; player: string; pos: string; team: string; appearances: number }[];
  franchise_leaders: { roster_id: number; team_name: string; owner: string; appearances: number }[];
}

export interface ForecastTeam {
  roster_id: number;
  team_name: string;
  owner: string;
  wins: number;
  losses: number;
  ties: number;
  pf: number;
  streak: string;
  playoff_prob: number;
  top4_prob: number;
  title_prob: number;
  exp_wins: number;
  exp_seed: number;
  cur_wk_win_prob: number;
  cur_wk_mean: number;
  next4_avg: number;
  late_avg: number;
  rem_sos: number;
  mean_pf: number;
  playoff_delta: number | null;
  title_delta: number | null;
  fast_title_prob: number;
  slow_title_prob: number;
  fast_playoff_prob: number;
  slow_playoff_prob: number;
}

export interface ForecastData {
  asof_et: string;
  current_week: number;
  playoff_start: number;
  simulations: number;
  sensitivity_simulations: number;
  teams: ForecastTeam[];
}

export interface SimPlayer {
  id: string;
  name: string;
  positions: string[];
  nba_team: string | null;
  age: number | null;
  storage: string;
  injury_status: string | null;
  mu: number;
  sigma: number;
  mu_unc: number;
  play_prob: number;
  inj: { low: number; mode: number; high: number; kind: string };
  dynasty_value: number;
}

export interface SimPick {
  id: string;
  season: string;
  round: number;
  orig_rid: number;
  orig_team: string;
  tier: string;
  label: string;
  value: number;
}

export interface SimTeam {
  roster_id: number;
  team_name: string;
  owner: string;
  wins: number;
  losses: number;
  ties: number;
  pf: number;
  pa: number;
  top9_mu: number;
  base_playoff_prob: number;
  base_top4_prob: number;
  base_title_prob: number;
  base_exp_wins: number;
  players: SimPlayer[];
  picks: SimPick[];
  current_locks_sum: number;
  locked_ids: string[];
}

export interface TradeSimData {
  asof_et: string;
  asof_date: string;
  season_monday: string;
  current_week: number;
  playoff_start: number;
  teams: SimTeam[];
  nba_week_counts: Record<string, Record<string, number>>;
  fantasy_schedule: Record<string, [number, number][]>;
}

export interface LockInRemainingGame {
  date_et: string;
  day_label: string;
  time_et: string;
  opp: string;
  home: boolean;
  b2b: boolean;
  play_prob: number;
}

export interface LockInPlayer {
  id: string;
  name: string;
  positions: string[];
  nba_team: string | null;
  age: number | null;
  storage: string;
  injury_status: string | null;
  current_slot: string;
  locked: { pid: string; gid: string; slot: number; score: number; date: string } | null;
  mu: number;
  sigma: number;
  play_prob: number;
  season_n: number;
  season_avg: number | null;
  season_best: number | null;
  played_games: { date: string; fp: number; opp: string | null }[];
  latest_final_fp: number | null;
  live_fp: number | null;
  remaining_games: LockInRemainingGame[];
  dp_ev_remaining: number;
  lock_threshold_next: number | null;
  dp_thresholds: number[];
}

export interface LockInTeam {
  roster_id: number;
  team_name: string;
  owner: string;
  optimal_proj_total: number;
  weakest_starter_val: number;
  optimal_lineup: { slot: string; id: string; name: string; positions: string[]; value: number }[];
  players: LockInPlayer[];
}

export interface ScheduleWeekGame {
  date_et: string;
  time_utc: string;
  day_label: string;
  time_et: string;
  opp: string;
  home: boolean;
  b2b: boolean;
  opp_adj: number;
  completed: boolean;
  state: string;
}

export interface LockInData {
  asof_et: string;
  current_week: number;
  week_start: string;
  week_end: string;
  schedule_week?: Record<string, ScheduleWeekGame[]>;
  teams: LockInTeam[];
}

export interface MatchupResult {
  matchup_id: number;
  r1: number;
  team1: string;
  p1: number;
  r2: number;
  team2: string;
  p2: number;
  winner: number | null;
}

export interface HistoryWeek {
  week: number;
  is_playoff?: boolean;
  source: string;
  matchups: MatchupResult[];
  high_scorer: { roster_id: number; team_name: string; points: number };
  low_scorer: { roster_id: number; team_name: string; points: number };
}

export interface WeeklyReportItem {
  week: number;
  title: string;
  date_range: string;
  totw_score: number | null;
  totw_mvp: TotwSlotRow | null;
  high_team: { team_name: string; points: number };
  low_team: { team_name: string; points: number };
  league_avg_score: number | null;
  matchups: MatchupResult[];
}

export interface HistoryData {
  asof_et: string;
  scoring_era_note?: string;
  current_season: {
    season: string;
    weeks: HistoryWeek[];
    weekly_reports: WeeklyReportItem[];
  };
  all_time_single_week_highs: { season: string; week: number; team: string; points: number; opp: string }[];
}

export interface CatalogPlayer {
  id: string;
  name: string;
  pos: string[];
  nba: string | null;
  age: number | null;
  inj_st: string | null;
  mu: number;
  sigma: number;
  mu_unc: number;
  pp: number;
  iw: { low: number; mode: number; high: number; kind: string };
  dv: number;
  sn: number;
  sa: number | null;
  sb: number | null;
}

export interface PlayerCatalogData {
  asof_et: string;
  players: Record<string, CatalogPlayer>;
}

export interface AwardTotalRow {
  rank: number;
  id: string;
  name: string;
  nba_team: string;
  positions: string[];
  fantasy_team: string;
  injury_status: string | null;
  is_two_way?: boolean;
  gp: number;
  ppg: number;
  total: number;
  chance: number;
  rank_delta: number | null;
  chance_delta: number | null;
}

export interface AwardMipRow {
  rank: number | null;
  id: string;
  name: string;
  nba_team: string;
  positions: string[];
  fantasy_team: string;
  injury_status: string | null;
  gp: number;
  minutes: number;
  team_elapsed_gp: number;
  prior_gp: number;
  prior_min: number;
  prior_per36: number;
  current_per36: number | null;
  gain_36: number | null;
  prior_ppg: number;
  current_ppg: number | null;
  gain_pg: number | null;
  combined_score: number | null;
  chance: number;
  on_pace: boolean;
  rank_delta: number | null;
  chance_delta: number | null;
}

export interface AwardsData {
  asof_et: string;
  season: string;
  current_week: number;
  last_completed_week: number;
  last_final_date: string;
  simulations: number;
  live_games_excluded: number;
  policy: {
    two_way_source_updated: string | null;
    two_way_source_url: string | null;
    two_way_live_refreshed: boolean;
    two_way_count: number;
    excluded_from: string[];
    mvp_unchanged: boolean;
    excluded_roy_players: string[];
    excluded_mip_players: string[];
    discrepancies: string[];
    rookie_uncertain: string[];
    mip_rule: string;
    caveats: string[];
  };
  mvp: {
    total_participants: number;
    contenders: AwardTotalRow[];
    leaderboard: AwardTotalRow[];
  };
  roy: {
    total_eligible: number;
    contenders: AwardTotalRow[];
    leaderboard: AwardTotalRow[];
  };
  mip: {
    total_pool: number;
    total_on_pace: number;
    no_winner_chance: number;
    contenders: AwardMipRow[];
    leaderboard: AwardMipRow[];
  };
}

export interface NbaHistoryVerifiedData {
  title: string;
  era: string;
  seasons: string[];
  scoring_weights: { stat: string; weight: number }[];
  notes_verified: { topic: string; detail: string }[];
  notes_best: { topic: string; detail: string }[];
  all_time_seasons: {
    rank: number;
    player: string;
    season: string;
    fp: number;
    ppg: number;
    gp: number;
    nba_id: number;
  }[];
  all_time_games: {
    rank: number;
    player: string;
    date: string;
    season: string;
    team: string;
    opp: string;
    fp: number;
    pts: number;
    reb: number;
    ast: number;
    stl: number;
    blk: number;
    to: number;
    pm: number;
    fgm: number;
    fga: number;
    tpm: number;
    ftm: number;
    fta: number;
    pf: number;
    tf: number;
    ff: number;
    src: string;
    pm_src: string;
  }[];
  career_leaders: {
    rank: number;
    player: string;
    fp: number;
    ppg: number;
    gp: number;
    first: string;
    last: string;
    seasons: number;
    coverage: string;
  }[];
  best_players: {
    prime_rank: number;
    player: string;
    window: string;
    avg_rank: number | null;
    prime_ppg: number | null;
    prime_gp: number | null;
    best_rank: number | null;
    best_season: string;
    qual_ppg_rank: number | null;
    career_ppg: number | null;
    career_rank: number | null;
    coverage: string;
    prime_fp: number | null;
    avail: number | null;
    career_fp: number | null;
    career_gp: number | null;
    best_fp: number | null;
  }[];
  // [season, rank, player, fp, ppg, gp]
  season_leaders: [string, number, string, number, number, number][];
}

export interface NbaEstRecordRow {
  window: string;
  rank: number;
  player: string;
  fp: number;
  ppg: number;
  gp: number;
  avg_rank: number | null;
  est_pm: number | null;
  est_tf: number | null;
  est_ff: number | null;
  obs_box_fp: number | null;
  est_foul_pen: number | null;
}

export interface NbaHistoryEstimatedData {
  title: string;
  banner_warning: string;
  coverage: string;
  seasons: string[];
  notes: { topic: string; detail: string }[];
  // [season, rank, player, fp, ppg, gp, est_pm, est_tf, est_ff, obs_box_fp, est_foul_pen]
  season_leaders: [string, number, string, number, number, number, number, number, number, number, number][];
  all_time_seasons: NbaEstRecordRow[];
  career_leaders: NbaEstRecordRow[];
  prime_leaders: NbaEstRecordRow[];
}
