import { KINETIC_SOUNDS, MELEE_SOUNDS, KILL_SOUNDS } from '../config.js';

/**
 * Real sample-based audio manager powered by downloaded CC0 MP3 files
 * in /sounds/*.mp3, decoded via Web Audio API for zero-latency overlapping playback.
 */
const SOUND_FILES = {
  rifle: './sounds/rifle.mp3',
  rail: './sounds/rail.mp3',
  botShot: './sounds/bot_shot.mp3',
  grapple: './sounds/grapple.mp3',
  hit: './sounds/hit.mp3',
  hurt: './sounds/hurt.mp3',
  switch: './sounds/switch.mp3',
  ambience: './sounds/ambience.mp3',
};
for (const ks of KINETIC_SOUNDS) {
  SOUND_FILES[`kinetic_${ks.id}`] = ks.file;
}
for (const ms of MELEE_SOUNDS) {
  SOUND_FILES[`melee_${ms.id}`] = ms.file;
}
for (const ds of KILL_SOUNDS) {
  SOUND_FILES[`kill_${ds.id}`] = ds.file;
}

export class SoundManager {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    /** @type {Map<string, AudioBuffer>} */
    this.buffers = new Map();
    this.loadingStarted = false;
    this.enabled = true;
    this.volume = 0.65;
    this.ambienceVolume = 0.3;
    this.ambienceSource = null;
    this.ambienceGain = null;
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.enabled ? this.volume : 0;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.loadingStarted) {
      this.loadingStarted = true;
      this._preloadAll();
    }
  }

  async _preloadAll() {
    const entries = Object.entries(SOUND_FILES);
    await Promise.all(
      entries.map(async ([name, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const buf = await this.ctx.decodeAudioData(arr);
          this.buffers.set(name, buf);
          if (name === 'ambience') {
            this._startAmbienceLoop(buf);
          }
        } catch {
          // Silently ignore if a single sound fails to decode
        }
      })
    );
  }

  _startAmbienceLoop(buffer) {
    if (!this.ctx || !this.masterGain || this.ambienceSource) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, this.ctx.currentTime);
    g.gain.linearRampToValueAtTime(this.ambienceVolume, this.ctx.currentTime + 1.8);

    src.connect(g);
    g.connect(this.masterGain);
    src.start();

    this.ambienceSource = src;
    this.ambienceGain = g;
  }

  setAmbienceVolume(vol) {
    this.ambienceVolume = Math.max(0, Math.min(1, vol));
    if (this.ambienceGain && this.ctx) {
      this.ambienceGain.gain.setTargetAtTime(this.ambienceVolume, this.ctx.currentTime, 0.08);
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.enabled ? this.volume : 0, this.ctx.currentTime);
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && this.enabled) {
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
  }

  /**
   * Plays a decoded sound sample with optional gain, pitch jitter, and maxDuration trim.
   */
  play(name, { gain = 1.0, rate = 1.0, pitchJitter = 0.075, maxDuration = 0 } = {}) {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    if (this.ctx.state !== 'running') return;
    const buffer = this.buffers.get(name);
    if (!buffer) return;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const jitter = pitchJitter > 0 ? 1 + (Math.random() - 0.5) * 2 * pitchJitter : 1;
    src.playbackRate.value = Math.max(0.5, Math.min(2.0, rate * jitter));

    const g = this.ctx.createGain();
    g.gain.value = Math.max(0, Math.min(1.5, gain));

    src.connect(g);
    g.connect(this.masterGain);

    if (maxDuration > 0 && maxDuration < buffer.duration) {
      // Quick fade-out envelope so trimmed samples never click
      const now = this.ctx.currentTime;
      g.gain.setValueAtTime(g.gain.value, now + Math.max(0.01, maxDuration - 0.08));
      g.gain.linearRampToValueAtTime(0.0001, now + maxDuration);
      src.start(now);
      src.stop(now + maxDuration + 0.02);
    } else {
      src.start();
    }
  }
}
