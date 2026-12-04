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
        if (n && typeof n === 'object') children.push(n);
      }
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    focus: () => {},
    showModal: () => {
      el.open = true;
    },
    close: () => {
      el.open = false;
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch: async (type, eventObj = {}) => {
      const list = listeners.get(type) || [];
      for (const fn of list) {
        await fn({ preventDefault() {}, stopPropagation() {}, target: el, ...eventObj });
      }
    },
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

function bootApp({ initialCatalog, initialRecs, onFetch }) {
  const byId = new Map();
  const intervalCallbacks = [];
  let wheelIsSpinning = false;
  let setSlicesCalls = 0;
  let activeSlice = null;

  const getOrCreateEl = (id) => {
    if (!byId.has(id)) byId.set(id, createMockElement(id));
    return byId.get(id);
  };

  // Pre-seed critical elements
  for (const id of [
    'filter-subcategory',
    'subcategory-trigger-label',
    'subcategory-options-list',
    'eligible-count',
    'recommended-mode-btn',
    'recommended-mode-count',
    'add-movie-btn',
    'add-movie-pending-badge',
    'recommend-modal',
    'rec-active-list',
    'rec-pending-list',
    'rec-sync-now-btn',
    'rec-batch-timer',
    'rec-batch-progress-label',
    'rec-batch-progress-fill',
    'rec-pending-count',
    'rec-active-count',
    'spin-btn',
    'hub-spin-btn',
    'reshuffle-btn',
  ]) {
    getOrCreateEl(id);
  }

  const doc = {
    documentElement: createMockElement('html', 'html'),
    activeElement: null,
    getElementById: (id) => getOrCreateEl(id),
    querySelector: () => createMockElement('q'),
    createElement: (tag) => createMockElement('', tag),
    createElementNS: (_ns, tag) => createMockElement('', tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    addEventListener: () => {},
  };

  const sandbox = {
    URL,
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
    location: { protocol: 'http:' },
    fetch: async (url, options = {}) => onFetch(url, options, { initialCatalog, initialRecs }),
    CR: {
      createWheel: () => ({
        setSlices(slices) {
          setSlicesCalls += 1;
          activeSlice = slices[0] || null;
        },
        getActiveSlice: () => activeSlice,
        isSpinning: () => wheelIsSpinning,
        spinToIndex: async () => {},
        nudgeSettle: () => {},
        refreshTheme: () => {},
      }),
      createSoundEngine: () => ({
        isMuted: () => false,
        setMuted: () => {},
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
    intervalCallbacks,
    setSpinning(val) {
      wheelIsSpinning = val;
    },
    getSetSlicesCalls() {
      return setSlicesCalls;
    },
    resetSetSlicesCalls() {
      setSlicesCalls = 0;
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
});
