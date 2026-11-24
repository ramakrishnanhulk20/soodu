/**
 * The game's sounds, made in the browser with the Web Audio API: no audio files, nothing to download and nothing to
 * license. Each sound is a few oscillators and a burst of filtered noise, shaped by a volume envelope.
 */

export type SoundName = "tap" | "dig" | "bury" | "clue" | "found";

export interface Sounds {
  /** `level` is the clue for "clue": 0 Cold to 4 Burning, or 7 for an unpaid hunt's empty clue. */
  play(name: SoundName, level?: number): void;
  /** Browsers keep audio silent until the visitor touches the page. Call this from that first touch. */
  wake(): void;
  setMuted(muted: boolean): void;
}

/** One note per clue, Cold to Burning, rising with the heat: G3, B3, E4, A4, D5. */
const CLUE_NOTES = [196.0, 246.94, 329.63, 440.0, 587.33];
const UNPAID_NOTE = 146.83;
/** The find: C5, E5, G5, C6, one after another. */
const FOUND_NOTES = [523.25, 659.25, 783.99, 1046.5];
const MASTER_GAIN = 0.5;
const SILENT = 0.0001;

type Wave = "sine" | "triangle";

function createSounds(): Sounds {
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  let noise: AudioBuffer | null = null;
  let muted = false;

  const open = (): AudioContext | null => {
    if (context !== null) return context;
    const Maker = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Maker === undefined) return null;
    try {
      context = new Maker();
    } catch {
      return null;
    }
    master = context.createGain();
    master.gain.value = MASTER_GAIN;
    master.connect(context.destination);
    return context;
  };

  // Only a context that is already running plays: a sound asked for before the visitor's first touch is dropped,
  // never queued, so nothing bursts out late.
  const running = (): { ctx: AudioContext; out: GainNode } | null => {
    if (muted || context === null || master === null || context.state !== "running") return null;
    return { ctx: context, out: master };
  };

  const tone = (ctx: AudioContext, out: GainNode, at: number, frequency: number, shape: { wave?: Wave; decay: number; gain: number; glideTo?: number }) => {
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    oscillator.type = shape.wave ?? "triangle";
    oscillator.frequency.setValueAtTime(frequency, at);
    if (shape.glideTo !== undefined) oscillator.frequency.exponentialRampToValueAtTime(shape.glideTo, at + shape.decay);
    envelope.gain.setValueAtTime(SILENT, at);
    envelope.gain.exponentialRampToValueAtTime(shape.gain, at + 0.006);
    envelope.gain.exponentialRampToValueAtTime(SILENT, at + 0.006 + shape.decay);
    oscillator.connect(envelope).connect(out);
    oscillator.start(at);
    oscillator.stop(at + shape.decay + 0.06);
  };

  const burst = (ctx: AudioContext, out: GainNode, at: number, shape: { duration: number; gain: number; filter: BiquadFilterType; frequency: number }) => {
    if (noise === null) {
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const envelope = ctx.createGain();
    source.buffer = noise;
    filter.type = shape.filter;
    filter.frequency.value = shape.frequency;
    envelope.gain.setValueAtTime(shape.gain, at);
    envelope.gain.exponentialRampToValueAtTime(SILENT, at + shape.duration);
    source.connect(filter).connect(envelope).connect(out);
    source.start(at);
    source.stop(at + shape.duration + 0.02);
  };

  return {
    play(name, level = 0) {
      const live = running();
      if (live === null) return;
      const { ctx, out } = live;
      const now = ctx.currentTime + 0.01;
      switch (name) {
        case "tap":
          tone(ctx, out, now, 880, { wave: "sine", decay: 0.06, gain: 0.07 });
          return;
        case "dig":
          // A shovel going into sand: a dull thump under a short hiss.
          tone(ctx, out, now, 120, { wave: "sine", decay: 0.16, gain: 0.3, glideTo: 55 });
          burst(ctx, out, now, { duration: 0.18, gain: 0.2, filter: "lowpass", frequency: 1100 });
          return;
        case "bury":
          // Timed to the picture: the treasure lands 0.7 s after it is dropped, and the sand shimmers at 1.65 s.
          tone(ctx, out, now + 0.7, 95, { wave: "sine", decay: 0.28, gain: 0.34, glideTo: 45 });
          burst(ctx, out, now + 0.7, { duration: 0.2, gain: 0.12, filter: "lowpass", frequency: 700 });
          [1318.5, 1760, 2093].forEach((frequency, i) => tone(ctx, out, now + 1.65 + i * 0.12, frequency, { wave: "sine", decay: 0.25, gain: 0.05 }));
          return;
        case "clue": {
          if (level === 7) {
            tone(ctx, out, now, UNPAID_NOTE, { decay: 0.4, gain: 0.14 });
            return;
          }
          const heat = Math.min(4, Math.max(0, Math.trunc(level)));
          const note = CLUE_NOTES[heat];
          tone(ctx, out, now, note, { decay: 0.45, gain: 0.2 });
          tone(ctx, out, now, note * 2, { wave: "sine", decay: 0.3, gain: 0.05 });
          // The warmer the clue, the more notes it gets: a fifth from Warm, an octave on top for Burning.
          if (heat >= 2) tone(ctx, out, now + 0.09, note * 1.5, { decay: 0.4, gain: 0.14 });
          if (heat >= 4) tone(ctx, out, now + 0.18, note * 2, { decay: 0.5, gain: 0.12 });
          return;
        }
        case "found":
          FOUND_NOTES.forEach((frequency, i) => {
            tone(ctx, out, now + i * 0.09, frequency, { decay: 0.5, gain: 0.2 });
            tone(ctx, out, now + i * 0.09, frequency * 2, { wave: "sine", decay: 0.3, gain: 0.05 });
          });
          [1046.5, 1318.5, 1568].forEach((frequency) => tone(ctx, out, now + 0.45, frequency, { wave: "sine", decay: 0.9, gain: 0.08 }));
          burst(ctx, out, now + 0.36, { duration: 0.5, gain: 0.05, filter: "highpass", frequency: 5000 });
          return;
      }
    },
    wake() {
      if (muted) return;
      const ctx = open();
      if (ctx !== null && ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    },
    setMuted(next) {
      muted = next;
    },
  };
}

let shared: Sounds | null = null;

/**
 * The page's one set of sounds. Signing in remounts the game screen, and a set made per mount would close the
 * audio the visitor's first touch had just woken, so the set outlives the screen and lasts as long as the page.
 */
export function pageSounds(): Sounds {
  // On the server nothing is ever played; a fresh, idle set per call keeps requests apart.
  if (typeof window === "undefined") return createSounds();
  shared ??= createSounds();
  return shared;
}
