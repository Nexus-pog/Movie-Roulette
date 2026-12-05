import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function createMockElement(id = '', tagName = 'div') {
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  const classSet = new Set();
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    children,
    style: {
      setProperty() {},
    },
    dataset: {},
    hidden: false,
    disabled: false,
    open: false,
    value: '',
    textContent: '',
    isConnected: true,
    classList: {
      add: (...cls) => cls.forEach((c) => classSet.add(c)),
      remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) classSet.add(c);
        else classSet.delete(c);
      },
      contains: (c) => classSet.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    append: (...nodes) => {
      for (const n of nodes) {
        if (n && typeof n === 'object') {
          n.parentNode = el;
          children.push(n);
        }
      }
    },
    querySelector: () => null,
    querySelectorAll: (selector) => {
      const m = String(selector || '').match(/^button\[data-([a-z-]+)\]$/i);
      if (!m) return [];
      const key = m[1];
      return children.filter((c) => Object.prototype.hasOwnProperty.call(c.dataset, key));
    },
    closest: (selector) => {
      const m = String(selector || '').match(/^button\[data-([a-z-]+)\]$/i);
      if (m && Object.prototype.hasOwnProperty.call(el.dataset, m[1])) return el;
      if (selector === 'button' && el.tagName === 'BUTTON') return el;
      return null;
    },
    focus: () => {
      if (typeof el._onFocus === 'function') el._onFocus(el);
    },
    showModal: () => {
      el.open = true;
    },
    close: async () => {
      el.open = false;
      await el.dispatch('close');
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch: async (type, eventObj = {}) => {
      const evt = { preventDefault() {}, stopPropagation() {}, target: el, ...eventObj };
      let cur = el;
      while (cur) {
        const list = cur._listeners ? cur._listeners.get(type) || [] : [];
        for (const fn of list) {
          await fn(evt);
        }
        cur = cur.parentNode || null;
      }
    },
    _listeners: listeners,
    get options() {
      return children;
    },
    get selectedOptions() {
      return children.filter((c) => c.value === el.value);
    },
    get innerHTML() {
      return '';
    },
    set innerHTML(_v) {
      children.length = 0;
    },
  };
  return el;
}

function bootApp({ initialCatalog, initialRecs, onFetch, initialLocationSearch = '' }) {
  const byId = new Map();
  const docListeners = new Map();
  const intervalCallbacks = [];
  let wheelIsSpinning = false;
  let setSlicesCalls = 0;
  let spinCalls = 0;
  let mutedState = false;
  let activeSlice = null;
  const stageViewCalls = [];
  let lastStageView = { view: 'filmstrip', payload: {} };

  const getOrCreateEl = (id, tagName = 'div') => {
    if (!byId.has(id)) {
      const created = createMockElement(id, tagName);
      created._onFocus = (targetEl) => {
        doc.activeElement = targetEl;
      };
      byId.set(id, created);
    }
    return byId.get(id);
  };

  // Pre-seed critical elements
  for (const id of [
    'filter-subcategory',
    'subcategory-trigger-label',
    'subcategory-options-list',
    'subcategory-popover',
    'filter-search',
    'filter-decade',
    'filter-language',
    'reset-filters-btn',
    'eligible-count',
    'recommended-mode-btn',
    'recommended-mode-count',
    'add-movie-btn',
    'add-movie-pending-badge',
    'recommend-modal',
    'recommend-close-btn',
    'rec-invite-banner',
    'rec-duplicate-row',
    'rec-duplicate-banner',
    'rec-vote-dup-btn',
    'rec-copy-invite-btn',
    'rec-admin-bar',
    'rec-admin-pin-input',
    'rec-admin-unlock-btn',
    'rec-batch-feedback',
    'rec-active-list',
    'rec-pending-list',
    'rec-sync-now-btn',
    'rec-batch-timer',
    'rec-batch-progress-label',
    'rec-batch-progress-fill',
    'rec-pending-count',
    'rec-active-count',
    'spin-btn',
    'spin-btn-label',
    'wheel-shell',
    'filmstrip-housing',
    'contact-housing',
    'reshuffle-btn',
    'mute-btn',
    'rec-edit-title',
    'rec-edit-year',
    'rec-edit-friend',
    'mode-sample-btn',
    'mode-full-btn',
    'mode-knockout-btn',
    'mood-builder-btn',
    'mood-banner',
    'mood-banner-text',
    'mood-exit-btn',
    'knockout-hud',
    'knockout-status-text',
    'knockout-reset-btn',
    'knockout-pills',
    'winner-modal',
    'winner-close-btn',
    'winner-kicker',
    'winner-modal-title',
    'winner-media-card',
    'winner-poster-img',
    'winner-runtime-pill',
    'winner-trailer-link',
    'winner-watch-content',
    'winner-watch-region',
    'mood-modal',
    'mood-presets',
    'mood-form',
    'mood-prompt-input',
    'mood-count-select',
    'mood-build-btn',
    'mood-feedback',
  ]) {
    getOrCreateEl(
      id,
      id.includes('input') || id === 'filter-search' ? 'input' : id.includes('form') ? 'form' : 'div',
    );
  }
  getOrCreateEl('subcategory-popover').hidden = true;
  getOrCreateEl('mood-banner').hidden = true;
  getOrCreateEl('knockout-hud').hidden = true;
  getOrCreateEl('winner-media-card').hidden = true;

  for (const dec of ['all', 'pre90s', '90s', '00s', '10s', '20s']) {
    const b = createMockElement(`decade-${dec}`, 'button');
    b.dataset.decade = dec;
    b._onFocus = (targetEl) => { doc.activeElement = targetEl; };
    byId.set(b.id, b);
    byId.get('filter-decade').append(b);
  }
  for (const lang of ['all', 'english', 'subtitled']) {
    const b = createMockElement(`lang-${lang}`, 'button');
    b.dataset.language = lang;
    b._onFocus = (targetEl) => { doc.activeElement = targetEl; };
    byId.set(b.id, b);
    byId.get('filter-language').append(b);
  }

  const doc = {
    documentElement: createMockElement('html', 'html'),
    activeElement: null,
    getElementById: (id) => getOrCreateEl(id),
    querySelector: () => createMockElement('q'),
    createElement: (tag) => createMockElement('', tag),
    createElementNS: (_ns, tag) => createMockElement('', tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch: async (type, eventObj = {}) => {
      const list = docListeners.get(type) || [];
      for (const fn of list) {
        await fn({ preventDefault() {}, stopPropagation() {}, target: doc.activeElement || doc.documentElement, ...eventObj });
      }
    },
  };

  const sandbox = {
    URL,
    URLSearchParams,
    Date,
    Math,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    JSON,
    Uint32Array,
    Uint8Array,
    crypto: {
      getRandomValues: (arr) => arr.fill(0),
    },
    performance: { now: () => 0 },
    document: doc,
    setTimeout,
    clearTimeout,
    setInterval: (fn) => {
      intervalCallbacks.push(fn);
      return intervalCallbacks.length;
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    location: {
      protocol: 'http:',
      origin: 'http://127.0.0.1:3000',
      pathname: '/',
      search: initialLocationSearch,
      href: `http://127.0.0.1:3000/${initialLocationSearch}`,
    },
    fetch: async (url, options = {}) => onFetch(url, options, { initialCatalog, initialRecs }),
    CR: {
      createWheel: () => ({
        setSlices(slices) {
          setSlicesCalls += 1;
          activeSlice = slices[0] || null;
          sandbox.__lastSlices = [...slices];
        },
        setStageView(view, payload = {}) {
          lastStageView = { view, payload };
          stageViewCalls.push(lastStageView);
        },
        getActiveSlice: () => activeSlice,
        isSpinning: () => wheelIsSpinning,
        spinToIndex: async (idx) => {
          spinCalls += 1;
          activeSlice = (sandbox.__lastSlices || [])[idx] || activeSlice;
        },
        nudgeSettle: () => {},
        refreshTheme: () => {},
      }),
      createSoundEngine: () => ({
        isMuted: () => mutedState,
        setMuted: (v) => { mutedState = Boolean(v); },
        unlock: () => {},
        playTick: () => {},
        playWin: () => {},
      }),
      createMotionController: () => ({
        setupResponsiveScroll: () => {},
        playIntro: () => {},
        animateCount: (el, val) => {
          if (el) el.textContent = String(val);
        },
        animateFilterChange: () => {},
        animateModalOpen: () => {},
        animateModalClose: async () => {},
        animateWatchPanel: () => {},
        animateSpinStart: () => {},
        animateWinnerLock: () => {},
        animateRowEnter: () => {},
        animateRowLeave: async () => {},
        animateTabSwitch: () => {},
        animateLedgerUnlock: () => {},
      }),
    },
  };
  sandbox.window = sandbox;

  const source = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  vm.runInNewContext(source, sandbox, { filename: 'public/app.js' });

  return {
    byId,
    doc,
    intervalCallbacks,
    setSpinning(val) {
      wheelIsSpinning = val;
    },
    getSpinCalls() {
      return spinCalls;
    },
    getWheelSlices() {
      return sandbox.__lastSlices || [];
    },
    isMuted() {
      return mutedState;
    },
    getSetSlicesCalls() {
      return setSlicesCalls;
    },
    resetSetSlicesCalls() {
      setSlicesCalls = 0;
    },
    getLastStageView() {
      return lastStageView;
    },
    getStageViewCalls() {
      return stageViewCalls;
    },
  };
}

describe('public/app.js frontend guards', () => {
  it('resets activeFilters.subcategory to all when a custom subcategory disappears after removal', async () => {
    const baseItem = {
      id: '001',
      title: 'Base Film',
      year: '2020',
      language: 'English',
      type: 'movie',
      tier: 'underrated',
      subcategory: 'Sci-Fi',
      synopsis: 'Base synopsis.',
    };
    const customItem = {
      id: 'rec-001',
      source: 'custom',
      title: 'Custom Film',
      year: '2026',
      language: 'English',
      type: 'movie',
      tier: 'underrated',
      subcategory: 'Unique Custom Genre',
      synopsis: 'Custom synopsis.',
      recommendedBy: 'Alex',
    };
    let removed = false;

    const appHarness = bootApp({
      onFetch: async (url) => {
        if (url === '/api/catalog') {
          return {
            ok: true,
            status: 200,
            json: async () =>
              removed
                ? {
                    items: [baseItem],
                    recommendedItems: [],
                    parts: [],
                    subcategories: ['Sci-Fi'],
                    recommendationsMeta: { quota: 5, batchWindowStartedAt: null },
                  }
                : {
                    items: [baseItem, customItem],
                    recommendedItems: [customItem],
                    parts: [],
                    subcategories: ['Sci-Fi', 'Unique Custom Genre'],
                    recommendationsMeta: { quota: 5, batchWindowStartedAt: null },
                  },
          };
        }
        if (url === '/api/recommendations') {
          return {
            ok: true,
            status: 200,
            json: async () =>
              removed
                ? { pending: [], active: [], suppressedCatalogIds: [], retired: [customItem], quota: 5, serverNow: Date.now() }
                : { pending: [], active: [customItem], suppressedCatalogIds: [], retired: [], quota: 5, serverNow: Date.now() },
          };
        }
        if (url === '/api/recommendations/remove') {
          removed = true;
          return {
            ok: true,
            status: 200,
            json: async () => ({ removed: true, serverNow: Date.now() }),
          };
        }
        if (url === '/api/sessions/me') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, session: null, serverNow: Date.now() }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    const subSelect = appHarness.byId.get('filter-subcategory');
    subSelect.value = 'Unique Custom Genre';
    await subSelect.dispatch('change');
    assert.equal(appHarness.byId.get('eligible-count').textContent, '1 Curated Titles');

    // Open modal and click Remove on active custom item
    await appHarness.byId.get('add-movie-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    const activeList = appHarness.byId.get('rec-active-list');
    const removeBtn = activeList.children[0].children[2].children[1];
    await removeBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 20));

    // Must reset subcategory to 'all' and show the remaining base item (not '0 Curated Titles')
    assert.equal(appHarness.byId.get('eligible-count').textContent, '1 Curated Titles');
  });

  it('does not call wheel.setSlices() during mid-spin 24h auto-sync polling', async () => {
    const baseItem = {
      id: '001',
      title: 'Base Film',
      year: '2020',
      language: 'English',
      type: 'movie',
      tier: 'underrated',
      subcategory: 'Sci-Fi',
      synopsis: 'Base synopsis.',
    };
    const expiredStartedAt = Date.now() - (24 * 60 * 60 * 1000 + 5000);

    const appHarness = bootApp({
      onFetch: async (url) => {
        if (url === '/api/catalog') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [baseItem],
              recommendedItems: [],
              parts: [],
              subcategories: ['Sci-Fi'],
              recommendationsMeta: { quota: 5, batchWindowStartedAt: expiredStartedAt },
            }),
          };
        }
        if (url === '/api/recommendations') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pending: [{ pendingId: 'p1', title: 'Expired', year: '2026', type: 'movie', recommendedBy: 'A' }],
              active: [],
              suppressedCatalogIds: [],
              retired: [],
              quota: 5,
              batchWindowStartedAt: expiredStartedAt,
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/sessions/me') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, session: null, serverNow: Date.now() }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    appHarness.resetSetSlicesCalls();
    appHarness.setSpinning(true);

    // Fire live countdown interval while spinning
    for (const cb of appHarness.intervalCallbacks) {
      cb();
    }
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(appHarness.getSetSlicesCalls(), 0);
  });

  it('supports Wave 1 Era & Language quick filters, keyboard shortcuts, +1 duplicate vote, and closable ?suggest=1 mode', async () => {
    const items = [
      { id: '001', title: '90s English', year: '1997', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Drama', synopsis: 'A.' },
      ...Array.from({ length: 24 }, (_, idx) => ({
        id: String(idx + 2).padStart(3, '0'),
        title: `20s Subtitled ${idx + 1}`,
        year: '2022',
        language: 'Korean (English Subtitles)',
        type: 'movie',
        tier: 'underrated',
        subcategory: 'Drama',
        synopsis: `Sub ${idx + 1}.`,
      })),
    ];
    let pendingEntry = { pendingId: 'pend-1', title: 'Friend Pick', year: '2024', type: 'movie', recommendedBy: 'Maya', votes: 1, voters: ['Maya'] };
    const fetchCalls = [];

    const appHarness = bootApp({
      initialLocationSearch: '?suggest=1',
      onFetch: async (url, options = {}) => {
        fetchCalls.push({ url, body: options.body ? JSON.parse(options.body) : null });
        if (url === '/api/catalog') {
          return { ok: true, status: 200, json: async () => ({ items, recommendedItems: [], parts: [], subcategories: ['Drama'], recommendationsMeta: { quota: 5 } }) };
        }
        if (url === '/api/recommendations') {
          return { ok: true, status: 200, json: async () => ({ pending: [pendingEntry], active: [], suppressedCatalogIds: [], retired: [], quota: 5, adminPinRequired: true, serverNow: Date.now() }) };
        }
        if (url === '/api/recommendations/check-duplicate') {
          return { ok: true, status: 200, json: async () => ({ duplicateStatus: { kind: 'pending', message: 'Already in pending.', match: pendingEntry } }) };
        }
        if (url === '/api/recommendations/vote') {
          pendingEntry = { ...pendingEntry, votes: 2, voters: ['Maya', 'Sam'] };
          return { ok: true, status: 200, json: async () => ({ voted: true, alreadyVoted: false, entry: pendingEntry, state: { pending: [pendingEntry], active: [] }, catalogMeta: { quota: 5 }, serverNow: Date.now() }) };
        }
        if (url === '/api/spin') {
          return { ok: true, status: 200, json: async () => ({ selected: items[0], stateless: true, serverNow: Date.now() }) };
        }
        if (url === '/api/sessions/me') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, session: null, serverNow: Date.now() }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    await new Promise((r) => setTimeout(r, 25));

    // ?suggest=1 auto-opens #recommend-modal, shows banner, hides moderator controls, and remains closable
    assert.equal(appHarness.byId.get('recommend-modal').open, true);
    assert.equal(appHarness.byId.get('rec-invite-banner').hidden, false);
    assert.equal(appHarness.byId.get('rec-sync-now-btn').hidden, true);
    assert.equal(appHarness.byId.get('rec-copy-invite-btn').hidden, true);
    assert.equal(appHarness.byId.get('rec-admin-bar').hidden, true);

    // Trigger duplicate check in modal (using exact `match` key from checkRecommendationDuplicate) and click +1 Vote button
    appHarness.byId.get('rec-edit-title').value = 'Friend Pick';
    appHarness.byId.get('rec-edit-friend').value = 'Sam';
    await appHarness.byId.get('rec-edit-title').dispatch('input');
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(appHarness.byId.get('rec-vote-dup-btn').hidden, false);
    await appHarness.byId.get('rec-vote-dup-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(fetchCalls.some((c) => c.url === '/api/recommendations/vote' && c.body.pendingId === 'pend-1' && c.body.voterName === 'Sam'));

    // Hidden #rec-edit-friend is cleared when review panel clears so list +1 uses #rec-friend-input
    await appHarness.byId.get('rec-clear-btn').dispatch('click');
    appHarness.byId.get('rec-friend-input').value = 'Taylor';
    // ?suggest=1 hides Remove, leaving the +1 vote button at index 0
    const pendingListVoteBtn = appHarness.byId.get('rec-pending-list').children[0].children[2].children[0];
    await pendingListVoteBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(fetchCalls.some((c) => c.url === '/api/recommendations/vote' && c.body.pendingId === 'pend-1' && c.body.voterName === 'Taylor'));

    // Shortcuts must NOT trigger while recommend-modal is open
    await appHarness.doc.dispatch('keydown', { key: 'm' });
    assert.equal(appHarness.isMuted(), false);

    // Closing recommend-modal unlocks normal wheel & keyboard shortcuts
    await appHarness.byId.get('recommend-close-btn').dispatch('click');
    assert.equal(appHarness.byId.get('recommend-modal').open, false);

    // Filter by decade 90s and language english
    await appHarness.byId.get('decade-90s').dispatch('click');
    assert.equal(appHarness.byId.get('eligible-count').textContent, '1 Curated Titles');
    await appHarness.byId.get('lang-subtitled').dispatch('click');
    assert.equal(appHarness.byId.get('eligible-count').textContent, '0 Curated Titles');
    await appHarness.byId.get('reset-filters-btn').dispatch('click');
    assert.equal(appHarness.byId.get('eligible-count').textContent, '25 Curated Titles');

    // Keyboard shortcuts: m toggles mute, / focuses search (ignoring next 'r' inside input), then r reshuffles and Space spins
    await appHarness.doc.dispatch('keydown', { key: 'm' });
    assert.equal(appHarness.isMuted(), true);
    await appHarness.doc.dispatch('keydown', { key: '/' });
    assert.equal(appHarness.doc.activeElement, appHarness.byId.get('filter-search'));

    appHarness.resetSetSlicesCalls();
    await appHarness.doc.dispatch('keydown', { key: 'r' });
    assert.equal(appHarness.getSetSlicesCalls(), 0); // suppressed while filter-search is focused

    appHarness.doc.activeElement = null;
    await appHarness.doc.dispatch('keydown', { key: 'r' });
    assert.equal(appHarness.getSetSlicesCalls(), 1);

    // Space on a data-selectable Pool row must NOT spin the wheel
    const selectableRow = { tagName: 'LI', dataset: { selectable: 'true' } };
    appHarness.doc.activeElement = selectableRow;
    await appHarness.doc.dispatch('keydown', { key: ' ', code: 'Space', target: selectableRow });
    assert.equal(appHarness.getSpinCalls(), 0);

    appHarness.doc.activeElement = null;
    await appHarness.doc.dispatch('keydown', { key: ' ', code: 'Space' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(appHarness.getSpinCalls(), 1);
  });

  it('supports Wave 2 TMDB poster/runtime/trailer display, Knockout elimination champion flow, and AI Mood Wheel', async () => {
    const items = [
      { id: '001', title: 'Knockout Alpha', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'First finalist.' },
      { id: '002', title: 'Knockout Beta', year: '2019', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'Second finalist.' },
    ];
    const fetchCalls = [];

    const appHarness = bootApp({
      onFetch: async (url, options = {}) => {
        fetchCalls.push({ url, body: options.body ? JSON.parse(options.body) : null });
        if (url === '/api/catalog') {
          return { ok: true, status: 200, json: async () => ({ items, recommendedItems: [], parts: [], subcategories: ['Sci-Fi'], recommendationsMeta: { quota: 5 } }) };
        }
        if (url === '/api/recommendations') {
          return { ok: true, status: 200, json: async () => ({ pending: [], active: [], suppressedCatalogIds: [], retired: [], quota: 5, serverNow: Date.now() }) };
        }
        if (url === '/api/sessions/me') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, session: null, serverNow: Date.now() }) };
        }
        if (String(url).startsWith('/api/where-to-watch')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: '002',
              region: 'US',
              mode: 'tmdb_plus_links',
              tmdb: { justWatchUrl: null, attribution: 'TMDB', flatrate: [{ id: 8, name: 'Netflix' }], free: [], ads: [], rent: [], buy: [] },
              media: {
                posterUrl: 'https://image.tmdb.org/t/p/w342/beta.jpg',
                runtimeMinutes: 94,
                trailerUrl: 'https://www.youtube.com/watch?v=betaTrail01',
              },
              links: [],
            }),
          };
        }
        if (url === '/api/mood-wheel') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              available: true,
              failed: false,
              rationale: 'Late-night cerebral picks.',
              items: [items[0]],
              serverNow: Date.now(),
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    await new Promise((r) => setTimeout(r, 25));

    // Knockout mode loads finalists, switches selector to Contact Sheet view, and eliminates slice 0 -> crowns slice 1
    await appHarness.byId.get('mode-knockout-btn').dispatch('click');
    assert.equal(appHarness.byId.get('knockout-hud').hidden, false);
    assert.equal(appHarness.byId.get('reshuffle-btn').disabled, true);
    assert.equal(appHarness.getWheelSlices().length, 2);
    assert.equal(appHarness.getLastStageView().view, 'contact');
    assert.equal(appHarness.getLastStageView().payload.bracket.length, 2);
    assert.equal(appHarness.getLastStageView().payload.eliminatedIds.length, 0);

    // Pressing R while reshuffle-btn is disabled (Knockout mode) must NOT redraw the bracket
    appHarness.resetSetSlicesCalls();
    await appHarness.doc.dispatch('keydown', { key: 'r' });
    assert.equal(appHarness.getSetSlicesCalls(), 0);

    await appHarness.byId.get('spin-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(appHarness.getLastStageView().view, 'contact');
    assert.deepEqual(Array.from(appHarness.getLastStageView().payload.eliminatedIds), ['001']);
    assert.equal(appHarness.getLastStageView().payload.championId, '002');
    assert.equal(appHarness.byId.get('winner-modal').open, true);
    assert.match(appHarness.byId.get('winner-kicker').textContent, /KNOCKOUT CHAMPION/);
    assert.match(appHarness.byId.get('winner-modal-title').textContent, /Knockout Beta/);
    assert.equal(appHarness.byId.get('winner-media-card').hidden, false);
    assert.equal(appHarness.byId.get('winner-poster-img').src, 'https://image.tmdb.org/t/p/w342/beta.jpg');
    assert.equal(appHarness.byId.get('winner-runtime-pill').textContent, '94m');
    assert.equal(appHarness.byId.get('winner-trailer-link').href, 'https://www.youtube.com/watch?v=betaTrail01');

    // AI Mood Wheel workflow
    await appHarness.byId.get('mood-builder-btn').dispatch('click');
    assert.equal(appHarness.byId.get('mood-modal').open, true);
    appHarness.byId.get('mood-prompt-input').value = 'cerebral late night sci-fi';
    appHarness.byId.get('mood-count-select').value = '6';
    await appHarness.byId.get('mood-form').dispatch('submit');
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(appHarness.byId.get('mood-modal').open, false);
    assert.equal(appHarness.byId.get('mood-banner').hidden, false);
    assert.match(appHarness.byId.get('mood-banner-text').textContent, /Late-night cerebral picks/);
    assert.equal(appHarness.getWheelSlices().length, 1);
    assert.equal(appHarness.getWheelSlices()[0].id, '001');
    assert.equal(appHarness.getLastStageView().view, 'filmstrip');

    // Spinning inside Mood Wheel excludes picked slice on completion and does NOT fall back when 0 mood picks remain
    await appHarness.byId.get('spin-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 25));
    await appHarness.byId.get('winner-close-btn').dispatch('click');
    assert.equal(appHarness.getWheelSlices().length, 0);
    assert.equal(appHarness.byId.get('spin-btn').disabled, true);

    // Exit Mood Wheel restores normal eligible pool (now both '002' and '001' were spun cleanly in guest session -> 0 remaining)
    await appHarness.byId.get('mood-exit-btn').dispatch('click');
    assert.equal(appHarness.byId.get('mood-banner').hidden, true);
    assert.equal(appHarness.getWheelSlices().length, 0);
  });
});
