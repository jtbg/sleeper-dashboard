/**
 * Cloudflare Pages Function: /api/*
 *
 * Edge proxy and cache layer for the public Sleeper API (https://api.sleeper.app/v1).
 * - Validates and allowlists Sleeper read-only paths (/league, /state, /user, /players)
 * - Slims the large /players/<sport> directory (~12 MB -> ~450 KB) at the edge and caches it for 24h
 * - Edge-caches league, matchup, transaction, and state calls to protect Sleeper rate limits
 */

const SLEEPER_API_BASE = 'https://api.sleeper.app/v1';
const ALLOWED_PREFIXES = new Set(['league', 'state', 'user', 'players']);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Accept, Content-Type',
  'X-Content-Type-Options': 'nosniff'
};

function jsonResponse(bodyObj, status, extraHeaders) {
  const headers = Object.assign({}, BASE_HEADERS, extraHeaders || {});
  return new Response(JSON.stringify(bodyObj), {
    status: status,
    headers: headers
  });
}

function getCacheTtlSeconds(prefix) {
  if (prefix === 'players') return 86400; // 24 hours (per Sleeper API guidance)
  if (prefix === 'state') return 300;     // 5 minutes
  return 60;                              // 60 seconds for league/matchups/transactions/users
}

function slimPlayerDirectory(rawPlayers) {
  const slim = {};
  if (!rawPlayers || typeof rawPlayers !== 'object') return slim;
  const ids = Object.keys(rawPlayers);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const p = rawPlayers[id];
    if (!p || typeof p !== 'object') continue;
    const fullName = p.full_name || ((p.first_name || '') + ' ' + (p.last_name || '')).trim() || id;
    const pos = p.position || (Array.isArray(p.fantasy_positions) && p.fantasy_positions[0]) || '';
    slim[id] = {
      n: fullName,
      p: pos,
      t: p.team || ''
    };
  }
  return slim;
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: Object.assign({}, BASE_HEADERS, {
      'Access-Control-Max-Age': '86400'
    })
  });
}

export async function onRequestGet(context) {
  const { request, params, waitUntil } = context;

  const rawSegments = Array.isArray(params.path)
    ? params.path
    : (params.path ? [params.path] : []);

  if (rawSegments.length < 2) {
    return jsonResponse({ error: 'Incomplete Sleeper API path.' }, 400);
  }

  const prefix = String(rawSegments[0]).toLowerCase();
  if (!ALLOWED_PREFIXES.has(prefix)) {
    return jsonResponse({ error: 'Unsupported Sleeper API path.' }, 400);
  }

  for (let i = 0; i < rawSegments.length; i++) {
    if (!SAFE_SEGMENT_RE.test(String(rawSegments[i]))) {
      return jsonResponse({ error: 'Invalid path segment in Sleeper API request.' }, 400);
    }
  }

  // Only allow /players/<sport> (exactly 2 segments)
  if (prefix === 'players' && rawSegments.length !== 2) {
    return jsonResponse({ error: 'Unsupported players path. Expected /api/players/<sport>.' }, 400);
  }

  const sleeperPath = '/' + rawSegments.join('/');
  const ttlSeconds = getCacheTtlSeconds(prefix);
  const cacheControl = prefix === 'players'
    ? 'public, max-age=86400, s-maxage=86400'
    : 'public, max-age=' + ttlSeconds + ', s-maxage=' + ttlSeconds + ', stale-while-revalidate=180';

  // Normalize cache key (strip arbitrary query strings so edge cache hits reliably)
  const reqUrl = new URL(request.url);
  const cacheKeyUrl = reqUrl.origin + '/api' + sleeperPath;
  const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });

  let edgeCache = null;
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      edgeCache = caches.default;
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set('X-Cache', 'HIT');
        return new Response(cached.body, {
          status: cached.status,
          headers: hitHeaders
        });
      }
    }
  } catch (_cacheErr) {
    edgeCache = null;
  }

  const upstreamUrl = SLEEPER_API_BASE + sleeperPath;
  let upstreamRes;
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SleeperDashboard-CloudflarePages/1.0'
      },
      cf: {
        cacheTtl: ttlSeconds,
        cacheEverything: true
      }
    });
  } catch (err) {
    return jsonResponse(
      { error: 'Unable to reach Sleeper API: ' + (err && err.message ? err.message : 'Network error') },
      502
    );
  }

  if (!upstreamRes.ok) {
    const errText = await upstreamRes.text().catch(function () { return ''; });
    if (errText && errText.trim().startsWith('{')) {
      return new Response(errText, {
        status: upstreamRes.status,
        headers: Object.assign({}, BASE_HEADERS, { 'Cache-Control': 'no-store' })
      });
    }
    return jsonResponse(
      { error: 'Sleeper API returned HTTP ' + upstreamRes.status },
      upstreamRes.status,
      { 'Cache-Control': 'no-store' }
    );
  }

  let responseBody;
  const extraHeaders = {
    'Cache-Control': cacheControl,
    'X-Cache': 'MISS'
  };

  if (prefix === 'players') {
    const rawPlayers = await upstreamRes.json();
    const slim = slimPlayerDirectory(rawPlayers);
    responseBody = JSON.stringify(slim);
    extraHeaders['X-Players-Slimmed'] = 'true';
  } else {
    responseBody = await upstreamRes.text();
  }

  const finalResponse = new Response(responseBody, {
    status: 200,
    headers: Object.assign({}, BASE_HEADERS, extraHeaders)
  });

  if (edgeCache && responseBody !== 'null') {
    const cacheable = finalResponse.clone();
    if (typeof waitUntil === 'function') {
      waitUntil(edgeCache.put(cacheKey, cacheable));
    } else {
      edgeCache.put(cacheKey, cacheable).catch(function () {});
    }
  }

  return finalResponse;
}

export async function onRequest(context) {
  const method = context.request.method.toUpperCase();
  if (method === 'GET') return onRequestGet(context);
  if (method === 'OPTIONS') return onRequestOptions();
  return jsonResponse({ error: 'Only GET requests are supported.' }, 405, { Allow: 'GET, OPTIONS' });
}
