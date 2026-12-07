(function (global) {
  'use strict';

  const DIRECT_SLEEPER_BASE = 'https://api.sleeper.app/v1';
  const AVATAR_THUMB_BASE = 'https://sleepercdn.com/avatars/thumbs/';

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

  /**
   * Resolves whether to use the local proxy (/api) or Sleeper directly.
   * Local proxy avoids any browser CORS restrictions when running via start-app.ps1.
   */
  function getCandidateBaseUrls() {
    const isHttp = global.location && (global.location.protocol === 'http:' || global.location.protocol === 'https:');
    const isLocalHost = isHttp && /^(localhost|127\.0\.0\.1)$/i.test(global.location.hostname);
    if (isLocalHost) {
      return ['/api', DIRECT_SLEEPER_BASE];
    }
    return [DIRECT_SLEEPER_BASE];
  }

  let resolvedBaseUrl = null;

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

        // If local /api route is not served (e.g., user ran another static server), fall back to direct API.
        if (base === '/api' && res.status === 404 && candidates.length > 1) {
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
        // Try next candidate only if /api failed due to proxy absence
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
   * Normalizes raw Sleeper league, users, rosters, and weekly matchups into structured app data.
   */
  function normalizeLeagueData(league, users, rosters, rawWeeklyMatchups, sportState) {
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
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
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
    const batchSize = 5;
    let completed = 0;

    onProgress({
      step: 'matchups',
      loaded: 0,
      total: weekNumbers.length,
      message: weekNumbers.length > 0
        ? 'Loading weekly matchup scores (0 of ' + weekNumbers.length + ' weeks)...'
        : 'No scheduled weeks yet for this league.'
    });

    for (let i = 0; i < weekNumbers.length; i += batchSize) {
      const batch = weekNumbers.slice(i, i + batchSize);
      const batchResponses = await Promise.all(
        batch.map(async function (weekNum) {
          try {
            const entries = await fetchJson('/league/' + encodeURIComponent(leagueId) + '/matchups/' + weekNum, signal);
            return { week: weekNum, entries: Array.isArray(entries) ? entries : [] };
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            return { week: weekNum, entries: [] };
          }
        })
      );

      batchResponses.forEach(function (item) {
        rawWeeklyMatchups.push(item);
      });

      completed += batch.length;
      onProgress({
        step: 'matchups',
        loaded: completed,
        total: weekNumbers.length,
        message: 'Loading weekly matchup scores (' + completed + ' of ' + weekNumbers.length + ' weeks)...'
      });
    }

    return normalizeLeagueData(league, users, rosters, rawWeeklyMatchups, sportState);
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

    return normalizeLeagueData(demoLeague, users, rosters, rawWeeklyMatchups, {
      sport: 'nfl',
      season: '2025',
      week: 18
    });
  }

  global.SleeperAPI = {
    DIRECT_SLEEPER_BASE: DIRECT_SLEEPER_BASE,
    parseLeagueId: parseLeagueId,
    calculateMedian: calculateMedian,
    compareToMedian: compareToMedian,
    determineWeekRange: determineWeekRange,
    normalizeLeagueData: normalizeLeagueData,
    fetchLeagueBundle: fetchLeagueBundle,
    createDemoLeagueBundle: createDemoLeagueBundle
  };
})(typeof window !== 'undefined' ? window : globalThis);
