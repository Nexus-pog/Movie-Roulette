(function initCinemaSelector(global) {
  'use strict';

  const DEFAULT_VIEWPORT_W = 620;
  const CONTACT_HOP_COUNT = 9;

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function wrapIndex(index, len) {
    if (!len) return -1;
    return ((index % len) + len) % len;
  }

  function easeOutQuart(t) {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 4);
  }

  function formatFrameCode(item, fallbackIdx) {
    const raw = item && item.id != null ? String(item.id) : String(fallbackIdx + 1);
    const digits = raw.replace(/\D+/g, '');
    return (digits || String(fallbackIdx + 1)).padStart(3, '0');
  }

  function formatSubtitle(item) {
    if (!item) return '';
    const bits = [];
    if (item.language) bits.push(item.language);
    if (item.subcategory) bits.push(item.subcategory);
    else if (item.genre) bits.push(item.genre);
    if (bits.length === 0 && item.type) {
      bits.push(String(item.type).toUpperCase());
    }
    return bits.join(' · ') || 'Curated Pick';
  }

  function findEl(root, id) {
    if (root && typeof root.querySelector === 'function') {
      const inside = root.querySelector(`#${id}`);
      if (inside) return inside;
    }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      return document.getElementById(id);
    }
    return null;
  }

  function clearChildren(node) {
    if (!node) return;
    if (typeof node.replaceChildren === 'function') {
      node.replaceChildren();
    } else if (typeof node.removeChild === 'function' && 'firstChild' in node) {
      while (node.firstChild) {
        node.removeChild(node.firstChild);
      }
    } else if ('innerHTML' in node) {
      node.innerHTML = '';
    }
  }

  function appendNodes(parent, ...nodes) {
    if (!parent) return;
    if (typeof parent.append === 'function') {
      parent.append(...nodes);
    } else if (typeof parent.appendChild === 'function') {
      nodes.forEach((n) => parent.appendChild(n));
    }
  }

  function setText(el, text) {
    if (el) el.textContent = text == null ? '' : String(text);
  }

  function createFilmCardElement(onInspectCard) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'film-frame';

    const top = document.createElement('div');
    top.className = 'film-frame-top';
    const numEl = document.createElement('span');
    numEl.className = 'film-frame-num';
    const yearEl = document.createElement('span');
    yearEl.className = 'film-frame-year';
    appendNodes(top, numEl, yearEl);

    const titleEl = document.createElement('div');
    titleEl.className = 'film-frame-title';

    const foot = document.createElement('div');
    foot.className = 'film-frame-foot';
    const subEl = document.createElement('span');
    subEl.className = 'film-frame-sub';
    const badgeEl = document.createElement('span');
    badgeEl.className = 'film-frame-badge';
    appendNodes(foot, subEl, badgeEl);

    appendNodes(card, top, titleEl, foot);

    card._parts = { numEl, yearEl, titleEl, subEl, badgeEl };
    card._crSliceIndex = -1;

    card.addEventListener('pointerenter', () => {
      onInspectCard(card._crSliceIndex, false);
    });
    card.addEventListener('click', () => {
      onInspectCard(card._crSliceIndex, true);
    });

    return card;
  }

  function populateFilmCard(card, item, sliceIdx, isSingle) {
    if (!card || !card._parts) return;
    const { numEl, yearEl, titleEl, subEl, badgeEl } = card._parts;
    card._crSliceIndex = sliceIdx;
    card.dataset.index = String(sliceIdx);
    card.dataset.id = item && item.id != null ? String(item.id) : String(sliceIdx);
    setText(numEl, `#${formatFrameCode(item, sliceIdx)}`);
    setText(yearEl, item && item.year ? String(item.year) : '—');
    setText(titleEl, item && item.title ? String(item.title) : 'Untitled');
    setText(subEl, formatSubtitle(item));

    const tierLabel = item && item.type === 'series'
      ? 'SERIES'
      : item && item.tier
        ? String(item.tier).toUpperCase().slice(0, 10)
        : '';
    setText(badgeEl, tierLabel);
    badgeEl.hidden = !tierLabel;

    card.classList.toggle('is-locked-single', Boolean(isSingle));
  }

  function createEmptyFrameElement() {
    const empty = document.createElement('div');
    empty.className = 'film-frame film-frame-empty';
    const title = document.createElement('div');
    title.className = 'film-frame-title';
    setText(title, 'No matching titles');
    const sub = document.createElement('div');
    sub.className = 'film-frame-sub';
    setText(sub, 'Broaden filters or reset pool to load film frames');
    appendNodes(empty, title, sub);
    return empty;
  }

  function createContactCardElement(item, proofIdx, isElim, isChamp, onHoverItem) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'contact-card';
    if (isElim) tile.classList.add('is-eliminated');
    if (isChamp) tile.classList.add('is-champion');
    tile.dataset.id = item && item.id != null ? String(item.id) : String(proofIdx);
    tile.dataset.proof = String(proofIdx);

    const head = document.createElement('div');
    head.className = 'contact-card-head';
    const slotEl = document.createElement('span');
    slotEl.className = 'contact-card-proof';
    setText(slotEl, `P${String(proofIdx + 1).padStart(2, '0')} · #${formatFrameCode(item, proofIdx)}`);
    const statusEl = document.createElement('span');
    statusEl.className = 'contact-card-status';
    setText(statusEl, isChamp ? 'CHAMPION' : isElim ? 'OUT' : item && item.year ? String(item.year) : 'READY');
    appendNodes(head, slotEl, statusEl);

    const titleEl = document.createElement('div');
    titleEl.className = 'contact-card-title';
    setText(titleEl, item && item.title ? String(item.title) : 'Untitled');

    const subEl = document.createElement('div');
    subEl.className = 'contact-card-sub';
    setText(subEl, formatSubtitle(item));

    appendNodes(tile, head, titleEl, subEl);

    tile.addEventListener('pointerenter', () => onHoverItem(item, proofIdx));
    tile.addEventListener('click', () => onHoverItem(item, proofIdx));
    return tile;
  }

  function createWheel(stageRoot, options = {}) {
    const onTick = typeof options.onTick === 'function' ? options.onTick : () => {};
    const onHover = typeof options.onHover === 'function' ? options.onHover : () => {};
    const onClapper = typeof options.onClapper === 'function' ? options.onClapper : () => {};
    const onSpinStateChange = typeof options.onSpinStateChange === 'function' ? options.onSpinStateChange : () => {};

    const filmstripHousing = findEl(stageRoot, 'filmstrip-housing');
    const filmstripViewport = findEl(stageRoot, 'filmstrip-viewport');
    const filmstripTrack = findEl(stageRoot, 'filmstrip-track');
    const reticleEl = findEl(stageRoot, 'wheel-pointer');

    const contactHousing = findEl(stageRoot, 'contact-housing');
    const contactLoupe = findEl(stageRoot, 'contact-loupe');
    const contactGrid = findEl(stageRoot, 'contact-grid');

    let slices = [];
    let stageView = 'filmstrip';
    let contactPayload = { bracket: [], eliminatedIds: new Set(), championId: null };

    let virtualIndex = 0;
    let lastReportedIndex = -1;
    let activeCardPool = [];
    let lastRenderedSlotStart = null;
    let lastRenderedSlotEnd = null;
    let lastRenderedSliceSig = '';

    let spinning = false;
    let rafId = null;
    let contactTimerIds = [];
    let clapperResetTimer = null;
    let activeSpinResolve = null;

    function getViewportWidth() {
      const measured = (filmstripViewport && filmstripViewport.clientWidth)
        || (stageRoot && stageRoot.clientWidth)
        || 0;
      return measured > 0 ? measured : DEFAULT_VIEWPORT_W;
    }

    function getCardMetrics() {
      const vw = getViewportWidth();
      if (vw < 440) {
        return { viewportW: vw, cardW: 152, gap: 10, step: 162 };
      }
      return { viewportW: vw, cardW: 172, gap: 12, step: 184 };
    }

    function getHalfWindow(viewportW, step) {
      return clamp(Math.ceil(viewportW / step / 2) + 2, 3, 6);
    }

    function clearTimers() {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
      while (contactTimerIds.length > 0) {
        clearTimeout(contactTimerIds.pop());
      }
      if (clapperResetTimer !== null) {
        clearTimeout(clapperResetTimer);
        clapperResetTimer = null;
      }
      if (activeSpinResolve) {
        const resolvePending = activeSpinResolve;
        activeSpinResolve = null;
        resolvePending();
      }
    }

    function pulseReticle(kickDeg) {
      onClapper(kickDeg);
      if (reticleEl) {
        reticleEl.classList.toggle('is-ticking', kickDeg !== 0);
      }
      if (clapperResetTimer !== null) clearTimeout(clapperResetTimer);
      if (kickDeg !== 0) {
        clapperResetTimer = setTimeout(() => {
          clapperResetTimer = null;
          onClapper(0);
          if (reticleEl) reticleEl.classList.remove('is-ticking');
        }, 70);
      }
    }

    function inspectCard(sliceIdx) {
      if (spinning || sliceIdx < 0 || sliceIdx >= slices.length) return;
      onHover(slices[sliceIdx], sliceIdx);
    }

    function handleViewportLeave() {
      if (!spinning) onHover(null);
    }

    if (filmstripTrack) {
      filmstripTrack.addEventListener('pointerleave', handleViewportLeave);
    }
    if (contactGrid) {
      contactGrid.addEventListener('pointerleave', handleViewportLeave);
    }

    function getActiveSliceIndex() {
      if (slices.length === 0) return -1;
      return wrapIndex(Math.round(virtualIndex), slices.length);
    }

    function renderFilmstrip() {
      if (!filmstripTrack) return;
      const n = slices.length;
      const { viewportW, cardW, step } = getCardMetrics();
      const baseX = Math.round((viewportW - cardW) / 2);

      if (n === 0) {
        activeCardPool = [];
        lastRenderedSlotStart = null;
        lastRenderedSlotEnd = null;
        clearChildren(filmstripTrack);
        const empty = createEmptyFrameElement();
        empty.style.width = `${cardW}px`;
        empty.style.transform = `translate3d(${baseX}px, 0, 0)`;
        appendNodes(filmstripTrack, empty);
        return;
      }

      if (n === 1) {
        activeCardPool = [];
        lastRenderedSlotStart = null;
        lastRenderedSlotEnd = null;
        clearChildren(filmstripTrack);
        const card = createFilmCardElement(inspectCard);
        populateFilmCard(card, slices[0], 0, true);
        card.style.width = `${cardW}px`;
        card.style.transform = `translate3d(${baseX}px, 0, 0)`;
        card.classList.add('is-center');
        appendNodes(filmstripTrack, card);
        return;
      }

      const halfWin = getHalfWindow(viewportW, step);
      const neededPool = halfWin * 2 + 1;
      const sliceSig = `${n}:${slices[0] && slices[0].id}:${slices[n - 1] && slices[n - 1].id}`;

      if (activeCardPool.length !== neededPool || filmstripTrack.children.length !== neededPool) {
        clearChildren(filmstripTrack);
        activeCardPool = [];
        for (let i = 0; i < neededPool; i += 1) {
          const el = createFilmCardElement(inspectCard);
          activeCardPool.push(el);
          appendNodes(filmstripTrack, el);
        }
        lastRenderedSlotStart = null;
        lastRenderedSlotEnd = null;
      }

      const centerSlot = Math.round(virtualIndex);
      const slotStart = centerSlot - halfWin;
      const slotEnd = centerSlot + halfWin;
      const needsContentSync = sliceSig !== lastRenderedSliceSig || lastRenderedSlotStart === null;

      for (let slot = slotStart; slot <= slotEnd; slot += 1) {
        const poolIdx = wrapIndex(slot, neededPool);
        const card = activeCardPool[poolIdx];
        const x = baseX + (slot - virtualIndex) * step;
        const dist = Math.abs(slot - virtualIndex);

        if (needsContentSync || slot < lastRenderedSlotStart || slot > lastRenderedSlotEnd || Number(card.dataset.slot) !== slot) {
          const sliceIdx = wrapIndex(slot, n);
          populateFilmCard(card, slices[sliceIdx], sliceIdx, false);
          card.dataset.slot = String(slot);
        }

        card.style.width = `${cardW}px`;
        card.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
        card.classList.toggle('is-center', dist < 0.45);
        card.classList.toggle('is-near', dist >= 0.45 && dist < 1.35);
      }

      lastRenderedSlotStart = slotStart;
      lastRenderedSlotEnd = slotEnd;
      lastRenderedSliceSig = sliceSig;
    }

    function positionLoupeOver(tileEl) {
      if (!contactLoupe) return;
      if (!tileEl) {
        contactLoupe.style.opacity = '0';
        return;
      }
      const host = contactLoupe.parentElement || contactLoupe.parentNode || contactHousing;
      if (!host || typeof host.getBoundingClientRect !== 'function' || typeof tileEl.getBoundingClientRect !== 'function') {
        return;
      }
      const hostRect = host.getBoundingClientRect();
      const tileRect = tileEl.getBoundingClientRect();
      const left = Math.round(tileRect.left - hostRect.left);
      const top = Math.round(tileRect.top - hostRect.top);
      contactLoupe.style.opacity = '1';
      contactLoupe.style.width = `${Math.round(tileRect.width)}px`;
      contactLoupe.style.height = `${Math.round(tileRect.height)}px`;
      contactLoupe.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }

    function renderContactSheet() {
      if (!contactGrid) return;
      clearChildren(contactGrid);
      const bracket = Array.isArray(contactPayload.bracket) && contactPayload.bracket.length > 0
        ? contactPayload.bracket
        : slices;
      const elimSet = contactPayload.eliminatedIds;
      const champId = contactPayload.championId;

      let championTile = null;
      bracket.forEach((item, idx) => {
        const itemId = item && item.id != null ? String(item.id) : String(idx);
        const isElim = elimSet.has(itemId);
        const isChamp = champId !== null && champId === itemId;
        const tile = createContactCardElement(item, idx, isElim, isChamp, (hovered) => {
          if (!spinning) onHover(hovered);
        });
        appendNodes(contactGrid, tile);
        if (isChamp) championTile = tile;
      });

      if (championTile) {
        positionLoupeOver(championTile);
      } else if (!spinning && contactLoupe) {
        contactLoupe.style.opacity = '0';
      }
    }

    function applyViewVisibility() {
      const isContact = stageView === 'contact';
      if (filmstripHousing) filmstripHousing.hidden = isContact;
      if (contactHousing) contactHousing.hidden = !isContact;
      if (stageRoot && stageRoot.classList) {
        stageRoot.classList.toggle('is-contact-mode', isContact);
        stageRoot.classList.toggle('is-filmstrip-mode', !isContact);
      }
    }

    function syncActiveReporting() {
      const idx = getActiveSliceIndex();
      if (idx !== -1 && idx !== lastReportedIndex) {
        lastReportedIndex = idx;
        onTick(slices[idx], idx);
      }
    }

    function setSlices(nextSlices) {
      const wasSpinning = spinning;
      spinning = false;
      clearTimers();
      if (wasSpinning) {
        onSpinStateChange(false);
      }

      slices = Array.isArray(nextSlices) ? nextSlices.filter(Boolean) : [];
      if (slices.length === 0) {
        virtualIndex = 0;
        lastReportedIndex = -1;
      } else {
        virtualIndex = wrapIndex(Math.round(virtualIndex), slices.length);
        lastReportedIndex = -1;
      }

      renderFilmstrip();
      if (stageView === 'contact') {
        renderContactSheet();
      }
      syncActiveReporting();
    }

    function setStageView(nextView, payload = {}) {
      const normalized = nextView === 'contact' ? 'contact' : 'filmstrip';
      const rawElim = payload && payload.eliminatedIds ? payload.eliminatedIds : [];
      const elimIds = new Set(Array.from(rawElim, (id) => String(id)));

      stageView = normalized;
      contactPayload = {
        bracket: Array.isArray(payload && payload.bracket) ? payload.bracket.slice() : slices.slice(),
        eliminatedIds: elimIds,
        championId: payload && payload.championId != null ? String(payload.championId) : null,
      };

      if (typeof global.addEventListener === 'function') {
      global.addEventListener('resize', resize);
    }

    applyViewVisibility();
      if (stageView === 'contact') {
        renderContactSheet();
      } else {
        renderFilmstrip();
      }
    }

    function spinFilmstripToIndex(targetIndex) {
      return new Promise((resolve) => {
        const n = slices.length;
        const safeTarget = wrapIndex(targetIndex, n);
        const targetItem = slices[safeTarget];

        clearTimers();
        spinning = true;
        onSpinStateChange(true);

        let settled = false;
        function settleSpin(result) {
          if (settled) return;
          settled = true;
          if (activeSpinResolve === cancelCurrentSpin) {
            activeSpinResolve = null;
          }
          resolve(result);
        }
        function cancelCurrentSpin() {
          const currentIndex = getActiveSliceIndex();
          const currentItem = currentIndex >= 0 ? slices[currentIndex] : null;
          settleSpin({ index: currentIndex, item: currentItem, cancelled: true });
        }
        activeSpinResolve = cancelCurrentSpin;

        const currentIdx = getActiveSliceIndex();
        const normalizedStart = wrapIndex(currentIdx < 0 ? 0 : currentIdx, n);
        virtualIndex = normalizedStart;

        let forwardDelta = wrapIndex(safeTarget - normalizedStart, n);
        if (n === 1) {
          forwardDelta = 0;
        } else if (n <= 80) {
          while (forwardDelta < 42) {
            forwardDelta += n;
          }
        } else if (forwardDelta < 42) {
          forwardDelta += n;
        }

        const startVirtual = normalizedStart;
        const finalVirtual = startVirtual + forwardDelta;
        const duration = n === 1 ? 420 : n > 120 ? 3200 : 2850;
        const startTime = typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
        let lastSlot = Math.round(startVirtual);

        function step(now) {
          if (!spinning || settled) {
            cancelCurrentSpin();
            return;
          }
          const ts = typeof now === 'number' ? now : Date.now();
          const t = clamp((ts - startTime) / duration, 0, 1);

          if (n === 1) {
            const singleBounce = Math.sin(t * Math.PI) * -0.14 * (1 - t);
            virtualIndex = singleBounce;
          } else {
            const recoil = t < 0.07 ? Math.sin((t / 0.07) * Math.PI) * -0.32 : 0;
            virtualIndex = startVirtual + forwardDelta * easeOutQuart(t) + recoil;
          }

          renderFilmstrip();

          const currentSlot = Math.round(virtualIndex);
          if (currentSlot !== lastSlot) {
            lastSlot = currentSlot;
            const activeIdx = wrapIndex(currentSlot, n);
            if (activeIdx !== lastReportedIndex) {
              lastReportedIndex = activeIdx;
              onTick(slices[activeIdx], activeIdx);
            }
            const speedKick = t < 0.65 ? -10 : -6;
            pulseReticle(speedKick);
          }

          if (t < 1) {
            rafId = requestAnimationFrame(step);
          } else {
            rafId = null;
            virtualIndex = wrapIndex(finalVirtual, n);
            lastRenderedSlotStart = null;
            renderFilmstrip();
            if (lastReportedIndex !== safeTarget) {
              lastReportedIndex = safeTarget;
              onTick(targetItem, safeTarget);
            }
            pulseReticle(0);
            spinning = false;
            onSpinStateChange(false);
            settleSpin({ index: safeTarget, item: targetItem });
          }
        }

        rafId = requestAnimationFrame(step);
      });
    }

    function spinContactToIndex(targetIndex) {
      return new Promise((resolve) => {
        const n = slices.length;
        const safeTarget = wrapIndex(targetIndex, n);
        const targetItem = slices[safeTarget];
        const targetId = targetItem && targetItem.id != null ? String(targetItem.id) : String(safeTarget);

        clearTimers();
        if (!contactGrid || contactGrid.children.length === 0) {
          renderContactSheet();
        }

        const allTiles = contactGrid ? Array.from(contactGrid.children) : [];
        const aliveTiles = allTiles.filter((tile) => {
          const isElimClass = tile.classList && tile.classList.contains('is-eliminated');
          const isElimId = contactPayload.eliminatedIds.has(String(tile.dataset.id));
          return !isElimClass && !isElimId;
        });

        const destinationTile = aliveTiles.find((tile) => String(tile.dataset.id) === targetId)
          || aliveTiles[wrapIndex(safeTarget, aliveTiles.length)]
          || allTiles[wrapIndex(safeTarget, allTiles.length)]
          || null;

        if (!destinationTile || aliveTiles.length === 0) {
          spinning = false;
          onTick(targetItem, safeTarget);
          onSpinStateChange(false);
          resolve({ index: safeTarget, item: targetItem });
          return;
        }

        const hops = [];
        const totalHops = aliveTiles.length === 1 ? 2 : CONTACT_HOP_COUNT;
        let prevIdx = -1;
        for (let stepIdx = 0; stepIdx < totalHops - 1; stepIdx += 1) {
          let pickIdx = stepIdx % aliveTiles.length;
          if (aliveTiles.length > 1 && pickIdx === prevIdx) {
            pickIdx = (pickIdx + 1) % aliveTiles.length;
          }
          if (stepIdx === totalHops - 2 && aliveTiles.length > 1 && aliveTiles[pickIdx] === destinationTile) {
            pickIdx = (pickIdx + 1) % aliveTiles.length;
          }
          prevIdx = pickIdx;
          hops.push(aliveTiles[pickIdx]);
        }
        hops.push(destinationTile);

        spinning = true;
        onSpinStateChange(true);

        let settled = false;
        function settleSpin(result) {
          if (settled) return;
          settled = true;
          if (activeSpinResolve === cancelCurrentSpin) {
            activeSpinResolve = null;
          }
          resolve(result);
        }
        function cancelCurrentSpin() {
          const currentIndex = getActiveSliceIndex();
          const currentItem = currentIndex >= 0 ? slices[currentIndex] : null;
          settleSpin({ index: currentIndex, item: currentItem, cancelled: true });
        }
        activeSpinResolve = cancelCurrentSpin;

        let cursor = 0;
        function runHop() {
          if (!spinning || settled) {
            cancelCurrentSpin();
            return;
          }
          const tile = hops[cursor];
          allTiles.forEach((node) => node.classList && node.classList.remove('is-loupe-target'));
          if (tile.classList) tile.classList.add('is-loupe-target');
          positionLoupeOver(tile);

          const tileId = String(tile.dataset.id);
          const matchedSliceIdx = slices.findIndex((item) => item && String(item.id) === tileId);
          const reportedIdx = matchedSliceIdx >= 0 ? matchedSliceIdx : safeTarget;
          const reportedItem = slices[reportedIdx] || targetItem;
          lastReportedIndex = reportedIdx;
          onTick(reportedItem, reportedIdx);
          pulseReticle(cursor === hops.length - 1 ? 0 : -6);

          cursor += 1;
          if (cursor < hops.length) {
            const delayMs = aliveTiles.length === 1
              ? 80
              : Math.round(36 + Math.pow(cursor / hops.length, 2) * 140);
            const tid = setTimeout(runHop, delayMs);
            contactTimerIds.push(tid);
          } else {
            const settleTid = setTimeout(() => {
              if (!spinning || settled) {
                cancelCurrentSpin();
                return;
              }
              virtualIndex = safeTarget;
              lastReportedIndex = safeTarget;
              onTick(targetItem, safeTarget);
              spinning = false;
              onSpinStateChange(false);
              settleSpin({ index: safeTarget, item: targetItem });
            }, 130);
            contactTimerIds.push(settleTid);
          }
        }

        const startTid = setTimeout(runHop, 20);
        contactTimerIds.push(startTid);
      });
    }

    function spinToIndex(targetIndex) {
      if (slices.length === 0) return Promise.resolve(null);
      if (stageView === 'contact') {
        return spinContactToIndex(targetIndex);
      }
      return spinFilmstripToIndex(targetIndex);
    }

    function nudgeSettle() {
      if (spinning || slices.length === 0) return;
      virtualIndex = wrapIndex(Math.round(virtualIndex), slices.length);
      lastRenderedSlotStart = null;
      if (stageView === 'contact') {
        renderContactSheet();
      } else {
        renderFilmstrip();
      }
      syncActiveReporting();
    }

    function resize() {
      lastRenderedSlotStart = null;
      if (stageView === 'contact') {
        renderContactSheet();
      } else {
        renderFilmstrip();
      }
    }

    function refreshTheme() {
      if (stageView === 'contact') {
        renderContactSheet();
      } else {
        renderFilmstrip();
      }
    }

    if (typeof global.addEventListener === 'function') {
      global.addEventListener('resize', resize);
    }

    applyViewVisibility();

    return {
      setSlices,
      setStageView,
      spinToIndex,
      nudgeSettle,
      isSpinning: () => spinning,
      getActiveSlice: () => {
        const idx = getActiveSliceIndex();
        return idx >= 0 && idx < slices.length ? slices[idx] : null;
      },
      resize,
      refreshTheme,
    };
  }

  global.CR = global.CR || {};
  global.CR.createWheel = createWheel;
}(typeof window !== 'undefined' ? window : globalThis));
