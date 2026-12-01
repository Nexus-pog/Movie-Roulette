(function (global) {
  /**
   * GSAP + ScrollTrigger Motion Controller for Cinema Roulette.
   * Intentionally bypasses prefers-reduced-motion: reduce per product specification
   * so fluid Apple-style choreography and full physics run unconditionally.
   */
  function createMotionController() {
    const gsap = global.gsap;
    const ScrollTrigger = global.ScrollTrigger;
    const hasGsap = Boolean(gsap && ScrollTrigger);

    if (hasGsap) {
      gsap.registerPlugin(ScrollTrigger);
      document.documentElement.classList.add('gsap-ready');
    }

    let introPlayed = false;
    let scrollBound = false;

    function playIntro() {
      if (introPlayed || !hasGsap) return;
      introPlayed = true;
      const wheelShellEl = document.getElementById('wheel-shell');
      const spinBtnEl = document.getElementById('spin-btn');
      const pills = gsap.utils.toArray('.filter-strip > *');
      const cards = gsap.utils.toArray('.workspace-grid .studio-card');

      if (cards.length > 0) {
        gsap.from(cards, {
          y: 12,
          scale: 0.99,
          duration: 0.48,
          stagger: 0.06,
          ease: 'power3.out',
          clearProps: 'transform',
        });
      }
      if (wheelShellEl) {
        gsap.from(wheelShellEl, {
          scale: 0.95,
          rotate: -6,
          duration: 0.56,
          ease: 'power3.out',
          clearProps: 'transform',
        });
      }
      if (pills.length > 0) {
        gsap.from(pills, {
          y: 5,
          duration: 0.34,
          stagger: 0.022,
          ease: 'power2.out',
          clearProps: 'transform',
        });
      }
      if (spinBtnEl) {
        gsap.from(spinBtnEl, {
          y: 6,
          scale: 0.985,
          duration: 0.38,
          delay: 0.06,
          ease: 'power2.out',
          clearProps: 'transform',
        });
      }
    }

    function setupResponsiveScroll() {
      if (!hasGsap || scrollBound) return;
      scrollBound = true;

      const appendixBlocks = gsap.utils.toArray('.appendix-block');
      if (appendixBlocks.length > 0) {
        gsap.from(appendixBlocks, {
          y: 18,
          opacity: 0.2,
          duration: 0.48,
          stagger: 0.07,
          ease: 'power3.out',
          immediateRender: false,
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: '#appendix-controls',
            start: 'top 92%',
            once: true,
          },
        });
      }

      const indexRows = gsap.utils.toArray('.index-row');
      if (indexRows.length > 0) {
        gsap.from(indexRows, {
          y: 16,
          opacity: 0.25,
          scale: 0.97,
          duration: 0.42,
          stagger: 0.045,
          ease: 'power3.out',
          immediateRender: false,
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: '#catalog-index',
            start: 'top 92%',
            once: true,
          },
        });
      }

      const colophon = document.querySelector('.broadsheet-colophon');
      if (colophon) {
        gsap.from(colophon, {
          y: 10,
          opacity: 0.25,
          duration: 0.36,
          ease: 'power2.out',
          immediateRender: false,
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: colophon,
            start: 'top 97%',
            once: true,
          },
        });
      }
    }

    function refreshPanelScroll() {
      if (!hasGsap) return;
      ScrollTrigger.refresh();
    }

    function animateTabSwitch(panelEl) {
      if (!panelEl || !hasGsap) return;
      const rows = panelEl.querySelectorAll('.ledger-row, .ledger-locked-card');
      if (rows.length > 0) {
        gsap.fromTo(
          rows,
          { opacity: 0.15, y: 8 },
          {
            opacity: 1,
            y: 0,
            duration: 0.26,
            stagger: 0.028,
            ease: 'power3.out',
            clearProps: 'transform,opacity',
          },
        );
      }
    }

    function animateLedgerUnlock(panelEl) {
      if (!panelEl || !hasGsap) return;
      const targets = panelEl.querySelectorAll('.ledger-row, .ledger-locked-card');
      if (targets.length === 0) return;
      gsap.fromTo(
        targets,
        { opacity: 0.15, y: 10 },
        {
          opacity: 1,
          y: 0,
          duration: 0.32,
          stagger: 0.035,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        },
      );
    }

    function animateFilterChange(wheelShellEl) {
      if (!wheelShellEl || !hasGsap) return;
      gsap.fromTo(
        wheelShellEl,
        { scale: 0.985, rotate: -1.6 },
        {
          scale: 1,
          rotate: 0,
          duration: 0.32,
          ease: 'back.out(1.6)',
          clearProps: 'transform',
        },
      );
    }

    function animateSpinStart(wheelShellEl, hubBtnEl, spinBtnEl) {
      if (!hasGsap) return;
      if (spinBtnEl) {
        gsap.fromTo(
          spinBtnEl,
          { scale: 0.96 },
          { scale: 1, duration: 0.28, ease: 'back.out(2)', clearProps: 'transform' },
        );
      }
      if (wheelShellEl) {
        gsap.fromTo(
          wheelShellEl,
          { scale: 1 },
          { scale: 1.022, duration: 0.22, yoyo: true, repeat: 1, ease: 'power2.out', clearProps: 'transform' },
        );
      }
      if (hubBtnEl) {
        gsap.fromTo(
          hubBtnEl,
          { scale: 0.9, rotate: -18 },
          { scale: 1, rotate: 0, duration: 0.36, ease: 'back.out(2.2)', clearProps: 'transform' },
        );
      }
    }

    function animateWinnerLock(needleReadoutEl, programNoteEl) {
      if (!hasGsap) return;
      if (needleReadoutEl) {
        gsap.fromTo(
          needleReadoutEl,
          { scale: 0.98, y: 2 },
          { scale: 1.015, y: 0, duration: 0.2, yoyo: true, repeat: 1, ease: 'power2.out', clearProps: 'transform' },
        );
      }
      if (programNoteEl) {
        const items = programNoteEl.querySelectorAll('.note-title, .note-meta, .note-synopsis');
        if (items.length > 0) {
          gsap.fromTo(
            items,
            { opacity: 0.25, y: 6 },
            {
              opacity: 1,
              y: 0,
              duration: 0.28,
              stagger: 0.04,
              ease: 'power3.out',
              clearProps: 'transform,opacity',
            },
          );
        }
      }
    }

    function animateModalOpen(dialogEl) {
      if (!dialogEl || !hasGsap) return;
      const sheet = dialogEl.querySelector('.dialog-sheet');
      gsap.fromTo(
        dialogEl,
        { opacity: 0, y: 18, scale: 0.96 },
        { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'power3.out', clearProps: 'transform' },
      );
      if (sheet) {
        const candidates = sheet.querySelectorAll(
          '.dialog-header, .dialog-lead, .auth-tabs, .auth-field, .auth-submit-row, .session-active-plate, .session-region-row, .session-active-actions, .winner-badges, .winner-synopsis, .watch-modal-meta, .where-to-watch-panel, .winner-countdown-box, .winner-rating-box, .winner-actions',
        );
        const revealTargets = Array.from(candidates).filter(
          (el) => !el.hidden && !el.closest('[hidden]'),
        );
        if (revealTargets.length > 0) {
          gsap.fromTo(
            revealTargets,
            { opacity: 0, y: 10 },
            {
              opacity: 1,
              y: 0,
              duration: 0.3,
              delay: 0.04,
              stagger: 0.035,
              ease: 'power3.out',
              clearProps: 'transform,opacity',
            },
          );
        }
      }
    }

    async function animateModalClose(dialogEl) {
      if (!dialogEl || !hasGsap) return;
      await new Promise((resolve) => {
        gsap.to(dialogEl, {
          opacity: 0,
          y: 10,
          scale: 0.97,
          duration: 0.18,
          ease: 'power2.in',
          onComplete: () => {
            gsap.set(dialogEl, { clearProps: 'opacity,transform' });
            resolve();
          },
        });
      });
    }

    function animateRowEnter(rowEl) {
      if (!rowEl || !hasGsap) return;
      gsap.fromTo(
        rowEl,
        { opacity: 0, y: -8, scale: 0.985 },
        { opacity: 1, y: 0, scale: 1, duration: 0.3, ease: 'power3.out', clearProps: 'transform' },
      );
    }

    async function animateRowLeave(rowEl) {
      if (!rowEl || !rowEl.isConnected || !hasGsap) return;
      await new Promise((resolve) => {
        gsap.to(rowEl, {
          opacity: 0,
          x: 12,
          duration: 0.18,
          ease: 'power2.in',
          onComplete: resolve,
        });
      });
    }

    function animateCount(el, nextValue) {
      if (!el) return;
      const target = Number(nextValue) || 0;
      const current = parseInt(el.textContent || '0', 10);
      if (!hasGsap || Number.isNaN(current) || current === target) {
        el.textContent = String(target);
        return;
      }
      const counter = { val: current };
      gsap.to(counter, {
        val: target,
        duration: 0.18,
        ease: 'power2.out',
        overwrite: 'auto',
        onUpdate: () => {
          el.textContent = String(Math.round(counter.val));
        },
        onComplete: () => {
          el.textContent = String(target);
        },
      });
    }

    function animateWatchPanel(container) {
      if (!container || !hasGsap) return;
      const targets = container.querySelectorAll('.watch-provider-pill, .watch-link-btn');
      if (targets.length === 0) return;
      gsap.fromTo(
        targets,
        { opacity: 0, y: 6 },
        {
          opacity: 1,
          y: 0,
          duration: 0.24,
          stagger: 0.02,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        },
      );
    }

    function animateStarSelection(starWrap, score) {
      if (!starWrap || !hasGsap) return;
      const buttons = Array.from(starWrap.querySelectorAll('.star-btn'));
      const count = Math.max(0, Math.min(buttons.length, Number(score) || 0));
      const targets = buttons
        .slice(0, count)
        .map((btn) => btn.querySelector('.star-svg') || btn);
      if (targets.length === 0) return;
      gsap.fromTo(
        targets,
        { scale: 0.75 },
        {
          keyframes: [
            { scale: 1.2, duration: 0.14, ease: 'power2.out' },
            { scale: 1, duration: 0.15, ease: 'power2.inOut' },
          ],
          stagger: 0.03,
          clearProps: 'transform',
        },
      );
    }

    const controller = {
      playIntro,
      setupResponsiveScroll,
      refreshPanelScroll,
      animateTabSwitch,
      animateLedgerUnlock,
      animateFilterChange,
      animateSpinStart,
      animateWinnerLock,
      animateModalOpen,
      animateModalClose,
      animateRowEnter,
      animateRowLeave,
      animateCount,
      animateWatchPanel,
      animateStarSelection,
    };

    global.CR = global.CR || {};
    global.CR.animations = controller;
    return controller;
  }

  global.CR = global.CR || {};
  global.CR.createMotionController = createMotionController;
  global.CR.animations = createMotionController();
})(window);
