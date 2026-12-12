<#
.SYNOPSIS
  Zero-dependency Windows local preview server for the Cloudflare Pages app (./public + /api/* proxy).
  Mirrors functions/api/[[path]].js and functions/health.js when Wrangler / Node.js is not installed locally.
.EXAMPLE
  .\start-app.ps1
  .\start-app.ps1 -Port 8788 -NoBrowser
#>
[CmdletBinding()]
param(
  [int]$Port = 8788,
  [switch]$NoBrowser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Ensure TLS 1.2 for HTTPS requests in Windows PowerShell 5.1
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
}

$publicDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'public'))
$baseUrl = "http://127.0.0.1:$Port/"

$mimeTypes = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
  '.ico'  = 'image/x-icon'
}

# Explicit allowlist of public web assets (prevents serving .git, scripts, or tests)
$allowedStaticFiles = [System.Collections.Generic.HashSet[string]]::new(
  [string[]]@('index.html', 'styles.css', 'api.js', 'app.js'),
  [System.StringComparer]::OrdinalIgnoreCase
)

$reasonPhrases = @{
  200 = 'OK'
  400 = 'Bad Request'
  403 = 'Forbidden'
  404 = 'Not Found'
  405 = 'Method Not Allowed'
  500 = 'Internal Server Error'
  502 = 'Bad Gateway'
}

function Send-HttpResponse {
  param(
    [System.Net.Sockets.NetworkStream]$Stream,
    [int]$StatusCode,
    [string]$ContentType,
    [byte[]]$BodyBytes,
    [hashtable]$ExtraHeaders = @{}
  )
  $reason = if ($reasonPhrases.ContainsKey($StatusCode)) { $reasonPhrases[$StatusCode] } else { 'Status' }
  $headerLines = @(
    "HTTP/1.1 $StatusCode $reason",
    "Content-Type: $ContentType",
    "Content-Length: $($BodyBytes.Length)",
    "Cache-Control: no-store",
    "Connection: close"
  )
  foreach ($k in $ExtraHeaders.Keys) {
    $headerLines += "${k}: $($ExtraHeaders[$k])"
  }
  $headerText = ($headerLines -join "`r`n") + "`r`n`r`n"
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headerText)
  $Stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($BodyBytes.Length -gt 0) {
    $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
  }
  $Stream.Flush()
}

function Send-JsonResponse {
  param(
    [System.Net.Sockets.NetworkStream]$Stream,
    [int]$StatusCode,
    [string]$JsonText
  )
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($JsonText)
  Send-HttpResponse -Stream $Stream -StatusCode $StatusCode -ContentType 'application/json; charset=utf-8' -BodyBytes $bytes -ExtraHeaders @{
    'Access-Control-Allow-Origin' = '*'
  }
}

function Handle-Client {
  param([System.Net.Sockets.TcpClient]$Client)

  try {
    $Client.ReceiveTimeout = 5000
    $Client.SendTimeout = 15000
    $stream = $Client.GetStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)

    $requestLine = $reader.ReadLine()
    if ([string]::IsNullOrWhiteSpace($requestLine)) {
      return
    }

    # Consume request headers until blank line
    while ($true) {
      $line = $reader.ReadLine()
      if ($null -eq $line -or $line -eq '') { break }
    }

    $parts = $requestLine.Split(' ')
    if ($parts.Length -lt 2) {
      Send-JsonResponse -Stream $stream -StatusCode 400 -JsonText '{"error":"Malformed HTTP request"}'
      return
    }

    $method = $parts[0].ToUpperInvariant()
    $rawTarget = $parts[1]
    $qIndex = $rawTarget.IndexOf('?')
    $rawPath = if ($qIndex -ge 0) { $rawTarget.Substring(0, $qIndex) } else { $rawTarget }

    # Health check endpoint (mirrors functions/health.js)
    if ($rawPath -eq '/health') {
      Send-JsonResponse -Stream $stream -StatusCode 200 -JsonText '{"status":"ok","service":"sleeper-dashboard","runtime":"local-powershell"}'
      return
    }

    # Proxy /api/* to https://api.sleeper.app/v1/* (mirrors functions/api/[[path]].js)
    if ($rawPath.StartsWith('/api/')) {
      if ($method -ne 'GET') {
        Send-JsonResponse -Stream $stream -StatusCode 405 -JsonText '{"error":"Only GET requests are supported."}'
        return
      }

      $sleeperPath = $rawPath.Substring(4) # keeps leading slash, e.g. /league/123
      if ($sleeperPath -notmatch '^/(league|state|user|players)/[A-Za-z0-9_/\-]+$') {
        Send-JsonResponse -Stream $stream -StatusCode 400 -JsonText '{"error":"Unsupported Sleeper API path."}'
        return
      }
      if ($sleeperPath.StartsWith('/players/') -and $sleeperPath -notmatch '^/players/[A-Za-z0-9_\-]+$') {
        Send-JsonResponse -Stream $stream -StatusCode 400 -JsonText '{"error":"Unsupported players path. Expected /api/players/<sport>."}'
        return
      }

      $upstreamUrl = "https://api.sleeper.app/v1$sleeperPath"
      try {
        $webReq = [System.Net.HttpWebRequest]::Create($upstreamUrl)
        $webReq.Method = 'GET'
        $webReq.Accept = 'application/json'
        $webReq.UserAgent = 'SleeperDashboard-LocalPreview/1.0'
        $webReq.Timeout = if ($sleeperPath.StartsWith('/players/')) { 30000 } else { 15000 }

        $webResp = $webReq.GetResponse()
        try {
          $respReader = New-Object System.IO.StreamReader($webResp.GetResponseStream(), [System.Text.Encoding]::UTF8)
          $body = $respReader.ReadToEnd()
          $respReader.Close()
          $status = [int]$webResp.StatusCode
          Send-JsonResponse -Stream $stream -StatusCode $status -JsonText $body
        } finally {
          $webResp.Close()
        }
      } catch [System.Net.WebException] {
        $errResp = $_.Exception.Response
        if ($null -ne $errResp) {
          $status = [int]$errResp.StatusCode
          $errReader = New-Object System.IO.StreamReader($errResp.GetResponseStream(), [System.Text.Encoding]::UTF8)
          $errBody = $errReader.ReadToEnd()
          $errReader.Close()
          $errResp.Close()
          if ([string]::IsNullOrWhiteSpace($errBody)) {
            $errBody = '{"error":"Upstream Sleeper API error"}'
          }
          Send-JsonResponse -Stream $stream -StatusCode $status -JsonText $errBody
        } else {
          $errJson = @{ error = "Unable to reach api.sleeper.app: $($_.Exception.Message)" } | ConvertTo-Json -Compress
          Send-JsonResponse -Stream $stream -StatusCode 502 -JsonText $errJson
        }
      }
      return
    }

    if ($method -ne 'GET' -and $method -ne 'HEAD') {
      Send-JsonResponse -Stream $stream -StatusCode 405 -JsonText '{"error":"Method not allowed"}'
      return
    }

    # Static file serving (strictly scoped to allowlisted public web assets in ./public)
    $relativePath = if ($rawPath -eq '/' -or [string]::IsNullOrEmpty($rawPath)) { 'index.html' } else { $rawPath.TrimStart('/') }
    $relativePath = [System.Uri]::UnescapeDataString($relativePath).Replace('/', [System.IO.Path]::DirectorySeparatorChar)
    $fullPath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($publicDir, $relativePath))

    $publicPrefix = if ($publicDir.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $publicDir } else { $publicDir + [System.IO.Path]::DirectorySeparatorChar }
    if (-not $fullPath.StartsWith($publicPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      Send-JsonResponse -Stream $stream -StatusCode 403 -JsonText '{"error":"Forbidden"}'
      return
    }

    if (-not $allowedStaticFiles.Contains($relativePath)) {
      $statusCode = if ($relativePath.StartsWith('.')) { 403 } else { 404 }
      $msg = if ($statusCode -eq 403) { '403 Forbidden' } else { '404 Not Found' }
      $respBytes = [System.Text.Encoding]::UTF8.GetBytes($msg)
      Send-HttpResponse -Stream $stream -StatusCode $statusCode -ContentType 'text/plain; charset=utf-8' -BodyBytes $respBytes
      return
    }

    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
      $notFoundBytes = [System.Text.Encoding]::UTF8.GetBytes('404 Not Found')
      Send-HttpResponse -Stream $stream -StatusCode 404 -ContentType 'text/plain; charset=utf-8' -BodyBytes $notFoundBytes
      return
    }

    $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
    $contentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { 'application/octet-stream' }
    $fileBytes = if ($method -eq 'HEAD') { New-Object byte[] 0 } else { [System.IO.File]::ReadAllBytes($fullPath) }
    Send-HttpResponse -Stream $stream -StatusCode 200 -ContentType $contentType -BodyBytes $fileBytes
  } catch {
    # Ignore client disconnect errors cleanly
  } finally {
    $Client.Close()
  }
}

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)

try {
  $listener.Start()
} catch {
  Write-Error "Failed to start server on $baseUrl. Try another port with -Port <number>. Details: $($_.Exception.Message)"
  exit 1
}

Write-Host ""
Write-Host "Sleeper Matchup Explorer is running at $baseUrl" -ForegroundColor Cyan
Write-Host "API proxy active: ${baseUrl}api/* -> https://api.sleeper.app/v1/*" -ForegroundColor DarkGray
Write-Host "Press Ctrl+C to stop." -ForegroundColor Yellow
Write-Host ""

if (-not $NoBrowser) {
  Start-Process $baseUrl
}

try {
  while ($true) {
    if ($listener.Pending()) {
      $client = $listener.AcceptTcpClient()
      Handle-Client -Client $client
    } else {
      Start-Sleep -Milliseconds 30
    }
  }
} finally {
  $listener.Stop()
  Write-Host "Server stopped." -ForegroundColor DarkGray
}
