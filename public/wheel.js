(function (global) {
  const TAU = Math.PI * 2;
  const POINTER_ANGLE = -Math.PI / 2;
  const WHEEL_FONT_STACK = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif';

  function easeOutQuint(t) {
    return 1 - Math.pow(1 - t, 5);
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function truncateLabel(text, maxLen = 26) {
    if (text.length <= maxLen) return text;
    return `${text.slice(0, maxLen - 1).trimEnd()}…`;
  }

  function getWheelPalette() {
    const isDark = document.documentElement?.dataset?.theme === 'dark';
    if (isDark) {
      return {
        slices: ['#1c1c1e', '#262629'],
        bezelFill: '#2c2c2e',
        bezelStroke: 'rgba(255, 255, 255, 0.14)',
        innerRimStroke: 'rgba(255, 255, 255, 0.1)',
        dividerSparse: 'rgba(255, 255, 255, 0.09)',
        dividerDense: 'rgba(255, 255, 255, 0.06)',
        tickStroke: 'rgba(255, 255, 255, 0.32)',
        labelText: '#f5f5f7',
        mutedText: '#98989d',
        hubOuterFill: '#2c2c2e',
        hubOuterStroke: 'rgba(255, 255, 255, 0.18)',
        hubCapFill: '#121214',
        hubInnerRing: 'rgba(255, 255, 255, 0.2)',
        hubPin: '#f5f5f7',
        accent: '#ff375f',
        accentRgbaBase: '255, 55, 95',
      };
    }
    return {
      slices: ['#ffffff', '#f2f2f7'],
      bezelFill: '#ffffff',
      bezelStroke: 'rgba(0, 0, 0, 0.1)',
      innerRimStroke: 'rgba(0, 0, 0, 0.08)',
      dividerSparse: 'rgba(0, 0, 0, 0.08)',
      dividerDense: 'rgba(0, 0, 0, 0.055)',
      tickStroke: 'rgba(0, 0, 0, 0.25)',
      labelText: '#1d1d1f',
      mutedText: '#6e6e73',
      hubOuterFill: '#f5f5f7',
      hubOuterStroke: 'rgba(0, 0, 0, 0.14)',
      hubCapFill: '#1d1d1f',
      hubInnerRing: 'rgba(255, 255, 255, 0.22)',
      hubPin: '#ffffff',
      accent: '#fa2d48',
      accentRgbaBase: '250, 45, 72',
    };
  }

  /**
   * Create an interactive Apple-precision rotor wheel supporting up to 500 slices.
   * Always executes full physics and clapper motion regardless of reduced-motion settings.
   */
  function createWheel(canvas, options = {}) {
    const ctx = canvas.getContext('2d');
    const onTick = typeof options.onTick === 'function' ? options.onTick : () => {};
    const onHover = typeof options.onHover === 'function' ? options.onHover : () => {};
    const onClapper = typeof options.onClapper === 'function' ? options.onClapper : () => {};
    const onSpinStateChange =
      typeof options.onSpinStateChange === 'function' ? options.onSpinStateChange : () => {};

    const bufferCanvas = document.createElement('canvas');
    const bufferCtx = bufferCanvas.getContext('2d');

    let slices = [];
    let rotation = 0;
    let spinning = false;
    let highlightedIndex = -1;
    let settleBoost = 0;
    let cssSize = 440;
    let dpr = 1;
    let clapperAngle = 0;
    let clapperVelocity = 0;
    let clapperFrame = null;
    let winnerLockFrame = null;
    let nudgeFrame = null;

    function currentSliceIndex() {
      if (slices.length === 0) return -1;
      const sliceAngle = TAU / slices.length;
      const rel = (((POINTER_ANGLE - rotation) % TAU) + TAU) % TAU;
      return Math.floor(rel / sliceAngle) % slices.length;
    }

    function drawCenterLensHub(targetCtx, cx, cy, hubR, currentRotation = 0, palette = getWheelPalette()) {
      targetCtx.save();

      // Precision outer collar ring separating the dial cap from slices
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR, 0, TAU);
      targetCtx.fillStyle = palette.hubOuterFill;
      targetCtx.fill();
      targetCtx.lineWidth = 1.5;
      targetCtx.strokeStyle = palette.hubOuterStroke;
      targetCtx.stroke();

      // Precision center dial cap
      const capR = Math.max(18, hubR - 7);
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, capR, 0, TAU);
      targetCtx.fillStyle = palette.hubCapFill;
      targetCtx.fill();

      // Subtle inner hairline ring
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, Math.max(12, capR - 5), 0, TAU);
      targetCtx.lineWidth = 1;
      targetCtx.strokeStyle = palette.hubInnerRing;
      targetCtx.stroke();

      // Rotation-linked crimson index dot so angular velocity reads cleanly
      const dotR = capR - 2.5;
      const dotAngle = POINTER_ANGLE + currentRotation;
      targetCtx.beginPath();
      targetCtx.arc(
        cx + Math.cos(dotAngle) * dotR,
        cy + Math.sin(dotAngle) * dotR,
        2,
        0,
        TAU,
      );
      targetCtx.fillStyle = palette.accent;
      targetCtx.fill();

      // Center pivot pin
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, 3.2, 0, TAU);
      targetCtx.fillStyle = palette.hubPin;
      targetCtx.fill();

      targetCtx.restore();
    }

    function renderWheelBuffer() {
      const palette = getWheelPalette();
      const size = cssSize;
      const cx = size / 2;
      const cy = size / 2;
      const outerRadius = size / 2 - 14;
      const hubRadius = Math.max(36, Math.round(size * 0.105));

      bufferCanvas.width = size * dpr;
      bufferCanvas.height = size * dpr;
      bufferCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bufferCtx.clearRect(0, 0, size, size);

      if (slices.length === 0) return;

      const n = slices.length;
      const sliceAngle = TAU / n;

      // Outer precision bezel
      bufferCtx.save();
      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius + 8, 0, TAU);
      bufferCtx.fillStyle = palette.bezelFill;
      bufferCtx.fill();
      bufferCtx.lineWidth = 1.5;
      bufferCtx.strokeStyle = palette.bezelStroke;
      bufferCtx.stroke();

      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius, 0, TAU);
      bufferCtx.lineWidth = 1;
      bufferCtx.strokeStyle = palette.innerRimStroke;
      bufferCtx.stroke();
      bufferCtx.restore();

      for (let i = 0; i < n; i += 1) {
        const start = i * sliceAngle;
        const end = start + sliceAngle;

        bufferCtx.save();
        bufferCtx.beginPath();
        bufferCtx.moveTo(cx, cy);
        bufferCtx.arc(cx, cy, outerRadius, start, end);
        bufferCtx.closePath();

        bufferCtx.fillStyle = palette.slices[i % palette.slices.length];
        bufferCtx.fill();

        if (n <= 240 || i % 2 === 0) {
          bufferCtx.lineWidth = n > 100 ? 0.6 : 1;
          bufferCtx.strokeStyle = n > 100 ? palette.dividerDense : palette.dividerSparse;
          bufferCtx.stroke();
        }

        if (n <= 48) {
          const mid = start + sliceAngle / 2;
          const worldAngle = mid + (POINTER_ANGLE - 0.5 * sliceAngle);
          const flip = Math.cos(worldAngle) < 0 || (Math.abs(Math.cos(worldAngle)) < 0.08 && Math.sin(worldAngle) > 0);
          bufferCtx.translate(cx, cy);
          bufferCtx.rotate(flip ? mid + Math.PI : mid);
          bufferCtx.textBaseline = 'middle';
          bufferCtx.textAlign = 'center';

          const fontSize = n <= 14 ? 13.5 : n <= 24 ? 11 : n <= 36 ? 9 : 7.5;
          bufferCtx.font = `600 ${fontSize}px ${WHEEL_FONT_STACK}`;
          bufferCtx.fillStyle = palette.labelText;

          const innerPad = hubRadius + 16;
          const outerPad = outerRadius - 16;
          const centerR = (innerPad + outerPad) / 2;
          const maxLabelWidth = Math.max(40, outerPad - innerPad);
          const rawTitle = slices[i].title;
          const rx = flip ? -centerR : centerR;

          if (n <= 16 && rawTitle.length > 20) {
            const words = rawTitle.split(' ');
            const midWord = Math.ceil(words.length / 2);
            const line1 = words.slice(0, midWord).join(' ');
            const line2 = truncateLabel(words.slice(midWord).join(' '), 16);
            bufferCtx.fillText(line1, rx, -8, maxLabelWidth);
            bufferCtx.fillText(line2, rx, 8, maxLabelWidth);
          } else {
            const label = truncateLabel(rawTitle, n <= 16 ? 22 : 18);
            bufferCtx.fillText(label, rx, 0, maxLabelWidth);
          }
        }
        bufferCtx.restore();
      }

      // Outer bezel tick marks
      const tickCount = n <= 48 ? n : 48;
      const tickStep = TAU / tickCount;
      for (let i = 0; i < tickCount; i += 1) {
        const a = i * tickStep;
        bufferCtx.beginPath();
        bufferCtx.moveTo(cx + Math.cos(a) * (outerRadius + 1.5), cy + Math.sin(a) * (outerRadius + 1.5));
        bufferCtx.lineTo(cx + Math.cos(a) * (outerRadius + 5.5), cy + Math.sin(a) * (outerRadius + 5.5));
        bufferCtx.lineWidth = 1.1;
        bufferCtx.strokeStyle = palette.tickStroke;
        bufferCtx.stroke();
      }
    }

    function drawEmptyWheel(cx, cy, radius, palette) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.fillStyle = palette.slices[0];
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = palette.bezelStroke;
      ctx.stroke();

      ctx.fillStyle = palette.mutedText;
      ctx.font = `600 15px ${WHEEL_FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No matching titles', cx, cy - 64);
      ctx.restore();
    }

    function draw() {
      const palette = getWheelPalette();
      const size = cssSize;
      const cx = size / 2;
      const cy = size / 2;
      const outerRadius = size / 2 - 14;
      const hubRadius = Math.max(36, Math.round(size * 0.105));

      ctx.clearRect(0, 0, size, size);

      if (slices.length === 0) {
        drawEmptyWheel(cx, cy, outerRadius, palette);
        drawCenterLensHub(ctx, cx, cy, hubRadius, 0, palette);
        return;
      }

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rotation);
      ctx.drawImage(bufferCanvas, -cx, -cy, size, size);
      ctx.restore();

      const activeIndex = highlightedIndex >= 0 ? highlightedIndex : -1;
      if (activeIndex >= 0 && activeIndex < slices.length && (spinning || settleBoost > 0 || highlightedIndex >= 0)) {
        const sliceAngle = TAU / slices.length;
        const start = rotation + activeIndex * sliceAngle;
        const end = start + sliceAngle;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, outerRadius, start, end);
        ctx.closePath();
        ctx.fillStyle = `rgba(${palette.accentRgbaBase}, ${(0.13 + settleBoost * 0.18).toFixed(3)})`;
        ctx.fill();
        ctx.lineWidth = 1.75;
        ctx.strokeStyle = palette.accent;
        ctx.stroke();
        ctx.restore();
      }

      drawCenterLensHub(ctx, cx, cy, hubRadius, rotation, palette);
    }

    function settleClapperToRest() {
      if (clapperFrame) cancelAnimationFrame(clapperFrame);
      const step = () => {
        const springForce = -0.26 * clapperAngle;
        clapperVelocity = (clapperVelocity + springForce) * 0.72;
        clapperAngle += clapperVelocity;
        if (Math.abs(clapperAngle) < 0.12 && Math.abs(clapperVelocity) < 0.12) {
          clapperAngle = 0;
          clapperVelocity = 0;
          onClapper(0);
          clapperFrame = null;
          return;
        }
        onClapper(clapperAngle);
        clapperFrame = requestAnimationFrame(step);
      };
      clapperFrame = requestAnimationFrame(step);
    }

    function animateWinnerLock() {
      if (winnerLockFrame) {
        cancelAnimationFrame(winnerLockFrame);
        winnerLockFrame = null;
      }
      const start = performance.now();
      const duration = 380;
      function frame(now) {
        const p = Math.min(1, (now - start) / duration);
        settleBoost = Math.sin(p * Math.PI);
        draw();
        if (p < 1) {
          winnerLockFrame = requestAnimationFrame(frame);
        } else {
          winnerLockFrame = null;
          settleBoost = 0;
          draw();
        }
      }
      winnerLockFrame = requestAnimationFrame(frame);
    }

    function resize() {
      const parentWidth = canvas.parentElement?.clientWidth || canvas.getBoundingClientRect().width || 440;
      const parentHeight = canvas.parentElement?.clientHeight || canvas.getBoundingClientRect().height || 440;
      cssSize = Math.max(220, Math.round(Math.min(parentWidth, parentHeight)));
      dpr = Math.min(global.devicePixelRatio || 1, 2);
      canvas.width = cssSize * dpr;
      canvas.height = cssSize * dpr;
      canvas.style.width = `${cssSize}px`;
      canvas.style.height = `${cssSize}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderWheelBuffer();
      draw();
    }

    function refreshTheme() {
      renderWheelBuffer();
      draw();
    }

    function setSlices(nextSlices) {
      slices = Array.isArray(nextSlices) ? [...nextSlices] : [];
      highlightedIndex = -1;
      settleBoost = 0;
      if (slices.length > 0) {
        const sliceAngle = TAU / slices.length;
        rotation = POINTER_ANGLE - 0.5 * sliceAngle;
      } else {
        rotation = 0;
      }
      renderWheelBuffer();
      draw();
    }

    function nudgeSettle() {
      if (spinning || slices.length === 0) return;
      if (nudgeFrame) {
        cancelAnimationFrame(nudgeFrame);
        nudgeFrame = null;
      }
      const startRot = rotation;
      const offset = 0.24;
      const start = performance.now();
      const duration = 260;
      let lastSlice = currentSliceIndex();

      function frame(now) {
        if (spinning) {
          nudgeFrame = null;
          return;
        }
        const p = Math.min(1, (now - start) / duration);
        rotation = startRot + offset * easeOutCubic(p);
        draw();
        const active = currentSliceIndex();
        if (active !== lastSlice) {
          lastSlice = active;
          onTick(slices[active] || null, active);
        }
        if (p < 1) {
          nudgeFrame = requestAnimationFrame(frame);
        } else {
          nudgeFrame = null;
        }
      }
      nudgeFrame = requestAnimationFrame(frame);
    }

    function spinToIndex(targetIndex) {
      if (spinning || slices.length === 0) return Promise.resolve();
      if (clapperFrame) {
        cancelAnimationFrame(clapperFrame);
        clapperFrame = null;
      }

      const n = slices.length;
      const safeIndex = Math.max(0, Math.min(n - 1, targetIndex));
      const sliceAngle = TAU / n;

      const randArr = new Uint32Array(1);
      crypto.getRandomValues(randArr);
      const jitter = ((randArr[0] / 0xffffffff) - 0.5) * 0.5;

      const desiredMod = (((POINTER_ANGLE - (safeIndex + 0.5 + jitter) * sliceAngle) % TAU) + TAU) % TAU;
      const currentMod = ((rotation % TAU) + TAU) % TAU;
      const delta = (desiredMod - currentMod + TAU) % TAU;

      const extraSpins = 6;
      const windupMs = 240;
      const spinMs = 4500;
      const windupAngle = -0.11;

      const startRotation = rotation;
      const totalDelta = extraSpins * TAU + delta;
      spinning = true;
      highlightedIndex = -1;
      settleBoost = 0;
      clapperAngle = 0;
      clapperVelocity = 0;
      onSpinStateChange(true);

      let lastSlice = currentSliceIndex();

      return new Promise((resolve) => {
        const startTime = performance.now();

        function frame(now) {
          const elapsed = now - startTime;

          if (elapsed < windupMs) {
            const wp = elapsed / windupMs;
            const recoil = Math.sin(wp * Math.PI * 0.5) * windupAngle;
            rotation = startRotation + recoil;
            clapperAngle = Math.sin(wp * Math.PI) * 5;
            onClapper(clapperAngle);
            draw();
            requestAnimationFrame(frame);
            return;
          }

          const progress = Math.min(1, (elapsed - windupMs) / spinMs);
          const eased = easeOutQuint(progress);
          const recoilOffset = progress < 0.08 ? windupAngle * (1 - progress / 0.08) : 0;
          rotation = startRotation + recoilOffset + totalDelta * eased;

          const liveIdx = progress > 0.72 ? currentSliceIndex() : -1;
          highlightedIndex = liveIdx;
          draw();

          const active = currentSliceIndex();
          if (active !== lastSlice) {
            lastSlice = active;
            onTick(slices[active] || null, active);
            const speedNorm = Math.pow(1 - progress, 3.5);
            clapperVelocity -= 4.5 + speedNorm * 11;
          }

          const springForce = -0.28 * clapperAngle;
          clapperVelocity = (clapperVelocity + springForce) * 0.74;
          clapperAngle = Math.max(-28, Math.min(14, clapperAngle + clapperVelocity));
          onClapper(clapperAngle);

          if (progress < 1) {
            requestAnimationFrame(frame);
          } else {
            rotation = ((rotation % TAU) + TAU) % TAU;
            spinning = false;
            highlightedIndex = safeIndex;
            onSpinStateChange(false);
            settleClapperToRest();
            animateWinnerLock();
            resolve();
          }
        }

        requestAnimationFrame(frame);
      });
    }

    function sliceAtPointerEvent(e) {
      if (slices.length === 0 || spinning) return -1;
      const rect = canvas.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const dx = e.clientX - rect.left - cx;
      const dy = e.clientY - rect.top - cy;
      const dist = Math.hypot(dx, dy);
      const outerRadius = rect.width / 2 - 14;
      const hubRadius = Math.max(36, Math.round(rect.width * 0.105));
      if (dist < hubRadius || dist > outerRadius) return -1;

      const angle = Math.atan2(dy, dx);
      const rel = (((angle - rotation) % TAU) + TAU) % TAU;
      const sliceAngle = TAU / slices.length;
      return Math.floor(rel / sliceAngle) % slices.length;
    }

    canvas.addEventListener('mousemove', (e) => {
      if (spinning || slices.length === 0) return;
      const idx = sliceAtPointerEvent(e);
      if (idx !== highlightedIndex) {
        highlightedIndex = idx;
        draw();
        onHover(idx >= 0 ? slices[idx] : null);
      }
    });

    canvas.addEventListener('mouseleave', () => {
      if (spinning || highlightedIndex === -1) return;
      highlightedIndex = -1;
      draw();
      onHover(null);
    });

    function getActiveSlice() {
      const idx = currentSliceIndex();
      return idx >= 0 ? slices[idx] : null;
    }

    function isSpinning() {
      return spinning;
    }

    global.addEventListener('resize', resize);
    if (typeof ResizeObserver === 'function' && canvas.parentElement) {
      new ResizeObserver(resize).observe(canvas.parentElement);
    }
    resize();

    return { setSlices, spinToIndex, nudgeSettle, isSpinning, getActiveSlice, resize, refreshTheme };
  }

  global.CR = global.CR || {};
  global.CR.createWheel = createWheel;
})(window);
