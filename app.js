(function () {
  'use strict';

  const RECENT_STORAGE_KEY = 'sleeper_explorer_recent_leagues_v1';
  const MAX_RECENT = 6;

  const state = {
    bundle: null,
    isDemo: false,
    activeTab: 'matchups',
    selectedWeek: 'all',
    selectedRosterId: 'all',
    showMedianOverlay: false,
    abortController: null
  };

  // DOM References
  const el = {
    form: document.getElementById('league-form'),
    input: document.getElementById('league-id-input'),
    loadBtn: document.getElementById('load-league-btn'),
    demoBtn: document.getElementById('demo-league-btn'),
    welcomeDemoBtn: document.getElementById('welcome-demo-btn'),
    recentBar: document.getElementById('recent-leagues-bar'),
    recentList: document.getElementById('recent-leagues-list'),
    statusBanner: document.getElementById('status-banner'),
    statusSpinner: document.getElementById('status-spinner'),
    statusMessage: document.getElementById('status-message'),
    progressTrack: document.getElementById('progress-track'),
    progressFill: document.getElementById('progress-fill'),
    welcomeState: document.getElementById('welcome-state'),
    dashboard: document.getElementById('dashboard'),
    leagueAvatar: document.getElementById('league-avatar'),
    leagueName: document.getElementById('league-name'),
    leagueStatusBadge: document.getElementById('league-status-badge'),
    demoBadge: document.getElementById('demo-badge'),
    leagueMeta: document.getElementById('league-meta'),
    exportCsvBtn: document.getElementById('export-csv-btn'),
    exportJsonBtn: document.getElementById('export-json-btn'),
    refreshBtn: document.getElementById('refresh-league-btn'),
    kpiGrid: document.getElementById('kpi-grid'),
    tabButtons: Array.from(document.querySelectorAll('.tab-btn')),
    medianToggleWrap: document.getElementById('median-toggle-wrap'),
    medianToggle: document.getElementById('median-toggle'),
    matchupFilters: document.getElementById('matchup-filters'),
    teamFilter: document.getElementById('team-filter'),
    panelMatchups: document.getElementById('panel-matchups'),
    panelTeams: document.getElementById('panel-teams'),
    panelMatrix: document.getElementById('panel-matrix'),
    panelMedian: document.getElementById('panel-median'),
    weekPills: document.getElementById('week-pills'),
    matchupsContainer: document.getElementById('matchups-container'),
    teamsTbody: document.getElementById('teams-tbody'),
    matrixThead: document.getElementById('matrix-thead'),
    matrixTbody: document.getElementById('matrix-tbody'),
    matrixTfoot: document.getElementById('matrix-tfoot'),
    medianBanner: document.getElementById('median-banner'),
    medianKpiGrid: document.getElementById('median-kpi-grid'),
    medianStandingsTbody: document.getElementById('median-standings-tbody'),
    medianWeeksContainer: document.getElementById('median-weeks-container'),
    apiModeIndicator: document.getElementById('api-mode-indicator')
  };

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatScore(num) {
    return (Number(num) || 0).toFixed(2);
  }

  function formatStatus(status) {
    const map = {
      pre_draft: 'Pre-Draft',
      drafting: 'Drafting',
      in_season: 'In Season',
      complete: 'Complete'
    };
    return map[status] || status || 'League';
  }

  function getInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function renderAvatarHtml(avatarUrl, name, className) {
    const cls = className || 'avatar';
    const initials = escapeHtml(getInitials(name));
    if (avatarUrl) {
      return (
        '<div class="' + cls + '">' +
        '<img src="' + escapeHtml(avatarUrl) + '" alt="" loading="lazy" ' +
        'onerror="this.remove(); this.parentNode.textContent=\'' + initials + '\';" />' +
        '</div>'
      );
    }
    return '<div class="' + cls + '">' + initials + '</div>';
  }

  // Status Banner Helpers
  function showStatus(type, message, progressPct) {
    el.statusBanner.classList.remove('hidden', 'status-error', 'status-loading');
    if (type === 'error') {
      el.statusBanner.classList.add('status-error');
      el.statusSpinner.classList.add('hidden');
      el.progressTrack.classList.add('hidden');
    } else if (type === 'loading') {
      el.statusBanner.classList.add('status-loading');
      el.statusSpinner.classList.remove('hidden');
      if (typeof progressPct === 'number') {
        el.progressTrack.classList.remove('hidden');
        el.progressFill.style.width = Math.max(4, Math.min(100, progressPct)) + '%';
      } else {
        el.progressTrack.classList.add('hidden');
      }
    } else {
      el.statusSpinner.classList.add('hidden');
      el.progressTrack.classList.add('hidden');
    }
    el.statusMessage.textContent = message;
  }

  function hideStatus() {
    el.statusBanner.classList.add('hidden');
    el.progressTrack.classList.add('hidden');
    el.progressFill.style.width = '0%';
  }

  function setLoading(isLoading) {
    el.loadBtn.disabled = isLoading;
    el.demoBtn.disabled = isLoading;
    el.refreshBtn.disabled = isLoading;
    el.loadBtn.textContent = isLoading ? 'Loading...' : 'Load League';
  }

  // Recent Leagues Storage
  function loadRecentLeagues() {
    try {
      const raw = localStorage.getItem(RECENT_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_e) {
      return [];
    }
  }

  function saveRecentLeague(league) {
    if (!league || !league.leagueId) return;
    const current = loadRecentLeagues().filter(function (item) {
      return item.leagueId !== league.leagueId;
    });
    current.unshift({
      leagueId: league.leagueId,
      name: league.name || 'Sleeper League',
      season: league.season || ''
    });
    try {
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(current.slice(0, MAX_RECENT)));
    } catch (_e) {
      // Ignore storage quota errors
    }
    renderRecentLeagues();
  }

  function renderRecentLeagues() {
    const items = loadRecentLeagues();
    if (items.length === 0) {
      el.recentBar.classList.add('hidden');
      return;
    }
    el.recentBar.classList.remove('hidden');
    el.recentList.innerHTML = items
      .map(function (item) {
        const label = escapeHtml(item.name + (item.season ? ' (' + item.season + ')' : ''));
        const id = escapeHtml(item.leagueId);
        return (
          '<button type="button" class="recent-chip" data-league-id="' + id + '">' +
          '<span>' + label + '</span>' +
          '<span class="recent-chip-id">' + id + '</span>' +
          '</button>'
        );
      })
      .join('');
  }

  // Data Loading
  async function loadLeagueById(rawInput) {
    const parsed = window.SleeperAPI.parseLeagueId(rawInput);
    if (!parsed.valid) {
      showStatus('error', parsed.error);
      el.input.focus();
      return;
    }

    if (state.abortController) {
      state.abortController.abort();
    }
    const controller = new AbortController();
    state.abortController = controller;

    el.input.value = parsed.leagueId;
    setLoading(true);
    showStatus('loading', 'Connecting to Sleeper API for league ' + parsed.leagueId + '...', 8);

    try {
      const bundle = await window.SleeperAPI.fetchLeagueBundle(parsed.leagueId, {
        signal: controller.signal,
        onProgress: function (info) {
          let pct = 15;
          if (info.step === 'matchups' && info.total > 0) {
            pct = 20 + Math.round((info.loaded / info.total) * 78);
          }
          showStatus('loading', info.message, pct);
        }
      });

      state.bundle = bundle;
      state.isDemo = false;
      state.selectedWeek = 'all';
      state.selectedRosterId = 'all';
      state.showMedianOverlay = Boolean(bundle.medianAnalysis && bundle.medianAnalysis.isAlreadyEnabled);
      el.medianToggle.checked = state.showMedianOverlay;

      saveRecentLeague(bundle.league);
      updateUrlParam(bundle.league.leagueId);
      hideStatus();
      renderDashboard();
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      let message = err && err.message ? err.message : 'Failed to load league from Sleeper API.';
      if (window.location.protocol === 'file:' && /failed to fetch|networkerror|cors/i.test(message)) {
        message += ' If your browser blocked the direct API request from file://, launch the app with start-app.bat or start-app.ps1 to use the built-in local proxy.';
      }
      showStatus('error', message);
    } finally {
      if (state.abortController === controller) {
        state.abortController = null;
        setLoading(false);
      }
    }
  }

  function loadDemoLeague() {
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
    }
    setLoading(false);
    hideStatus();
    state.bundle = window.SleeperAPI.createDemoLeagueBundle();
    state.isDemo = true;
    state.selectedWeek = 'all';
    state.selectedRosterId = 'all';
    state.showMedianOverlay = false;
    el.medianToggle.checked = false;
    el.input.value = '';
    renderDashboard();
  }

  function updateUrlParam(leagueId) {
    try {
      if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
        const url = new URL(window.location.href);
        url.searchParams.set('league', leagueId);
        window.history.replaceState({}, '', url.toString());
      }
    } catch (_e) {
      // Ignore history API restrictions
    }
  }

  // Dashboard Rendering
  function renderDashboard() {
    const bundle = state.bundle;
    if (!bundle) return;

    el.welcomeState.classList.add('hidden');
    el.dashboard.classList.remove('hidden');

    renderLeagueHeader(bundle);
    renderKpis(bundle);
    populateTeamFilter(bundle);
    renderWeekPills(bundle);
    renderActiveTab();
  }

  function renderLeagueHeader(bundle) {
    const lg = bundle.league;
    el.leagueAvatar.innerHTML = lg.avatarUrl
      ? '<img src="' + escapeHtml(lg.avatarUrl) + '" alt="" onerror="this.remove(); this.parentNode.textContent=\'' + escapeHtml(getInitials(lg.name)) + '\';" />'
      : escapeHtml(getInitials(lg.name));

    el.leagueName.textContent = lg.name;
    el.leagueStatusBadge.textContent = formatStatus(lg.status);
    el.demoBadge.classList.toggle('hidden', !state.isDemo);
    el.refreshBtn.classList.toggle('hidden', state.isDemo);

    const metaParts = [
      'ID: ' + lg.leagueId,
      lg.season ? lg.season + ' ' + lg.sport : lg.sport,
      bundle.teams.length + ' Teams',
      bundle.weeks.length + ' Week' + (bundle.weeks.length === 1 ? '' : 's') + ' Loaded'
    ];
    if (lg.playoffWeekStart > 0) {
      metaParts.push('Playoffs Start Week ' + lg.playoffWeekStart);
    }
    metaParts.push(lg.leagueAverageMatchEnabled ? 'League Median: ON' : 'League Median: OFF');

    el.leagueMeta.innerHTML = metaParts
      .map(function (part) { return '<span>' + escapeHtml(part) + '</span>'; })
      .join('');
  }

  function renderKpis(bundle) {
    const s = bundle.summary;
    const cards = [
      {
        label: 'League Avg Score',
        value: s.leagueAvgScore > 0 ? formatScore(s.leagueAvgScore) : '—',
        sub: s.totalMatchups + ' matchups across ' + s.weeksLoaded + ' weeks'
      },
      {
        label: 'Highest Weekly Score',
        value: s.highestScore ? formatScore(s.highestScore.score) : '—',
        sub: s.highestScore
          ? s.highestScore.teamName + ' (Week ' + s.highestScore.week + ')'
          : 'No scored matchups yet'
      },
      {
        label: 'Closest Matchup',
        value: s.closestMatchup ? formatScore(s.closestMatchup.margin) + ' pts' : '—',
        sub: s.closestMatchup
          ? 'Wk ' + s.closestMatchup.week + ': ' + s.closestMatchup.teamA.teamName + ' vs ' + s.closestMatchup.teamB.teamName
          : 'No scored matchups yet'
      },
      {
        label: 'Biggest Blowout',
        value: s.biggestBlowout ? formatScore(s.biggestBlowout.margin) + ' pts' : '—',
        sub: s.biggestBlowout
          ? 'Wk ' + s.biggestBlowout.week + ': ' + s.biggestBlowout.teamA.teamName + ' vs ' + s.biggestBlowout.teamB.teamName
          : 'No scored matchups yet'
      }
    ];

    el.kpiGrid.innerHTML = cards
      .map(function (c) {
        return (
          '<div class="kpi-card">' +
          '<div class="kpi-label">' + escapeHtml(c.label) + '</div>' +
          '<div class="kpi-value">' + escapeHtml(c.value) + '</div>' +
          '<div class="kpi-sub" title="' + escapeHtml(c.sub) + '">' + escapeHtml(c.sub) + '</div>' +
          '</div>'
        );
      })
      .join('');
  }

  function populateTeamFilter(bundle) {
    const sortedAlpha = bundle.teams.slice().sort(function (a, b) {
      return a.teamName.localeCompare(b.teamName);
    });

    el.teamFilter.innerHTML =
      '<option value="all">All Teams (' + bundle.teams.length + ')</option>' +
      sortedAlpha
        .map(function (t) {
          const label = t.hasCustomTeamName
            ? t.teamName + ' (' + t.managerName + ')'
            : t.teamName;
          return '<option value="' + t.rosterId + '">' + escapeHtml(label) + '</option>';
        })
        .join('');

    el.teamFilter.value = String(state.selectedRosterId);
  }

  function renderWeekPills(bundle) {
    if (bundle.weeks.length === 0) {
      el.weekPills.innerHTML = '';
      return;
    }

    const pills = [
      '<button type="button" class="week-pill' + (state.selectedWeek === 'all' ? ' active' : '') + '" data-week="all">All Weeks (' + bundle.weeks.length + ')</button>'
    ];

    bundle.weeks.forEach(function (w) {
      const isActive = String(state.selectedWeek) === String(w.week);
      const cls = 'week-pill' + (isActive ? ' active' : '') + (w.isPlayoff ? ' playoff-pill' : '');
      const label = 'Wk ' + w.week + (w.isPlayoff ? ' ★' : '');
      pills.push(
        '<button type="button" class="' + cls + '" data-week="' + w.week + '" title="' + (w.isPlayoff ? 'Playoff Week ' + w.week : 'Week ' + w.week) + '">' +
        escapeHtml(label) +
        '</button>'
      );
    });

    el.weekPills.innerHTML = pills.join('');
  }

  function setActiveTab(tabName) {
    state.activeTab = tabName;
    el.tabButtons.forEach(function (btn) {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    el.panelMatchups.classList.toggle('hidden', tabName !== 'matchups');
    el.panelTeams.classList.toggle('hidden', tabName !== 'teams');
    el.panelMatrix.classList.toggle('hidden', tabName !== 'matrix');
    el.panelMedian.classList.toggle('hidden', tabName !== 'median');
    el.matchupFilters.classList.toggle('hidden', tabName !== 'matchups');
    el.medianToggleWrap.classList.toggle('hidden', tabName !== 'matchups' && tabName !== 'matrix');

    renderActiveTab();
  }

  function renderActiveTab() {
    if (!state.bundle) return;
    if (state.activeTab === 'matchups') {
      renderMatchupsView(state.bundle);
    } else if (state.activeTab === 'teams') {
      renderTeamsView(state.bundle);
    } else if (state.activeTab === 'matrix') {
      renderMatrixView(state.bundle);
    } else if (state.activeTab === 'median') {
      renderMedianView(state.bundle);
    }
  }

  function renderMedianBadgeHtml(medianResult) {
    if (!medianResult) return '';
    if (medianResult === 'W') return '<span class="med-badge med-badge-w" title="Beat weekly league median (+1 Win)">Med W</span>';
    if (medianResult === 'L') return '<span class="med-badge med-badge-l" title="Below weekly league median (+1 Loss)">Med L</span>';
    return '<span class="med-badge med-badge-t" title="Matched weekly league median (+1 Tie)">Med T</span>';
  }

  function renderMatchupTeamRow(entry, rowClass, tagText, showMedian) {
    const showSecondary = entry.managerName && entry.managerName !== entry.teamName;
    const medianBadge = showMedian && entry.medianResult ? renderMedianBadgeHtml(entry.medianResult) : '';
    const hasTags = Boolean(tagText || medianBadge);
    return (
      '<div class="matchup-row ' + rowClass + '">' +
      '<div class="team-cell">' +
      renderAvatarHtml(entry.avatarUrl, entry.teamName, 'avatar') +
      '<div class="team-names">' +
      '<div class="team-primary" title="' + escapeHtml(entry.teamName) + '">' + escapeHtml(entry.teamName) + '</div>' +
      (showSecondary
        ? '<div class="team-secondary" title="' + escapeHtml(entry.managerName) + '">' + escapeHtml(entry.managerName) + '</div>'
        : '') +
      '</div>' +
      '</div>' +
      '<div class="score-wrap">' +
      '<div class="score-val">' + formatScore(entry.score) + '</div>' +
      (hasTags
        ? '<div class="score-tags-row">' +
          (tagText ? '<span class="score-tag">' + escapeHtml(tagText) + '</span>' : '') +
          medianBadge +
          '</div>'
        : '') +
      '</div>' +
      '</div>'
    );
  }

  function renderMatchupsView(bundle) {
    if (bundle.weeks.length === 0) {
      el.matchupsContainer.innerHTML =
        '<div class="empty-panel">No weekly matchup scores are available for this league yet.</div>';
      return;
    }

    const filterRosterId = state.selectedRosterId === 'all' ? null : Number(state.selectedRosterId);
    const filteredWeeks = bundle.weeks.filter(function (w) {
      return state.selectedWeek === 'all' || Number(state.selectedWeek) === w.week;
    });

    const sectionsHtml = [];

    filteredWeeks.forEach(function (w) {
      const visibleMatchups = filterRosterId === null
        ? w.matchups
        : w.matchups.filter(function (m) {
            return (
              m.teamA.rosterId === filterRosterId ||
              m.teamB.rosterId === filterRosterId ||
              m.extraTeams.some(function (et) { return et.rosterId === filterRosterId; })
            );
          });

      const visibleByes = filterRosterId === null
        ? w.byes
        : w.byes.filter(function (b) { return b.rosterId === filterRosterId; });

      if (visibleMatchups.length === 0 && visibleByes.length === 0) {
        return;
      }

      const cardsHtml = visibleMatchups
        .map(function (m) {
          let classA = '';
          let classB = '';
          let tagA = m.teamA.isCustomPoints ? 'Adj' : '';
          let tagB = m.teamB.isCustomPoints ? 'Adj' : '';

          if (m.isPlayed) {
            if (m.isTie) {
              classA = 'is-tie';
              classB = 'is-tie';
              tagA = tagA ? 'Tie · ' + tagA : 'Tie';
              tagB = tagB ? 'Tie · ' + tagB : 'Tie';
            } else if (m.winnerRosterId === m.teamA.rosterId) {
              classA = 'is-winner';
              classB = 'is-loser';
              tagA = tagA ? 'Win · ' + tagA : 'Win';
            } else {
              classA = 'is-loser';
              classB = 'is-winner';
              tagB = tagB ? 'Win · ' + tagB : 'Win';
            }
          } else {
            tagA = 'Scheduled';
            tagB = 'Scheduled';
          }

          const headRight = m.isPlayed
            ? (m.isTie ? 'Tie Game' : 'Margin ' + formatScore(m.margin))
            : 'Upcoming';

          const showMedianOnWeek = state.showMedianOverlay && w.medianEligible;
          const extraHtml = m.extraTeams
            .map(function (et) { return renderMatchupTeamRow(et, '', '', showMedianOnWeek); })
            .join('');

          return (
            '<article class="matchup-card">' +
            '<div class="matchup-card-head">' +
            '<span>Matchup #' + m.matchupId + '</span>' +
            '<span>' + escapeHtml(headRight) + '</span>' +
            '</div>' +
            renderMatchupTeamRow(m.teamA, classA, tagA, showMedianOnWeek) +
            renderMatchupTeamRow(m.teamB, classB, tagB, showMedianOnWeek) +
            extraHtml +
            '</article>'
          );
        })
        .join('');

      const byesHtml = visibleByes.length > 0
        ? '<div class="byes-strip">' +
          '<span>Bye / Unmatched:</span>' +
          visibleByes
            .map(function (b) {
              const medBadge = state.showMedianOverlay && w.medianEligible && b.medianResult
                ? ' ' + renderMedianBadgeHtml(b.medianResult)
                : '';
              return (
                '<span class="bye-chip">' +
                escapeHtml(b.teamName) + ': <strong>' + formatScore(b.score) + '</strong>' + medBadge +
                '</span>'
              );
            })
            .join('') +
          '</div>'
        : '';

      const weekStatsHtml = w.hasScores
        ? '<div class="week-stats">' +
          (w.medianEligible && w.medianScore !== null
            ? '<span>Median: <strong style="color: var(--accent);">' + formatScore(w.medianScore) + '</strong></span>'
            : '') +
          '<span>Avg: <strong>' + formatScore(w.avgScore) + '</strong></span>' +
          '<span>High: <strong>' + formatScore(w.highScore) + '</strong></span>' +
          '<span>Low: <strong>' + formatScore(w.lowScore) + '</strong></span>' +
          '</div>'
        : '<div class="week-stats"><span>No scores recorded yet</span></div>';

      sectionsHtml.push(
        '<section class="week-section">' +
        '<div class="week-header">' +
        '<div class="week-title-group">' +
        '<h3 class="week-title">Week ' + w.week + '</h3>' +
        (w.isPlayoff ? '<span class="pill pill-playoff">Playoffs</span>' : '') +
        '</div>' +
        weekStatsHtml +
        '</div>' +
        (cardsHtml ? '<div class="matchup-grid">' + cardsHtml + '</div>' : '') +
        byesHtml +
        '</section>'
      );
    });

    if (sectionsHtml.length === 0) {
      el.matchupsContainer.innerHTML =
        '<div class="empty-panel">No matchups match the selected week and team filter.</div>';
      return;
    }

    el.matchupsContainer.innerHTML = sectionsHtml.join('');
  }

  function renderTeamsView(bundle) {
    if (bundle.teams.length === 0) {
      el.teamsTbody.innerHTML = '<tr><td colspan="9">No teams found in this league.</td></tr>';
      return;
    }

    el.teamsTbody.innerHTML = bundle.teams
      .map(function (t) {
        const record = t.ties > 0
          ? t.wins + '-' + t.losses + '-' + t.ties
          : t.wins + '-' + t.losses;
        const winPct = (t.winPct * 100).toFixed(1) + '%';
        const highText = t.highScore
          ? formatScore(t.highScore.score) + ' (Wk ' + t.highScore.week + ')'
          : '—';
        const lowText = t.lowScore
          ? formatScore(t.lowScore.score) + ' (Wk ' + t.lowScore.week + ')'
          : '—';
        const secondary = t.hasCustomTeamName ? t.managerName : (t.isCommissioner ? 'Commissioner' : 'Roster #' + t.rosterId);

        return (
          '<tr>' +
          '<td class="col-rank">' + t.rank + '</td>' +
          '<td>' +
          '<button type="button" class="team-link-btn" data-filter-roster="' + t.rosterId + '" title="Filter weekly matchups for ' + escapeHtml(t.teamName) + '">' +
          renderAvatarHtml(t.avatarUrl, t.teamName, 'avatar') +
          '<div class="team-names">' +
          '<div class="team-primary">' + escapeHtml(t.teamName) + '</div>' +
          '<div class="team-secondary">' + escapeHtml(secondary) + '</div>' +
          '</div>' +
          '</button>' +
          '</td>' +
          '<td class="num"><strong>' + escapeHtml(record) + '</strong></td>' +
          '<td class="num">' + escapeHtml(winPct) + '</td>' +
          '<td class="num">' + formatScore(t.fpts) + '</td>' +
          '<td class="num">' + formatScore(t.fptsAgainst) + '</td>' +
          '<td class="num">' + (t.weeksPlayed > 0 ? formatScore(t.weeklyAvg) : '—') + '</td>' +
          '<td class="num">' + escapeHtml(highText) + '</td>' +
          '<td class="num">' + escapeHtml(lowText) + '</td>' +
          '</tr>'
        );
      })
      .join('');
  }

  function renderMatrixView(bundle) {
    const weeks = bundle.weeks;
    if (weeks.length === 0) {
      el.matrixThead.innerHTML = '';
      el.matrixTbody.innerHTML = '<tr><td>No weekly scores available yet.</td></tr>';
      el.matrixTfoot.innerHTML = '';
      return;
    }

    const headCols = [
      '<th class="sticky-col">Team</th>'
    ].concat(
      weeks.map(function (w) {
        return '<th class="num" title="' + (w.isPlayoff ? 'Playoff Week ' + w.week : 'Week ' + w.week) + '">Wk ' + w.week + (w.isPlayoff ? '★' : '') + '</th>';
      })
    ).concat([
      '<th class="num">Total</th>',
      '<th class="num">Avg</th>'
    ]);

    el.matrixThead.innerHTML = '<tr>' + headCols.join('') + '</tr>';

    el.matrixTbody.innerHTML = bundle.teams
      .map(function (team) {
        const cells = weeks.map(function (w) {
          const ws = team.weeklyScores[w.week];
          if (!ws) {
            return '<td class="matrix-cell">—</td>';
          }
          const classes = ['matrix-cell'];
          if (ws.isBye) {
            classes.push('cell-bye');
          } else if (ws.result === 'W') {
            classes.push('cell-win');
          } else if (ws.result === 'L') {
            classes.push('cell-loss');
          } else if (ws.result === 'T') {
            classes.push('cell-tie');
          }

          if (w.hasScores && ws.score > 0 && ws.score === w.highScore) {
            classes.push('cell-high');
          }

          let title = ws.isBye
            ? 'Week ' + w.week + ' (Bye): ' + formatScore(ws.score)
            : 'Week ' + w.week + ' vs ' + ws.opponentName + ' (' + formatScore(ws.score) + ' - ' + formatScore(ws.opponentScore) + ', ' + ws.result + ')';

          let medDot = '';
          if (w.medianEligible && ws.medianResult) {
            title += ' | vs Median (' + formatScore(w.medianScore) + '): ' + ws.medianResult;
            if (state.showMedianOverlay) {
              const dotClass = ws.medianResult === 'W' ? 'dot-w' : (ws.medianResult === 'L' ? 'dot-l' : 'dot-t');
              medDot = '<span class="matrix-med-dot ' + dotClass + '" aria-hidden="true"></span>';
            }
          }

          return (
            '<td class="' + classes.join(' ') + '" title="' + escapeHtml(title) + '">' +
            formatScore(ws.score) + medDot +
            '</td>'
          );
        });

        return (
          '<tr>' +
          '<td class="sticky-col">' +
          '<div class="team-cell">' +
          renderAvatarHtml(team.avatarUrl, team.teamName, 'avatar') +
          '<div class="team-names">' +
          '<div class="team-primary">' + escapeHtml(team.teamName) + '</div>' +
          '<div class="team-secondary">' + escapeHtml(team.managerName) + '</div>' +
          '</div>' +
          '</div>' +
          '</td>' +
          cells.join('') +
          '<td class="num"><strong>' + formatScore(team.weeklyTotal) + '</strong></td>' +
          '<td class="num">' + (team.weeksPlayed > 0 ? formatScore(team.weeklyAvg) : '—') + '</td>' +
          '</tr>'
        );
      })
      .join('');

    // Pinned League Median summary footer row
    const medianCells = weeks.map(function (w) {
      if (!w.medianEligible || w.medianScore === null) {
        return '<td class="num" title="Playoff or unscored week (median applies to regular season only)">—</td>';
      }
      return '<td class="num" title="Week ' + w.week + ' League Median">' + formatScore(w.medianScore) + '</td>';
    });

    const avgMed = bundle.medianAnalysis && bundle.medianAnalysis.avgMedianScore > 0
      ? formatScore(bundle.medianAnalysis.avgMedianScore)
      : '—';

    el.matrixTfoot.innerHTML =
      '<tr class="matrix-median-row">' +
      '<td class="sticky-col">League Median</td>' +
      medianCells.join('') +
      '<td class="num">—</td>' +
      '<td class="num">' + escapeHtml(avgMed) + '</td>' +
      '</tr>';
  }

  function formatRec(w, l, t) {
    return t > 0 ? (w + '-' + l + '-' + t) : (w + '-' + l);
  }

  function renderMedianView(bundle) {
    const ma = bundle.medianAnalysis;
    if (!ma || ma.regularSeasonWeeks === 0) {
      el.medianBanner.innerHTML =
        '<div>' +
        '<div class="median-banner-title">Extra Game Each Week Against League Median</div>' +
        '<p class="median-banner-desc">No scored regular-season weeks are available yet to simulate weekly league median matchups.</p>' +
        '</div>';
      el.medianKpiGrid.innerHTML = '';
      el.medianStandingsTbody.innerHTML = '<tr><td colspan="9">No regular-season matchup data available yet.</td></tr>';
      el.medianWeeksContainer.innerHTML = '';
      return;
    }

    const statusPill = ma.isAlreadyEnabled
      ? '<span class="pill pill-accent">Already Enabled on Sleeper</span>'
      : '<span class="pill pill-warn">What-If Simulation (Currently Off)</span>';

    const bannerCopy = ma.isAlreadyEnabled
      ? 'This league already has Sleeper\'s "Extra Game Each Week Against League Median" enabled. Below is the breakdown of Head-to-Head vs. League Median performance across ' + ma.regularSeasonWeeks + ' regular-season weeks.'
      : 'Simulating Sleeper\'s "Extra Game Each Week Against League Median" across ' + ma.regularSeasonWeeks + ' regular-season weeks: each week, teams scoring above the league median earn an extra Win (+1W), below earn a Loss (+1L), and exact matches earn a Tie. Playoff weeks are excluded.';

    el.medianBanner.innerHTML =
      '<div>' +
      '<div class="median-banner-title">Extra Game vs. League Median ' + statusPill + '</div>' +
      '<p class="median-banner-desc">' + escapeHtml(bannerCopy) + '</p>' +
      '</div>' +
      '<a class="btn btn-ghost" href="https://support.sleeper.com/en/articles/3971690-extra-game-each-week-against-league-median" target="_blank" rel="noopener noreferrer">Sleeper Rule Details &nearr;</a>';

    // Impact KPI Cards
    const playoffSwapsCount = ma.playoffSwaps.movedIn.length;
    const playoffSwapSub = ma.playoffTeams > 0
      ? (playoffSwapsCount > 0
          ? 'In: ' + ma.playoffSwaps.movedIn.map(function (t) { return t.teamName; }).join(', ')
          : 'Same top ' + ma.playoffTeams + ' teams make playoffs')
      : ma.teamsMovedCount + ' of ' + ma.standings.length + ' teams change rank';

    const kpis = [
      {
        label: 'Biggest Riser',
        value: ma.biggestRiser ? ('▲ +' + ma.biggestRiser.rankDelta + ' spot' + (ma.biggestRiser.rankDelta === 1 ? '' : 's')) : 'No Change',
        sub: ma.biggestRiser
          ? ma.biggestRiser.teamName + ' (#' + ma.biggestRiser.h2hRank + ' → #' + ma.biggestRiser.medianRank + ')'
          : 'Standings order unchanged'
      },
      {
        label: 'Biggest Faller',
        value: ma.biggestFaller ? ('▼ ' + ma.biggestFaller.rankDelta + ' spot' + (ma.biggestFaller.rankDelta === -1 ? '' : 's')) : 'No Change',
        sub: ma.biggestFaller
          ? ma.biggestFaller.teamName + ' (#' + ma.biggestFaller.h2hRank + ' → #' + ma.biggestFaller.medianRank + ')'
          : 'Standings order unchanged'
      },
      {
        label: ma.playoffTeams > 0 ? ('Playoff Picture (Top ' + ma.playoffTeams + ')') : 'Standings Shifted',
        value: ma.playoffTeams > 0
          ? (playoffSwapsCount > 0 ? (playoffSwapsCount + ' Team Swap' + (playoffSwapsCount === 1 ? '' : 's')) : 'No Swaps')
          : (ma.teamsMovedCount + ' Team' + (ma.teamsMovedCount === 1 ? '' : 's')),
        sub: playoffSwapSub
      },
      {
        label: 'Avg Weekly Median',
        value: formatScore(ma.avgMedianScore),
        sub: ma.totalSavedWeeks + ' unlucky H2H loss' + (ma.totalSavedWeeks === 1 ? '' : 'es') + ' salvaged to 1-1'
      }
    ];

    el.medianKpiGrid.innerHTML = kpis
      .map(function (c) {
        return (
          '<div class="kpi-card">' +
          '<div class="kpi-label">' + escapeHtml(c.label) + '</div>' +
          '<div class="kpi-value">' + escapeHtml(c.value) + '</div>' +
          '<div class="kpi-sub" title="' + escapeHtml(c.sub) + '">' + escapeHtml(c.sub) + '</div>' +
          '</div>'
        );
      })
      .join('');

    // Standings Comparison Table
    const rowsHtml = [];
    ma.standings.forEach(function (t, index) {
      let deltaBadge = '<span class="delta-badge delta-same">—</span>';
      if (t.rankDelta > 0) {
        deltaBadge = '<span class="delta-badge delta-up" title="Up ' + t.rankDelta + ' from H2H rank #' + t.h2hRank + '">▲ +' + t.rankDelta + '</span>';
      } else if (t.rankDelta < 0) {
        deltaBadge = '<span class="delta-badge delta-down" title="Down ' + Math.abs(t.rankDelta) + ' from H2H rank #' + t.h2hRank + '">▼ ' + t.rankDelta + '</span>';
      }

      let playoffPill = '';
      if (t.playoffShift === 'in') {
        playoffPill = '<span class="pill pill-in">In Playoffs</span>';
      } else if (t.playoffShift === 'out') {
        playoffPill = '<span class="pill pill-out">Out of Playoffs</span>';
      }

      const h2hRec = formatRec(t.h2hWins, t.h2hLosses, t.h2hTies);
      const medRec = formatRec(t.medianWins, t.medianLosses, t.medianTies);
      const combRec = formatRec(t.combinedWins, t.combinedLosses, t.combinedTies);
      const combPct = (t.combinedWinPct * 100).toFixed(1) + '%';
      const splitBreakdown = t.weeks20 + ' / ' + t.weeks11 + ' / ' + t.weeks02;
      const secondary = t.hasCustomTeamName ? t.managerName : 'Roster #' + t.rosterId;

      rowsHtml.push(
        '<tr>' +
        '<td class="col-rank">' + t.medianRank + '</td>' +
        '<td class="num">' + deltaBadge + '</td>' +
        '<td>' +
        '<button type="button" class="team-link-btn" data-filter-roster="' + t.rosterId + '" title="Filter weekly matchups for ' + escapeHtml(t.teamName) + '">' +
        renderAvatarHtml(t.avatarUrl, t.teamName, 'avatar') +
        '<div class="team-names">' +
        '<div class="team-primary">' + escapeHtml(t.teamName) + playoffPill + '</div>' +
        '<div class="team-secondary">' + escapeHtml(secondary) + '</div>' +
        '</div>' +
        '</button>' +
        '</td>' +
        '<td class="num">' + escapeHtml(h2hRec) + '<span class="sub-rank-note">(#' + t.h2hRank + ')</span></td>' +
        '<td class="num">' + escapeHtml(medRec) + '</td>' +
        '<td class="num"><strong>' + escapeHtml(combRec) + '</strong></td>' +
        '<td class="num">' + escapeHtml(combPct) + '</td>' +
        '<td class="num" title="' + t.weeks20 + ' weeks at 2-0, ' + t.weeks11 + ' weeks at 1-1 (' + t.savedWeeks + ' saved, ' + t.stolenWeeks + ' stolen), ' + t.weeks02 + ' weeks at 0-2">' + escapeHtml(splitBreakdown) + '</td>' +
        '<td class="num">' + formatScore(t.fpts) + '</td>' +
        '</tr>'
      );

      if (ma.playoffTeams > 0 && index + 1 === ma.playoffTeams && ma.playoffTeams < ma.standings.length) {
        rowsHtml.push(
          '<tr class="playoff-cutline-row"><td colspan="9">Playoff Cutline (Top ' + ma.playoffTeams + ' Advance)</td></tr>'
        );
      }
    });

    el.medianStandingsTbody.innerHTML = rowsHtml.join('');

    // Weekly Median Breakdown Cards
    const eligibleWeeks = bundle.weeks.filter(function (w) { return w.medianEligible && w.medianResults.length > 0; });
    el.medianWeeksContainer.innerHTML = eligibleWeeks
      .map(function (w) {
        const listItems = [];
        let insertedDivider = false;

        w.medianResults.forEach(function (r) {
          if (!insertedDivider && r.medianResult === 'L') {
            listItems.push(
              '<div class="median-divider">' +
              '<span>League Median Cutline: ' + formatScore(w.medianScore) + '</span>' +
              '</div>'
            );
            insertedDivider = true;
          }

          const rowCls = r.medianResult === 'W'
            ? 'above-median'
            : (r.medianResult === 'L' ? 'below-median' : 'tie-median');
          const deltaSign = r.deltaFromMedian > 0 ? '+' : '';
          let recChipClass = 'week-rec-11';
          if (r.weekCombinedRecord === '2-0') recChipClass = 'week-rec-20';
          else if (r.weekCombinedRecord === '0-2') recChipClass = 'week-rec-02';

          listItems.push(
            '<div class="median-team-row ' + rowCls + '">' +
            '<div class="median-team-left">' +
            '<span class="median-team-name" title="' + escapeHtml(r.teamName + ' (' + r.managerName + ')') + '">' + escapeHtml(r.teamName) + '</span>' +
            '</div>' +
            '<div class="median-team-right">' +
            '<strong>' + formatScore(r.score) + '</strong>' +
            '<span class="median-delta">' + escapeHtml(deltaSign + formatScore(r.deltaFromMedian)) + '</span>' +
            (r.weekCombinedRecord
              ? '<span class="week-rec-chip ' + recChipClass + '" title="H2H: ' + escapeHtml(r.h2hResult || '—') + ' · Median: ' + escapeHtml(r.medianResult) + '">' + escapeHtml(r.weekCombinedRecord) + '</span>'
              : '') +
            '</div>' +
            '</div>'
          );
        });

        return (
          '<article class="median-week-card">' +
          '<div class="median-week-head">' +
          '<span class="median-week-title">Week ' + w.week + '</span>' +
          '<span class="median-score-pill">Median ' + formatScore(w.medianScore) + '</span>' +
          '</div>' +
          '<div class="median-week-list">' + listItems.join('') + '</div>' +
          '</article>'
        );
      })
      .join('');
  }

  // Export Helpers
  function csvCell(val) {
    const str = String(val == null ? '' : val);
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportCsv() {
    if (!state.bundle) return;
    const lg = state.bundle.league;
    const rows = [
      [
        'league_id',
        'league_name',
        'season',
        'week',
        'is_playoff',
        'matchup_id',
        'team_a',
        'manager_a',
        'score_a',
        'team_a_vs_median',
        'team_b',
        'manager_b',
        'score_b',
        'team_b_vs_median',
        'week_median',
        'winner',
        'margin'
      ]
    ];

    state.bundle.weeks.forEach(function (w) {
      const weekMedStr = w.medianEligible && w.medianScore !== null ? formatScore(w.medianScore) : '';
      w.matchups.forEach(function (m) {
        let winner = '';
        if (m.isPlayed) {
          if (m.isTie) winner = 'TIE';
          else winner = m.winnerRosterId === m.teamA.rosterId ? m.teamA.teamName : m.teamB.teamName;
        }
        rows.push([
          lg.leagueId,
          lg.name,
          lg.season,
          w.week,
          w.isPlayoff ? 'true' : 'false',
          m.matchupId,
          m.teamA.teamName,
          m.teamA.managerName,
          formatScore(m.teamA.score),
          m.teamA.medianResult || '',
          m.teamB.teamName,
          m.teamB.managerName,
          formatScore(m.teamB.score),
          m.teamB.medianResult || '',
          weekMedStr,
          winner,
          formatScore(m.margin)
        ]);
      });

      w.byes.forEach(function (b) {
        rows.push([
          lg.leagueId,
          lg.name,
          lg.season,
          w.week,
          w.isPlayoff ? 'true' : 'false',
          'BYE',
          b.teamName,
          b.managerName,
          formatScore(b.score),
          b.medianResult || '',
          '',
          '',
          '',
          '',
          weekMedStr,
          'BYE',
          ''
        ]);
      });
    });

    const csvText = rows
      .map(function (r) { return r.map(csvCell).join(','); })
      .join('\r\n');

    downloadFile('sleeper-matchups-' + lg.leagueId + '.csv', csvText, 'text/csv;charset=utf-8');
  }

  function exportJson() {
    if (!state.bundle) return;
    const lg = state.bundle.league;
    const payload = {
      exportedAt: new Date().toISOString(),
      league: state.bundle.league,
      summary: state.bundle.summary,
      medianAnalysis: state.bundle.medianAnalysis,
      teams: state.bundle.teams,
      weeks: state.bundle.weeks
    };
    downloadFile(
      'sleeper-matchups-' + lg.leagueId + '.json',
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
  }

  // Event Wiring
  function bindEvents() {
    el.form.addEventListener('submit', function (evt) {
      evt.preventDefault();
      loadLeagueById(el.input.value);
    });

    el.demoBtn.addEventListener('click', loadDemoLeague);
    el.welcomeDemoBtn.addEventListener('click', loadDemoLeague);

    el.refreshBtn.addEventListener('click', function () {
      if (state.bundle && !state.isDemo) {
        loadLeagueById(state.bundle.league.leagueId);
      }
    });

    el.exportCsvBtn.addEventListener('click', exportCsv);
    el.exportJsonBtn.addEventListener('click', exportJson);

    el.recentList.addEventListener('click', function (evt) {
      const chip = evt.target.closest('.recent-chip');
      if (!chip) return;
      const leagueId = chip.getAttribute('data-league-id');
      if (leagueId) {
        loadLeagueById(leagueId);
      }
    });

    el.tabButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setActiveTab(btn.dataset.tab);
      });
    });

    el.weekPills.addEventListener('click', function (evt) {
      const pill = evt.target.closest('.week-pill');
      if (!pill) return;
      state.selectedWeek = pill.getAttribute('data-week');
      renderWeekPills(state.bundle);
      renderMatchupsView(state.bundle);
    });

    el.teamFilter.addEventListener('change', function () {
      state.selectedRosterId = el.teamFilter.value;
      renderMatchupsView(state.bundle);
    });

    el.medianToggle.addEventListener('change', function () {
      state.showMedianOverlay = Boolean(el.medianToggle.checked);
      renderActiveTab();
    });

    function handleTeamFilterClick(evt) {
      const btn = evt.target.closest('[data-filter-roster]');
      if (!btn) return;
      const rosterId = btn.getAttribute('data-filter-roster');
      state.selectedRosterId = rosterId;
      state.selectedWeek = 'all';
      el.teamFilter.value = rosterId;
      renderWeekPills(state.bundle);
      setActiveTab('matchups');
    }

    el.teamsTbody.addEventListener('click', handleTeamFilterClick);
    el.medianStandingsTbody.addEventListener('click', handleTeamFilterClick);
  }

  function init() {
    bindEvents();
    renderRecentLeagues();

    const isLocalHttp =
      (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
      /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);

    el.apiModeIndicator.textContent = isLocalHttp
      ? 'Local server mode (/api -> api.sleeper.app/v1)'
      : 'Direct API mode (api.sleeper.app/v1)';

    // Support direct ?league=<id> deep-link
    try {
      const params = new URLSearchParams(window.location.search);
      const initialLeague = params.get('league');
      if (initialLeague) {
        loadLeagueById(initialLeague);
      } else {
        el.input.focus();
      }
    } catch (_e) {
      el.input.focus();
    }
  }

  init();
})();
