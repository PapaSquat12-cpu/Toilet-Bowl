# The Toilet Bowl — Dynasty Analytics & Interactive Trade Hub

Public static website for Sleeper Dynasty Fantasy Basketball League **`1411463008315523072`** (*The Toilet Bowl*), built with React + TypeScript + Vite and powered by automated Python data pipelines on GitHub Actions plus in-browser live sync.

## Included Features
- **Hub & 2026 League History**: Live 2026 standings, current-week live matchups, 2026 weekly reports (`Weeks 1+`), and 2026 single-week team highs. *(The 2025 league season used a different scoring system and is intentionally excluded.)*
- **Historical NBA Records (`1979–80` to `2025–26`)**: Full player leaderboards compiled under current Toilet Bowl rules from the historical spreadsheet — **30 verified seasons (`1996–97 to 2025–26`)** with 5-year Prime rankings, Top 250 seasons, Top 1,000 box-score games, Career leaders, and **17 pre-play-by-play estimated seasons (`1979–80 to 1995–96`)** explicitly flagged as modeled estimates where official `+/-`, technical fouls, and flagrant fouls are absent.
- **Awards Race (`MVP`, `ROY`, `MIP`)**: Cumulative scoring leaderboards paired with joint Monte Carlo season projections, week-over-week deltas, verified two-way contract exclusions from `ROY` and `MIP`, and composite MIP scoring (`sqrt(ΔFP/36 × ΔFP/G)` with `>= 58 GP OR >= 2,000 MIN` and `> 5%` display threshold).
- **Season Rostered Games Leaderboard**: Ranks finalized 2026–27 NBA player-games by fantasy points, filterable by team, tip-off vs current ownership, position, and week.
- **Team of the Week** *(Updated Weekly)*: Optimal 9-slot (`PG, SG, G, SF, PF, F, C, C, UTIL`) Lock-In lineup for every completed week plus player & franchise appearance leaders.
- **Playoff & Championship Forecast** *(Updated Weekly)*: Full-season Monte Carlo odds table (`Playoff %`, `Top-4 %`, `Title %`, `Exp Wins`, week-over-week deltas, and injury sensitivity scenarios).
- **Interactive Trade Machine**: Pick any two teams, toggle players and future draft picks, generate fair trade packages, and run an in-browser Monte Carlo Web Worker (`N=2,500`) to see exact **Playoff % Δ**, **Top-4 Seed % Δ**, and **Championship % Δ** for both sides.
- **Public Lock-In Guidance & In-App `Refresh Live` Sync**: Every visitor can click **Refresh Live** in the navbar to pull live Sleeper rosters, GraphQL `starters_games` Lock-In selections, current-week Sleeper NBA stats, traded picks, and ESPN live/completed game statuses directly in the browser (~1s) without waiting for the next scheduled build.

## Deploying to GitHub Pages
1. Create a public GitHub repository and push the contents of `/home/user/toilet-bowl-site/` to `main`.
2. In GitHub repo **Settings → Pages**, set **Source** to **GitHub Actions**.
3. In GitHub repo **Settings → Actions → General**, enable **Read and write permissions** under *Workflow permissions*.
4. Automated GitHub Actions schedules:
   - **Frequent Refresh (`daily.yml`)**: Runs every **30 minutes** during active NBA slate/lock windows (`16:00–06:59 UTC` / `11 AM–2 AM ET`) and every **2 hours** in off-peak morning hours (`08, 10, 12, 14 UTC`), committing and redeploying Pages whenever league/game/award data updates.
   - **Weekly Full Rebuild (`weekly.yml`)**: Runs Mondays (`13:00 UTC` / `8 AM EST`) with `10,000`-sim Playoff & `60,000`-sim Awards Monte Carlo runs plus completed-week Team of the Week & Reports.

## Local Development
```bash
npm install
npm run dev
```

Refresh data locally:
```bash
pip install -r pipeline/requirements.txt
python3 pipeline/build_site_data.py --mode daily
# or full weekly rebuild:
python3 pipeline/build_site_data.py --mode weekly --sims 5000
```
