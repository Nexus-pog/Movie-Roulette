import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function createDomMock() {
  const listenersByEl = new WeakMap();

  function makeEl(id = '', tagName = 'div') {
    const classSet = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      children,
      dataset: {},
      hidden: false,
      style: {
        _props: new Map(),
        setProperty(k, v) {
          this._props.set(k, v);
        },
      },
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
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === 'object') {
            n.parentNode = el;
            children.push(n);
          }
        }
      },
      get innerHTML() {
        return '';
      },
      set innerHTML(_v) {
        children.length = 0;
      },
      get clientWidth() {
        return id === 'filmstrip-viewport' ? 620 : 540;
      },
      getBoundingClientRect() {
        const idx = el.parentNode ? el.parentNode.children.indexOf(el) : 0;
        return {
          left: (Math.max(0, idx) % 3) * 170 + 12,
          top: Math.floor(Math.max(0, idx) / 3) * 90 + 12,
          width: 160,
          height: 82,
        };
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatch(type, evt = {}) {
        for (const fn of listeners.get(type) || []) {
          await fn({ preventDefault() {}, stopPropagation() {}, target: el, ...evt });
        }
      },
      querySelector(sel) {
        if (sel.startsWith('#')) {
          return registry.get(sel.slice(1)) || null;
        }
        return null;
      },
    };
    if (id) registry.set(id, el);
    listenersByEl.set(el, listeners);
    return el;
  }

  const registry = new Map();
  const stageRoot = makeEl('wheel-shell', 'div');
  const filmstripHousing = makeEl('filmstrip-housing', 'div');
  const filmstripViewport = makeEl('filmstrip-viewport', 'div');
  const filmstripTrack = makeEl('filmstrip-track', 'div');
  const contactHousing = makeEl('contact-housing', 'div');
  const contactLoupe = makeEl('contact-loupe', 'div');
  const contactGrid = makeEl('contact-grid', 'div');
  filmstripViewport.append(filmstripTrack);
  filmstripHousing.append(filmstripViewport);
  contactHousing.append(contactLoupe, contactGrid);
  stageRoot.append(filmstripHousing, contactHousing);

  let clockMs = 0;
  let rafQueue = [];

  const doc = {
    documentElement: makeEl('html', 'html'),
    getElementById: (id) => registry.get(id) || makeEl(id),
    createElement: (tag) => makeEl('', tag),
  };

  const sandbox = {
    Math,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Set,
    Map,
    Promise,
    Uint32Array,
    crypto: {
      getRandomValues: (arr) => arr.fill(0),
    },
    performance: { now: () => clockMs },
    requestAnimationFrame: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    document: doc,
    addEventListener: () => {},
  };
  sandbox.window = sandbox;

  const src = fs.readFileSync(path.resolve('public/wheel.js'), 'utf8');
  vm.runInNewContext(src, sandbox, { filename: 'public/wheel.js' });

  return {
    sandbox,
    stageRoot,
    registry,
    flushFrames(maxMs = 6000, stepMs = 250) {
      let guard = 0;
      while (rafQueue.length > 0 && clockMs <= maxMs && guard < 200) {
        guard += 1;
        clockMs += stepMs;
        const batch = rafQueue.splice(0, rafQueue.length);
        for (const fn of batch) fn(clockMs);
      }
    },
  };
}

describe('public/wheel.js Filmstrip & Darkroom Contact Sheet selector', () => {
  it('virtualizes large 750-title Full Pool slices cleanly and lands on exact spinToIndex target', async () => {
    const dom = createDomMock();
    const slices750 = Array.from({ length: 750 }, (_, i) => ({
      id: String(i + 1).padStart(3, '0'),
      title: `Film Number ${i + 1}`,
      year: String(1980 + (i % 45)),
      type: 'movie',
      tier: 'underrated',
      subcategory: 'Sci-Fi',
    }));

    let ticks = 0;
    let hovered = null;
    const spinStates = [];
    const selector = dom.sandbox.CR.createWheel(dom.stageRoot, {
      onTick() {
        ticks += 1;
      },
      onHover(item) {
        hovered = item;
      },
      onSpinStateChange(state) {
        spinStates.push(state);
      },
    });

    assert.equal(typeof selector.setStageView, 'function');
    selector.setSlices(slices750);

    // Must keep rendered DOM nodes tightly bounded (O(1) viewport virtualization), never 750 nodes!
    const trackEl = dom.registry.get('filmstrip-track');
    assert.ok(trackEl.children.length > 0 && trackEl.children.length <= 20);
    assert.equal(selector.getActiveSlice().id, '001');

    // Hovering a visible filmstrip frame emits onHover
    await trackEl.children[1].dispatch('pointerenter');
    assert.ok(hovered && hovered.id);

    // Spinning lands cleanly on exact target index with ticks and spin state transitions
    const spinPromise = selector.spinToIndex(312);
    assert.equal(selector.isSpinning(), true);
    dom.flushFrames(6000, 120);
    await spinPromise;

    assert.equal(selector.isSpinning(), false);
    assert.deepEqual(spinStates, [true, false]);
    assert.equal(selector.getActiveSlice().id, '313');
    assert.ok(ticks > 3);
  });

  it('switches cleanly to Darkroom Contact Sheet view for Knockout 5 and scans only alive contenders', async () => {
    const dom = createDomMock();
    const finalists = [
      { id: '001', title: 'Cure', year: '1997', type: 'movie' },
      { id: '002', title: 'Brick', year: '2005', type: 'movie' },
      { id: '003', title: 'River', year: '2023', type: 'movie' },
    ];
    const visitedIds = [];
    const selector = dom.sandbox.CR.createWheel(dom.stageRoot, {
      onTick(item) {
        if (item) visitedIds.push(item.id);
      },
    });

    selector.setStageView('contact', {
      bracket: finalists,
      eliminatedIds: ['002'],
      championId: null,
    });
    assert.equal(dom.registry.get('filmstrip-housing').hidden, true);
    assert.equal(dom.registry.get('contact-housing').hidden, false);

    const gridEl = dom.registry.get('contact-grid');
    assert.equal(gridEl.children.length, 3);
    assert.equal(gridEl.children[1].classList.contains('is-eliminated'), true);

    selector.setSlices([finalists[0], finalists[2]]);
    await selector.spinToIndex(1); // target is '003' among alive [001, 003]

    assert.equal(visitedIds.includes('002'), false);
    assert.equal(selector.getActiveSlice().id, '003');
  });

  it('resolves interrupted spinToIndex promises with cancelled:true on setSlices and overlapping spins', async () => {
    const dom = createDomMock();
    const spinStates = [];
    const selector = dom.sandbox.CR.createWheel(dom.stageRoot, {
      onSpinStateChange(state) {
        spinStates.push(state);
      },
    });
    const slices = [
      { id: '001', title: 'Alpha', year: '2020', type: 'movie' },
      { id: '002', title: 'Beta', year: '2021', type: 'movie' },
      { id: '003', title: 'Gamma', year: '2022', type: 'movie' },
    ];
    selector.setSlices(slices);

    // 1. Filmstrip spin interrupted by setSlices() resolves cleanly with cancelled:true
    const p1 = selector.spinToIndex(2);
    assert.equal(selector.isSpinning(), true);
    selector.setSlices([slices[0], slices[1]]);
    assert.equal(selector.isSpinning(), false);
    const res1 = await p1;
    assert.equal(res1.cancelled, true);
    assert.deepEqual(spinStates, [true, false]);

    // 2. Overlapping filmstrip spin resolves earlier promise cancelled:true and finishes second spin
    const pFirst = selector.spinToIndex(0);
    const pSecond = selector.spinToIndex(1);
    const resFirst = await pFirst;
    assert.equal(resFirst.cancelled, true);
    dom.flushFrames(6000, 250);
    const resSecond = await pSecond;
    assert.equal(Boolean(resSecond.cancelled), false);
    assert.equal(selector.getActiveSlice().id, '002');
    assert.equal(selector.isSpinning(), false);

    // 3. Contact-sheet spin interrupted by setSlices() resolves cancelled:true
    selector.setStageView('contact', { bracket: slices, eliminatedIds: [], championId: null });
    selector.setSlices(slices);
    const pContact = selector.spinToIndex(2);
    assert.equal(selector.isSpinning(), true);
    selector.setSlices([slices[0]]);
    assert.equal(selector.isSpinning(), false);
    const resContact = await pContact;
    assert.equal(resContact.cancelled, true);
  });
});
