# Sleeper Matchup Explorer

A zero-dependency application powered by the public [Sleeper API](https://docs.sleeper.com/) that prompts for a Sleeper **League ID** and retrieves all teams, standings, and weekly matchup scores for the entire season.

Includes both:
- **Interactive Web App** (`index.html`, `api.js`, `app.js`, `styles.css`) with a built-in zero-dependency Windows local server & API proxy (`start-app.bat` / `start-app.ps1`)
- **Interactive PowerShell CLI** (`sleeper-cli.ps1`) for terminal workflows and CSV export

## Features

- Prompts for any Sleeper **League ID** (also accepts pasted Sleeper URLs like `https://sleeper.com/leagues/<league_id>`)
- Retrieves all teams by joining `/league/<id>/rosters` and `/league/<id>/users` (custom team names, managers, avatars, records, PF/PA)
- Retrieves **all weekly matchup scores** across the season via `/league/<id>/matchups/<week>` (including commissioner `custom_points`, playoff week indicators, and bye/unmatched teams)
- Four views in the web app:
  1. **Weekly Matchups** — week selector pills, team filter, win/loss highlights, margins, weekly median score, and optional **League Median Overlay** badges
  2. **Teams & Standings** — standings summary with click-to-filter matchups
  3. **All-Weeks Score Matrix** — full team-by-week grid highlighting wins, losses, ties, weekly high scores, and a pinned **League Median** footer row
  4. **vs. League Median** — full simulation of Sleeper's [Extra Game Each Week Against League Median](https://support.sleeper.com/en/articles/3971690-extra-game-each-week-against-league-median) option showing side-by-side H2H vs. Combined standings, rank shifts, playoff cutline swaps, 2-0 / 1-1 / 0-2 weekly splits, and week-by-week median breakdowns (regular-season weeks only)
- One-click **Export CSV** and **Export JSON** (including weekly medians and median outcomes)
- Built-in **Demo League** mode to preview the UI immediately without entering a League ID

## Quick Start (Windows — No Installs Needed)

### Option 1: Launch the Web App (Recommended)

Double-click **`start-app.bat`**, or run in PowerShell:

```powershell
.\start-app.ps1
```

This starts a local server at `http://127.0.0.1:8787`, proxies `/api/*` to `https://api.sleeper.app/v1/*` (preventing any browser CORS issues), and opens the app in your default browser.

> You can pass a custom port if needed: `.\start-app.ps1 -Port 9000`

### Option 2: Use the PowerShell CLI

```powershell
.\sleeper-cli.ps1
```

Or pass a league ID and optional CSV export path directly:

```powershell
.\sleeper-cli.ps1 -LeagueId 112233445566778899 -ExportCsv matchups.csv
```

## How to Find Your Sleeper League ID

1. Open your league on `sleeper.com` in a browser — the League ID is the number in the URL: `https://sleeper.com/leagues/<league_id>`.
2. Or in the Sleeper mobile app, open your league → **Settings** → **General** to view the League ID.

## Sleeper API Endpoints Used

| Endpoint | Purpose |
| --- | --- |
| `GET /v1/league/<league_id>` | League name, season, sport, status, and playoff settings |
| `GET /v1/league/<league_id>/users` | Manager display names, custom team names, and avatars |
| `GET /v1/league/<league_id>/rosters` | Team roster IDs, owners, W-L-T records, and season points |
| `GET /v1/state/<sport>` | Current sport season and active week |
| `GET /v1/league/<league_id>/matchups/<week>` | Weekly scores, `custom_points`, and head-to-head `matchup_id` pairings |
