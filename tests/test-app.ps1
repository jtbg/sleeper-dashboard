Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$failures = @()

function Assert-True {
  param([bool]$Condition, [string]$Message)
  if ($Condition) {
    Write-Host "[PASS] $Message" -ForegroundColor Green
  } else {
    Write-Host "[FAIL] $Message" -ForegroundColor Red
    $script:failures += $Message
  }
}

# 1. PowerShell AST syntax checks
foreach ($psFile in @('start-app.ps1', 'sleeper-cli.ps1')) {
  $fullPath = Join-Path $root $psFile
  $tokens = $null
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($fullPath, [ref]$tokens, [ref]$errors)
  Assert-True ($errors.Count -eq 0) "PowerShell syntax check: $psFile"
  if ($errors.Count -gt 0) {
    $errors | ForEach-Object { Write-Host "  Syntax error: $($_.Message)" -ForegroundColor Red }
  }
}

# 2. Verify required files exist
foreach ($file in @('index.html', 'styles.css', 'api.js', 'app.js', 'start-app.ps1', 'start-app.bat', 'sleeper-cli.ps1', 'README.md')) {
  Assert-True (Test-Path (Join-Path $root $file)) "File exists: $file"
}

# 2b. Verify all DOM element IDs referenced in app.js exist in index.html
$htmlRaw = Get-Content (Join-Path $root 'index.html') -Raw
$appRaw = Get-Content (Join-Path $root 'app.js') -Raw
$domIds = [regex]::Matches($appRaw, "getElementById\('([^']+)'\)") | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
$missingDomIds = @($domIds | Where-Object { $htmlRaw -notmatch ("id=`"" + [regex]::Escape($_) + "`"") })
Assert-True ($missingDomIds.Count -eq 0) "All $($domIds.Count) DOM IDs in app.js exist in index.html"
if ($missingDomIds.Count -gt 0) {
  Write-Host "  Missing IDs: $($missingDomIds -join ', ')" -ForegroundColor Red
}

# 2c. Verify League Median calculation helpers match Sleeper rules (even/odd/half-cent edge case)
$cliAst = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'sleeper-cli.ps1'), [ref]$null, [ref]$null)
$funcDefs = $cliAst.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('Get-LeagueMedian', 'Compare-ToMedian') }, $true)
foreach ($fn in $funcDefs) { Invoke-Expression $fn.Extent.Text }

$evenMed = Get-LeagueMedian -Scores @(120.50, 95.10, 105.12, 105.11, 88.00, 140.00)
Assert-True ($evenMed.Exact -eq 105.115 -and $evenMed.Display -eq 105.12) "Even-team median averages middle two scores accurately (105.11 & 105.12 -> 105.115)"
Assert-True ((Compare-ToMedian -Score 105.12 -MedianExact $evenMed.Exact) -eq 'W') "Score 105.12 beats exact median 105.115 (W, not false tie)"
Assert-True ((Compare-ToMedian -Score 105.11 -MedianExact $evenMed.Exact) -eq 'L') "Score 105.11 loses to exact median 105.115 (L)"

$oddMed = Get-LeagueMedian -Scores @(130.00, 90.00, 110.25)
Assert-True ($oddMed.Exact -eq 110.25) "Odd-team median returns middle score (110.25)"
Assert-True ((Compare-ToMedian -Score 110.25 -MedianExact $oddMed.Exact) -eq 'T') "Score matching exact median is a Tie (T)"

# 3. Verify CLI rejects invalid League ID cleanly
$cliOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'sleeper-cli.ps1') -LeagueId 'not-a-number' 2>&1
$cliExit = $LASTEXITCODE
Assert-True ($cliExit -ne 0) "CLI exits non-zero on invalid League ID"
Assert-True (($cliOut -join "`n") -match 'numeric') "CLI prints clear validation error for invalid League ID"

# 4. Spin up local HTTP server and probe endpoints
$port = 18787
$serverProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $root 'start-app.ps1'), '-Port', "$port", '-NoBrowser'
) -PassThru -WindowStyle Hidden

try {
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 200
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2
      if ($health.status -eq 'ok') {
        $ready = $true
        break
      }
    } catch {
      # Wait for listener startup
    }
  }

  Assert-True $ready "Local server started and responded to /health"

  if ($ready) {
    $indexResp = Invoke-WebRequest -Uri "http://127.0.0.1:$port/" -UseBasicParsing -TimeoutSec 5
    Assert-True ($indexResp.StatusCode -eq 200) "GET / returns 200"
    Assert-True ($indexResp.Content -match 'Sleeper Matchup Explorer') "GET / serves index.html"

    $apiJsResp = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api.js" -UseBasicParsing -TimeoutSec 5
    Assert-True ($apiJsResp.StatusCode -eq 200 -and $apiJsResp.Content -match 'SleeperAPI') "GET /api.js returns 200"

    $appJsResp = Invoke-WebRequest -Uri "http://127.0.0.1:$port/app.js" -UseBasicParsing -TimeoutSec 5
    Assert-True ($appJsResp.StatusCode -eq 200 -and $appJsResp.Content -match 'loadLeagueById') "GET /app.js returns 200"

    $cssResp = Invoke-WebRequest -Uri "http://127.0.0.1:$port/styles.css" -UseBasicParsing -TimeoutSec 5
    Assert-True ($cssResp.StatusCode -eq 200 -and $cssResp.Content -match '--accent') "GET /styles.css returns 200"

    # Proxy path whitelist check (should reject unsupported paths with 400)
    $badProxyStatus = 0
    try {
      Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/notallowed/123" -UseBasicParsing -TimeoutSec 5 | Out-Null
    } catch [System.Net.WebException] {
      if ($_.Exception.Response) {
        $badProxyStatus = [int]$_.Exception.Response.StatusCode
      }
    }
    Assert-True ($badProxyStatus -eq 400) "GET /api/notallowed/123 rejected with 400"

    # Path traversal check (should reject with 403)
    $traversalStatus = 0
    try {
      Invoke-WebRequest -Uri "http://127.0.0.1:$port/..%2F..%2FWindows%2Fwin.ini" -UseBasicParsing -TimeoutSec 5 | Out-Null
    } catch [System.Net.WebException] {
      if ($_.Exception.Response) {
        $traversalStatus = [int]$_.Exception.Response.StatusCode
      }
    }
    Assert-True ($traversalStatus -eq 403) "Path traversal attempt rejected with 403"

    # 404 check for missing static file
    $missingStatus = 0
    try {
      Invoke-WebRequest -Uri "http://127.0.0.1:$port/does-not-exist.txt" -UseBasicParsing -TimeoutSec 5 | Out-Null
    } catch [System.Net.WebException] {
      if ($_.Exception.Response) {
        $missingStatus = [int]$_.Exception.Response.StatusCode
      }
    }
    Assert-True ($missingStatus -eq 404) "GET /does-not-exist.txt returns 404"
  }
} finally {
  if ($serverProc -and -not $serverProc.HasExited) {
    Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue
  }
}

Write-Host ""
if ($failures.Count -eq 0) {
  Write-Host "ALL TESTS PASSED!" -ForegroundColor Green
  exit 0
} else {
  Write-Host "$($failures.Count) TEST(S) FAILED:" -ForegroundColor Red
  $failures | ForEach-Object { Write-Host " - $_" -ForegroundColor Red }
  exit 1
}
