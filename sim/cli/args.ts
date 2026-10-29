/** Tiny `--key value` / `--flag` parser; no dependency needed for this. */
export function parseArgs(argv = process.argv.slice(2)): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = "true";
    else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

export const num = (v: string | undefined, d: number): number => (v === undefined ? d : Number(v));

export function progress(done: number, total: number, extra = ""): void {
  if (done % Math.max(1, Math.floor(total / 40)) !== 0 && done !== total) return;
  process.stdout.write(`\r  ${done}/${total} ${extra}      `);
  if (done === total) process.stdout.write("\n");
}

/** Wilson 95% interval for a win rate — how much a number from N games can be trusted. */
export function wilson(wins: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}

/** Wilson lower bound at `z` standard errors (1.28 = one-sided 90%). */
export function lowerBound(wins: number, n: number, z: number): number {
  if (n === 0) return 0;
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return (c - m) / d;
}
