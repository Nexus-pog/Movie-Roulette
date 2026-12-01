(function (global) {
  const MUTE_STORAGE_KEY = 'spin-the-wheel:muted';

  /**
   * Synthesize mechanical peg ticks and a warm win chime via Web Audio API.
   */
  function createSoundEngine() {
    let ctx = null;
    let muted = false;

    try {
      muted = global.localStorage.getItem(MUTE_STORAGE_KEY) === 'true';
    } catch {
      muted = false;
    }

    function ensureContext() {
      if (muted) return null;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!ctx) ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    }

    function playTick() {
      const audio = ensureContext();
      if (!audio) return;

      const now = audio.currentTime;
      const osc = audio.createOscillator();
      const gain = audio.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.035);

      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);

      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(now);
      osc.stop(now + 0.045);
    }

    function playWin() {
      const audio = ensureContext();
      if (!audio) return;

      const notes = [523.25, 659.25, 783.99, 1046.5];
      const start = audio.currentTime;

      notes.forEach((freq, idx) => {
        const t = start + idx * 0.085;
        const osc = audio.createOscillator();
        const gain = audio.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);

        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.16, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.55);

        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start(t);
        osc.stop(t + 0.58);
      });
    }

    function setMuted(nextMuted) {
      muted = Boolean(nextMuted);
      try {
        global.localStorage.setItem(MUTE_STORAGE_KEY, String(muted));
      } catch {
        // Ignore storage failures
      }
    }

    function isMuted() {
      return muted;
    }

    function unlock() {
      ensureContext();
    }

    return { playTick, playWin, setMuted, isMuted, unlock };
  }

  global.CR = global.CR || {};
  global.CR.createSoundEngine = createSoundEngine;
})(window);
