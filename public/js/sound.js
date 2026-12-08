/**
 * Zero-asset synthesized chess acoustic sound effects via Web Audio API.
 */
export function createSoundEngine() {
  let ctx = null;
  let enabled = true;

  try {
    const saved = localStorage.getItem("lan-chess-sound");
    if (saved === "off") enabled = false;
  } catch {}

  function ensureContext() {
    if (!enabled) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function tone({ freq, type = "triangle", duration = 0.08, gain = 0.16, delay = 0, endFreq }) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const amp = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    }
    amp.gain.setValueAtTime(gain, now);
    amp.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(amp);
    amp.connect(audio.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  function play(kind) {
    if (!enabled) return;
    switch (kind) {
      case "move":
        tone({ freq: 240, endFreq: 135, duration: 0.065, gain: 0.18 });
        break;
      case "capture":
        tone({ freq: 320, endFreq: 110, type: "sawtooth", duration: 0.085, gain: 0.14 });
        tone({ freq: 180, endFreq: 95, duration: 0.07, delay: 0.02, gain: 0.16 });
        break;
      case "castle":
        tone({ freq: 230, endFreq: 140, duration: 0.06, gain: 0.16 });
        tone({ freq: 260, endFreq: 155, duration: 0.06, delay: 0.085, gain: 0.16 });
        break;
      case "check":
        tone({ freq: 580, endFreq: 440, type: "sine", duration: 0.14, gain: 0.2 });
        break;
      case "promote":
        tone({ freq: 440, duration: 0.08, gain: 0.15 });
        tone({ freq: 660, duration: 0.12, delay: 0.08, gain: 0.18 });
        break;
      case "game_start":
        tone({ freq: 392, duration: 0.09, gain: 0.14 });
        tone({ freq: 523.25, duration: 0.14, delay: 0.09, gain: 0.16 });
        break;
      case "game_end":
        tone({ freq: 523.25, duration: 0.11, gain: 0.16 });
        tone({ freq: 392, duration: 0.11, delay: 0.11, gain: 0.15 });
        tone({ freq: 329.63, duration: 0.18, delay: 0.22, gain: 0.16 });
        break;
      case "notify":
        tone({ freq: 620, type: "sine", duration: 0.09, gain: 0.12 });
        break;
      default:
        break;
    }
  }

  function toggle() {
    enabled = !enabled;
    try {
      localStorage.setItem("lan-chess-sound", enabled ? "on" : "off");
    } catch {}
    if (enabled) play("move");
    return enabled;
  }

  function isEnabled() {
    return enabled;
  }

  return { play, toggle, isEnabled };
}
