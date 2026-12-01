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

  function truncateLabel(text, maxLen = 24) {
    if (text.length <= maxLen) return text;
    return `${text.slice(0, maxLen - 1).trimEnd()}…`;
  }

  function getWheelPalette() {
    const isDark = document.documentElement?.dataset?.theme === 'dark';
    if (isDark) {
      return {
        slices: ['#1c1c1f', '#252529'],
        bezelOuter: '#2f2f34',
        bezelInner: '#18181b',
        bezelStroke: 'rgba(255, 255, 255, 0.16)',
        innerRimStroke: 'rgba(255, 255, 255, 0.1)',
        innerRimShadow: 'rgba(0, 0, 0, 0.45)',
        dividerSparse: 'rgba(255, 255, 255, 0.1)',
        dividerDense: 'rgba(255, 255, 255, 0.065)',
        tickStroke: 'rgba(255, 255, 255, 0.36)',
        labelText: '#f5f5f7',
        mutedText: '#98989d',
        hubOuterTop: '#3a3a40',
        hubOuterBottom: '#232327',
        hubOuterStroke: 'rgba(255, 255, 255, 0.2)',
        hubCapTop: '#242428',
        hubCapBottom: '#0e0e10',
        hubInnerRing: 'rgba(255, 255, 255, 0.22)',
        hubPin: '#f5f5f7',
        accent: '#ff375f',
        accentRgbaBase: '255, 55, 95',
      };
    }
    return {
      slices: ['#ffffff', '#f2f2f7'],
      bezelOuter: '#ffffff',
      bezelInner: '#eaeaef',
      bezelStroke: 'rgba(0, 0, 0, 0.11)',
      innerRimStroke: 'rgba(0, 0, 0, 0.08)',
      innerRimShadow: 'rgba(0, 0, 0, 0.06)',
      dividerSparse: 'rgba(0, 0, 0, 0.085)',
      dividerDense: 'rgba(0, 0, 0, 0.055)',
      tickStroke: 'rgba(0, 0, 0, 0.28)',
      labelText: '#1d1d1f',
      mutedText: '#6e6e73',
      hubOuterTop: '#ffffff',
      hubOuterBottom: '#e5e5ea',
      hubOuterStroke: 'rgba(0, 0, 0, 0.14)',
      hubCapTop: '#2c2c2e',
      hubCapBottom: '#121214',
      hubInnerRing: 'rgba(255, 255, 255, 0.24)',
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
    const ctx = canvas.getContext('2d', { alpha: true });
    const onTick = typeof options.onTick === 'function' ? options.onTick : () => {};
    const onHover = typeof options.onHover === 'function' ? options.onHover : () => {};
    const onClapper = typeof options.onClapper === 'function' ? options.onClapper : () => {};
    const onSpinStateChange =
      typeof options.onSpinStateChange === 'function' ? options.onSpinStateChange : () => {};

    const bufferCanvas = document.createElement('canvas');
    const bufferCtx = bufferCanvas.getContext('2d', { alpha: true });

    let slices = [];
    let rotation = 0;
    let spinning = false;
    let highlightedIndex = -1;
    let settleBoost = 0;
    let cssSize = 440;
    let dpr = 2.5;
    let clapperAngle = 0;
    let clapperVelocity = 0;
    let clapperFrame = null;
    let winnerLockFrame = null;
    let nudgeFrame = null;

    function getMetrics(size) {
      const cx = size / 2;
      const cy = size / 2;
      const bezelPad = Math.max(8, Math.round(size * 0.025));
      const outerRadius = size / 2 - bezelPad - 4;
      const hubRadius = Math.max(28, Math.round(size * 0.102));
      return { cx, cy, bezelPad, outerRadius, hubRadius };
    }

    function currentSliceIndex() {
      if (slices.length === 0) return -1;
      const sliceAngle = TAU / slices.length;
      const rel = (((POINTER_ANGLE - rotation) % TAU) + TAU) % TAU;
      return Math.floor(rel / sliceAngle) % slices.length;
    }

    function drawCenterLensHub(targetCtx, cx, cy, hubR, currentRotation = 0, palette = getWheelPalette()) {
      targetCtx.save();

      // Machined aluminum/ceramic outer collar with subtle vertical sheen
      const collarGrad = targetCtx.createLinearGradient(cx, cy - hubR, cx, cy + hubR);
      collarGrad.addColorStop(0, palette.hubOuterTop);
      collarGrad.addColorStop(1, palette.hubOuterBottom);

      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR, 0, TAU);
      targetCtx.fillStyle = collarGrad;
      targetCtx.fill();
      targetCtx.lineWidth = 1.25;
      targetCtx.strokeStyle = palette.hubOuterStroke;
      targetCtx.stroke();

      // Precision anodized center dial cap
      const capR = Math.max(16, hubR - Math.max(5, Math.round(hubR * 0.18)));
      const capGrad = targetCtx.createLinearGradient(cx, cy - capR, cx, cy + capR);
      capGrad.addColorStop(0, palette.hubCapTop);
      capGrad.addColorStop(1, palette.hubCapBottom);

      targetCtx.beginPath();
      targetCtx.arc(cx, cy, capR, 0, TAU);
      targetCtx.fillStyle = capGrad;
      targetCtx.fill();

      // Subtle inner specular hairline ring
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, Math.max(11, capR - 4), 0, TAU);
      targetCtx.lineWidth = 1;
      targetCtx.strokeStyle = palette.hubInnerRing;
      targetCtx.stroke();

      // Rotation-linked crimson index dot so spin velocity reads clearly
      const dotR = capR - 2.5;
      const dotAngle = POINTER_ANGLE + currentRotation;
      targetCtx.beginPath();
      targetCtx.arc(
        cx + Math.cos(dotAngle) * dotR,
        cy + Math.sin(dotAngle) * dotR,
        Math.max(1.8, hubR * 0.052),
        0,
        TAU,
      );
      targetCtx.fillStyle = palette.accent;
      targetCtx.fill();

      // Polished center pivot pin
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, Math.max(2.6, hubR * 0.075), 0, TAU);
      targetCtx.fillStyle = palette.hubPin;
      targetCtx.fill();

      targetCtx.restore();
    }

    function renderWheelBuffer() {
      const palette = getWheelPalette();
      const size = cssSize;
      const { cx, cy, outerRadius, hubRadius } = getMetrics(size);
      const scale = size / 440;

      bufferCanvas.width = Math.round(size * dpr);
      bufferCanvas.height = Math.round(size * dpr);
      bufferCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bufferCtx.clearRect(0, 0, size, size);
      bufferCtx.imageSmoothingEnabled = true;
      bufferCtx.imageSmoothingQuality = 'high';

      if (slices.length === 0) return;

      const n = slices.length;
      const sliceAngle = TAU / n;
      const bezelRadius = outerRadius + Math.max(6, Math.round(8 * scale));

      // Precision machined outer bezel with subtle depth gradient
      bufferCtx.save();
      const bezelGrad = bufferCtx.createLinearGradient(cx, cy - bezelRadius, cx, cy + bezelRadius);
      bezelGrad.addColorStop(0, palette.bezelOuter);
      bezelGrad.addColorStop(1, palette.bezelInner);

      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, bezelRadius, 0, TAU);
      bufferCtx.fillStyle = bezelGrad;
      bufferCtx.fill();
      bufferCtx.lineWidth = 1.25;
      bufferCtx.strokeStyle = palette.bezelStroke;
      bufferCtx.stroke();

      // Subtle recessed inner rim shadow
      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius + 1, 0, TAU);
      bufferCtx.lineWidth = 2;
      bufferCtx.strokeStyle = palette.innerRimShadow;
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
          bufferCtx.lineWidth = n > 100 ? 0.6 : 0.95;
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

          const baseFont = n <= 14 ? 13 : n <= 24 ? 10.75 : n <= 36 ? 8.75 : 7.25;
          const fontSize = Math.max(6.8, Number((baseFont * Math.max(0.84, scale)).toFixed(2)));
          bufferCtx.font = `600 ${fontSize}px ${WHEEL_FONT_STACK}`;
          bufferCtx.fillStyle = palette.labelText;

          const innerPad = hubRadius + Math.round(13 * scale);
          const outerPad = outerRadius - Math.round(13 * scale);
          const centerR = (innerPad + outerPad) / 2;
          const maxLabelWidth = Math.max(36, outerPad - innerPad);
          const rawTitle = slices[i].title;
          const rx = flip ? -centerR : centerR;
          const maxChars = Math.max(12, Math.round((n <= 16 ? 21 : 17) * Math.max(0.84, scale)));

          if (n <= 16 && rawTitle.length > maxChars) {
            const words = rawTitle.split(' ');
            const midWord = Math.ceil(words.length / 2);
            const line1 = truncateLabel(words.slice(0, midWord).join(' '), maxChars);
            const line2 = truncateLabel(words.slice(midWord).join(' '), Math.max(10, maxChars - 3));
            const lineOffset = Math.round(7.5 * Math.max(0.85, scale));
            bufferCtx.fillText(line1, rx, -lineOffset, maxLabelWidth);
            bufferCtx.fillText(line2, rx, lineOffset, maxLabelWidth);
          } else {
            const label = truncateLabel(rawTitle, maxChars);
            bufferCtx.fillText(label, rx, 0, maxLabelWidth);
          }
        }
        bufferCtx.restore();
      }

      // Crisp inner track ring
      bufferCtx.save();
      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius, 0, TAU);
      bufferCtx.lineWidth = 1;
      bufferCtx.strokeStyle = palette.innerRimStroke;
      bufferCtx.stroke();

      // Precision outer bezel tick marks
      const tickCount = n <= 48 ? n : 48;
      const tickStep = TAU / tickCount;
      for (let i = 0; i < tickCount; i += 1) {
        const a = i * tickStep;
        bufferCtx.beginPath();
        bufferCtx.moveTo(cx + Math.cos(a) * (outerRadius + 1.5), cy + Math.sin(a) * (outerRadius + 1.5));
        bufferCtx.lineTo(cx + Math.cos(a) * (outerRadius + Math.max(4, 5 * scale)), cy + Math.sin(a) * (outerRadius + Math.max(4, 5 * scale)));
        bufferCtx.lineWidth = 1.05;
        bufferCtx.strokeStyle = palette.tickStroke;
        bufferCtx.stroke();
      }
      bufferCtx.restore();
    }

    function drawEmptyWheel(cx, cy, radius, palette) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.fillStyle = palette.slices[0];
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = palette.bezelStroke;
      ctx.stroke();

      ctx.fillStyle = palette.mutedText;
      ctx.font = `600 14px ${WHEEL_FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No matching titles', cx, cy - Math.round(radius * 0.36));
      ctx.restore();
    }

    function draw() {
      const palette = getWheelPalette();
      const size = cssSize;
      const { cx, cy, outerRadius, hubRadius } = getMetrics(size);

      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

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
      // Supersample at least 2.5x (up to 3x on high-DPI mobile screens) for razor-sharp text & arcs
      dpr = Math.min(Math.max(global.devicePixelRatio || 1, 2.5), 3);
      canvas.width = Math.round(cssSize * dpr);
      canvas.height = Math.round(cssSize * dpr);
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
      const { outerRadius, hubRadius } = getMetrics(rect.width);
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const dx = e.clientX - rect.left - cx;
      const dy = e.clientY - rect.top - cy;
      const dist = Math.hypot(dx, dy);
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
