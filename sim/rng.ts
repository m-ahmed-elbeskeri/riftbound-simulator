/** mulberry32 — small, fast, seedable. Every random choice in the sim goes through one. */
export type Rng = () => number;

export function rng(seed: number): Rng {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(xs: readonly T[], r: Rng): T => xs[Math.floor(r() * xs.length)]!;

export function shuffle<T>(xs: readonly T[], r: Rng): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Derive an independent stream from a seed and some salts. */
export function mix(seed: number, ...salts: number[]): number {
  let s = seed >>> 0;
  for (const salt of salts) {
    s = Math.imul(s ^ (salt + 0x9e3779b9 + (s << 6) + (s >>> 2)), 0x85ebca6b) >>> 0;
  }
  return s;
}
