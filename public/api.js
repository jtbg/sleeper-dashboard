(function (global) {
  'use strict';

  const DIRECT_SLEEPER_BASE = 'https://api.sleeper.app/v1';
  const AVATAR_THUMB_BASE = 'https://sleepercdn.com/avatars/thumbs/';
  const PLAYER_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per Sleeper API guidance
  const PLAYER_DB_NAME = 'sleeper_explorer_cache_v1';
  const PLAYER_STORE_NAME = 'players';
  const playersMemoryCache = {};

  /**
   * Extracts a clean numeric Sleeper league ID from raw user input or a Sleeper URL.
   * Supports inputs like:
   *   - "112233445566778899"
   *   - "https://sleeper.com/leagues/112233445566778899/team"
   *   - "sleeper.app/leagues/112233445566778899"
   */
  function parseLeagueId(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) {
      return { valid: false, leagueId: '', error: 'Please enter a Sleeper League ID.' };
    }

    const urlMatch = trimmed.match(/leagues\/(\d+)/i);
    const candidate = urlMatch ? urlMatch[1] : trimmed.replace(/\s+/g, '');

    if (!/^\d+$/.test(candidate)) {
      return {
        valid: false,
        leagueId: '',
        error: 'League ID must be numeric (or paste a Sleeper league URL containing /leagues/<id>).'
      };
    }

    return { valid: true, leagueId: candidate, error: null };
  }

  function formatAvatarUrl(user) {
    if (!user) return null;
    const customAvatar = user.metadata && typeof user.metadata.avatar === 'string'
      ? user.metadata.avatar.trim()
      : '';
    if (customAvatar && /^https?:\/\//i.test(customAvatar)) {
      return customAvatar;
    }
    if (user.avatar) {
      return AVATAR_THUMB_BASE + encodeURIComponent(user.avatar);
    }
    return null;
  }

  function formatLeagueAvatarUrl(league) {
    if (!league || !league.avatar) return null;
    return AVATAR_THUMB_BASE + encodeURIComponent(league.avatar);
  }

  function combinePoints(whole, decimal) {
    const w = Number(whole || 0);
    const d = Number(decimal || 0);
    return Number((w + d / 100).toFixed(2));
  }

  function round2(num) {
    return Number((Number(num) || 0).toFixed(2));
  }

  /**
   * Computes Sleeper's weekly league median using exact integer half-cent math
   * so average-of-two-middle-scores comparisons never suffer float drift.
   */
  function calculateMedian(scores) {
    if (!Array.isArray(scores) || scores.length === 0) return null;
    const sorted = scores.map(function (n) { return Number(n) || 0; }).sort(function (a, b) { return a - b; });
    const mid = Math.floor(sorted.length / 2);
    let exact;
    if (sorted.length % 2 === 0) {
      const sumCents = Math.round(sorted[mid - 1] * 100) + Math.round(sorted[mid] * 100);
      exact = sumCents / 200;
    } else {
      exact = Math.round(sorted[mid] * 100) / 100;
    }
    return {
      exact: exact,
      display: round2(exact)
    };
  }

  function compareToMedian(score, medianExact) {
    const scoreUnits = Math.round((Number(score) || 0) * 200);
    const medianUnits = Math.round((Number(medianExact) || 0) * 200);
    if (scoreUnits > medianUnits) return 'W';
    if (scoreUnits < medianUnits) return 'L';
    return 'T';
  }

  function formatRecord(w, l, t) {
    return t > 0 ? (w + '-' + l + '-' + t) : (w + '-' + l);
  }

  function formatWeekCombinedRecord(h2hRes, medRes) {
    let w = 0;
    let l = 0;
    let t = 0;
    [h2hRes, medRes].forEach(function (res) {
      if (res === 'W') w += 1;
      else if (res === 'L') l += 1;
      else if (res === 'T') t += 1;
    });
    if (w + l + t === 0) return '';
    return formatRecord(w, l, t);
  }

  function openPlayerCacheDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(PLAYER_DB_NAME, 1);
        req.onupgradeneeded = function (evt) {
          const db = evt.target.result;
          if (!db.objectStoreNames.contains(PLAYER_STORE_NAME)) {
            db.createObjectStore(PLAYER_STORE_NAME, { keyPath: 'sport' });
          }
        };
        req.onsuccess = function (evt) { resolve(evt.target.result); };
        req.onerror = function () { resolve(null); };
      } catch (_e) {
        resolve(null);
      }
    });
  }

  async function readCachedPlayers(sport) {
    const db = await openPlayerCacheDb();
    if (!db) return null;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(PLAYER_STORE_NAME, 'readonly');
        const store = tx.objectStore(PLAYER_STORE_NAME);
        const req = store.get(sport);
        req.onsuccess = function () {
          const record = req.result;
          if (record && record.players && (Date.now() - record.updatedAt) < PLAYER_CACHE_TTL_MS) {
            resolve(record.players);
          } else {
            resolve(null);
          }
        };
        req.onerror = function () { resolve(null); };
      } catch (_e) {
        resolve(null);
      }
    });
  }

  async function writeCachedPlayers(sport, slimPlayers) {
    const db = await openPlayerCacheDb();
    if (!db) return;
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(PLAYER_STORE_NAME, 'readwrite');
        const store = tx.objectStore(PLAYER_STORE_NAME);
        store.put({ sport: sport, updatedAt: Date.now(), players: slimPlayers });
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      } catch (_e) {
        resolve();
      }
    });
  }

  function slimPlayerDirectory(rawPlayers) {
    const slim = {};
    if (!rawPlayers || typeof rawPlayers !== 'object') return slim;
    Object.keys(rawPlayers).forEach(function (id) {
      const p = rawPlayers[id];
      if (!p || typeof p !== 'object') return;
      // Pass through already-slimmed player entries from the Cloudflare Pages Function
      if (typeof p.n === 'string') {
        slim[id] = { n: p.n, p: p.p || '', t: p.t || '' };
        return;
      }
      const fullName = p.full_name || ((p.first_name || '') + ' ' + (p.last_name || '')).trim() || id;
      slim[id] = {
        n: fullName,
        p: p.position || (Array.isArray(p.fantasy_positions) && p.fantasy_positions[0]) || '',
        t: p.team || ''
      };
    });
    return slim;
  }

  /**
   * Loads Sleeper's player directory for a sport, cached for 24h in IndexedDB & memory.
   */
  async function loadPlayersDirectory(sport, signal) {
    const key = String(sport || 'nfl').toLowerCase();
    if (playersMemoryCache[key]) {
      return playersMemoryCache[key];
    }

    const cached = await readCachedPlayers(key);
    if (cached) {
      playersMemoryCache[key] = cached;
      return cached;
    }

    const raw = await fetchJson('/players/' + encodeURIComponent(key), signal);
    const slim = slimPlayerDirectory(raw);
    playersMemoryCache[key] = slim;
    writeCachedPlayers(key, slim);
    return slim;
  }

  function resolvePlayerInfo(playerId, playerMap) {
    const id = String(playerId);
    const entry = playerMap && playerMap[id];
    if (entry) {
      return {
        playerId: id,
        name: entry.n || entry.full_name || ('Player #' + id),
        position: entry.p || entry.position || '',
        team: entry.t || entry.team || ''
      };
    }
    if (/^[A-Z]{2,3}$/.test(id)) {
      return {
        playerId: id,
        name: id + ' Defense',
        position: 'DEF',
        team: id
      };
    }
    return {
      playerId: id,
      name: 'Player #' + id,
      position: '',
      team: ''
    };
  }

  function ordinalRound(round) {
    const r = Number(round) || 1;
    if (r === 1) return '1st';
    if (r === 2) return '2nd';
    if (r === 3) return '3rd';
    return r + 'th';
  }

  /**
   * Analyzes league transaction history (trades, waivers, free agents) against actual
   * weekly matchup lineup performance to rank the most impactful moves of the season.
   */
  function analyzeTransactions(rawTransactions, teams, teamByRosterId, rawWeeklyMatchups, playoffWeekStart, playerMap) {
    // 1. Build per-roster, per-week player performance index from weekly matchup data
    const rosterWeekPlayers = {}; // rosterId -> week -> playerId -> { points, started, isPlayoff, teamWon }
    const weekAllPlayers = {};    // week -> playerId -> [{ rosterId, points, started, isPlayoff }]

    // First determine matchup winners per week so we can track wins when a player is started
    const rosterWeekWon = {};
    (Array.isArray(rawWeeklyMatchups) ? rawWeeklyMatchups : []).forEach(function (weekObj) {
      const weekNum = Number(weekObj.week);
      const entries = Array.isArray(weekObj.entries) ? weekObj.entries : [];
      const groups = {};
      entries.forEach(function (e) {
        if (e.matchup_id === null || e.matchup_id === undefined) return;
        const mid = Number(e.matchup_id);
        if (!groups[mid]) groups[mid] = [];
        const score = e.custom_points !== null && e.custom_points !== undefined
          ? Number(e.custom_points)
          : Number(e.points || 0);
        groups[mid].push({ rosterId: Number(e.roster_id), score: score });
      });
      Object.keys(groups).forEach(function (mid) {
        const pair = groups[mid];
        if (pair.length >= 2) {
          const maxScore = Math.max.apply(null, pair.map(function (x) { return x.score; }));
          const winners = pair.filter(function (x) { return x.score === maxScore && maxScore > 0; });
          if (winners.length === 1) {
            const wRid = winners[0].rosterId;
            if (!rosterWeekWon[wRid]) rosterWeekWon[wRid] = {};
            rosterWeekWon[wRid][weekNum] = true;
          }
        }
      });
    });

    (Array.isArray(rawWeeklyMatchups) ? rawWeeklyMatchups : []).forEach(function (weekObj) {
      const weekNum = Number(weekObj.week);
      const isPlayoff = playoffWeekStart > 0 && weekNum >= playoffWeekStart;
      const entries = Array.isArray(weekObj.entries) ? weekObj.entries : [];

      if (!weekAllPlayers[weekNum]) weekAllPlayers[weekNum] = {};

      entries.forEach(function (entry) {
        const rid = Number(entry.roster_id);
        if (!rosterWeekPlayers[rid]) rosterWeekPlayers[rid] = {};
        if (!rosterWeekPlayers[rid][weekNum]) rosterWeekPlayers[rid][weekNum] = {};

        const starters = Array.isArray(entry.starters) ? entry.starters : [];
        const startersPoints = Array.isArray(entry.starters_points) ? entry.starters_points : [];
        const players = Array.isArray(entry.players) ? entry.players : [];
        const playersPoints = (entry.players_points && typeof entry.players_points === 'object') ? entry.players_points : {};
        const teamWon = Boolean(rosterWeekWon[rid] && rosterWeekWon[rid][weekNum]);

        const starterScoreMap = {};
        starters.forEach(function (pid, idx) {
          if (!pid || pid === '0') return;
          const idStr = String(pid);
          const pts = startersPoints[idx] !== undefined
            ? Number(startersPoints[idx] || 0)
            : Number(playersPoints[idStr] || 0);
          starterScoreMap[idStr] = round2(pts);
        });

        const seenIds = {};
        players.concat(starters, Object.keys(playersPoints)).forEach(function (pid) {
          if (!pid || pid === '0') return;
          const idStr = String(pid);
          if (seenIds[idStr]) return;
          seenIds[idStr] = true;

          const started = Object.prototype.hasOwnProperty.call(starterScoreMap, idStr);
          const pts = started
            ? starterScoreMap[idStr]
            : round2(Number(playersPoints[idStr] || 0));

          rosterWeekPlayers[rid][weekNum][idStr] = {
            points: pts,
            started: started,
            isPlayoff: isPlayoff,
            teamWon: teamWon
          };

          if (!weekAllPlayers[weekNum][idStr]) weekAllPlayers[weekNum][idStr] = [];
          weekAllPlayers[weekNum][idStr].push({
            rosterId: rid,
            points: pts,
            started: started,
            isPlayoff: isPlayoff
          });
        });
      });
    });

    const scoredWeeks = Object.keys(weekAllPlayers).map(Number).sort(function (a, b) { return a - b; });

    // 2. Deduplicate and filter to completed transactions
    const dedupMap = new Map();
    (Array.isArray(rawTransactions) ? rawTransactions : []).forEach(function (tx) {
      if (!tx) return;
      if (tx.status && tx.status !== 'complete') return;
      const type = String(tx.type || '').toLowerCase();
      if (type !== 'trade' && type !== 'waiver' && type !== 'free_agent' && type !== 'commissioner') return;
      const id = String(tx.transaction_id || (type + '_' + (tx.leg || 1) + '_' + (tx.created || Math.random())));
      if (!dedupMap.has(id)) {
        dedupMap.set(id, tx);
      }
    });

    const completedTxs = Array.from(dedupMap.values()).sort(function (a, b) {
      const legDiff = (Number(a.leg) || 1) - (Number(b.leg) || 1);
      if (legDiff !== 0) return legDiff;
      return (Number(a.created) || 0) - (Number(b.created) || 0);
    });

    // Build timeline of drops per (rosterId, playerId) so re-acquisitions don't double-count weeks
    const dropTimeline = {}; // "rid:pid" -> [{ week, created }]
    completedTxs.forEach(function (tx) {
      if (!tx.drops || typeof tx.drops !== 'object') return;
      const week = Math.max(1, Number(tx.leg) || 1);
      const created = Number(tx.created) || 0;
      Object.keys(tx.drops).forEach(function (pid) {
        const rid = Number(tx.drops[pid]);
        const key = rid + ':' + String(pid);
        if (!dropTimeline[key]) dropTimeline[key] = [];
        dropTimeline[key].push({ week: week, created: created });
      });
    });

    function findOwnershipEndWeek(rosterId, playerId, acquireWeek, acquireCreated) {
      const key = rosterId + ':' + String(playerId);
      const drops = dropTimeline[key];
      if (!drops) return Infinity;
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        if (d.week > acquireWeek || (d.week === acquireWeek && d.created > acquireCreated)) {
          return d.week;
        }
      }
      return Infinity;
    }

    function computeOwnershipProduction(rosterId, playerId, startWeek, endWeekExclusive) {
      const rWeeks = rosterWeekPlayers[rosterId];
      let startedPts = 0;
      let rosteredPts = 0;
      let playoffStartedPts = 0;
      let starts = 0;
      let weeksRostered = 0;
      let winsStarted = 0;

      if (rWeeks) {
        scoredWeeks.forEach(function (w) {
          if (w < startWeek || w >= endWeekExclusive) return;
          const info = rWeeks[w] && rWeeks[w][String(playerId)];
          if (!info) return;
          weeksRostered += 1;
          rosteredPts += info.points;
          if (info.started) {
            starts += 1;
            startedPts += info.points;
            if (info.isPlayoff) playoffStartedPts += info.points;
            if (info.teamWon) winsStarted += 1;
          }
        });
      }

      return {
        starts: starts,
        weeksRostered: weeksRostered,
        startedPts: round2(startedPts),
        rosteredPts: round2(rosteredPts),
        playoffStartedPts: round2(playoffStartedPts),
        ppgStarted: starts > 0 ? round2(startedPts / starts) : 0,
        winsStarted: winsStarted
      };
    }

    function computeDroppedElsewhere(droppingRosterId, playerId, startWeek) {
      let otherStartedPts = 0;
      let otherStarts = 0;
      let otherPlayoffPts = 0;

      scoredWeeks.forEach(function (w) {
        if (w < startWeek) return;
        const list = weekAllPlayers[w] && weekAllPlayers[w][String(playerId)];
        if (!list) return;
        list.forEach(function (item) {
          if (item.rosterId === droppingRosterId || !item.started) return;
          otherStarts += 1;
          otherStartedPts += item.points;
          if (item.isPlayoff) otherPlayoffPts += item.points;
        });
      });

      return {
        otherStarts: otherStarts,
        otherStartedPts: round2(otherStartedPts),
        otherPlayoffPts: round2(otherPlayoffPts)
      };
    }

    function getTeamBrief(rosterId) {
      const t = teamByRosterId.get(Number(rosterId));
      return {
        rosterId: Number(rosterId),
        teamName: t ? t.teamName : ('Team ' + rosterId),
        managerName: t ? t.managerName : 'Unknown',
        avatarUrl: t ? t.avatarUrl : null
      };
    }

    // Per-manager transaction leaderboard accumulators
    const managerMap = new Map();
    teams.forEach(function (t) {
      managerMap.set(t.rosterId, {
        rosterId: t.rosterId,
        teamName: t.teamName,
        managerName: t.managerName,
        avatarUrl: t.avatarUrl,
        tradesCount: 0,
        waiverCount: 0,
        freeAgentCount: 0,
        totalMoves: 0,
        faabSpent: 0,
        tradePtsFor: 0,
        tradePtsAgainst: 0,
        tradeNetPts: 0,
        waiverFaStartedPts: 0,
        totalAddedStartedPts: 0,
        playoffPtsFromMoves: 0,
        bestPickup: null
      });
    });

    function ensureManager(rosterId) {
      const rid = Number(rosterId);
      if (!managerMap.has(rid)) {
        const brief = getTeamBrief(rid);
        managerMap.set(rid, {
          rosterId: rid,
          teamName: brief.teamName,
          managerName: brief.managerName,
          avatarUrl: brief.avatarUrl,
          tradesCount: 0,
          waiverCount: 0,
          freeAgentCount: 0,
          totalMoves: 0,
          faabSpent: 0,
          tradePtsFor: 0,
          tradePtsAgainst: 0,
          tradeNetPts: 0,
          waiverFaStartedPts: 0,
          totalAddedStartedPts: 0,
          playoffPtsFromMoves: 0,
          bestPickup: null
        });
      }
      return managerMap.get(rid);
    }

    // 3. Score every completed transaction
    const analyzed = [];
    let tradesCount = 0;
    let waiversCount = 0;
    let freeAgentsCount = 0;
    let totalFaabSpent = 0;

    completedTxs.forEach(function (tx) {
      const type = String(tx.type || '').toLowerCase();
      const week = Math.max(1, Number(tx.leg) || 1);
      const created = Number(tx.created) || 0;
      const txId = String(tx.transaction_id || (type + '_' + week + '_' + created));
      const adds = (tx.adds && typeof tx.adds === 'object') ? tx.adds : {};
      const drops = (tx.drops && typeof tx.drops === 'object') ? tx.drops : {};
      const draftPicks = Array.isArray(tx.draft_picks) ? tx.draft_picks : [];
      const waiverBudget = Array.isArray(tx.waiver_budget) ? tx.waiver_budget : [];

      if (type === 'trade') {
        tradesCount += 1;
        const rosterSet = new Set();
        (Array.isArray(tx.roster_ids) ? tx.roster_ids : []).forEach(function (r) { rosterSet.add(Number(r)); });
        Object.keys(adds).forEach(function (pid) { rosterSet.add(Number(adds[pid])); });
        draftPicks.forEach(function (pk) {
          if (pk.owner_id != null) rosterSet.add(Number(pk.owner_id));
          if (pk.previous_owner_id != null) rosterSet.add(Number(pk.previous_owner_id));
        });
        waiverBudget.forEach(function (wb) {
          if (wb.receiver != null) rosterSet.add(Number(wb.receiver));
          if (wb.sender != null) rosterSet.add(Number(wb.sender));
        });

        const sides = Array.from(rosterSet).sort(function (a, b) { return a - b; }).map(function (rid) {
          const brief = getTeamBrief(rid);
          const playersReceived = [];
          let sideStartedPts = 0;
          let sideRosteredPts = 0;
          let sidePlayoffPts = 0;
          let sideStarts = 0;

          Object.keys(adds).forEach(function (pid) {
            if (Number(adds[pid]) !== rid) return;
            const endWeek = findOwnershipEndWeek(rid, pid, week, created);
            const prod = computeOwnershipProduction(rid, pid, week, endWeek);
            const pInfo = resolvePlayerInfo(pid, playerMap);
            sideStartedPts += prod.startedPts;
            sideRosteredPts += prod.rosteredPts;
            sidePlayoffPts += prod.playoffStartedPts;
            sideStarts += prod.starts;

            playersReceived.push({
              playerId: String(pid),
              name: pInfo.name,
              position: pInfo.position,
              team: pInfo.team,
              starts: prod.starts,
              startedPts: prod.startedPts,
              rosteredPts: prod.rosteredPts,
              playoffStartedPts: prod.playoffStartedPts,
              ppgStarted: prod.ppgStarted,
              winsStarted: prod.winsStarted
            });
          });

          playersReceived.sort(function (a, b) { return b.startedPts - a.startedPts; });

          const picksReceived = draftPicks
            .filter(function (pk) { return Number(pk.owner_id) === rid; })
            .map(function (pk) {
              const origBrief = pk.roster_id != null ? getTeamBrief(pk.roster_id) : null;
              const seasonStr = pk.season ? String(pk.season) + ' ' : '';
              return {
                season: pk.season ? String(pk.season) : '',
                round: Number(pk.round) || 1,
                originalRosterId: pk.roster_id != null ? Number(pk.roster_id) : null,
                originalTeamName: origBrief ? origBrief.teamName : '',
                label: seasonStr + ordinalRound(pk.round) + ' Rd Pick' + (origBrief ? ' (' + origBrief.teamName + ')' : '')
              };
            });

          let faabReceived = 0;
          waiverBudget.forEach(function (wb) {
            if (Number(wb.receiver) === rid) {
              faabReceived += Number(wb.amount || 0);
            }
          });

          return {
            rosterId: rid,
            teamName: brief.teamName,
            managerName: brief.managerName,
            avatarUrl: brief.avatarUrl,
            playersReceived: playersReceived,
            picksReceived: picksReceived,
            faabReceived: faabReceived,
            startedPts: round2(sideStartedPts),
            rosteredPts: round2(sideRosteredPts),
            playoffStartedPts: round2(sidePlayoffPts),
            starts: sideStarts
          };
        });

        // Sort sides so highest-producing side appears first
        sides.sort(function (a, b) { return b.startedPts - a.startedPts; });

        const totalStartedPts = round2(sides.reduce(function (s, side) { return s + side.startedPts; }, 0));
        const totalPlayoffPts = round2(sides.reduce(function (s, side) { return s + side.playoffStartedPts; }, 0));
        const totalStarts = sides.reduce(function (s, side) { return s + side.starts; }, 0);
        const totalPicks = draftPicks.length;
        const netSwing = sides.length >= 2
          ? round2(sides[0].startedPts - sides[sides.length - 1].startedPts)
          : 0;
        const winnerSide = sides.length >= 2 && netSwing > 0 ? sides[0] : null;
        const impactScore = round2(totalStartedPts + totalPlayoffPts * 0.5 + netSwing * 0.35 + totalPicks * 15);

        // Update manager stats for each trade participant
        sides.forEach(function (side) {
          const mgr = ensureManager(side.rosterId);
          mgr.tradesCount += 1;
          mgr.totalMoves += 1;
          mgr.tradePtsFor = round2(mgr.tradePtsFor + side.startedPts);
          const othersPts = round2(totalStartedPts - side.startedPts);
          mgr.tradePtsAgainst = round2(mgr.tradePtsAgainst + othersPts);
          mgr.playoffPtsFromMoves = round2(mgr.playoffPtsFromMoves + side.playoffStartedPts);
        });

        analyzed.push({
          id: txId,
          type: 'trade',
          week: week,
          created: created,
          rosterIds: sides.map(function (s) { return s.rosterId; }),
          sides: sides,
          totalPicks: totalPicks,
          totalStartedPts: totalStartedPts,
          playoffStartedPts: totalPlayoffPts,
          totalStarts: totalStarts,
          netSwing: netSwing,
          winnerRosterId: winnerSide ? winnerSide.rosterId : null,
          winnerTeamName: winnerSide ? winnerSide.teamName : null,
          impactScore: impactScore
        });
      } else {
        // Waiver, Free Agent, or Commissioner roster move
        const addIds = Object.keys(adds);
        const dropIds = Object.keys(drops);
        if (addIds.length === 0 && dropIds.length === 0) return;

        let primaryRosterId = Array.isArray(tx.roster_ids) && tx.roster_ids.length > 0
          ? Number(tx.roster_ids[0])
          : (addIds.length > 0 ? Number(adds[addIds[0]]) : Number(drops[dropIds[0]]));

        const teamBrief = getTeamBrief(primaryRosterId);
        const waiverBid = Number(tx.settings && tx.settings.waiver_bid ? tx.settings.waiver_bid : 0);

        if (type === 'waiver') waiversCount += 1;
        else if (type === 'free_agent') freeAgentsCount += 1;

        if (waiverBid > 0) totalFaabSpent += waiverBid;

        let moveStartedPts = 0;
        let moveRosteredPts = 0;
        let movePlayoffPts = 0;
        let moveStarts = 0;

        const playersAdded = addIds.map(function (pid) {
          const rid = Number(adds[pid]);
          const endWeek = findOwnershipEndWeek(rid, pid, week, created);
          const prod = computeOwnershipProduction(rid, pid, week, endWeek);
          const pInfo = resolvePlayerInfo(pid, playerMap);

          moveStartedPts += prod.startedPts;
          moveRosteredPts += prod.rosteredPts;
          movePlayoffPts += prod.playoffStartedPts;
          moveStarts += prod.starts;

          return {
            playerId: String(pid),
            name: pInfo.name,
            position: pInfo.position,
            team: pInfo.team,
            starts: prod.starts,
            startedPts: prod.startedPts,
            rosteredPts: prod.rosteredPts,
            playoffStartedPts: prod.playoffStartedPts,
            ppgStarted: prod.ppgStarted,
            winsStarted: prod.winsStarted
          };
        });

        playersAdded.sort(function (a, b) { return b.startedPts - a.startedPts; });

        let droppedElsewherePts = 0;
        const playersDropped = dropIds.map(function (pid) {
          const rid = Number(drops[pid]);
          const elsewhere = computeDroppedElsewhere(rid, pid, week);
          const pInfo = resolvePlayerInfo(pid, playerMap);
          droppedElsewherePts += elsewhere.otherStartedPts;

          return {
            playerId: String(pid),
            name: pInfo.name,
            position: pInfo.position,
            team: pInfo.team,
            otherStarts: elsewhere.otherStarts,
            otherStartedPts: elsewhere.otherStartedPts,
            otherPlayoffPts: elsewhere.otherPlayoffPts
          };
        });

        moveStartedPts = round2(moveStartedPts);
        moveRosteredPts = round2(moveRosteredPts);
        movePlayoffPts = round2(movePlayoffPts);
        droppedElsewherePts = round2(droppedElsewherePts);

        const impactScore = round2(moveStartedPts + movePlayoffPts * 0.5 + droppedElsewherePts * 0.25);

        const mgr = ensureManager(primaryRosterId);
        if (type === 'waiver') mgr.waiverCount += 1;
        else if (type === 'free_agent') mgr.freeAgentCount += 1;
        mgr.totalMoves += 1;
        mgr.faabSpent += waiverBid;
        mgr.waiverFaStartedPts = round2(mgr.waiverFaStartedPts + moveStartedPts);
        mgr.playoffPtsFromMoves = round2(mgr.playoffPtsFromMoves + movePlayoffPts);

        if (playersAdded.length > 0 && moveStartedPts > 0) {
          const topAdded = playersAdded[0];
          if (!mgr.bestPickup || topAdded.startedPts > mgr.bestPickup.startedPts) {
            mgr.bestPickup = {
              playerId: topAdded.playerId,
              name: topAdded.name,
              position: topAdded.position,
              week: week,
              startedPts: topAdded.startedPts,
              starts: topAdded.starts
            };
          }
        }

        analyzed.push({
          id: txId,
          type: type,
          week: week,
          created: created,
          rosterIds: [primaryRosterId],
          team: teamBrief,
          waiverBid: waiverBid,
          faabEfficiency: waiverBid > 0 ? round2(moveStartedPts / waiverBid) : null,
          playersAdded: playersAdded,
          playersDropped: playersDropped,
          totalStartedPts: moveStartedPts,
          rosteredPts: moveRosteredPts,
          playoffStartedPts: movePlayoffPts,
          totalStarts: moveStarts,
          droppedElsewherePts: droppedElsewherePts,
          netSwing: 0,
          impactScore: impactScore
        });
      }
    });

    // Sort analyzed transactions by impact score DESC by default
    analyzed.sort(function (a, b) {
      if (b.impactScore !== a.impactScore) return b.impactScore - a.impactScore;
      if (b.totalStartedPts !== a.totalStartedPts) return b.totalStartedPts - a.totalStartedPts;
      return b.week - a.week;
    });

    // Finalize manager leaderboard
    const managerLeaderboard = Array.from(managerMap.values()).map(function (m) {
      m.tradeNetPts = round2(m.tradePtsFor - m.tradePtsAgainst);
      m.totalAddedStartedPts = round2(m.tradePtsFor + m.waiverFaStartedPts);
      return m;
    }).sort(function (a, b) {
      if (b.totalAddedStartedPts !== a.totalAddedStartedPts) return b.totalAddedStartedPts - a.totalAddedStartedPts;
      return b.totalMoves - a.totalMoves;
    });

    const tradesOnly = analyzed.filter(function (tx) { return tx.type === 'trade'; });
    const pickupsOnly = analyzed.filter(function (tx) {
      return (tx.type === 'waiver' || tx.type === 'free_agent') && tx.playersAdded.length > 0;
    });

    const mostImpactfulTrade = tradesOnly.length > 0 ? tradesOnly[0] : null;
    const biggestTradeSwing = tradesOnly.length > 0
      ? tradesOnly.slice().sort(function (a, b) { return b.netSwing - a.netSwing; })[0]
      : null;
    const bestPickup = pickupsOnly.length > 0 ? pickupsOnly[0] : null;
    const regrettedDrops = analyzed
      .filter(function (tx) { return tx.type !== 'trade' && tx.droppedElsewherePts > 0; })
      .sort(function (a, b) { return b.droppedElsewherePts - a.droppedElsewherePts; });
    const mostRegrettedDrop = regrettedDrops.length > 0 ? regrettedDrops[0] : null;
    const topManager = managerLeaderboard.length > 0 && managerLeaderboard[0].totalAddedStartedPts > 0
      ? managerLeaderboard[0]
      : null;

    return {
      totalTransactions: analyzed.length,
      tradesCount: tradesCount,
      waiversCount: waiversCount,
      freeAgentsCount: freeAgentsCount,
      totalFaabSpent: totalFaabSpent,
      hasFaab: totalFaabSpent > 0,
      playersResolved: Boolean(playerMap && Object.keys(playerMap).length > 0),
      transactions: analyzed,
      managerLeaderboard: managerLeaderboard,
      highlights: {
        mostImpactfulTrade: mostImpactfulTrade,
        biggestTradeSwing: biggestTradeSwing,
        bestPickup: bestPickup,
        mostRegrettedDrop: mostRegrettedDrop,
        topManager: topManager
      }
    };
  }

  /**
   * Updates all player names/positions/teams inside a bundle's transactionAnalysis
   * after the Sleeper players directory finishes loading asynchronously.
   */
  function enrichBundleWithPlayers(bundle, playerMap) {
    if (!bundle || !bundle.transactionAnalysis || !playerMap) return bundle;
    const ta = bundle.transactionAnalysis;

    function patchPlayer(p) {
      const info = resolvePlayerInfo(p.playerId, playerMap);
      p.name = info.name;
      p.position = info.position;
      p.team = info.team;
    }

    ta.transactions.forEach(function (tx) {
      if (tx.type === 'trade') {
        tx.sides.forEach(function (side) {
          side.playersReceived.forEach(patchPlayer);
        });
      } else {
        tx.playersAdded.forEach(patchPlayer);
        tx.playersDropped.forEach(patchPlayer);
      }
    });

    ta.managerLeaderboard.forEach(function (mgr) {
      if (mgr.bestPickup) {
        const info = resolvePlayerInfo(mgr.bestPickup.playerId, playerMap);
        mgr.bestPickup.name = info.name;
        mgr.bestPickup.position = info.position;
      }
    });

    ta.playersResolved = true;
    return bundle;
  }

  /**
   * Resolves whether to use the Cloudflare Pages Edge Function (/api) or Sleeper directly.
   * On any HTTP/HTTPS origin (Cloudflare Pages, wrangler pages dev, or local preview),
   * prefers /api first for edge caching and slimmed /api/players payloads, falling back
   * cleanly to https://api.sleeper.app/v1 if /api is unavailable.
   */
  function getCandidateBaseUrls() {
    const isHttp = global.location && (global.location.protocol === 'http:' || global.location.protocol === 'https:');
      if (isHttp) {
        return ['/api', DIRECT_SLEEPER_BASE];
      }
      return [DIRECT_SLEEPER_BASE];
    }

    let resolvedBaseUrl = null;

    function getApiMode() {
      if (resolvedBaseUrl === '/api') return 'edge';
      if (resolvedBaseUrl === DIRECT_SLEEPER_BASE) return 'direct';
      return null;
    }

    async function fetchJson(endpoint, signal) {
      const candidates = resolvedBaseUrl ? [resolvedBaseUrl] : getCandidateBaseUrls();
      let lastError = null;

      for (let i = 0; i < candidates.length; i++) {
        const base = candidates[i];
        const url = base + endpoint;
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: signal
          });

            const contentType = (res.headers && res.headers.get('content-type')) || '';

            // If /api is not mounted (e.g., static-only server returning 404 or HTML fallback), fall back to direct API.
            if (base === '/api' && (res.status === 404 || !contentType.toLowerCase().includes('application/json')) && candidates.length > 1) {
              continue;
            }

            if (!res.ok) {
              const err = new Error('Sleeper API returned HTTP ' + res.status + ' for ' + endpoint);
              err.status = res.status;
              throw err;
            }

            const data = await res.json();
            resolvedBaseUrl = base;
            return data;
          } catch (err) {
            if (err && err.name === 'AbortError') {
              throw err;
            }
            lastError = err;
            // Try next candidate only if /api failed due to missing Functions route
            if (base === '/api' && candidates.length > 1) {
              continue;
            }
            throw err;
          }
        }

    throw lastError || new Error('Unable to reach the Sleeper API.');
      }

      function determineWeekRange(league, sportState) {
        const settings = (league && league.settings) || {};
        const sport = ((league && league.sport) || 'nfl').toLowerCase();
        const status = ((league && league.status) || '').toLowerCase();
        const startWeek = Math.max(1, Number(settings.start_week) || 1);
        const leg = Number(settings.leg) || 0;
        const lastScoredLeg = Number(settings.last_scored_leg) || 0;
        const playoffWeekStart = Number(settings.playoff_week_start) || 0;
        const stateWeek = sportState ? (Number(sportState.week) || Number(sportState.leg) || 0) : 0;
        const stateSeason = sportState ? Number(sportState.season) : 0;
        const leagueSeason = Number(league && league.season) || 0;

        if (status === 'pre_draft' || status === 'drafting') {
          const end = Math.max(leg, lastScoredLeg);
          return { startWeek: startWeek, endWeek: end, activeWeek: end };
        }

        const isPastSeason = stateSeason > 0 && leagueSeason > 0 && leagueSeason < stateSeason;
        const isComplete = status === 'complete' || isPastSeason;

        let endWeek = Math.max(leg, lastScoredLeg);

        if (isComplete) {
          if (sport === 'nfl') {
            // Most NFL leagues run 17 or 18 weeks; query up to at least 18 (or higher if settings say so)
            endWeek = Math.max(endWeek, playoffWeekStart ? Math.min(18, playoffWeekStart + 3) : 17, 18);
          } else if (endWeek === 0) {
            endWeek = 20;
          }
        } else {
          // In-season league
          const currentReference = Math.max(leg, lastScoredLeg, stateWeek);
          endWeek = currentReference > 0 ? currentReference : (sport === 'nfl' ? 18 : 12);
        }

        // Safety cap to prevent accidental excessive requests
        const maxCap = sport === 'nfl' ? 18 : 30;
        endWeek = Math.min(maxCap, endWeek);

        const activeWeek = Math.max(leg, lastScoredLeg, isComplete ? endWeek : stateWeek);

        return {
          startWeek: startWeek,
          endWeek: endWeek >= startWeek ? endWeek : 0,
          activeWeek: activeWeek
        };
      }

      /**
       * Normalizes raw Sleeper league, users, rosters, weekly matchups, and transactions into structured app data.
       */
      function normalizeLeagueData(league, users, rosters, rawWeeklyMatchups, sportState, rawTransactions, playerMap) {
        const userById = new Map();
        (Array.isArray(users) ? users : []).forEach(function (u) {
          if (u && u.user_id) {
            userById.set(String(u.user_id), u);
          }
        });

        const teams = (Array.isArray(rosters) ? rosters : []).map(function (roster) {
          const ownerId = roster.owner_id ? String(roster.owner_id) : null;
          const user = ownerId ? userById.get(ownerId) : null;
          const customTeamName = user && user.metadata && typeof user.metadata.team_name === 'string'
            ? user.metadata.team_name.trim()
            : '';
          const managerName = user
            ? (user.display_name || user.username || 'Manager')
            : 'Unassigned';
          const teamName = customTeamName || (user ? managerName : 'Team ' + roster.roster_id);
          const settings = roster.settings || {};

          return {
            rosterId: Number(roster.roster_id),
            ownerId: ownerId,
            teamName: teamName,
            managerName: managerName,
            hasCustomTeamName: Boolean(customTeamName),
            avatarUrl: formatAvatarUrl(user),
            isCommissioner: Boolean(user && user.is_owner),
            wins: Number(settings.wins || 0),
            losses: Number(settings.losses || 0),
            ties: Number(settings.ties || 0),
            fpts: combinePoints(settings.fpts, settings.fpts_decimal),
            fptsAgainst: combinePoints(settings.fpts_against, settings.fpts_against_decimal),
            waiverBudgetUsed: Number(settings.waiver_budget_used || 0),
            totalMoves: Number(settings.total_moves || 0),
            weeklyScores: {},
            weeksPlayed: 0,
            weeklyTotal: 0,
            weeklyAvg: 0,
            highScore: null,
            lowScore: null,
            // Regular-season H2H & League Median simulation fields
            h2hWins: 0,
            h2hLosses: 0,
            h2hTies: 0,
            h2hWinPct: 0,
            h2hRank: 0,
            medianWins: 0,
            medianLosses: 0,
            medianTies: 0,
            medianWinPct: 0,
            combinedWins: 0,
            combinedLosses: 0,
            combinedTies: 0,
            combinedWinPct: 0,
            medianRank: 0,
            rankDelta: 0,
            playoffShift: null,
            weeks20: 0,
            weeks11: 0,
            weeks02: 0,
            savedWeeks: 0,
            stolenWeeks: 0
          };
        });

        const teamByRosterId = new Map();
        teams.forEach(function (t) {
          teamByRosterId.set(t.rosterId, t);
        });

        const playoffWeekStart = Number(league && league.settings && league.settings.playoff_week_start) || 0;
        const playoffTeams = Number(league && league.settings && league.settings.playoff_teams) || 0;
        const leagueAverageMatchEnabled = Number(league && league.settings && league.settings.league_average_match) === 1;
        const lastScoredLeg = Number(league && league.settings && league.settings.last_scored_leg) || 0;
        const currentLeg = Number(league && league.settings && league.settings.leg) || 0;

        const weeks = [];

        (Array.isArray(rawWeeklyMatchups) ? rawWeeklyMatchups : []).forEach(function (weekObj) {
          const weekNum = Number(weekObj.week);
          const entries = Array.isArray(weekObj.entries) ? weekObj.entries : [];
          if (entries.length === 0) return;

          const normalizedEntries = entries.map(function (entry) {
            const rosterId = Number(entry.roster_id);
            const hasCustomPoints = entry.custom_points !== null && entry.custom_points !== undefined;
            const score = round2(hasCustomPoints ? entry.custom_points : (entry.points || 0));
            const team = teamByRosterId.get(rosterId) || {
              rosterId: rosterId,
              teamName: 'Team ' + rosterId,
              managerName: 'Unknown',
              avatarUrl: null
            };

            return {
              rosterId: rosterId,
              matchupId: entry.matchup_id !== null && entry.matchup_id !== undefined ? Number(entry.matchup_id) : null,
              score: score,
              points: round2(entry.points || 0),
              customPoints: hasCustomPoints ? round2(entry.custom_points) : null,
              isCustomPoints: hasCustomPoints,
              teamName: team.teamName,
              managerName: team.managerName,
              avatarUrl: team.avatarUrl
            };
          });

          const hasAnyMatchupId = normalizedEntries.some(function (e) { return e.matchupId !== null; });
          const hasAnyScore = normalizedEntries.some(function (e) { return e.score !== 0; });

          // Skip completely empty post-season weeks (e.g. Week 18 in a 17-week league)
          if (!hasAnyMatchupId && !hasAnyScore) {
            return;
          }
          // If league has scored weeks and this week has no scores and is past the active leg, skip empty future schedule
          const maxRelevantWeek = Math.max(lastScoredLeg, currentLeg);
          if (!hasAnyScore && maxRelevantWeek > 0 && weekNum > maxRelevantWeek) {
            return;
          }

          const groups = new Map();
          const byes = [];

          normalizedEntries.forEach(function (entry) {
            if (entry.matchupId === null) {
              byes.push(entry);
              return;
            }
            if (!groups.has(entry.matchupId)) {
              groups.set(entry.matchupId, []);
            }
            groups.get(entry.matchupId).push(entry);
          });

          const matchups = [];
          const sortedGroupIds = Array.from(groups.keys()).sort(function (a, b) { return a - b; });

          sortedGroupIds.forEach(function (matchupId) {
            const groupEntries = groups.get(matchupId);
            if (groupEntries.length === 1) {
              byes.push(groupEntries[0]);
              return;
            }

            groupEntries.sort(function (a, b) { return a.rosterId - b.rosterId; });

            // Standard 2-team head-to-head matchup (also preserves extra entries if unusual format)
            const teamA = groupEntries[0];
            const teamB = groupEntries[1];
            const isPlayed = teamA.score !== 0 || teamB.score !== 0;
            const isTie = isPlayed && teamA.score === teamB.score;
            let winnerRosterId = null;
            if (isPlayed && !isTie) {
              winnerRosterId = teamA.score > teamB.score ? teamA.rosterId : teamB.rosterId;
            }
            const margin = round2(Math.abs(teamA.score - teamB.score));

            const matchupObj = {
              matchupId: matchupId,
              week: weekNum,
              teamA: teamA,
              teamB: teamB,
              extraTeams: groupEntries.slice(2),
              isPlayed: isPlayed,
              isTie: isTie,
              winnerRosterId: winnerRosterId,
              margin: margin,
              combinedScore: round2(teamA.score + teamB.score)
            };
            matchups.push(matchupObj);

            // Record weekly stats on each participating team
            [
              { self: teamA, opp: teamB },
              { self: teamB, opp: teamA }
            ].forEach(function (pair) {
              const teamRef = teamByRosterId.get(pair.self.rosterId);
              if (!teamRef) return;
              let result = 'pending';
              if (isPlayed) {
                if (isTie) result = 'T';
                else result = winnerRosterId === pair.self.rosterId ? 'W' : 'L';
              }
              teamRef.weeklyScores[weekNum] = {
                week: weekNum,
                score: pair.self.score,
                opponentRosterId: pair.opp.rosterId,
                opponentName: pair.opp.teamName,
                opponentScore: pair.opp.score,
                result: result,
                matchupId: matchupId,
                isBye: false,
                isCustomPoints: pair.self.isCustomPoints
              };
            });
          });

          byes.sort(function (a, b) { return a.rosterId - b.rosterId; });
          byes.forEach(function (entry) {
            const teamRef = teamByRosterId.get(entry.rosterId);
            if (!teamRef) return;
            teamRef.weeklyScores[weekNum] = {
              week: weekNum,
              score: entry.score,
              opponentRosterId: null,
              opponentName: null,
              opponentScore: null,
              result: 'BYE',
              matchupId: null,
              isBye: true,
              isCustomPoints: entry.isCustomPoints
            };
          });

          const playedScores = normalizedEntries
            .filter(function (e) { return e.score > 0 || hasAnyScore; })
            .map(function (e) { return e.score; });

          const weekHigh = playedScores.length > 0 ? Math.max.apply(null, playedScores) : 0;
          const weekLow = playedScores.length > 0 ? Math.min.apply(null, playedScores) : 0;
          const weekAvg = playedScores.length > 0
            ? round2(playedScores.reduce(function (s, v) { return s + v; }, 0) / playedScores.length)
            : 0;

          const isPlayoffWeek = playoffWeekStart > 0 && weekNum >= playoffWeekStart;
          // Sleeper applies the extra game vs League Median strictly during scored regular-season weeks
          const medianEligible = !isPlayoffWeek && hasAnyScore && normalizedEntries.length >= 2;
          const medianCalc = medianEligible
            ? calculateMedian(normalizedEntries.map(function (e) { return e.score; }))
            : null;

          const medianResults = [];
          if (medianCalc) {
            normalizedEntries.forEach(function (entry) {
              const medRes = compareToMedian(entry.score, medianCalc.exact);
              entry.medianResult = medRes;
              entry.medianScore = medianCalc.display;

              const teamRef = teamByRosterId.get(entry.rosterId);
              const ws = teamRef && teamRef.weeklyScores[weekNum];
              const h2hRes = ws ? ws.result : null;

              if (ws) {
                ws.medianResult = medRes;
                ws.medianScore = medianCalc.display;
                ws.weekCombinedRecord = formatWeekCombinedRecord(h2hRes, medRes);
              }

              if (teamRef) {
                if (medRes === 'W') teamRef.medianWins += 1;
                else if (medRes === 'L') teamRef.medianLosses += 1;
                else if (medRes === 'T') teamRef.medianTies += 1;

                if (h2hRes === 'W') teamRef.h2hWins += 1;
                else if (h2hRes === 'L') teamRef.h2hLosses += 1;
                else if (h2hRes === 'T') teamRef.h2hTies += 1;

                if (h2hRes === 'W' && medRes === 'W') teamRef.weeks20 += 1;
                else if (h2hRes === 'L' && medRes === 'L') teamRef.weeks02 += 1;
                else if ((h2hRes === 'W' && medRes === 'L') || (h2hRes === 'L' && medRes === 'W')) {
                  teamRef.weeks11 += 1;
                }

                if (h2hRes === 'L' && medRes === 'W') teamRef.savedWeeks += 1;
                if (h2hRes === 'W' && medRes === 'L') teamRef.stolenWeeks += 1;
              }

              medianResults.push({
                rosterId: entry.rosterId,
                teamName: entry.teamName,
                managerName: entry.managerName,
                avatarUrl: entry.avatarUrl,
                score: entry.score,
                deltaFromMedian: round2(entry.score - medianCalc.exact),
                h2hResult: h2hRes,
                medianResult: medRes,
                weekCombinedRecord: formatWeekCombinedRecord(h2hRes, medRes)
              });
            });

            medianResults.sort(function (a, b) {
              if (b.score !== a.score) return b.score - a.score;
              return a.rosterId - b.rosterId;
            });
          }

          weeks.push({
            week: weekNum,
            isPlayoff: isPlayoffWeek,
            hasScores: hasAnyScore,
            matchups: matchups,
            byes: byes,
            highScore: weekHigh,
            lowScore: weekLow,
            avgScore: weekAvg,
            medianEligible: medianEligible,
            medianScore: medianCalc ? medianCalc.display : null,
            medianExact: medianCalc ? medianCalc.exact : null,
            medianResults: medianResults
          });
        });

        weeks.sort(function (a, b) { return a.week - b.week; });

        // Compute per-team weekly rollups
        teams.forEach(function (team) {
          let total = 0;
          let count = 0;
          let high = null;
          let low = null;

          weeks.forEach(function (w) {
            if (!w.hasScores) return;
            const ws = team.weeklyScores[w.week];
            if (!ws) return;
            // Include scored weeks (and bye weeks that have non-zero scores)
            if (ws.isBye && ws.score === 0) return;
            total += ws.score;
            count += 1;
            if (!high || ws.score > high.score) {
              high = { week: w.week, score: ws.score };
            }
            if (!low || ws.score < low.score) {
              low = { week: w.week, score: ws.score };
            }
          });

          team.weeksPlayed = count;
          team.weeklyTotal = round2(total);
          team.weeklyAvg = count > 0 ? round2(total / count) : 0;
          team.highScore = high;
          team.lowScore = low;

          // Fallback: if roster settings didn't include fpts, derive from weekly totals
          if (team.fpts === 0 && team.weeklyTotal > 0) {
            team.fpts = team.weeklyTotal;
          }
          const games = team.wins + team.losses + team.ties;
          team.winPct = games > 0 ? (team.wins + team.ties * 0.5) / games : 0;
        });

        // Sort teams by standings: Wins DESC, Ties DESC, Points For DESC, Weekly Total DESC
        teams.sort(function (a, b) {
          if (b.wins !== a.wins) return b.wins - a.wins;
          if (b.ties !== a.ties) return b.ties - a.ties;
          if (b.fpts !== a.fpts) return b.fpts - a.fpts;
          if (b.weeklyTotal !== a.weeklyTotal) return b.weeklyTotal - a.weeklyTotal;
          return a.rosterId - b.rosterId;
        });

        teams.forEach(function (team, idx) {
          team.rank = idx + 1;

          const h2hGames = team.h2hWins + team.h2hLosses + team.h2hTies;
          const medGames = team.medianWins + team.medianLosses + team.medianTies;
          team.combinedWins = team.h2hWins + team.medianWins;
          team.combinedLosses = team.h2hLosses + team.medianLosses;
          team.combinedTies = team.h2hTies + team.medianTies;
          const combGames = team.combinedWins + team.combinedLosses + team.combinedTies;

          team.h2hWinPct = h2hGames > 0 ? (team.h2hWins + team.h2hTies * 0.5) / h2hGames : 0;
          team.medianWinPct = medGames > 0 ? (team.medianWins + team.medianTies * 0.5) / medGames : 0;
          team.combinedWinPct = combGames > 0 ? (team.combinedWins + team.combinedTies * 0.5) / combGames : 0;
        });

        // Compute H2H-only regular-season ranks (Sleeper tiebreaker: Record -> Points For -> Points Against)
        const h2hSorted = teams.slice().sort(function (a, b) {
          if (b.h2hWins !== a.h2hWins) return b.h2hWins - a.h2hWins;
          if (b.h2hTies !== a.h2hTies) return b.h2hTies - a.h2hTies;
          if (b.fpts !== a.fpts) return b.fpts - a.fpts;
          if (b.fptsAgainst !== a.fptsAgainst) return b.fptsAgainst - a.fptsAgainst;
          return a.rosterId - b.rosterId;
        });
        h2hSorted.forEach(function (team, idx) {
          team.h2hRank = idx + 1;
        });

        // Compute Combined (H2H + League Median) standings ranks
        const medianSorted = teams.slice().sort(function (a, b) {
          if (b.combinedWins !== a.combinedWins) return b.combinedWins - a.combinedWins;
          if (b.combinedTies !== a.combinedTies) return b.combinedTies - a.combinedTies;
          if (b.fpts !== a.fpts) return b.fpts - a.fpts;
          if (b.fptsAgainst !== a.fptsAgainst) return b.fptsAgainst - a.fptsAgainst;
          return a.rosterId - b.rosterId;
        });

        let biggestRiser = null;
        let biggestFaller = null;
        let teamsMovedCount = 0;
        const movedIn = [];
        const movedOut = [];

        medianSorted.forEach(function (team, idx) {
          team.medianRank = idx + 1;
          team.rankDelta = team.h2hRank - team.medianRank; // > 0 means moved UP with median
          if (team.rankDelta !== 0) {
            teamsMovedCount += 1;
          }
          if (team.rankDelta > 0 && (!biggestRiser || team.rankDelta > biggestRiser.rankDelta)) {
            biggestRiser = team;
          }
          if (team.rankDelta < 0 && (!biggestFaller || team.rankDelta < biggestFaller.rankDelta)) {
            biggestFaller = team;
          }

          if (playoffTeams > 0 && playoffTeams < teams.length) {
            if (team.h2hRank > playoffTeams && team.medianRank <= playoffTeams) {
              team.playoffShift = 'in';
              movedIn.push(team);
            } else if (team.h2hRank <= playoffTeams && team.medianRank > playoffTeams) {
              team.playoffShift = 'out';
              movedOut.push(team);
            } else {
              team.playoffShift = null;
            }
          }
        });

        const eligibleMedianWeeks = weeks.filter(function (w) { return w.medianEligible && w.medianScore !== null; });
        const avgMedianScore = eligibleMedianWeeks.length > 0
          ? round2(
            eligibleMedianWeeks.reduce(function (sum, w) { return sum + w.medianExact; }, 0) /
            eligibleMedianWeeks.length
          )
          : 0;
        const totalSavedWeeks = teams.reduce(function (sum, t) { return sum + t.savedWeeks; }, 0);
        const totalStolenWeeks = teams.reduce(function (sum, t) { return sum + t.stolenWeeks; }, 0);

        // Compute league-wide summary metrics across all scored weekly matchups
        let highestScore = null;
        let lowestScore = null;
        let closestMatchup = null;
        let biggestBlowout = null;
        let scoreSum = 0;
        let scoreCount = 0;
        let totalMatchups = 0;

        weeks.forEach(function (w) {
          w.matchups.forEach(function (m) {
            totalMatchups += 1;
            if (!m.isPlayed) return;

            [m.teamA, m.teamB].forEach(function (t) {
              scoreSum += t.score;
              scoreCount += 1;
              if (!highestScore || t.score > highestScore.score) {
                highestScore = { week: w.week, score: t.score, teamName: t.teamName, rosterId: t.rosterId };
              }
              if (!lowestScore || t.score < lowestScore.score) {
                lowestScore = { week: w.week, score: t.score, teamName: t.teamName, rosterId: t.rosterId };
              }
            });

            if (!closestMatchup || m.margin < closestMatchup.margin) {
              closestMatchup = {
                week: w.week,
                margin: m.margin,
                teamA: m.teamA,
                teamB: m.teamB
              };
            }
            if (!biggestBlowout || m.margin > biggestBlowout.margin) {
              biggestBlowout = {
                week: w.week,
                margin: m.margin,
                teamA: m.teamA,
                teamB: m.teamB
              };
            }
          });
        });

        const transactionAnalysis = analyzeTransactions(
          rawTransactions || [],
          teams,
          teamByRosterId,
          rawWeeklyMatchups,
          playoffWeekStart,
          playerMap || null
        );

        return {
          league: {
            leagueId: String(league.league_id),
            name: league.name || 'Sleeper League',
            season: String(league.season || ''),
            sport: String(league.sport || 'nfl').toUpperCase(),
            status: String(league.status || 'unknown'),
            totalRosters: Number(league.total_rosters || teams.length),
            avatarUrl: formatLeagueAvatarUrl(league),
            playoffWeekStart: playoffWeekStart,
            playoffTeams: playoffTeams,
            leagueAverageMatchEnabled: leagueAverageMatchEnabled,
            currentLeg: currentLeg,
            lastScoredLeg: lastScoredLeg
          },
          sportState: sportState || null,
          teams: teams,
          teamByRosterId: teamByRosterId,
          weeks: weeks,
          medianAnalysis: {
            isAlreadyEnabled: leagueAverageMatchEnabled,
            playoffTeams: playoffTeams,
            regularSeasonWeeks: eligibleMedianWeeks.length,
            avgMedianScore: avgMedianScore,
            standings: medianSorted,
            biggestRiser: biggestRiser,
            biggestFaller: biggestFaller,
            teamsMovedCount: teamsMovedCount,
            playoffSwaps: {
              movedIn: movedIn,
              movedOut: movedOut
            },
            totalSavedWeeks: totalSavedWeeks,
            totalStolenWeeks: totalStolenWeeks
          },
          transactionAnalysis: transactionAnalysis,
          summary: {
            weeksLoaded: weeks.length,
            totalMatchups: totalMatchups,
            leagueAvgScore: scoreCount > 0 ? round2(scoreSum / scoreCount) : 0,
            highestScore: highestScore,
            lowestScore: lowestScore,
            closestMatchup: closestMatchup,
            biggestBlowout: biggestBlowout
          }
        };
      }

      /**
       * Fetches league metadata, users, rosters, sport state, and all weekly matchups from Sleeper.
       */
      async function fetchLeagueBundle(rawLeagueId, options) {
        const opts = options || {};
        const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () { };
        const signal = opts.signal;

        const parsed = parseLeagueId(rawLeagueId);
        if (!parsed.valid) {
          throw new Error(parsed.error);
        }

        const leagueId = parsed.leagueId;
        onProgress({ step: 'league', loaded: 0, total: 1, message: 'Fetching league details, managers, and rosters...' });

        const initialResults = await Promise.all([
          fetchJson('/league/' + encodeURIComponent(leagueId), signal),
          fetchJson('/league/' + encodeURIComponent(leagueId) + '/users', signal),
          fetchJson('/league/' + encodeURIComponent(leagueId) + '/rosters', signal)
        ]);

        const league = initialResults[0];
        const users = initialResults[1];
        const rosters = initialResults[2];

        if (!league || !league.league_id) {
          const notFoundErr = new Error('League "' + leagueId + '" was not found on Sleeper. Double-check the League ID and try again.');
          notFoundErr.code = 'LEAGUE_NOT_FOUND';
          throw notFoundErr;
        }

        const sport = (league.sport || 'nfl').toLowerCase();
        let sportState = null;
        try {
          sportState = await fetchJson('/state/' + encodeURIComponent(sport), signal);
        } catch (_err) {
          // Non-fatal: we can still derive week range from league.settings
          sportState = null;
        }

        const range = determineWeekRange(league, sportState);
        const weekNumbers = [];
        for (let w = range.startWeek; w <= range.endWeek; w++) {
          weekNumbers.push(w);
        }

        const rawWeeklyMatchups = [];
        const rawTransactions = [];
        const txRounds = weekNumbers.length > 0 ? weekNumbers : [1];
        const batchSize = 5;
        let completed = 0;

        onProgress({
          step: 'matchups',
          loaded: 0,
          total: weekNumbers.length,
          message: weekNumbers.length > 0
            ? 'Loading weekly matchups & transactions (0 of ' + weekNumbers.length + ' weeks)...'
            : 'Loading league transactions...'
        });

        for (let i = 0; i < txRounds.length; i += batchSize) {
          const batch = txRounds.slice(i, i + batchSize);
          const batchResponses = await Promise.all(
            batch.map(async function (weekNum) {
              const fetchMatchup = weekNumbers.length > 0
                ? fetchJson('/league/' + encodeURIComponent(leagueId) + '/matchups/' + weekNum, signal).catch(function (err) {
                  if (err && err.name === 'AbortError') throw err;
                  return [];
                })
                : Promise.resolve([]);

              const fetchTx = fetchJson('/league/' + encodeURIComponent(leagueId) + '/transactions/' + weekNum, signal).catch(function (err) {
                if (err && err.name === 'AbortError') throw err;
                return [];
              });

              const pair = await Promise.all([fetchMatchup, fetchTx]);
              return {
                week: weekNum,
                entries: Array.isArray(pair[0]) ? pair[0] : [],
                transactions: Array.isArray(pair[1]) ? pair[1] : []
              };
            })
          );

          batchResponses.forEach(function (item) {
            if (weekNumbers.length > 0) {
              rawWeeklyMatchups.push({ week: item.week, entries: item.entries });
            }
            item.transactions.forEach(function (tx) {
              rawTransactions.push(tx);
            });
          });

          completed += batch.length;
          onProgress({
            step: 'matchups',
            loaded: completed,
            total: txRounds.length,
            message: 'Loading weekly matchups & transactions (' + completed + ' of ' + txRounds.length + ' weeks)...'
          });
        }

        // Use cached players directory immediately if already cached (0ms); full fetch can happen asynchronously
        const cachedPlayers = playersMemoryCache[sport] || (await readCachedPlayers(sport));
        if (cachedPlayers) {
          playersMemoryCache[sport] = cachedPlayers;
        }

        return normalizeLeagueData(league, users, rosters, rawWeeklyMatchups, sportState, rawTransactions, cachedPlayers);
      }

      /**
       * Builds a deterministic realistic 10-team demo league so users can preview the app immediately.
       */
      function createDemoLeagueBundle() {
        const demoLeague = {
          league_id: 'DEMO-2025-1001',
          name: 'Sunday Gridiron Dynasty (Demo)',
          season: '2025',
          sport: 'nfl',
          status: 'complete',
          total_rosters: 10,
          avatar: null,
          settings: {
            start_week: 1,
            leg: 17,
            last_scored_leg: 17,
            playoff_week_start: 15,
            playoff_teams: 6,
            league_average_match: 0
          }
        };

        const teamConfigs = [
          { id: 1, user: 'u1', display: 'Alex Rivera', team: 'Mahomes Alone' },
          { id: 2, user: 'u2', display: 'Jordan Kim', team: 'Fourth & Glorious' },
          { id: 3, user: 'u3', display: 'Taylor Brooks', team: 'Blitzkrieg Bop' },
          { id: 4, user: 'u4', display: 'Morgan Patel', team: 'Red Zone Raiders' },
          { id: 5, user: 'u5', display: 'Casey Nguyen', team: 'Waiver Wire Wizards' },
          { id: 6, user: 'u6', display: 'Devon Carter', team: 'Gridiron Ghosts' },
          { id: 7, user: 'u7', display: 'Riley Bennett', team: 'Touchdown Syndicate' },
          { id: 8, user: 'u8', display: 'Samira Hassan', team: 'Sunday Slayers' },
          { id: 9, user: 'u9', display: 'Chris O\'Connor', team: 'Flex Appeal' },
          { id: 10, user: 'u10', display: 'Jamie Foster', team: 'Bye Week Bandits' }
        ];

        const users = teamConfigs.map(function (c, idx) {
          return {
            user_id: c.user,
            username: c.display.toLowerCase().replace(/[^a-z0-9]/g, ''),
            display_name: c.display,
            avatar: null,
            is_owner: idx === 0,
            metadata: { team_name: c.team }
          };
        });

        // Deterministic pseudo-random generator for reproducible demo scores
        let seed = 424242;
        function nextRand() {
          seed = (seed * 1664525 + 1013904223) % 4294967296;
          return seed / 4294967296;
        }

        const strength = [118, 114, 112, 108, 106, 104, 101, 98, 95, 92];
        const records = {};
        teamConfigs.forEach(function (c) {
          records[c.id] = { wins: 0, losses: 0, ties: 0, fpts: 0, fptsAgainst: 0 };
        });

        // Circle-method round-robin schedule for 10 teams across 17 weeks
        const rawWeeklyMatchups = [];
        const rot = [2, 3, 4, 5, 6, 7, 8, 9, 10];

        for (let week = 1; week <= 17; week++) {
          const order = [1].concat(rot);
          const entries = [];
          for (let m = 0; m < 5; m++) {
            const rA = order[m];
            const rB = order[9 - m];
            const scoreA = round2(strength[rA - 1] + (nextRand() - 0.5) * 48);
            const scoreB = round2(strength[rB - 1] + (nextRand() - 0.5) * 48);

            entries.push({ roster_id: rA, matchup_id: m + 1, points: scoreA, custom_points: null });
            entries.push({ roster_id: rB, matchup_id: m + 1, points: scoreB, custom_points: null });

            if (week < 15) {
              records[rA].fpts += scoreA;
              records[rA].fptsAgainst += scoreB;
              records[rB].fpts += scoreB;
              records[rB].fptsAgainst += scoreA;
              if (scoreA > scoreB) {
                records[rA].wins += 1;
                records[rB].losses += 1;
              } else if (scoreB > scoreA) {
                records[rB].wins += 1;
                records[rA].losses += 1;
              } else {
                records[rA].ties += 1;
                records[rB].ties += 1;
              }
            }
          }

          rawWeeklyMatchups.push({ week: week, entries: entries });
          rot.unshift(rot.pop());
        }

        const rosters = teamConfigs.map(function (c) {
          const rec = records[c.id];
          const fptsWhole = Math.floor(rec.fpts);
          const fptsDec = Math.round((rec.fpts - fptsWhole) * 100);
          const paWhole = Math.floor(rec.fptsAgainst);
          const paDec = Math.round((rec.fptsAgainst - paWhole) * 100);
          return {
            roster_id: c.id,
            owner_id: c.user,
            settings: {
              wins: rec.wins,
              losses: rec.losses,
              ties: rec.ties,
              fpts: fptsWhole,
              fpts_decimal: fptsDec,
              fpts_against: paWhole,
              fpts_against_decimal: paDec
            }
          };
        });

        // Realistic demo player directory & weekly starter attribution for transactions
        const demoPlayers = {
          p101: { n: 'CeeDee Lamb', p: 'WR', t: 'DAL' },
          p102: { n: 'Breece Hall', p: 'RB', t: 'NYJ' },
          p103: { n: 'Amon-Ra St. Brown', p: 'WR', t: 'DET' },
          p104: { n: 'Jahmyr Gibbs', p: 'RB', t: 'DET' },
          p105: { n: 'Nico Collins', p: 'WR', t: 'HOU' },
          p106: { n: 'Bucky Irving', p: 'RB', t: 'TB' },
          p107: { n: 'Jayden Daniels', p: 'QB', t: 'WAS' },
          p108: { n: 'Trey McBride', p: 'TE', t: 'ARI' },
          p109: { n: 'Chuba Hubbard', p: 'RB', t: 'CAR' },
          p110: { n: 'DeVonta Smith', p: 'WR', t: 'PHI' },
          p111: { n: 'Rachaad White', p: 'RB', t: 'TB' },
          p112: { n: 'Chase Brown', p: 'RB', t: 'CIN' },
          p113: { n: 'Jonnu Smith', p: 'TE', t: 'MIA' },
          p114: { n: 'Baker Mayfield', p: 'QB', t: 'TB' },
          p115: { n: 'Tyrone Tracy Jr.', p: 'RB', t: 'NYG' },
          p116: { n: 'Ladd McConkey', p: 'WR', t: 'LAC' }
        };

        const demoTransactions = [
          {
            transaction_id: 'demo_tx_waiver_1',
            type: 'waiver',
            status: 'complete',
            leg: 3,
            created: 1726650000000,
            roster_ids: [5],
            adds: { p106: 5 },
            drops: { p111: 5 },
            settings: { waiver_bid: 34 }
          },
          {
            transaction_id: 'demo_tx_trade_1',
            type: 'trade',
            status: 'complete',
            leg: 5,
            created: 1727950000000,
            roster_ids: [1, 4],
            adds: { p104: 1, p105: 1, p102: 4, p110: 4 },
            drops: { p104: 4, p105: 4, p102: 1, p110: 1 },
            draft_picks: [
              { season: '2026', round: 2, roster_id: 1, previous_owner_id: 1, owner_id: 4 }
            ],
            waiver_budget: []
          },
          {
            transaction_id: 'demo_tx_fa_1',
            type: 'free_agent',
            status: 'complete',
            leg: 4,
            created: 1727300000000,
            roster_ids: [2],
            adds: { p112: 2 },
            drops: { p116: 2 },
            settings: {}
          },
          {
            transaction_id: 'demo_tx_waiver_2',
            type: 'waiver',
            status: 'complete',
            leg: 5,
            created: 1727860000000,
            roster_ids: [3],
            adds: { p116: 3 },
            drops: {},
            settings: { waiver_bid: 22 }
          },
          {
            transaction_id: 'demo_tx_trade_2',
            type: 'trade',
            status: 'complete',
            leg: 8,
            created: 1729780000000,
            roster_ids: [2, 6],
            adds: { p103: 2, p108: 6, p109: 6 },
            drops: { p103: 6, p108: 2, p109: 2 },
            draft_picks: [],
            waiver_budget: [{ sender: 2, receiver: 6, amount: 15 }]
          },
          {
            transaction_id: 'demo_tx_waiver_3',
            type: 'waiver',
            status: 'complete',
            leg: 7,
            created: 1729150000000,
            roster_ids: [7],
            adds: { p113: 7 },
            drops: {},
            settings: { waiver_bid: 11 }
          },
          {
            transaction_id: 'demo_tx_trade_3',
            type: 'trade',
            status: 'complete',
            leg: 10,
            created: 1730990000000,
            roster_ids: [3, 8],
            adds: { p107: 3, p101: 8 },
            drops: { p107: 8, p101: 3 },
            draft_picks: [
              { season: '2026', round: 1, roster_id: 3, previous_owner_id: 3, owner_id: 8 }
            ],
            waiver_budget: []
          },
          {
            transaction_id: 'demo_tx_fa_2',
            type: 'free_agent',
            status: 'complete',
            leg: 6,
            created: 1728550000000,
            roster_ids: [9],
            adds: { p114: 9 },
            drops: {},
            settings: {}
          },
          {
            transaction_id: 'demo_tx_waiver_4',
            type: 'waiver',
            status: 'complete',
            leg: 6,
            created: 1728500000000,
            roster_ids: [10],
            adds: { p115: 10 },
            drops: {},
            settings: { waiver_bid: 18 }
          }
        ];

        // Attach realistic post-transaction player weekly points to demo matchup entries
        const demoPlayerWeeklySpecs = [
          { pid: 'p106', rid: 5, from: 3, to: 17, base: 16.4, spread: 8.5 },
          { pid: 'p112', rid: 2, from: 4, to: 17, base: 17.8, spread: 7.5 },
          { pid: 'p116', rid: 3, from: 5, to: 17, base: 15.2, spread: 8.0 },
          { pid: 'p104', rid: 1, from: 5, to: 17, base: 19.6, spread: 9.0 },
          { pid: 'p105', rid: 1, from: 5, to: 17, base: 16.9, spread: 8.5 },
          { pid: 'p102', rid: 4, from: 5, to: 17, base: 13.8, spread: 7.0 },
          { pid: 'p110', rid: 4, from: 5, to: 17, base: 11.4, spread: 7.5 },
          { pid: 'p103', rid: 2, from: 8, to: 17, base: 18.7, spread: 7.0 },
          { pid: 'p108', rid: 6, from: 8, to: 17, base: 14.5, spread: 6.0 },
          { pid: 'p109', rid: 6, from: 8, to: 17, base: 13.1, spread: 6.5 },
          { pid: 'p113', rid: 7, from: 7, to: 17, base: 12.6, spread: 7.0 },
          { pid: 'p107', rid: 3, from: 10, to: 17, base: 22.1, spread: 8.0 },
          { pid: 'p101', rid: 8, from: 10, to: 17, base: 15.6, spread: 7.5 },
          { pid: 'p114', rid: 9, from: 6, to: 17, base: 18.2, spread: 7.5 },
          { pid: 'p115', rid: 10, from: 6, to: 17, base: 11.2, spread: 6.0 }
        ];

        rawWeeklyMatchups.forEach(function (wObj) {
          const w = wObj.week;
          const byRoster = {};
          wObj.entries.forEach(function (e) {
            e.starters = [];
            e.starters_points = [];
            e.players = [];
            e.players_points = {};
            byRoster[e.roster_id] = e;
          });
          demoPlayerWeeklySpecs.forEach(function (spec) {
            if (w < spec.from || w > spec.to) return;
            const entry = byRoster[spec.rid];
            if (!entry) return;
            const pts = round2(Math.max(2.5, spec.base + (nextRand() - 0.5) * spec.spread));
            const started = nextRand() > 0.14;
            entry.players.push(spec.pid);
            entry.players_points[spec.pid] = pts;
            if (started) {
              entry.starters.push(spec.pid);
              entry.starters_points.push(pts);
            }
          });
        });

        return normalizeLeagueData(demoLeague, users, rosters, rawWeeklyMatchups, {
          sport: 'nfl',
          season: '2025',
          week: 18
        }, demoTransactions, demoPlayers);
      }

      global.SleeperAPI = {
        DIRECT_SLEEPER_BASE: DIRECT_SLEEPER_BASE,
        getApiMode: getApiMode,
        parseLeagueId: parseLeagueId,
        calculateMedian: calculateMedian,
        compareToMedian: compareToMedian,
        determineWeekRange: determineWeekRange,
        normalizeLeagueData: normalizeLeagueData,
        analyzeTransactions: analyzeTransactions,
        loadPlayersDirectory: loadPlayersDirectory,
        enrichBundleWithPlayers: enrichBundleWithPlayers,
        fetchLeagueBundle: fetchLeagueBundle,
        createDemoLeagueBundle: createDemoLeagueBundle
      };
    }) (typeof window !== 'undefined' ? window : globalThis);
