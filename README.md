# Sleeper Matchup Explorer (Cloudflare Pages)

[![CI](https://github.com/jtbg/sleeper-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/jtbg/sleeper-dashboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-00e5a8.svg)](LICENSE)

A **Cloudflare Pages** application (static assets in `public/` + edge API in `functions/`) powered by the public [Sleeper API](https://docs.sleeper.com/) (read-only, no API key required). Enter any Sleeper **League ID** to inspect teams, standings, weekly matchup scores, **"Extra Game Each Week Against League Median"** simulations, and **Trades & Roster Moves Impact Analysis**.

## Features

- **Cloudflare Pages Edge API (`functions/api/[[path]].js`)**
  - Proxies and edge-caches allowlisted Sleeper endpoints (`/league/*`, `/state/*`, `/user/*`, `/players/*`) via Cloudflare's Cache API to protect Sleeper rate limits.
  - Slims Sleeper's large `/players/<sport>` directory (~12 MB → ~450 KB) at the edge and caches it for 24 hours so player names resolve almost instantly.
- **Instant League Lookup** — Enter a numeric League ID or paste a Sleeper league URL (`https://sleeper.com/leagues/<league_id>`). Supports shareable `?league=<id>` URLs and recent league history in `localStorage`.
- **Five Interactive Views**:
  1. **Weekly Matchups** — Week filter pills, team filter dropdown, win/loss/tie highlights, margins, weekly avg/high/low/median stats, and an optional **League Median Overlay** toggle.
  2. **Teams & Standings** — Standings table with PF, PA, weekly average, high/low weeks, and click-to-filter matchups.
  3. **All-Weeks Score Matrix** — Team-by-week grid highlighting wins, losses, ties, weekly high scores, and a pinned **League Median** summary row.
  4. **vs. League Median** — Simulates Sleeper's [Extra Game Each Week Against League Median](https://support.sleeper.com/en/articles/3971690-extra-game-each-week-against-league-median) option across regular-season weeks with side-by-side H2H vs. Combined standings, rank shifts, playoff cutline swaps, `2-0 / 1-1 / 0-2` splits, and weekly median breakdowns.
  5. **Trades & Moves** — Analyzes every completed trade, waiver claim, and free agent pickup against actual post-move starting-lineup points, playoff starts, trade net swings, FAAB efficiency, dropped-player regret, and a Manager Transaction Leaderboard.
- **CSV & JSON Export** — One-click export of weekly matchups, medians, and transaction analysis.
- **Interactive Demo Mode** — Click **Demo League** to explore a 10-team, 17-week sample league with demo trades and waiver pickups immediately.

## Deploy to Cloudflare Pages

### Option 1: Git Integration (Recommended — Zero Build Step)

1. Push this repository to GitHub.
2. In the **Cloudflare Dashboard**, go to **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
3. Select this repository and configure:
   - **Framework preset**: `None`
   - **Build command**: *(leave blank)*
   - **Build output directory**: `public`
4. Click **Save and Deploy**. Cloudflare Pages automatically serves `public/`, deploys `functions/` as Pages Functions, and applies `public/_headers`.

> `wrangler.toml` is preconfigured with `pages_build_output_dir = "./public"` and `compatibility_date = "2026-12-01"`.

### Option 2: Direct Deploy via Wrangler CLI

```bash
npm install
npm run deploy
```

## Local Development

### Option 1: Cloudflare Wrangler (Recommended)

```bash
npm install
npm run dev
```

Starts Cloudflare Pages locally (serving `public/` + running `functions/` on `http://127.0.0.1:8788`).

### Option 2: Zero-Node Windows Preview Server

If you don't have Node.js installed locally on Windows, double-click **`start-app.bat`** or run:

```powershell
.\start-app.ps1
```

This serves `./public` and mirrors `/api/*` and `/health` on `http://127.0.0.1:8788` using built-in Windows PowerShell + .NET.

### Option 3: Standalone PowerShell CLI

```powershell
.\sleeper-cli.ps1
# Or with arguments:
.\sleeper-cli.ps1 -LeagueId 123456789012345678 -ExportCsv matchups.csv
```

## Project Structure

```text
├── public/                     # Cloudflare Pages static output directory
│   ├── index.html              # Web application markup
│   ├── styles.css              # Dark-mode sports analytics styling
│   ├── api.js                  # Sleeper client, median simulation & transaction impact analyzer
│   ├── app.js                  # UI controller, 5 views, filtering & CSV/JSON export
│   └── _headers                # Cloudflare Pages security & asset cache headers
├── functions/                  # Cloudflare Pages Functions (edge API)
│   ├── health.js               # GET /health
│   └── api/
│       └── [[path]].js         # GET /api/* edge proxy, allowlist, player slimmer & cache
├── wrangler.toml               # Cloudflare Pages Wrangler configuration
├── package.json                # Wrangler dev & deploy scripts
├── start-app.ps1 / .bat        # Optional zero-Node Windows local preview server
├── sleeper-cli.ps1             # Optional standalone PowerShell CLI
├── tests/
│   └── test-app.ps1            # Automated structure, security, median math & server tests
└── .github/workflows/
    └── ci.yml                  # GitHub Actions CI workflow
```

## Sleeper API Endpoints Used

| Endpoint | Edge Cache TTL | Purpose |
| --- | --- | --- |
| `GET /api/league/<league_id>` | 60s | League name, season, sport, playoff settings, and `league_average_match` |
| `GET /api/league/<league_id>/users` | 60s | Manager display names, custom team names, and avatars |
| `GET /api/league/<league_id>/rosters` | 60s | Roster IDs, owners, W-L-T records, and season points |
| `GET /api/league/<league_id>/matchups/<week>` | 60s | Weekly team scores, `custom_points`, `starters`, and `players_points` |
| `GET /api/league/<league_id>/transactions/<week>` | 60s | Completed trades, waivers, free agents, draft picks, and FAAB bids |
| `GET /api/state/<sport>` | 5m | Current sport season and active week |
| `GET /api/players/<sport>` | 24h (slimmed) | Player names, positions, and NFL teams for transaction cards |

## Running Tests

```powershell
.\tests\test-app.ps1
```

## License

Released under the [MIT License](LICENSE).

*Disclaimer: This project is an independent open-source tool using the public Sleeper API and is not affiliated with or endorsed by Sleeper.*
