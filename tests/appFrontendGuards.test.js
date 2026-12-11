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
    click: () => el.dispatch('click'),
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

function createMockWebSocketClass() {
  const instances = [];
  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sentFrames = [];
      this.closed = false;
      instances.push(this);
    }

    send(data) {
      this.sentFrames.push(JSON.parse(data));
    }

    close() {
      this.closed = true;
      this.readyState = MockWebSocket.CLOSED;
      if (typeof this.onclose === 'function') {
        this.onclose({ code: 1000, reason: 'closed' });
      }
    }

    triggerOpen() {
      this.readyState = MockWebSocket.OPEN;
      if (typeof this.onopen === 'function') {
        this.onopen({});
      }
    }

    triggerMessage(payload) {
      if (typeof this.onmessage === 'function') {
        this.onmessage({
          data: typeof payload === 'string' ? payload : JSON.stringify(payload),
        });
      }
    }

    triggerClose() {
      this.readyState = MockWebSocket.CLOSED;
      if (typeof this.onclose === 'function') {
        this.onclose({ code: 1006, reason: 'dropped' });
      }
    }
  }
  MockWebSocket.instances = instances;
  return MockWebSocket;
}

function createSupabaseApiRouter({
  items = [],
  subcategories = ['Sci-Fi'],
  supabaseConfigured = true,
  initialAuthState = { authenticated: false, email: 'cinephile@example.com', region: 'IN', activeQueue: [], archived: [] },
  onCustomRoute = null,
} = {}) {
  const fetchCalls = [];
  const auth = { ...initialAuthState };

  const handler = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    const method = options.method || 'GET';
    fetchCalls.push({ url, method, body });

    if (typeof onCustomRoute === 'function') {
      const custom = await onCustomRoute({ url, method, body, auth, fetchCalls });
      if (custom) return custom;
    }

    if (url === '/api/config') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          supabaseConfigured,
          supabaseUrl: supabaseConfigured ? 'https://proj.supabase.co' : '',
          realtimeWsUrl: supabaseConfigured ? 'wss://proj.supabase.co/realtime/v1/websocket' : '',
          supabasePublishableKey: supabaseConfigured ? 'sb_publishable_test' : '',
        }),
      };
    }
    if (url === '/api/catalog') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items, recommendedItems: [], parts: [], subcategories, recommendationsMeta: { quota: 5 } }),
      };
    }
    if (url === '/api/recommendations') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pending: [], active: [], suppressedCatalogIds: [], retired: [], quota: 5, serverNow: Date.now() }),
      };
    }
    if (url === '/api/supabase-auth/complete') {
      auth.authenticated = true;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          authMode: 'supabase',
          user: { id: 'user-1', email: auth.email },
          supabaseUser: { id: 'user-1', email: auth.email },
          serverNow: Date.now(),
        }),
      };
    }
    if (url === '/api/supabase-auth/login') {
      auth.authenticated = true;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          authMode: 'supabase',
          user: { id: 'user-1', email: auth.email },
          supabaseUser: { id: 'user-1', email: auth.email },
          serverNow: Date.now(),
        }),
      };
    }
    if (url === '/api/supabase-auth/logout') {
      auth.authenticated = false;
      return { ok: true, status: 200, json: async () => ({ authenticated: false, authMode: 'guest', serverNow: Date.now() }) };
    }
    if (url === '/api/region') {
      auth.region = body?.region || auth.region;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          region: auth.region,
          authMode: 'supabase',
          session: {
            id: auth.email,
            email: auth.email,
            authProvider: 'supabase',
            region: auth.region,
            activeQueue: auth.activeQueue,
            archived: auth.archived,
          },
          serverNow: Date.now(),
        }),
      };
    }
    if (url === '/api/sessions/select') {
      auth.activeQueue = [...auth.activeQueue, { id: body.id, selectedAt: Date.now(), expiresAt: Date.now() + 86_400_000 }];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          session: {
            id: auth.email,
            email: auth.email,
            authProvider: 'supabase',
            region: auth.region,
            activeQueue: auth.activeQueue,
            archived: auth.archived,
          },
          serverNow: Date.now(),
        }),
      };
    }
    if (url === '/api/sessions/me') {
      return {
        ok: true,
        status: 200,
        json: async () =>
          auth.authenticated
            ? {
                authenticated: true,
                authMode: 'supabase',
                supabaseUser: { id: 'user-1', email: auth.email },
                region: auth.region,
                session: {
                  id: auth.email,
                  email: auth.email,
                  authProvider: 'supabase',
                  region: auth.region,
                  activeQueue: auth.activeQueue,
                  archived: auth.archived,
                },
                serverNow: Date.now(),
              }
            : { authenticated: false, authMode: 'guest', supabaseUser: null, session: null, serverNow: Date.now() },
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  return { handler, fetchCalls, auth };
}

function bootApp({
  initialCatalog,
  initialRecs,
  onFetch,
  initialLocationSearch = '',
  initialLocationHash = '',
  WebSocketImpl = null,
  onSpinToIndex = null,
}) {
  const byId = new Map();
  const docListeners = new Map();
  const intervalEntries = [];
  const historyReplaceCalls = [];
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
    'filter-pools',
    'pool-all-btn',
    'filter-tiers',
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
    'winner-keep-btn',
    'winner-watched-btn',
    'winner-restore-btn',
    'winner-signin-btn',
    'winner-rating-box',
    'winner-rating-stars',
    'winner-rating-note',
    'winner-countdown-box',
    'winner-countdown-label',
    'winner-timer-readout',
    'winner-track',
    'winner-progress-fill',
    'mood-modal',
    'mood-presets',
    'mood-form',
    'mood-prompt-input',
    'mood-count-select',
    'mood-build-btn',
    'mood-feedback',
    'session-btn',
    'session-modal',
    'session-modal-title',
    'session-close-btn',
    'session-auth-view',
    'session-auth-lead',
    'auth-method-tabs',
    'auth-method-email',
    'auth-method-session',
    'auth-oauth-panel',
    'auth-google-btn',
    'auth-tab-login',
    'auth-tab-register',
    'session-auth-form',
    'auth-email-field',
    'auth-email',
    'auth-email-hint',
    'auth-session-id-field',
    'auth-session-id',
    'generate-session-id-btn',
    'auth-password',
    'toggle-password-btn',
    'auth-confirm-row',
    'auth-password-confirm',
    'auth-confirm-banner',
    'auth-confirm-title',
    'auth-confirm-body',
    'auth-submit-btn',
    'auth-back-to-active-btn',
    'session-active-view',
    'active-session-kicker',
    'active-session-id-label',
    'active-session-watching-count',
    'active-session-watched-count',
    'active-session-avg-rating',
    'session-watch-region',
    'session-email-update-form',
    'session-update-email',
    'session-update-email-btn',
    'session-update-email-hint',
    'session-logout-btn',
    'session-switch-btn',
    'session-feedback',
    'dossier-session-name',
    'dossier-watching-count',
    'dossier-watched-count',
    'dossier-avg-rating',
    'dossier-eligible-count',
    'open-session-drawer-btn',
    'restore-all-watched-btn',
    'room-nav-btn',
    'room-nav-dot',
    'room-nav-label',
    'room-nav-badge',
    'live-room-bar',
    'room-role-badge',
    'room-code-badge',
    'room-conn-badge',
    'room-viewers-pill',
    'room-presence-chips',
    'room-copy-link-btn',
    'room-manage-btn',
    'room-leave-btn',
    'room-modal',
    'room-close-btn',
    'room-lobby-view',
    'room-tab-create',
    'room-tab-join',
    'room-create-panel',
    'room-create-form',
    'room-host-name-input',
    'room-create-submit-btn',
    'room-join-panel',
    'room-join-form',
    'room-join-code-input',
    'room-guest-name-input',
    'room-join-submit-btn',
    'room-active-view',
    'room-active-role-kicker',
    'room-active-code-label',
    'room-invite-url-label',
    'room-modal-copy-btn',
    'room-active-viewers-count',
    'room-modal-members-list',
    'room-modal-leave-btn',
    'room-feedback',
    'toast-banner',
    'program-watch-btn',
  ]) {
    getOrCreateEl(
      id,
      id.includes('input') || id === 'filter-search' || id === 'auth-email' || id === 'auth-session-id' || id === 'auth-password' || id === 'auth-password-confirm'
        ? 'input'
        : id.includes('form')
          ? 'form'
          : id.endsWith('-btn') || id.startsWith('auth-tab-') || id.startsWith('auth-method-') || id.startsWith('room-tab-')
            ? 'button'
            : 'div',
    );
  }
  for (const hiddenId of [
    'subcategory-popover',
    'mood-banner',
    'knockout-hud',
    'winner-media-card',
    'winner-signin-btn',
    'winner-rating-box',
    'auth-method-tabs',
    'auth-email-field',
    'auth-confirm-row',
    'auth-confirm-banner',
    'session-active-view',
    'live-room-bar',
    'room-nav-dot',
    'room-nav-badge',
    'room-join-panel',
    'room-active-view',
    'toast-banner',
  ]) {
    getOrCreateEl(hiddenId).hidden = true;
  }

  for (const typeKey of ['movie', 'tv', 'anime_series', 'anime_movie', 'other']) {
    const b = createMockElement(`pool-${typeKey}`, 'button');
    b.dataset.type = typeKey;
    b._onFocus = (targetEl) => { doc.activeElement = targetEl; };
    byId.set(b.id, b);
    byId.get('filter-pools').append(b);
  }
  for (const tierKey of ['underrated', 'essential']) {
    const b = createMockElement(`tier-${tierKey}`, 'button');
    b.dataset.tier = tierKey;
    b._onFocus = (targetEl) => { doc.activeElement = targetEl; };
    byId.set(b.id, b);
    byId.get('filter-tiers').append(b);
  }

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
      const entry = { fn, active: true };
      intervalEntries.push(entry);
      return intervalEntries.length;
    },
    clearInterval: (id) => {
      const idx = Number(id) - 1;
      if (idx >= 0 && intervalEntries[idx]) {
        intervalEntries[idx].active = false;
      }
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
      hash: initialLocationHash,
      href: `http://127.0.0.1:3000/${initialLocationSearch}${initialLocationHash}`,
      assign: (nextUrl) => {
        sandbox.location.href = String(nextUrl || '');
      },
    },
    history: {
      replaceState: (_state, _title, nextUrl) => {
        historyReplaceCalls.push(String(nextUrl || '/'));
        const raw = String(nextUrl || '/');
        const hashIdx = raw.indexOf('#');
        const pathAndSearch = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
        const nextHash = hashIdx >= 0 ? raw.slice(hashIdx) : '';
        const qIdx = pathAndSearch.indexOf('?');
        sandbox.location.pathname = qIdx >= 0 ? (pathAndSearch.slice(0, qIdx) || '/') : (pathAndSearch || '/');
        sandbox.location.search = qIdx >= 0 ? pathAndSearch.slice(qIdx) : '';
        sandbox.location.hash = nextHash;
        sandbox.location.href = `http://127.0.0.1:3000${raw}`;
      },
    },
    ...(WebSocketImpl ? { WebSocket: WebSocketImpl } : {}),
    fetch: async (url, options = {}) => {
      const res = await onFetch(url, options, { initialCatalog, initialRecs });
      if (url === '/api/config' && res && res.status === 404) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            supabaseConfigured: false,
            supabaseUrl: '',
            realtimeWsUrl: '',
            supabasePublishableKey: '',
          }),
        };
      }
      return res;
    },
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
          let res;
          if (typeof onSpinToIndex === 'function') {
            res = await onSpinToIndex(idx);
          }
          if (!res?.cancelled) {
            activeSlice = (sandbox.__lastSlices || [])[idx] || activeSlice;
          }
          return res;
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

  const realtimePath = path.resolve('public/realtime.js');
  if (fs.existsSync(realtimePath)) {
    const realtimeSource = fs.readFileSync(realtimePath, 'utf8');
    vm.runInNewContext(realtimeSource, sandbox, { filename: 'public/realtime.js' });
  }
  const source = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  vm.runInNewContext(source, sandbox, { filename: 'public/app.js' });

  return {
    byId,
    doc,
    sandbox,
    historyReplaceCalls,
    get intervalCallbacks() {
      return intervalEntries.filter((entry) => entry.active).map((entry) => entry.fn);
    },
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
        if (url === '/api/region') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              region: 'GB',
              authMode: 'supabase',
              session: {
                id: 'cinephile@example.com',
                email: 'cinephile@example.com',
                authProvider: 'supabase',
                region: 'GB',
                activeQueue: [],
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/supabase-auth/logout') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, authMode: 'guest', serverNow: Date.now() }) };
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
        if (url === '/api/region') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              region: 'GB',
              authMode: 'supabase',
              session: {
                id: 'cinephile@example.com',
                email: 'cinephile@example.com',
                authProvider: 'supabase',
                region: 'GB',
                activeQueue: [],
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/supabase-auth/logout') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, authMode: 'guest', serverNow: Date.now() }) };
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
        if (url === '/api/sessions/spin') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              selected: items[0],
              session: {
                id: 'maya@example.com',
                email: 'maya@example.com',
                authProvider: 'supabase',
                region: 'US',
                activeQueue: [{ id: items[0].id, selectedAt: Date.now(), expiresAt: Date.now() + 86_400_000 }],
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/region') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              region: 'GB',
              authMode: 'supabase',
              session: {
                id: 'cinephile@example.com',
                email: 'cinephile@example.com',
                authProvider: 'supabase',
                region: 'GB',
                activeQueue: [],
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/supabase-auth/logout') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, authMode: 'guest', serverNow: Date.now() }) };
        }
        if (url === '/api/sessions/me') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              authenticated: true,
              authMode: 'supabase',
              supabaseUser: { id: 'user-maya', email: 'maya@example.com' },
              session: {
                id: 'maya@example.com',
                email: 'maya@example.com',
                authProvider: 'supabase',
                region: 'US',
                activeQueue: [],
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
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
    let koQueue = [];

    const appHarness = bootApp({
      onFetch: async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        fetchCalls.push({ url, body });
        if (url === '/api/catalog') {
          return { ok: true, status: 200, json: async () => ({ items, recommendedItems: [], parts: [], subcategories: ['Sci-Fi'], recommendationsMeta: { quota: 5 } }) };
        }
        if (url === '/api/recommendations') {
          return { ok: true, status: 200, json: async () => ({ pending: [], active: [], suppressedCatalogIds: [], retired: [], quota: 5, serverNow: Date.now() }) };
        }
        if (url === '/api/region') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              region: 'GB',
              authMode: 'supabase',
              session: {
                id: 'cinephile@example.com',
                email: 'cinephile@example.com',
                authProvider: 'supabase',
                region: 'GB',
                activeQueue: koQueue,
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/supabase-auth/logout') {
          return { ok: true, status: 200, json: async () => ({ authenticated: false, authMode: 'guest', serverNow: Date.now() }) };
        }
        if (url === '/api/sessions/select') {
          koQueue = [...koQueue, { id: body.id, selectedAt: Date.now(), expiresAt: Date.now() + 86_400_000 }];
          return {
            ok: true,
            status: 200,
            json: async () => ({
              session: {
                id: 'ko@example.com',
                email: 'ko@example.com',
                authProvider: 'supabase',
                region: 'US',
                activeQueue: koQueue,
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
        }
        if (url === '/api/sessions/me') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              authenticated: true,
              authMode: 'supabase',
              supabaseUser: { id: 'user-ko', email: 'ko@example.com' },
              session: {
                id: 'ko@example.com',
                email: 'ko@example.com',
                authProvider: 'supabase',
                region: 'US',
                activeQueue: koQueue,
                archived: [],
              },
              serverNow: Date.now(),
            }),
          };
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

  it('completes #access_token email confirmation hash, scrubs URL hash, and signs in cleanly', async () => {
    const baseItem = {
      id: '001',
      title: 'Beyond the Infinite Two Minutes',
      year: '2020',
      language: 'Japanese',
      type: 'movie',
      tier: 'underrated',
      subcategory: 'Sci-Fi',
      synopsis: 'Time loop film.',
    };
    const router = createSupabaseApiRouter({ items: [baseItem] });

    const appHarness = bootApp({
      initialLocationHash: '#access_token=abc&refresh_token=def&expires_in=3600&type=signup',
      onFetch: router.handler,
    });

    await new Promise((r) => setTimeout(r, 30));

    const completeCall = router.fetchCalls.find((c) => c.url === '/api/supabase-auth/complete');
    assert.ok(completeCall, 'expected POST /api/supabase-auth/complete');
    assert.equal(completeCall.body.accessToken, 'abc');
    assert.equal(completeCall.body.refreshToken, 'def');
    assert.equal(completeCall.body.expiresIn, 3600);
    assert.equal(appHarness.sandbox.location.hash, '');
    assert.ok(appHarness.historyReplaceCalls.length >= 1);
    assert.match(appHarness.byId.get('session-btn').textContent, /cinephile@example\.com/);
    assert.match(appHarness.byId.get('dossier-session-name').textContent, /cinephile@example\.com/);
    assert.equal(appHarness.sandbox.CR.app.getSessionState().authMode, 'supabase');

    // Active session view displays Supabase email, syncs watch region via POST /api/region, and signs out
    await appHarness.byId.get('session-btn').dispatch('click');
    assert.equal(appHarness.byId.get('session-active-view').hidden, false);
    assert.equal(appHarness.byId.get('active-session-id-label').textContent, 'cinephile@example.com');
    appHarness.byId.get('session-watch-region').value = 'GB';
    await appHarness.byId.get('session-watch-region').dispatch('change');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(router.fetchCalls.some((c) => c.url === '/api/region' && c.body?.region === 'GB'));

    await appHarness.byId.get('session-logout-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(router.fetchCalls.some((c) => c.url === '/api/supabase-auth/logout'));
    assert.equal(appHarness.sandbox.CR.app.getSessionState().authenticated, false);
  });

  it('exposes dual auth methods in #session-modal and keeps UI signed-out on confirmation_required signup', async () => {
    const baseItem = {
      id: '001',
      title: 'Base Film',
      year: '2020',
      language: 'English',
      type: 'movie',
      tier: 'underrated',
      subcategory: 'Sci-Fi',
      synopsis: 'Synopsis.',
    };
    const router = createSupabaseApiRouter({
      items: [baseItem],
      onCustomRoute: async ({ url }) => {
        if (url === '/api/supabase-auth/signup') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'confirmation_required',
              authenticated: false,
              pendingEmailConfirmation: true,
              email: 'newbie@example.com',
              user: null,
              message: 'Check your email to confirm your account, then sign in.',
              serverNow: Date.now(),
            }),
          };
        }
        return null;
      },
    });

    const appHarness = bootApp({
      onFetch: router.handler,
    });

    await new Promise((r) => setTimeout(r, 25));

    await appHarness.byId.get('session-btn').dispatch('click');
    assert.equal(appHarness.byId.get('session-modal').open, true);
    assert.equal(appHarness.byId.get('auth-method-tabs').hidden, false);
    assert.equal(appHarness.byId.get('auth-method-email').classList.contains('is-active'), true);
    assert.equal(appHarness.byId.get('auth-email-field').hidden, false);
    assert.equal(appHarness.byId.get('auth-session-id-field').hidden, true);

    // Toggle to Private Session ID and back to Email Account
    await appHarness.byId.get('auth-method-session').dispatch('click');
    assert.equal(appHarness.byId.get('auth-email-field').hidden, true);
    assert.equal(appHarness.byId.get('auth-session-id-field').hidden, false);

    await appHarness.byId.get('auth-method-email').dispatch('click');
    await appHarness.byId.get('auth-tab-register').dispatch('click');
    appHarness.byId.get('auth-email').value = 'newbie@example.com';
    appHarness.byId.get('auth-password').value = 'securePass99';
    appHarness.byId.get('auth-password-confirm').value = 'securePass99';
    await appHarness.byId.get('session-auth-form').dispatch('submit');
    await new Promise((r) => setTimeout(r, 25));

    assert.ok(router.fetchCalls.some((c) => c.url === '/api/supabase-auth/signup' && c.body.email === 'newbie@example.com'));
    assert.equal(appHarness.byId.get('auth-confirm-banner').hidden, false);
    assert.match(appHarness.byId.get('auth-confirm-body').textContent, /confirm/i);
    assert.equal(appHarness.byId.get('session-modal').open, true);
    assert.equal(appHarness.sandbox.CR.app.getSessionState().authenticated, false);
    assert.equal(appHarness.byId.get('dossier-session-name').textContent, 'Guest Mode (Signed Out)');
  });

  it('locks Guest room controls on ?room=CODE, animates spin_started, and auto-opens Guest-safe #winner-modal without Restore to Reel', async () => {
    const items = [
      { id: '001', title: 'Room Pick Alpha', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'First.' },
      { id: '002', title: 'Room Pick Beta', year: '2021', language: 'Japanese', type: 'movie', tier: 'essential', subcategory: 'Sci-Fi', synopsis: 'Second.' },
    ];
    const MockWS = createMockWebSocketClass();
    let currentRoomSnapshot = {
      code: 'K7M9PQ',
      hostName: 'Director',
      topic: 'cr-room-k7m9pq-abc123',
      filters: { pool: 'all', types: ['movie'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
      isHost: false,
    };

    const router = createSupabaseApiRouter({
      items,
      initialAuthState: { authenticated: false, email: 'viewer@example.com', region: 'US', activeQueue: [], archived: [] },
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms/K7M9PQ') {
          return { ok: true, status: 200, json: async () => ({ room: currentRoomSnapshot, serverNow: Date.now() }) };
        }
        if (String(url).startsWith('/api/where-to-watch')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: '002',
              region: 'US',
              mode: 'tmdb_plus_links',
              tmdb: { justWatchUrl: null, flatrate: [{ id: 8, name: 'Netflix' }], free: [], ads: [], rent: [], buy: [] },
              links: [{ label: 'JustWatch', url: 'https://www.justwatch.com/us/search?q=Room' }],
            }),
          };
        }
        return null;
      },
    });

    const appHarness = bootApp({
      initialLocationSearch: '?room=K7M9PQ',
      WebSocketImpl: MockWS,
      onFetch: router.handler,
    });

    await new Promise((r) => setTimeout(r, 30));

    // Guest HUD & Host-only control locks
    assert.equal(appHarness.byId.get('live-room-bar').hidden, false);
    assert.match(appHarness.byId.get('room-code-badge').textContent, /K7M9PQ/);
    assert.match(appHarness.byId.get('room-role-badge').textContent, /Guest/i);
    assert.equal(appHarness.byId.get('spin-btn').disabled, true);
    assert.equal(appHarness.byId.get('reshuffle-btn').disabled, true);
    assert.equal(appHarness.byId.get('mode-sample-btn').disabled, true);
    assert.equal(appHarness.byId.get('mode-full-btn').disabled, true);
    assert.equal(appHarness.byId.get('mode-knockout-btn').disabled, true);
    assert.equal(appHarness.byId.get('mood-builder-btn').disabled, true);
    assert.equal(appHarness.byId.get('reset-filters-btn').disabled, true);
    assert.equal(appHarness.byId.get('filter-search').disabled, true);
    assert.equal(appHarness.byId.get('subcategory-trigger-btn').disabled, true);
    assert.equal(appHarness.byId.get('decade-90s').disabled, true);
    assert.equal(appHarness.byId.get('lang-english').disabled, true);
    assert.equal(appHarness.byId.get('program-watch-btn').disabled, false);

    // Realtime WS joined; authoritative server updates before spin_started broadcast
    assert.equal(MockWS.instances.length, 1);
    const ws = MockWS.instances[0];
    ws.triggerOpen();
    const joinFrame = ws.sentFrames.find((f) => f.event === 'phx_join');
    assert.ok(joinFrame);
    ws.triggerMessage({ topic: joinFrame.topic, event: 'phx_reply', ref: joinFrame.ref, payload: { status: 'ok', response: {} } });

    const spin101 = {
      spinId: 'spin-101',
      id: '002',
      selected: items[1],
      winnerIndex: 1,
      sliceIds: ['001', '002'],
      startedAt: Date.now(),
    };
    currentRoomSnapshot = {
      ...currentRoomSnapshot,
      version: 2,
      activeSpin: spin101,
    };
    ws.triggerMessage({
      topic: joinFrame.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'spin_started',
        payload: {
          code: 'K7M9PQ',
          version: 2,
          spin: spin101,
          room: currentRoomSnapshot,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(appHarness.getSpinCalls(), 1);
    assert.equal(appHarness.byId.get('winner-modal').open, true);
    assert.match(appHarness.byId.get('winner-modal-title').textContent, /Room Pick Beta/);
    // Anonymous Guest sees Sign In to Save Pick, NEVER Restore to Reel
    assert.equal(appHarness.byId.get('winner-signin-btn').hidden, false);
    assert.match(appHarness.byId.get('winner-signin-btn').textContent, /Sign In to Save Pick/);
    assert.equal(appHarness.byId.get('winner-keep-btn').hidden, true);
    assert.equal(appHarness.byId.get('winner-watched-btn').hidden, true);
    assert.equal(appHarness.byId.get('winner-restore-btn').hidden, true);

    // Clicking Sign In to Save Pick opens #session-modal, signs in, and saves pick '002' personally
    await appHarness.byId.get('winner-signin-btn').dispatch('click');
    assert.equal(appHarness.byId.get('session-modal').open, true);
    appHarness.byId.get('auth-email').value = 'viewer@example.com';
    appHarness.byId.get('auth-password').value = 'password123';
    await appHarness.byId.get('session-auth-form').dispatch('submit');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(router.fetchCalls.some((c) => c.url === '/api/sessions/select' && c.body?.id === '002'));

    // Guest keyboard shortcuts Space/R are locked out in Watch Room
    appHarness.resetSetSlicesCalls();
    await appHarness.doc.dispatch('keydown', { key: 'r' });
    await appHarness.doc.dispatch('keydown', { key: ' ', code: 'Space' });
    assert.equal(appHarness.getSetSlicesCalls(), 0);
    assert.equal(appHarness.getSpinCalls(), 1);

    // Next spin settled for SIGNED-IN Guest via reconnect GET /api/rooms/K7M9PQ catch-up
    currentRoomSnapshot = {
      ...currentRoomSnapshot,
      version: 3,
      activeSpin: {
        spinId: 'spin-102',
        id: '001',
        selected: items[0],
        winnerIndex: 0,
        sliceIds: ['001', '002'],
      },
    };
    ws.triggerClose();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(MockWS.instances.length, 2);
    const reconnectedWs = MockWS.instances[1];
    reconnectedWs.triggerOpen();
    const reconJoin = reconnectedWs.sentFrames.find((f) => f.event === 'phx_join');
    reconnectedWs.triggerMessage({ topic: reconJoin.topic, event: 'phx_reply', ref: reconJoin.ref, payload: { status: 'ok', response: {} } });
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(appHarness.getSpinCalls(), 2);
    assert.equal(appHarness.byId.get('winner-modal').open, true);
    assert.equal(appHarness.byId.get('winner-keep-btn').hidden, false);
    assert.match(appHarness.byId.get('winner-keep-btn').textContent, /Save to My Watching \(24h\)/);
    assert.equal(appHarness.byId.get('winner-watched-btn').hidden, false);
    assert.equal(appHarness.byId.get('winner-signin-btn').hidden, true);
    assert.equal(appHarness.byId.get('winner-restore-btn').hidden, true);

    await appHarness.byId.get('winner-keep-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(router.fetchCalls.some((c) => c.url === '/api/sessions/select' && c.body?.id === '001'));
  });

  it('sends Phoenix phx_join & heartbeat as Host and settles Guest #winner-modal on knockout_updated champion', async () => {
    const items = [
      { id: '001', title: 'KO Alpha', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'A.' },
      { id: '002', title: 'KO Beta', year: '2021', language: 'English', type: 'movie', tier: 'essential', subcategory: 'Sci-Fi', synopsis: 'B.' },
    ];

    // 1. Host creates a room -> verifies WebSocket URL, phx_join topic/config, heartbeat, and presence
    const HostWS = createMockWebSocketClass();
    const hostRoom = {
      code: 'H8N3RT',
      hostName: 'HostOne',
      topic: 'cr-room-h8n3rt-9988',
      filters: { pool: 'all', types: ['movie'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
      isHost: true,
    };

    const hostRouter = createSupabaseApiRouter({
      items,
      initialAuthState: { authenticated: true, email: 'host@example.com', region: 'IN', activeQueue: [], archived: [] },
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms') {
          return { ok: true, status: 201, json: async () => ({ room: hostRoom, shareUrl: '/?room=H8N3RT', serverNow: Date.now() }) };
        }
        if (url === '/api/rooms/H8N3RT') {
          return { ok: true, status: 200, json: async () => ({ room: hostRoom, serverNow: Date.now() }) };
        }
        return null;
      },
    });

    const hostHarness = bootApp({
      WebSocketImpl: HostWS,
      onFetch: hostRouter.handler,
    });

    await new Promise((r) => setTimeout(r, 25));

    await hostHarness.byId.get('room-nav-btn').dispatch('click');
    assert.equal(hostHarness.byId.get('room-modal').open, true);
    hostHarness.byId.get('room-host-name-input').value = 'HostOne';
    await hostHarness.byId.get('room-create-form').dispatch('submit');
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(HostWS.instances.length, 1);
    const hws = HostWS.instances[0];
    assert.equal(hws.url, 'wss://proj.supabase.co/realtime/v1/websocket?apikey=sb_publishable_test&vsn=1.0.0');
    hws.triggerOpen();

    const joinFrame = hws.sentFrames.find((f) => f.event === 'phx_join');
    assert.ok(joinFrame);
    assert.equal(joinFrame.topic, 'realtime:cr-room-h8n3rt-9988');
    assert.equal(joinFrame.payload.config.broadcast.self, true);
    assert.equal(joinFrame.payload.config.broadcast.ack, false);
    assert.ok(joinFrame.payload.config.presence.key);

    for (const cb of hostHarness.intervalCallbacks) cb();
    const hbFrame = hws.sentFrames.find((f) => f.topic === 'phoenix' && f.event === 'heartbeat');
    assert.ok(hbFrame, 'expected Phoenix heartbeat frame');

    // Presence state + presence_diff joins/leaves update viewer pill deterministically
    hws.triggerMessage({
      topic: joinFrame.topic,
      event: 'presence_state',
      payload: {
        host1: { metas: [{ phx_ref: 'r1', name: 'HostOne', isHost: true, role: 'host' }] },
        guest1: { metas: [{ phx_ref: 'r2', name: 'Maya', isHost: false, role: 'guest' }] },
      },
    });
    assert.match(hostHarness.byId.get('room-viewers-pill').textContent, /2/);
    hws.triggerMessage({
      topic: joinFrame.topic,
      event: 'presence_diff',
      payload: {
        joins: { guest2: { metas: [{ phx_ref: 'r3', name: 'Sam', isHost: false, role: 'guest' }] } },
        leaves: { guest1: { metas: [{ phx_ref: 'r2' }] } },
      },
    });
    assert.match(hostHarness.byId.get('room-viewers-pill').textContent, /2/);

    // 2. Guest joins via full ?room= invite link in #room-modal and receives knockout_updated champion
    const GuestWS = createMockWebSocketClass();
    let guestRoom = { ...hostRoom, isHost: false };
    let guestRoomClosed = false;
    const guestRouter = createSupabaseApiRouter({
      items,
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms/H8N3RT') {
          if (guestRoomClosed) {
            return { ok: false, status: 404, json: async () => ({ error: 'Watch room closed.' }) };
          }
          return { ok: true, status: 200, json: async () => ({ room: guestRoom, serverNow: Date.now() }) };
        }
        if (String(url).startsWith('/api/where-to-watch')) {
          return { ok: true, status: 200, json: async () => ({ id: '002', region: 'US', mode: 'links_only', tmdb: null, links: [{ label: 'JustWatch', url: 'https://www.justwatch.com/us/search?q=KO' }] }) };
        }
        return null;
      },
    });

    const guestHarness = bootApp({
      WebSocketImpl: GuestWS,
      onFetch: guestRouter.handler,
    });

    await new Promise((r) => setTimeout(r, 25));
    await guestHarness.byId.get('room-nav-btn').dispatch('click');
    await guestHarness.byId.get('room-tab-join').dispatch('click');
    guestHarness.byId.get('room-join-code-input').value = 'https://cinema.example.com/?room=h8n3rt';
    guestHarness.byId.get('room-guest-name-input').value = 'Maya';
    await guestHarness.byId.get('room-join-form').dispatch('submit');
    await new Promise((r) => setTimeout(r, 25));

    const gws = GuestWS.instances[0];
    gws.triggerOpen();
    const gJoin = gws.sentFrames.find((f) => f.event === 'phx_join');
    gws.triggerMessage({ topic: gJoin.topic, event: 'phx_reply', ref: gJoin.ref, payload: { status: 'ok', response: {} } });

    const koChampionPayload = {
      status: 'completed',
      round: 1,
      order: items,
      pool: [items[1]],
      eliminated: [items[0]],
      eliminatedIds: ['001'],
      champion: items[1],
      championId: '002',
      lastEliminated: items[0],
      lastEliminatedIndex: 0,
      updatedAt: Date.now(),
    };
    guestRoom = { ...guestRoom, version: 2, knockout: koChampionPayload };
    gws.triggerMessage({
      topic: gJoin.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'knockout_updated',
        payload: {
          code: 'H8N3RT',
          action: 'round',
          knockout: koChampionPayload,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(guestHarness.getLastStageView().view, 'contact');
    assert.equal(guestHarness.getLastStageView().payload.championId, '002');
    assert.equal(guestHarness.byId.get('winner-modal').open, true);
    assert.match(guestHarness.byId.get('winner-kicker').textContent, /KNOCKOUT CHAMPION/);
    assert.match(guestHarness.byId.get('winner-modal-title').textContent, /KO Beta/);
    assert.equal(guestHarness.byId.get('winner-signin-btn').hidden, false);
    assert.equal(guestHarness.byId.get('winner-restore-btn').hidden, true);

    // Incoming room_closed verified against GET /api/rooms/:code 404 cleans up Guest HUD and unlocks controls
    guestRoomClosed = true;
    gws.triggerMessage({
      topic: gJoin.topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event: 'room_closed', payload: { code: 'H8N3RT' } },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(guestHarness.byId.get('live-room-bar').hidden, true);
    assert.equal(guestHarness.byId.get('spin-btn').disabled, false);
  });

  it('deduplicates Host spin_started self-broadcast arriving before HTTP /api/rooms/:code/spin resolves', async () => {
    const items = [
      { id: '001', title: 'Host Spin One', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'A.' },
      { id: '002', title: 'Host Spin Two', year: '2021', language: 'English', type: 'movie', tier: 'essential', subcategory: 'Sci-Fi', synopsis: 'B.' },
    ];
    const HostWS = createMockWebSocketClass();
    const hostRoom = {
      code: 'R4C3T9',
      hostName: 'Director',
      topic: 'cr-room-r4c3t9-race',
      filters: { pool: 'all', types: ['movie'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
      isHost: true,
    };

    const router = createSupabaseApiRouter({
      items,
      initialAuthState: { authenticated: true, email: 'host@example.com', region: 'IN', activeQueue: [], archived: [] },
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms') {
          return { ok: true, status: 201, json: async () => ({ room: hostRoom, shareUrl: '/?room=R4C3T9', serverNow: Date.now() }) };
        }
        if (url === '/api/rooms/R4C3T9/spin') {
          const ws = HostWS.instances[0];
          const join = ws.sentFrames.find((f) => f.event === 'phx_join');
          const spinPayload = {
            spinId: 'spin-race-1',
            id: '002',
            selected: items[1],
            winnerIndex: 1,
            sliceIds: ['001', '002'],
            startedAt: Date.now(),
          };
          // Self-broadcast arrives BEFORE HTTP 200 resolves!
          ws.triggerMessage({
            topic: join.topic,
            event: 'broadcast',
            payload: {
              type: 'broadcast',
              event: 'spin_started',
              payload: { code: 'R4C3T9', version: 2, spin: spinPayload, room: { ...hostRoom, version: 2, activeSpin: spinPayload } },
            },
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              room: { ...hostRoom, version: 2, activeSpin: spinPayload },
              spin: spinPayload,
              selected: items[1],
              serverNow: Date.now(),
            }),
          };
        }
        if (String(url).startsWith('/api/where-to-watch')) {
          return { ok: true, status: 200, json: async () => ({ id: '002', region: 'US', mode: 'links_only', tmdb: null, links: [] }) };
        }
        return null;
      },
    });

    const hostHarness = bootApp({
      WebSocketImpl: HostWS,
      onFetch: router.handler,
    });
    await new Promise((r) => setTimeout(r, 25));

    await hostHarness.sandbox.CR.app.createRoom('Director');
    const ws = HostWS.instances[0];
    ws.triggerOpen();
    const join = ws.sentFrames.find((f) => f.event === 'phx_join');
    ws.triggerMessage({ topic: join.topic, event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } });

    await hostHarness.byId.get('spin-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 30));

    // Must spin ONCE and open winner modal ONCE (Host retains personal Restore control)
    assert.equal(hostHarness.getSpinCalls(), 1);
    assert.equal(hostHarness.byId.get('winner-modal').open, true);
    assert.match(hostHarness.byId.get('winner-modal-title').textContent, /Host Spin Two/);
    assert.equal(hostHarness.byId.get('winner-restore-btn').hidden, false);

    // Delayed duplicate spin_started echo after settle must also be ignored
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'spin_started',
        payload: {
          code: 'R4C3T9',
          version: 2,
          spin: { spinId: 'spin-race-1', id: '002', selected: items[1], winnerIndex: 1, sliceIds: ['001', '002'] },
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostHarness.getSpinCalls(), 1);
  });

  it('closes active socket and triggers exponential backoff reconnect on phx_error and phx_close in public/realtime.js', async () => {
    const MockWS = createMockWebSocketClass();
    const statusHistory = [];
    const realtimeSandbox = {
      URL,
      encodeURIComponent,
      Math,
      JSON,
      Map,
      Set,
      Array,
      Object,
      String,
      Number,
      Boolean,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      WebSocket: MockWS,
    };
    realtimeSandbox.window = realtimeSandbox;
    const rtCode = fs.readFileSync(path.resolve('public/realtime.js'), 'utf8');
    vm.runInNewContext(rtCode, realtimeSandbox, { filename: 'public/realtime.js' });

    const client = realtimeSandbox.CR.realtime.createRoomRealtimeClient({
      wsUrl: 'wss://proj.supabase.co/realtime/v1/websocket',
      apiKey: 'sb_publishable_test',
      topic: 'cr-room-err123-0001',
      userKey: 'viewer-err-1',
      WebSocketImpl: MockWS,
      onStatusChange: (s) => statusHistory.push(s),
    });

    assert.equal(MockWS.instances.length, 1);
    const ws1 = MockWS.instances[0];
    ws1.triggerOpen();
    const join1 = ws1.sentFrames.find((f) => f.event === 'phx_join');
    ws1.triggerMessage({ topic: join1.topic, event: 'phx_reply', ref: join1.ref, payload: { status: 'ok', response: {} } });
    assert.equal(client.getState().connected, true);

    // Receiving phx_error while ws1 is open must close ws1 and schedule reconnect
    ws1.triggerMessage({ topic: join1.topic, event: 'phx_error', payload: {} });
    assert.equal(ws1.closed, true);
    assert.equal(client.getState().status, 'reconnecting');

    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(MockWS.instances.length, 2);
    const ws2 = MockWS.instances[1];
    ws2.triggerOpen();
    const join2 = ws2.sentFrames.find((f) => f.event === 'phx_join');
    assert.ok(join2);
    ws2.triggerMessage({ topic: join2.topic, event: 'phx_reply', ref: join2.ref, payload: { status: 'ok', response: {} } });
    assert.equal(client.getState().connected, true);

    // Receiving phx_close while ws2 is open must close ws2 and schedule reconnect as well
    ws2.triggerMessage({ topic: join2.topic, event: 'phx_close', payload: {} });
    assert.equal(ws2.closed, true);
    assert.equal(client.getState().status, 'reconnecting');
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(MockWS.instances.length, 3);
    assert.ok(statusHistory.includes('reconnecting'));

    client.close();
  });

  it('skips stale activeSpin when knockout bracket is active on catch-up and cancels mid-spin winner modal when leaving room', async () => {
    const items = [
      { id: '001', title: 'Stale Spin Title', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'A.' },
      { id: '002', title: 'Knockout Live One', year: '2021', language: 'English', type: 'movie', tier: 'essential', subcategory: 'Sci-Fi', synopsis: 'B.' },
      { id: '003', title: 'Knockout Live Two', year: '2022', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'C.' },
    ];
    const MockWS = createMockWebSocketClass();
    let resolveDeferredSpin = null;
    let deferNextSpin = false;

    let staleAndKnockoutRoom = {
      code: 'K0N3ST',
      hostName: 'HostKO',
      topic: 'cr-room-k0n3st-4455',
      filters: { pool: 'all', types: ['movie'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'knockout', wheelScope: 'all' },
      activeSpin: {
        spinId: 'old-spin-1',
        id: '001',
        selected: items[0],
        winnerIndex: 0,
        startedAt: 1000,
      },
      knockout: {
        status: 'active',
        round: 0,
        order: [items[1], items[2]],
        pool: [items[1], items[2]],
        eliminated: [],
        eliminatedIds: [],
        champion: null,
        championId: null,
        updatedAt: 2000,
      },
      version: 4,
      createdAt: 500,
      expiresAt: Date.now() + 86_400_000,
      isHost: false,
    };

    const router = createSupabaseApiRouter({
      items,
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms/K0N3ST') {
          return { ok: true, status: 200, json: async () => ({ room: staleAndKnockoutRoom, serverNow: Date.now() }) };
        }
        return null;
      },
    });

    const guestHarness = bootApp({
      initialLocationSearch: '?room=K0N3ST',
      WebSocketImpl: MockWS,
      onFetch: router.handler,
      onSpinToIndex: async () => {
        if (deferNextSpin) {
          await new Promise((resolve) => {
            resolveDeferredSpin = resolve;
          });
        }
      },
    });

    await new Promise((r) => setTimeout(r, 30));

    // Catch-up must render the active Knockout bracket, NOT replay stale activeSpin (startedAt 1000 < updatedAt 2000)
    assert.equal(guestHarness.getLastStageView().view, 'contact');
    assert.equal(guestHarness.getSpinCalls(), 0);
    assert.equal(guestHarness.byId.get('winner-modal').open, false);

    // Mid-spin room leave/close cancellation: pause inside wheel.spinToIndex, leave room, then resolve spin
    const ws = MockWS.instances[0];
    ws.triggerOpen();
    const join = ws.sentFrames.find((f) => f.event === 'phx_join');
    ws.triggerMessage({ topic: join.topic, event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } });

    deferNextSpin = true;
    const cancelSpin99 = {
      spinId: 'spin-cancel-99',
      id: '001',
      selected: items[0],
      winnerIndex: 0,
      sliceIds: ['001', '002'],
      startedAt: 5000,
    };
    staleAndKnockoutRoom = {
      ...staleAndKnockoutRoom,
      version: 5,
      activeSpin: cancelSpin99,
    };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'spin_started',
        payload: {
          code: 'K0N3ST',
          version: 5,
          spin: cancelSpin99,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(guestHarness.getSpinCalls(), 1);
    assert.equal(typeof resolveDeferredSpin, 'function');

    // Guest leaves room while spin animation is still in progress
    await guestHarness.byId.get('room-leave-btn').dispatch('click');
    resolveDeferredSpin();
    await new Promise((r) => setTimeout(r, 25));

    // Winner modal MUST NOT pop after leaving the Watch Room, and controls stay unlocked
    assert.equal(guestHarness.byId.get('live-room-bar').hidden, true);
    assert.equal(guestHarness.byId.get('winner-modal').open, false);
    assert.equal(guestHarness.byId.get('spin-btn').disabled, false);
  });

  it('defers Guest filters_updated redraw until spin settles and unlocks spinInFlight when spinToIndex returns cancelled:true', async () => {
    const items = [
      { id: '001', title: 'Movie Alpha', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'A.' },
      { id: '002', title: 'Series Beta', year: '2021', language: 'English', type: 'tv', tier: 'essential', subcategory: 'Drama', synopsis: 'B.' },
    ];
    const MockWS = createMockWebSocketClass();
    let resolveSpin = null;
    let roomObj = {
      code: 'D3F3R1',
      hostName: 'HostD',
      topic: 'cr-room-d3f3r1-sync',
      filters: { pool: 'all', types: ['movie', 'tv'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt: 500,
      expiresAt: Date.now() + 86_400_000,
      isHost: false,
    };

    const router = createSupabaseApiRouter({
      items,
      subcategories: ['Sci-Fi', 'Drama'],
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms/D3F3R1') {
          return { ok: true, status: 200, json: async () => ({ room: roomObj, serverNow: Date.now() }) };
        }
        if (String(url).startsWith('/api/where-to-watch')) {
          return { ok: true, status: 200, json: async () => ({ id: '001', region: 'US', mode: 'links_only', tmdb: null, links: [] }) };
        }
        return null;
      },
    });

    const guestHarness = bootApp({
      initialLocationSearch: '?room=D3F3R1',
      WebSocketImpl: MockWS,
      onFetch: router.handler,
      onSpinToIndex: () =>
        new Promise((resolve) => {
          resolveSpin = resolve;
        }),
    });
    await new Promise((r) => setTimeout(r, 25));

    const ws = MockWS.instances[0];
    ws.triggerOpen();
    const join = ws.sentFrames.find((f) => f.event === 'phx_join');
    ws.triggerMessage({ topic: join.topic, event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } });

    // 1. Start spin #1 -> mid-spin filters_updated arrives for Series only
    const spin1 = { spinId: 'spin-1', id: '001', selected: items[0], winnerIndex: 0, sliceIds: ['001', '002'], startedAt: 1000 };
    roomObj = { ...roomObj, version: 2, activeSpin: spin1 };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'spin_started',
        payload: {
          code: 'D3F3R1',
          version: 2,
          spin: spin1,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    guestHarness.resetSetSlicesCalls();

    const seriesFilters = { pool: 'series', types: ['tv'], tiers: ['essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' };
    roomObj = { ...roomObj, version: 3, filters: seriesFilters };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'filters_updated',
        payload: {
          code: 'D3F3R1',
          version: 3,
          filters: seriesFilters,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    // Must NOT call wheel.setSlices mid-spin (deferred until spin settles)
    assert.equal(guestHarness.getSetSlicesCalls(), 0);
    assert.equal(guestHarness.byId.get('eligible-count').textContent, '1 Curated Titles');

    // Finish spin #1 normally -> opens winner modal AND applies deferred filter redraw
    resolveSpin({ index: 0, item: items[0] });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(guestHarness.byId.get('winner-modal').open, true);
    assert.ok(guestHarness.getSetSlicesCalls() >= 1);
    assert.deepEqual(guestHarness.getWheelSlices().map((s) => s.id), ['002']);

    await guestHarness.byId.get('winner-close-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 10));

    // 2. Spin #2 interrupted with { cancelled: true } -> does NOT pop winner modal and unlocks spinInFlight
    resolveSpin = null;
    const spin2 = { spinId: 'spin-2', id: '002', selected: items[1], winnerIndex: 0, sliceIds: ['002'], startedAt: 2000 };
    roomObj = { ...roomObj, version: 4, activeSpin: spin2 };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'spin_started',
        payload: {
          code: 'D3F3R1',
          version: 4,
          spin: spin2,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    resolveSpin({ index: 0, item: items[1], cancelled: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(guestHarness.byId.get('winner-modal').open, false);

    // Since spinInFlight is unlocked, an immediate filters_updated redraws wheel.setSlices right away
    guestHarness.resetSetSlicesCalls();
    const allFilters = { pool: 'all', types: ['movie', 'tv'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' };
    roomObj = { ...roomObj, version: 5, filters: allFilters };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'filters_updated',
        payload: {
          code: 'D3F3R1',
          version: 5,
          filters: allFilters,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(guestHarness.getSetSlicesCalls(), 1);
  });

  it('ignores spoofed Watch Room broadcasts that diverge from GET /api/rooms/:code, clamps presence names, and gates AI/Recs/Rooms to Email auth', async () => {
    const items = [
      { id: '001', title: 'Server Truth Alpha', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'A.' },
      { id: '002', title: 'Spoofed Series Beta', year: '2021', language: 'English', type: 'tv', tier: 'essential', subcategory: 'Drama', synopsis: 'B.' },
    ];
    const MockWS = createMockWebSocketClass();
    const serverTruthRoom = {
      code: 'S3C999',
      hostName: 'Director',
      topic: 'cr-room-s3c999-real',
      filters: { pool: 'movie', types: ['movie'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' },
      activeSpin: null,
      knockout: null,
      version: 1,
      createdAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
      isHost: false,
    };

    const guestRouter = createSupabaseApiRouter({
      items,
      subcategories: ['Sci-Fi', 'Drama'],
      initialAuthState: { authenticated: false, email: 'g@example.com', region: 'US', activeQueue: [], archived: [] },
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms/S3C999') {
          return { ok: true, status: 200, json: async () => ({ room: serverTruthRoom, serverNow: Date.now() }) };
        }
        return null;
      },
    });

    const guestHarness = bootApp({
      initialLocationSearch: '?room=S3C999',
      WebSocketImpl: MockWS,
      onFetch: guestRouter.handler,
    });
    await new Promise((r) => setTimeout(r, 25));

    const ws = MockWS.instances[0];
    ws.triggerOpen();
    const join = ws.sentFrames.find((f) => f.event === 'phx_join');
    ws.triggerMessage({ topic: join.topic, event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } });

    // Presence member name with >24 chars and control chars is clamped & sanitized
    ws.triggerMessage({
      topic: join.topic,
      event: 'presence_state',
      payload: {
        badViewer: { metas: [{ phx_ref: 'x1', name: 'VeryLongSpoofedViewer\nNameBeyond24Chars!!', isHost: false, role: 'guest' }] },
      },
    });
    assert.match(guestHarness.byId.get('room-modal-members-list').children[0].textContent, /VeryLongSpoofedViewer N/);
    assert.equal(guestHarness.byId.get('room-modal-members-list').children[0].textContent.includes('\n'), false);

    // Spoofed spin_started, filters_updated, knockout_updated, room_closed must ALL be rejected when server GET differs
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'spin_started',
        payload: { code: 'S3C999', spin: { spinId: 'fake-spin', id: '002', selected: items[1], winnerIndex: 0 } },
      },
    });
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'filters_updated',
        payload: { code: 'S3C999', filters: { pool: 'series', types: ['tv'], tiers: ['essential'], subcategory: 'all', decade: 'all', language: 'all', search: '' } },
      },
    });
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: {
        type: 'broadcast',
        event: 'knockout_updated',
        payload: { code: 'S3C999', action: 'round', knockout: { status: 'completed', order: items, pool: [items[1]], eliminated: [items[0]], champion: items[1] } },
      },
    });
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event: 'room_closed', payload: { code: 'S3C999' } },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(guestHarness.getSpinCalls(), 0);
    assert.equal(guestHarness.byId.get('winner-modal').open, false);
    assert.equal(guestHarness.byId.get('live-room-bar').hidden, false);
    assert.deepEqual(guestHarness.getWheelSlices().map((s) => s.id), ['001']);

    // Session ID user (non-Supabase Email) is gated from AI Mood Wheel, Recommendations submission, and Room creation,
    // and forced onto the Email login form with 8-char password signup validation
    const sessRouter = createSupabaseApiRouter({
      items,
      onCustomRoute: async ({ url }) => {
        if (url === '/api/sessions/me') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              authenticated: true,
              authMode: 'session',
              supabaseUser: null,
              session: { id: 'legacy-session', activeQueue: [], archived: [] },
              serverNow: Date.now(),
            }),
          };
        }
        return null;
      },
    });
    const sessHarness = bootApp({ onFetch: sessRouter.handler });
    await new Promise((r) => setTimeout(r, 25));

    await sessHarness.byId.get('mood-builder-btn').dispatch('click');
    assert.equal(sessHarness.byId.get('mood-modal').open, false);
    assert.equal(sessHarness.byId.get('session-modal').open, true);
    assert.equal(sessHarness.byId.get('session-auth-view').hidden, false);
    assert.match(sessHarness.byId.get('session-feedback').textContent, /Email/i);
    await sessHarness.byId.get('session-close-btn').dispatch('click');

    const createdRoom = await sessHarness.sandbox.CR.app.createRoom('SessionUser');
    assert.equal(createdRoom, null);
    assert.equal(sessRouter.fetchCalls.some((c) => c.url === '/api/rooms'), false);
    assert.equal(sessHarness.byId.get('session-modal').open, true);
    assert.equal(sessHarness.byId.get('session-auth-view').hidden, false);

    // 7-char email signup is rejected client-side before POST /api/supabase-auth/signup
    await sessHarness.byId.get('auth-tab-register').dispatch('click');
    sessHarness.byId.get('auth-email').value = 'newuser@example.com';
    sessHarness.byId.get('auth-password').value = 'short7!';
    sessHarness.byId.get('auth-password-confirm').value = 'short7!';
    await sessHarness.byId.get('session-auth-form').dispatch('submit');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sessRouter.fetchCalls.some((c) => c.url === '/api/supabase-auth/signup'), false);
    assert.match(sessHarness.byId.get('session-feedback').textContent, /8/);
  });

  it('resets Guest Knockout state even when room has previously settled activeSpin, hides private IDs/emails in Presence, and ignores peer host flags', async () => {
    const items = [
      { id: '001', title: 'KO Alpha', year: '2020', language: 'English', type: 'movie', tier: 'underrated', subcategory: 'Sci-Fi', synopsis: 'A.' },
      { id: '002', title: 'KO Beta', year: '2021', language: 'English', type: 'movie', tier: 'essential', subcategory: 'Sci-Fi', synopsis: 'B.' },
    ];
    const MockWS = createMockWebSocketClass();
    let truthRoom = {
      code: 'R3S3T1',
      hostName: 'Director',
      topic: 'cr-room-r3s3t1-live',
      filters: { pool: 'all', types: ['movie'], tiers: ['underrated', 'essential'], subcategory: 'all', decade: 'all', language: 'all', search: '', recommendedOnly: false, wheelMode: 'sample', wheelScope: 'all' },
      activeSpin: { spinId: 'spin-old', id: '001', selected: items[0], winnerIndex: 0, sliceIds: ['001', '002'], startedAt: 1000 },
      knockout: null,
      version: 1,
      createdAt: 500,
      expiresAt: Date.now() + 86_400_000,
      isHost: false,
    };

    const guestRouter = createSupabaseApiRouter({
      items,
      initialAuthState: { authenticated: true, email: 'privateviewer@example.com', region: 'US', activeQueue: [], archived: [] },
      onCustomRoute: async ({ url }) => {
        if (url === '/api/rooms/R3S3T1') {
          return { ok: true, status: 200, json: async () => ({ room: truthRoom, serverNow: Date.now() }) };
        }
        return null;
      },
    });

    const guestHarness = bootApp({
      initialLocationSearch: '?room=R3S3T1',
      WebSocketImpl: MockWS,
      onFetch: guestRouter.handler,
    });
    await new Promise((r) => setTimeout(r, 30));

    // Close the initial activeSpin winner modal so activeSpin is settled
    assert.equal(guestHarness.byId.get('winner-modal').open, true);
    await guestHarness.byId.get('winner-close-btn').dispatch('click');
    const spinsAfterSettle = guestHarness.getSpinCalls();

    const ws = MockWS.instances[0];
    ws.triggerOpen();
    const join = ws.sentFrames.find((f) => f.event === 'phx_join');
    ws.triggerMessage({ topic: join.topic, event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } });

    // 1. Unnamed signed-in viewer defaults Presence name to 'Guest' (never email local-part)
    // and peer-supplied isHost:true/role:'host' in presence_state does NOT display '(Host)' badge
    const trackFrame = ws.sentFrames.find((f) => f.event === 'presence' && f.payload?.event === 'track');
    assert.ok(trackFrame);
    assert.equal(trackFrame.payload.payload.name, 'Guest');
    assert.equal(String(trackFrame.payload.payload.name).includes('privateviewer'), false);

    ws.triggerMessage({
      topic: join.topic,
      event: 'presence_state',
      payload: {
        spoofPeer: { metas: [{ phx_ref: 's1', name: 'ViewerAttacker', isHost: true, role: 'host' }] },
      },
    });
    assert.equal(guestHarness.byId.get('room-modal-members-list').children[0].textContent, 'ViewerAttacker');

    // 2. Host starts Knockout -> Guest enters Contact Sheet -> Host resets Knockout (knockout: null while older activeSpin remains)
    // -> Guest must exit Contact Sheet back to normal wheel WITHOUT replaying spin-old
    const koStart = { status: 'active', round: 0, order: items, pool: items, eliminated: [], eliminatedIds: [], champion: null, championId: null, updatedAt: 2000 };
    truthRoom = { ...truthRoom, version: 2, knockout: koStart };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event: 'knockout_updated', payload: { code: 'R3S3T1', action: 'start', knockout: koStart } },
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(guestHarness.getLastStageView().view, 'contact');

    truthRoom = { ...truthRoom, version: 3, knockout: null };
    ws.triggerMessage({
      topic: join.topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event: 'knockout_updated', payload: { code: 'R3S3T1', action: 'reset', knockout: null } },
    });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(guestHarness.getLastStageView().view, 'filmstrip');
    assert.equal(guestHarness.getSpinCalls(), spinsAfterSettle);
  });

  it('supports active-account Email Update (confirmation-pending & immediate) and #message= / type=email_change hashes', async () => {
    // 1. Confirmation-pending update + immediate update from #session-email-update-form
    let updateMode = 'confirmation_required';
    const router = createSupabaseApiRouter({
      initialAuthState: {
        authenticated: true,
        email: 'before@example.com',
        region: 'US',
        activeQueue: [],
        archived: [],
      },
      onCustomRoute: async ({ url, body, auth }) => {
        if (url === '/api/supabase-auth/update-email') {
          const nextEmail = String(body?.email || '').trim().toLowerCase();
          if (updateMode === 'confirmation_required') {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                status: 'confirmation_required',
                authenticated: true,
                authMode: 'supabase',
                email: auth.email,
                pendingEmail: nextEmail,
                pendingEmailConfirmation: true,
                user: { id: 'user-1', email: auth.email },
                supabaseUser: { id: 'user-1', email: auth.email },
                region: auth.region,
                session: {
                  id: auth.email,
                  email: auth.email,
                  authProvider: 'supabase',
                  region: auth.region,
                  activeQueue: auth.activeQueue,
                  archived: auth.archived,
                },
                message: `Confirmation sent to ${nextEmail}. Check your email inbox(es) to finish updating.`,
                serverNow: Date.now(),
              }),
            };
          }
          auth.email = nextEmail;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'updated',
              authenticated: true,
              authMode: 'supabase',
              email: nextEmail,
              pendingEmail: '',
              pendingEmailConfirmation: false,
              user: { id: 'user-1', email: nextEmail },
              supabaseUser: { id: 'user-1', email: nextEmail },
              region: auth.region,
              session: {
                id: nextEmail,
                email: nextEmail,
                authProvider: 'supabase',
                region: auth.region,
                activeQueue: auth.activeQueue,
                archived: auth.archived,
              },
              message: `Account email updated to ${nextEmail}.`,
              serverNow: Date.now(),
            }),
          };
        }
        return null;
      },
    });

    const app = bootApp({ onFetch: router.handler });
    await new Promise((r) => setTimeout(r, 25));

    await app.byId.get('session-btn').dispatch('click');
    assert.equal(app.byId.get('session-email-update-form').hidden, false);

    app.byId.get('session-update-email').value = 'pending-next@example.com';
    await app.byId.get('session-email-update-form').dispatch('submit');
    assert.ok(router.fetchCalls.some((c) => c.url === '/api/supabase-auth/update-email'));
    assert.equal(app.byId.get('active-session-id-label').textContent, 'before@example.com');
    assert.match(app.byId.get('session-feedback').textContent, /pending-next@example\.com/);
    assert.equal(app.byId.get('session-update-email-hint').hidden, false);

    updateMode = 'updated';
    app.byId.get('session-update-email').value = 'final-new@example.com';
    await app.byId.get('session-email-update-form').dispatch('submit');
    assert.equal(app.byId.get('active-session-id-label').textContent, 'final-new@example.com');
    assert.equal(app.byId.get('session-update-email-hint').hidden, true);
    assert.equal(app.byId.get('session-update-email').value, '');

    // 2. #message= first-step confirmation hash scrubs hash and displays toast without logging out
    const msgRouter = createSupabaseApiRouter({
      initialAuthState: { authenticated: true, email: 'before@example.com', region: 'US', activeQueue: [], archived: [] },
    });
    const msgHarness = bootApp({
      initialLocationHash: '#message=Confirmation+link+accepted.+Please+proceed+to+confirm+link+sent+to+the+other+email',
      onFetch: msgRouter.handler,
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(msgHarness.sandbox.location.hash, '');
    assert.match(msgHarness.byId.get('toast-banner').textContent, /Confirmation link accepted/);
    assert.equal(msgHarness.byId.get('toast-banner').hidden, false);

    // 3. #access_token=...&type=email_change completes email update & notifies cleanly
    const completeRouter = createSupabaseApiRouter({
      initialAuthState: { authenticated: false, email: 'confirmed-change@example.com', region: 'US', activeQueue: [], archived: [] },
    });
    const completeHarness = bootApp({
      initialLocationHash: '#access_token=ec-tok&refresh_token=ec-ref&expires_in=3600&type=email_change',
      onFetch: completeRouter.handler,
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(completeHarness.sandbox.location.hash, '');
    assert.equal(completeHarness.sandbox.CR.app.getSessionState().supabaseUser.email, 'confirmed-change@example.com');
    assert.match(completeHarness.byId.get('toast-banner').textContent, /Email change confirmed/i);

    // 4. Private Session ID accounts keep #session-email-update-form hidden
    const privApp = bootApp({
      onFetch: async (url) => {
        if (url === '/api/config') {
          return { ok: true, status: 200, json: async () => ({ supabaseConfigured: true, supabaseUrl: 'https://proj.supabase.co', realtimeWsUrl: 'wss://proj.supabase.co/realtime/v1/websocket', supabasePublishableKey: 'sb_pub' }) };
        }
        if (url === '/api/catalog') {
          return { ok: true, status: 200, json: async () => ({ items: [], recommendedItems: [], parts: [], subcategories: [], recommendationsMeta: { quota: 5 } }) };
        }
        if (url === '/api/recommendations') {
          return { ok: true, status: 200, json: async () => ({ pending: [], active: [], suppressedCatalogIds: [], retired: [], quota: 5, serverNow: Date.now() }) };
        }
        if (url === '/api/sessions/me') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              authenticated: true,
              authMode: 'session',
              supabaseUser: null,
              session: { id: 'noir-01', activeQueue: [], archived: [] },
              serverNow: Date.now(),
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    await privApp.byId.get('session-btn').dispatch('click');
    assert.equal(privApp.byId.get('session-email-update-form').hidden, true);
  });

  it('shows Continue with Google button in Email mode, initiates PKCE redirect, and completes ?code= callbacks', async () => {
    const router = createSupabaseApiRouter({
      initialAuthState: { authenticated: false, email: 'gmail.user@gmail.com', region: 'US', activeQueue: [], archived: [] },
      onCustomRoute: async ({ url, body, auth }) => {
        if (url === '/api/supabase-auth/oauth/callback') {
          auth.authenticated = true;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              authenticated: true,
              authMode: 'supabase',
              user: { id: 'u-google', email: auth.email },
              supabaseUser: { id: 'u-google', email: auth.email },
              serverNow: Date.now(),
            }),
          };
        }
        return null;
      },
    });

    // 1. Clicking Continue with Google navigates to /api/supabase-auth/oauth/google?redirectTo=...
    // and switching to Private Session ID hides the Google button cleanly.
    const app = bootApp({ onFetch: router.handler });
    await new Promise((r) => setTimeout(r, 25));

    await app.byId.get('session-btn').dispatch('click');
    assert.equal(app.byId.get('auth-oauth-panel').hidden, false);

    await app.byId.get('auth-method-session').dispatch('click');
    assert.equal(app.byId.get('auth-oauth-panel').hidden, true);

    await app.byId.get('auth-method-email').dispatch('click');
    assert.equal(app.byId.get('auth-oauth-panel').hidden, false);

    await app.byId.get('auth-google-btn').dispatch('click');
    assert.equal(
      app.sandbox.location.href,
      '/api/supabase-auth/oauth/google?redirectTo=http%3A%2F%2F127.0.0.1%3A3000%2F',
    );

    // 2. Callback with ?code=...&suggest=1 exchanges PKCE code, strips ?code= while preserving ?suggest=1, and signs in
    const cbApp = bootApp({
      initialLocationSearch: '?code=google-pkce-code-99&suggest=1',
      onFetch: router.handler,
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(router.fetchCalls.some((c) => c.url === '/api/supabase-auth/oauth/callback' && c.body?.code === 'google-pkce-code-99'));
    assert.equal(cbApp.sandbox.location.search, '?suggest=1');
    assert.equal(cbApp.sandbox.CR.app.getSessionState().supabaseUser.email, 'gmail.user@gmail.com');
    assert.match(cbApp.byId.get('toast-banner').textContent, /Signed in with Google/i);

    // 3. Query error (?error=access_denied&error_description=...) scrubs query params and shows toast cleanly
    const errApp = bootApp({
      initialLocationSearch: '?error=access_denied&error_description=Google+sign-in+was+cancelled',
      onFetch: router.handler,
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(errApp.sandbox.location.search, '');
    assert.match(errApp.byId.get('toast-banner').textContent, /Google sign-in was cancelled/);
  });
});
