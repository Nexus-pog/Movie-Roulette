(function (global) {
  const PAPER_TONES = ['#ede3cc', '#f7efe6'];
  const TAU = Math.PI * 2;
  const POINTER_ANGLE = -Math.PI / 2;

  function easeOutQuint(t) {
    return 1 - Math.pow(1 - t, 5);
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function truncateLabel(text, maxLen = 28) {
    if (text.length <= maxLen) return text;
    return `${text.slice(0, maxLen - 1).trimEnd()}…`;
  }

  /**
   * Create an interactive paper-and-ink repertory rotor wheel supporting up to 500 slices.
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
    let cssSize = 442;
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

    function drawCenterLensHub(targetCtx, cx, cy, hubR, currentRotation = 0) {
      targetCtx.save();

      // Precision 60-tooth knurled camera focus ring
      const teeth = 60;
      targetCtx.beginPath();
      for (let i = 0; i < teeth; i += 1) {
        const a1 = (i / teeth) * TAU + currentRotation * 0.35;
        const a2 = ((i + 0.5) / teeth) * TAU + currentRotation * 0.35;
        const rOuter = hubR + 2.8;
        const rInner = hubR - 0.3;
        if (i === 0) {
          targetCtx.moveTo(cx + Math.cos(a1) * rOuter, cy + Math.sin(a1) * rOuter);
        } else {
          targetCtx.lineTo(cx + Math.cos(a1) * rOuter, cy + Math.sin(a1) * rOuter);
        }
        targetCtx.lineTo(cx + Math.cos(a2) * rInner, cy + Math.sin(a2) * rInner);
      }
      targetCtx.closePath();
      targetCtx.fillStyle = '#141211';
      targetCtx.fill();

      // Outer warm-bone bezel ring
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR - 3, 0, TAU);
      targetCtx.fillStyle = '#f6ebe3';
      targetCtx.fill();
      targetCtx.lineWidth = 1.6;
      targetCtx.strokeStyle = '#141211';
      targetCtx.stroke();

      // Machined linen shoulder + 4 diagonal brass/ink micro-screws
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR - 8, 0, TAU);
      targetCtx.fillStyle = '#ede3cc';
      targetCtx.fill();
      targetCtx.lineWidth = 1.25;
      targetCtx.strokeStyle = '#141211';
      targetCtx.stroke();

      const screwR = hubR - 5.5;
      for (let q = 0; q < 4; q += 1) {
        const sa = (q * Math.PI) / 2 + Math.PI / 4 + currentRotation * 0.35;
        const sx = cx + Math.cos(sa) * screwR;
        const sy = cy + Math.sin(sa) * screwR;
        targetCtx.beginPath();
        targetCtx.arc(sx, sy, 1.35, 0, TAU);
        targetCtx.fillStyle = '#141211';
        targetCtx.fill();
      }

      // Stepped pewter & charcoal lens barrel
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR - 13, 0, TAU);
      targetCtx.fillStyle = '#ddd3bf';
      targetCtx.fill();
      targetCtx.lineWidth = 1;
      targetCtx.strokeStyle = 'rgba(20, 18, 17, 0.72)';
      targetCtx.stroke();

      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR - 17.5, 0, TAU);
      targetCtx.fillStyle = '#c5baa5';
      targetCtx.fill();
      targetCtx.lineWidth = 1.15;
      targetCtx.strokeStyle = '#141211';
      targetCtx.stroke();

      targetCtx.beginPath();
      targetCtx.arc(cx, cy, hubR - 22, 0, TAU);
      targetCtx.fillStyle = '#252220';
      targetCtx.fill();
      targetCtx.lineWidth = 1.25;
      targetCtx.strokeStyle = '#f6ebe3';
      targetCtx.stroke();

      // Coated repertory cobalt-charcoal optical glass
      const glassR = Math.max(9, hubR - 26);
      const lensGrad = targetCtx.createRadialGradient(
        cx - glassR * 0.28,
        cy - glassR * 0.28,
        glassR * 0.1,
        cx,
        cy,
        glassR,
      );
      lensGrad.addColorStop(0, '#273a75');
      lensGrad.addColorStop(0.55, '#182756');
      lensGrad.addColorStop(1, '#121111');
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, glassR, 0, TAU);
      targetCtx.fillStyle = lensGrad;
      targetCtx.fill();

      // Primary specular crescent + secondary vermilion multi-coating glint
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, Math.max(5, glassR - 3.5), -Math.PI * 0.82, -Math.PI * 0.18);
      targetCtx.lineWidth = 1.7;
      targetCtx.strokeStyle = 'rgba(246, 235, 227, 0.78)';
      targetCtx.stroke();

      targetCtx.beginPath();
      targetCtx.arc(cx, cy, Math.max(4, glassR - 4.5), Math.PI * 0.22, Math.PI * 0.58);
      targetCtx.lineWidth = 1.15;
      targetCtx.strokeStyle = 'rgba(197, 57, 30, 0.55)';
      targetCtx.stroke();

      targetCtx.restore();
    }

    function renderWheelBuffer() {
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

      bufferCtx.save();
      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius + 10, 0, TAU);
      bufferCtx.fillStyle = '#f6ebe3';
      bufferCtx.fill();
      bufferCtx.lineWidth = 2.5;
      bufferCtx.strokeStyle = '#141211';
      bufferCtx.stroke();

      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius + 6.5, 0, TAU);
      bufferCtx.lineWidth = 0.85;
      bufferCtx.strokeStyle = 'rgba(20, 18, 17, 0.35)';
      bufferCtx.stroke();

      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius + 1.5, 0, TAU);
      bufferCtx.lineWidth = 2.25;
      bufferCtx.strokeStyle = '#141211';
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

        bufferCtx.fillStyle = PAPER_TONES[i % PAPER_TONES.length];
        bufferCtx.fill();

        if (n <= 240 || i % 2 === 0) {
          bufferCtx.lineWidth = n > 100 ? 0.65 : 1.65;
          bufferCtx.strokeStyle = n > 100 ? 'rgba(20, 18, 17, 0.35)' : '#141211';
          bufferCtx.stroke();
        }

        if (n <= 48) {
          const mid = start + sliceAngle / 2;
          const worldAngle = mid + (POINTER_ANGLE - 0.5 * sliceAngle);
          const flip = Math.cos(worldAngle) < 0 || Math.abs(Math.cos(worldAngle)) < 0.08 && Math.sin(worldAngle) > 0;
          bufferCtx.translate(cx, cy);
          bufferCtx.rotate(flip ? mid + Math.PI : mid);
          bufferCtx.textBaseline = 'middle';
          bufferCtx.textAlign = 'center';

          const fontSize = n <= 14 ? 19 : n <= 24 ? 14.5 : n <= 36 ? 11 : 8.5;
          bufferCtx.font = `600 ${fontSize}px "Archivo Narrow", "Barlow Condensed", sans-serif`;
          bufferCtx.fillStyle = '#141211';

          const innerPad = hubRadius + 14;
          const outerPad = outerRadius - 14;
          const centerR = (innerPad + outerPad) / 2;
          const maxLabelWidth = Math.max(40, outerPad - innerPad);
          const rawTitle = slices[i].title;
          const rx = flip ? -centerR : centerR;

          if (n <= 16 && rawTitle.length > 20) {
            const words = rawTitle.split(' ');
            const midWord = Math.ceil(words.length / 2);
            const line1 = words.slice(0, midWord).join(' ');
            const line2 = truncateLabel(words.slice(midWord).join(' '), 16);
            bufferCtx.fillText(line1, rx, -9, maxLabelWidth);
            bufferCtx.fillText(line2, rx, 9, maxLabelWidth);
          } else {
            const label = truncateLabel(rawTitle, n <= 16 ? 22 : 18);
            bufferCtx.fillText(label, rx, 0, maxLabelWidth);
          }
        }
        bufferCtx.restore();
      }

      // Subtle archival inner & outer framing hairlines + edge depth vignette
      bufferCtx.save();
      const edgeVig = bufferCtx.createRadialGradient(cx, cy, outerRadius * 0.72, cx, cy, outerRadius);
      edgeVig.addColorStop(0, 'rgba(20, 18, 17, 0)');
      edgeVig.addColorStop(1, 'rgba(20, 18, 17, 0.06)');
      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius, 0, TAU);
      bufferCtx.fillStyle = edgeVig;
      bufferCtx.fill();

      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, outerRadius - 5, 0, TAU);
      bufferCtx.lineWidth = 0.85;
      bufferCtx.strokeStyle = 'rgba(20, 18, 17, 0.22)';
      bufferCtx.stroke();

      bufferCtx.beginPath();
      bufferCtx.arc(cx, cy, hubRadius + 7, 0, TAU);
      bufferCtx.lineWidth = 0.85;
      bufferCtx.strokeStyle = 'rgba(20, 18, 17, 0.24)';
      bufferCtx.stroke();
      bufferCtx.restore();

      // Graduated mechanical bezel ticks + clapper pinhead rivets
      const tickCount = n <= 48 ? n : 48;
      const tickStep = TAU / tickCount;
      for (let i = 0; i < tickCount; i += 1) {
        const a = i * tickStep;
        bufferCtx.beginPath();
        bufferCtx.moveTo(cx + Math.cos(a) * (outerRadius + 1.5), cy + Math.sin(a) * (outerRadius + 1.5));
        bufferCtx.lineTo(cx + Math.cos(a) * (outerRadius + 9), cy + Math.sin(a) * (outerRadius + 9));
        bufferCtx.lineWidth = 1.65;
        bufferCtx.strokeStyle = '#141211';
        bufferCtx.stroke();

        // Brass/cobalt sector pin at major boundary
        if (tickCount <= 24 || i % 2 === 0) {
          const pinR = outerRadius + 4.8;
          bufferCtx.beginPath();
          bufferCtx.arc(cx + Math.cos(a) * pinR, cy + Math.sin(a) * pinR, 1.4, 0, TAU);
          bufferCtx.fillStyle = i % 4 === 0 ? '#c5391e' : '#182756';
          bufferCtx.fill();
        }

        // Half-step vernier hairline tick
        const halfA = a + tickStep * 0.5;
        bufferCtx.beginPath();
        bufferCtx.moveTo(cx + Math.cos(halfA) * (outerRadius + 2), cy + Math.sin(halfA) * (outerRadius + 2));
        bufferCtx.lineTo(cx + Math.cos(halfA) * (outerRadius + 6), cy + Math.sin(halfA) * (outerRadius + 6));
        bufferCtx.lineWidth = 0.9;
        bufferCtx.strokeStyle = 'rgba(20, 18, 17, 0.45)';
        bufferCtx.stroke();
      }
    }

    function drawEmptyWheel(cx, cy, radius) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.fillStyle = '#f6ebe3';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#141211';
      ctx.stroke();

      ctx.fillStyle = '#5a5751';
      ctx.font = '600 18px "Archivo Narrow", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No matching titles', cx, cy - 64);
      ctx.restore();
    }

    function draw() {
      const size = cssSize;
      const cx = size / 2;
      const cy = size / 2;
      const outerRadius = size / 2 - 14;
      const hubRadius = Math.max(36, Math.round(size * 0.105));

      ctx.clearRect(0, 0, size, size);

      if (slices.length === 0) {
        drawEmptyWheel(cx, cy, outerRadius);
        drawCenterLensHub(ctx, cx, cy, hubRadius);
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
        ctx.fillStyle = `rgba(197, 57, 30, ${(0.14 + settleBoost * 0.18).toFixed(3)})`;
        ctx.fill();
        ctx.lineWidth = 2.1;
        ctx.strokeStyle = '#c5391e';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, outerRadius + 1.5, start, end);
        ctx.lineWidth = 3.2;
        ctx.strokeStyle = '#182756';
        ctx.stroke();
        ctx.restore();
      }

      drawCenterLensHub(ctx, cx, cy, hubRadius, rotation);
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
      const duration = 360;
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
      const parentWidth = canvas.parentElement?.clientWidth || canvas.getBoundingClientRect().width || 442;
      const parentHeight = canvas.parentElement?.clientHeight || canvas.getBoundingClientRect().height || 442;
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

    return { setSlices, spinToIndex, nudgeSettle, isSpinning, getActiveSlice, resize };
  }

  global.CR = global.CR || {};
  global.CR.createWheel = createWheel;
})(window);
