/**
 * Deterministic seeded PRNG (Mulberry32) so city generation is reproducible for any seed.
 */
export class SeededRandom {
  constructor(seed = 42) {
    this.state = (seed | 0) + 0x6d2b79f5;
    if (this.state === 0) this.state = 0x6d2b79f5;
  }

  /** Returns a float in [0, 1). */
  next() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns a float in [min, max). */
  range(min, max) {
    return min + this.next() * (max - min);
  }

  /** Returns an integer in [0, max). */
  int(max) {
    return Math.floor(this.next() * max);
  }

  /** Picks a random element from an array. */
  pick(arr) {
    return arr[this.int(arr.length)];
  }
}
