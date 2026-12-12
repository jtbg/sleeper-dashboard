<#
.SYNOPSIS
  Interactive PowerShell CLI for retrieving a Sleeper league's teams, weekly matchup scores,
  and simulated standings with Sleeper's Extra Game vs. League Median option enabled.
.EXAMPLE
  .\sleeper-cli.ps1
  .\sleeper-cli.ps1 -LeagueId 123456789012345678
  .\sleeper-cli.ps1 -LeagueId 123456789012345678 -ExportCsv matchups.csv
#>
[CmdletBinding()]
param(
  [string]$LeagueId,
  [string]$ExportCsv
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
}

$ApiBase = 'https://api.sleeper.app/v1'

function Resolve-LeagueId {
  param([string]$RawInput)
  $trimmed = ([string]$RawInput).Trim()
  if ([string]::IsNullOrWhiteSpace($trimmed)) {
    throw 'League ID cannot be empty.'
  }
  if ($trimmed -match 'leagues/(\d+)') {
    return $Matches[1]
  }
  $cleaned = $trimmed -replace '\s+', ''
  if ($cleaned -notmatch '^\d+$') {
    throw 'League ID must be numeric (or a Sleeper URL containing /leagues/<id>).'
  }
  return $cleaned
}

function Invoke-SleeperGet {
  param([string]$Path)
  $url = "$ApiBase$Path"
  return Invoke-RestMethod -Uri $url -Method Get -Headers @{ Accept = 'application/json' } -TimeoutSec 15
}

function Get-LeagueMedian {
  param([double[]]$Scores)
  if (-not $Scores -or $Scores.Count -eq 0) { return $null }
  $sorted = @($Scores | Sort-Object)
  $mid = [math]::Floor($sorted.Count / 2)
  if ($sorted.Count % 2 -eq 0) {
    $sumCents = [math]::Round($sorted[$mid - 1] * 100) + [math]::Round($sorted[$mid] * 100)
    $exact = $sumCents / 200.0
  } else {
    $exact = [math]::Round($sorted[$mid] * 100) / 100.0
  }
  return [PSCustomObject]@{
    Exact   = $exact
    Display = [math]::Round($exact, 2)
  }
}

function Compare-ToMedian {
  param([double]$Score, [double]$MedianExact)
  $scoreUnits = [math]::Round($Score * 200)
  $medUnits = [math]::Round($MedianExact * 200)
  if ($scoreUnits -gt $medUnits) { return 'W' }
  if ($scoreUnits -lt $medUnits) { return 'L' }
  return 'T'
}

function Format-WLTRecord {
  param([int]$W, [int]$L, [int]$T)
  if ($T -gt 0) { return "$W-$L-$T" }
  return "$W-$L"
}

if ([string]::IsNullOrWhiteSpace($LeagueId)) {
  Write-Host ""
  Write-Host "=== Sleeper League Matchup Explorer (CLI) ===" -ForegroundColor Cyan
  $LeagueId = Read-Host "Enter Sleeper League ID (or paste a Sleeper league URL)"
}

try {
  $cleanLeagueId = Resolve-LeagueId -RawInput $LeagueId
} catch {
  Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}

Write-Host ""
Write-Host "Fetching league $cleanLeagueId from Sleeper API..." -ForegroundColor Yellow

try {
  $league = Invoke-SleeperGet -Path "/league/$cleanLeagueId"
} catch {
  Write-Host "Error: Unable to reach the Sleeper API ($($_.Exception.Message))." -ForegroundColor Red
  exit 1
}

if ($null -eq $league -or -not $league.league_id) {
  Write-Host "Error: League '$cleanLeagueId' was not found on Sleeper." -ForegroundColor Red
  exit 1
}

try {
  $users = @(Invoke-SleeperGet -Path "/league/$cleanLeagueId/users")
  $rosters = @(Invoke-SleeperGet -Path "/league/$cleanLeagueId/rosters")
} catch {
  Write-Host "Error: Failed to load league users or rosters ($($_.Exception.Message))." -ForegroundColor Red
  exit 1
}

$sport = if ($league.sport) { ([string]$league.sport).ToLowerInvariant() } else { 'nfl' }
$sportState = $null
try {
  $sportState = Invoke-SleeperGet -Path "/state/$sport"
} catch {
  $sportState = $null
}

# Build user lookup and normalized team list
$userById = @{}
foreach ($u in $users) {
  if ($u.user_id) {
    $userById[[string]$u.user_id] = $u
  }
}

$teamByRosterId = @{}
$teams = @()

foreach ($r in $rosters) {
  $rid = [int]$r.roster_id
  $ownerId = if ($r.owner_id) { [string]$r.owner_id } else { $null }
  $u = if ($ownerId -and $userById.ContainsKey($ownerId)) { $userById[$ownerId] } else { $null }

  $customTeamName = ''
  if ($u -and $u.metadata -and $u.metadata.PSObject.Properties['team_name'] -and $u.metadata.team_name) {
    $customTeamName = ([string]$u.metadata.team_name).Trim()
  }
  $managerName = if ($u) {
    if ($u.display_name) { [string]$u.display_name } elseif ($u.username) { [string]$u.username } else { 'Manager' }
  } else {
    'Unassigned'
  }
  $teamName = if ($customTeamName) { $customTeamName } elseif ($u) { $managerName } else { "Team $rid" }

  $s = $r.settings
  $wins = if ($s -and $null -ne $s.wins) { [int]$s.wins } else { 0 }
  $losses = if ($s -and $null -ne $s.losses) { [int]$s.losses } else { 0 }
  $ties = if ($s -and $null -ne $s.ties) { [int]$s.ties } else { 0 }
  $fpts = if ($s) { [math]::Round(([double]($s.fpts) + ([double]($s.fpts_decimal) / 100.0)), 2) } else { 0.0 }
  $fptsAgainst = if ($s) { [math]::Round(([double]($s.fpts_against) + ([double]($s.fpts_against_decimal) / 100.0)), 2) } else { 0.0 }

  $teamObj = [PSCustomObject]@{
    RosterId      = $rid
    TeamName      = $teamName
    Manager       = $managerName
    Wins          = $wins
    Losses        = $losses
    Ties          = $ties
    Record        = Format-WLTRecord -W $wins -L $losses -T $ties
    PointsFor     = $fpts
    PointsAgainst = $fptsAgainst
    H2HWins       = 0
    H2HLosses     = 0
    H2HTies       = 0
    H2HRank       = 0
    MedianWins    = 0
    MedianLosses  = 0
    MedianTies    = 0
    CombinedWins  = 0
    CombinedLosses = 0
    CombinedTies  = 0
    MedianRank    = 0
    Weeks20       = 0
    Weeks11       = 0
    Weeks02       = 0
  }
  $teams += $teamObj
  $teamByRosterId[$rid] = $teamObj
}

$sortedTeams = $teams | Sort-Object @{Expression = 'Wins'; Descending = $true}, @{Expression = 'Ties'; Descending = $true}, @{Expression = 'PointsFor'; Descending = $true}, @{Expression = 'RosterId'; Descending = $false}

Write-Host ""
Write-Host "League:  $($league.name)" -ForegroundColor Green
Write-Host "Season:  $($league.season) ($($sport.ToUpperInvariant())) | Status: $($league.status) | Teams: $($teams.Count)" -ForegroundColor Gray
Write-Host ""
Write-Host "--- TEAMS & STANDINGS ---" -ForegroundColor Cyan
$rank = 0
$sortedTeams | ForEach-Object {
  $rank++
  [PSCustomObject]@{
    Rank    = $rank
    Team    = $_.TeamName
    Manager = $_.Manager
    Record  = $_.Record
    PF      = ('{0:N2}' -f $_.PointsFor)
    PA      = ('{0:N2}' -f $_.PointsAgainst)
  }
} | Format-Table -AutoSize

# Determine week range
$settings = $league.settings
$startWeek = if ($settings -and $settings.PSObject.Properties['start_week'] -and [int]$settings.start_week -gt 0) { [int]$settings.start_week } else { 1 }
$leg = if ($settings -and $settings.PSObject.Properties['leg'] -and $null -ne $settings.leg) { [int]$settings.leg } else { 0 }
$lastScoredLeg = if ($settings -and $settings.PSObject.Properties['last_scored_leg'] -and $null -ne $settings.last_scored_leg) { [int]$settings.last_scored_leg } else { 0 }
$playoffStart = if ($settings -and $settings.PSObject.Properties['playoff_week_start'] -and $null -ne $settings.playoff_week_start) { [int]$settings.playoff_week_start } else { 0 }
$stateWeek = if ($sportState -and $null -ne $sportState.week) { [int]$sportState.week } else { 0 }
$stateSeason = if ($sportState -and $null -ne $sportState.season) { [int]$sportState.season } else { 0 }
$leagueSeason = if ($league.season) { [int]$league.season } else { 0 }

$status = ([string]$league.status).ToLowerInvariant()
$isComplete = ($status -eq 'complete') -or ($stateSeason -gt 0 -and $leagueSeason -gt 0 -and $leagueSeason -lt $stateSeason)

$endWeek = [math]::Max($leg, $lastScoredLeg)
if ($status -eq 'pre_draft' -or $status -eq 'drafting') {
  # Only fetch if legs already exist
} elseif ($isComplete) {
  if ($sport -eq 'nfl') {
    $endWeek = [math]::Max($endWeek, 18)
  } elseif ($endWeek -eq 0) {
    $endWeek = 20
  }
} else {
  $endWeek = [math]::Max($endWeek, $stateWeek)
  if ($endWeek -eq 0) { $endWeek = if ($sport -eq 'nfl') { 18 } else { 12 } }
}

$maxCap = if ($sport -eq 'nfl') { 18 } else { 30 }
$endWeek = [math]::Min($maxCap, $endWeek)

$csvRows = @()

Write-Host "--- WEEKLY MATCHUP SCORES ---" -ForegroundColor Cyan

if ($endWeek -lt $startWeek) {
  Write-Host "No weekly matchups have been scheduled for this league yet." -ForegroundColor DarkYellow
  exit 0
}

$weeksShown = 0
$medianWeeksCount = 0
$leagueAverageMatchOn = ($settings -and $settings.PSObject.Properties['league_average_match'] -and [int]$settings.league_average_match -eq 1)

for ($w = $startWeek; $w -le $endWeek; $w++) {
  $entries = @()
  try {
    $resp = Invoke-SleeperGet -Path "/league/$cleanLeagueId/matchups/$w"
    if ($null -ne $resp) { $entries = @($resp) }
  } catch {
    continue
  }

  if ($entries.Count -eq 0) { continue }

  $hasMatchupId = $false
  $hasScore = $false
  $allWeekScores = @()
  foreach ($e in $entries) {
    if ($null -ne $e.matchup_id) { $hasMatchupId = $true }
    $pts = [math]::Round((if ($null -ne $e.custom_points) { [double]$e.custom_points } else { [double]$e.points }), 2)
    $allWeekScores += $pts
    if ($pts -ne 0) { $hasScore = $true }
  }

  if (-not $hasMatchupId -and -not $hasScore) { continue }
  $maxRel = [math]::Max($lastScoredLeg, $leg)
  if (-not $hasScore -and $maxRel -gt 0 -and $w -gt $maxRel) { continue }

  $weeksShown++
  $isPlayoff = ($playoffStart -gt 0 -and $w -ge $playoffStart)
  $medianEligible = (-not $isPlayoff) -and $hasScore -and ($allWeekScores.Count -ge 2)
  $weekMedian = if ($medianEligible) { Get-LeagueMedian -Scores $allWeekScores } else { $null }
  if ($null -ne $weekMedian) { $medianWeeksCount++ }

  $weekLabel = if ($isPlayoff) {
    "Week $w (Playoffs)"
  } elseif ($null -ne $weekMedian) {
    "Week $w (League Median: $('{0:N2}' -f $weekMedian.Display))"
  } else {
    "Week $w"
  }
  Write-Host ""
  Write-Host $weekLabel -ForegroundColor Magenta

  $groups = @{}
  $byes = @()

  foreach ($e in $entries) {
    $rid = [int]$e.roster_id
    $score = [math]::Round((if ($null -ne $e.custom_points) { [double]$e.custom_points } else { [double]$e.points }), 2)
    $teamInfo = if ($teamByRosterId.ContainsKey($rid)) { $teamByRosterId[$rid] } else { [PSCustomObject]@{ TeamName = "Team $rid"; Manager = 'Unknown' } }
    $medRes = if ($null -ne $weekMedian) { Compare-ToMedian -Score $score -MedianExact $weekMedian.Exact } else { '' }
    $item = [PSCustomObject]@{
      RosterId     = $rid
      TeamName     = $teamInfo.TeamName
      Manager      = $teamInfo.Manager
      Score        = $score
      MedianResult = $medRes
    }

    if ($null -eq $e.matchup_id) {
      $byes += $item
    } else {
      $mid = [int]$e.matchup_id
      if (-not $groups.ContainsKey($mid)) { $groups[$mid] = @() }
      $groups[$mid] += $item
    }
  }

  $weekTable = @()
  foreach ($mid in ($groups.Keys | Sort-Object)) {
    $pair = @($groups[$mid] | Sort-Object RosterId)
    if ($pair.Count -eq 1) {
      $byes += $pair[0]
      continue
    }
    $a = $pair[0]
    $b = $pair[1]
    $h2hA = ''
    $h2hB = ''
    $winner = if ($a.Score -eq 0 -and $b.Score -eq 0) {
      'Scheduled'
    } elseif ($a.Score -gt $b.Score) {
      $h2hA = 'W'; $h2hB = 'L'; $a.TeamName
    } elseif ($b.Score -gt $a.Score) {
      $h2hA = 'L'; $h2hB = 'W'; $b.TeamName
    } else {
      $h2hA = 'T'; $h2hB = 'T'; 'TIE'
    }
    $margin = [math]::Round([math]::Abs($a.Score - $b.Score), 2)

    if ($medianEligible) {
      foreach ($entryPair in @(@{ Item = $a; H2H = $h2hA }, @{ Item = $b; H2H = $h2hB })) {
        $rid = $entryPair.Item.RosterId
        if ($teamByRosterId.ContainsKey($rid)) {
          $tRef = $teamByRosterId[$rid]
          $h = $entryPair.H2H
          $m = $entryPair.Item.MedianResult
          if ($h -eq 'W') { $tRef.H2HWins++ } elseif ($h -eq 'L') { $tRef.H2HLosses++ } elseif ($h -eq 'T') { $tRef.H2HTies++ }
          if ($m -eq 'W') { $tRef.MedianWins++ } elseif ($m -eq 'L') { $tRef.MedianLosses++ } elseif ($m -eq 'T') { $tRef.MedianTies++ }
          if ($h -eq 'W' -and $m -eq 'W') { $tRef.Weeks20++ }
          elseif ($h -eq 'L' -and $m -eq 'L') { $tRef.Weeks02++ }
          elseif (($h -eq 'W' -and $m -eq 'L') -or ($h -eq 'L' -and $m -eq 'W')) { $tRef.Weeks11++ }
        }
      }
    }

    $weekTable += [PSCustomObject]@{
      Matchup = "#$mid"
      TeamA   = $a.TeamName
      ScoreA  = ('{0:N2}' -f $a.Score)
      MedA    = $a.MedianResult
      TeamB   = $b.TeamName
      ScoreB  = ('{0:N2}' -f $b.Score)
      MedB    = $b.MedianResult
      Winner  = $winner
      Margin  = ('{0:N2}' -f $margin)
    }

    $csvRows += [PSCustomObject]@{
      league_id        = $cleanLeagueId
      league_name      = $league.name
      season           = $league.season
      week             = $w
      is_playoff       = $isPlayoff
      matchup_id       = $mid
      team_a           = $a.TeamName
      manager_a        = $a.Manager
      score_a          = ('{0:F2}' -f $a.Score)
      team_a_vs_median = $a.MedianResult
      team_b           = $b.TeamName
      manager_b        = $b.Manager
      score_b          = ('{0:F2}' -f $b.Score)
      team_b_vs_median = $b.MedianResult
      week_median      = if ($null -ne $weekMedian) { ('{0:F2}' -f $weekMedian.Display) } else { '' }
      winner           = $winner
      margin           = ('{0:F2}' -f $margin)
    }
  }

  if ($weekTable.Count -gt 0) {
    $weekTable | Format-Table -AutoSize
  }

  if ($byes.Count -gt 0) {
    if ($medianEligible) {
      foreach ($b in $byes) {
        if ($teamByRosterId.ContainsKey($b.RosterId)) {
          $tRef = $teamByRosterId[$b.RosterId]
          if ($b.MedianResult -eq 'W') { $tRef.MedianWins++ }
          elseif ($b.MedianResult -eq 'L') { $tRef.MedianLosses++ }
          elseif ($b.MedianResult -eq 'T') { $tRef.MedianTies++ }
        }
      }
    }
    $byeSummary = ($byes | ForEach-Object { "$($_.TeamName) ($('{0:N2}' -f $_.Score))" }) -join ', '
    Write-Host "  Bye / Unmatched: $byeSummary" -ForegroundColor DarkGray
  }
}

if ($weeksShown -eq 0) {
  Write-Host "No weekly matchups with scores were found for this league." -ForegroundColor DarkYellow
} elseif ($medianWeeksCount -gt 0) {
  foreach ($t in $teams) {
    $t.CombinedWins = $t.H2HWins + $t.MedianWins
    $t.CombinedLosses = $t.H2HLosses + $t.MedianLosses
    $t.CombinedTies = $t.H2HTies + $t.MedianTies
  }

  $h2hOrder = $teams | Sort-Object @{Expression = 'H2HWins'; Descending = $true}, @{Expression = 'H2HTies'; Descending = $true}, @{Expression = 'PointsFor'; Descending = $true}, @{Expression = 'PointsAgainst'; Descending = $true}, @{Expression = 'RosterId'; Descending = $false}
  $rIdx = 0
  foreach ($t in $h2hOrder) { $rIdx++; $t.H2HRank = $rIdx }

  $medOrder = $teams | Sort-Object @{Expression = 'CombinedWins'; Descending = $true}, @{Expression = 'CombinedTies'; Descending = $true}, @{Expression = 'PointsFor'; Descending = $true}, @{Expression = 'PointsAgainst'; Descending = $true}, @{Expression = 'RosterId'; Descending = $false}
  $mIdx = 0
  foreach ($t in $medOrder) { $mIdx++; $t.MedianRank = $mIdx }

  Write-Host ""
  $modeNote = if ($leagueAverageMatchOn) { 'Already Enabled on Sleeper' } else { 'What-If Simulation' }
  Write-Host "--- STANDINGS WITH EXTRA GAME VS. LEAGUE MEDIAN ($modeNote | $medianWeeksCount Reg-Season Weeks) ---" -ForegroundColor Cyan

  $medOrder | ForEach-Object {
    $delta = $_.H2HRank - $_.MedianRank
    $shiftStr = if ($delta -gt 0) { "+$delta" } elseif ($delta -lt 0) { "$delta" } else { "0" }
    [PSCustomObject]@{
      NewRank  = $_.MedianRank
      Shift    = $shiftStr
      Team     = $_.TeamName
      H2H      = "$(Format-WLTRecord -W $_.H2HWins -L $_.H2HLosses -T $_.H2HTies) (#$($_.H2HRank))"
      vsMedian = Format-WLTRecord -W $_.MedianWins -L $_.MedianLosses -T $_.MedianTies
      Combined = Format-WLTRecord -W $_.CombinedWins -L $_.CombinedLosses -T $_.CombinedTies
      Split    = "$($_.Weeks20)/$($_.Weeks11)/$($_.Weeks02)"
      PF       = ('{0:N2}' -f $_.PointsFor)
    }
  } | Format-Table -AutoSize
}

if (-not [string]::IsNullOrWhiteSpace($ExportCsv)) {
  $csvRows | Export-Csv -Path $ExportCsv -NoTypeInformation -Encoding UTF8
  Write-Host ""
  Write-Host "Exported $($csvRows.Count) matchups to $ExportCsv" -ForegroundColor Green
}
