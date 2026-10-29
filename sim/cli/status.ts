/**
 * Console status for long runs: a live progress line with a bar, rate and
 * time left, the window title kept up to date (visible from the taskbar), and
 * a few formatting helpers. Plain ANSI, which Windows 10+ consoles understand.
 */
const tty = process.stdout.isTTY === true;

export const c = {
  bold: (s: string) => (tty ? `\x1b[1m${s}\x1b[22m` : s),
  dim: (s: string) => (tty ? `\x1b[2m${s}\x1b[22m` : s),
  green: (s: string) => (tty ? `\x1b[32m${s}\x1b[39m` : s),
  red: (s: string) => (tty ? `\x1b[31m${s}\x1b[39m` : s),
  yellow: (s: string) => (tty ? `\x1b[33m${s}\x1b[39m` : s),
  cyan: (s: string) => (tty ? `\x1b[36m${s}\x1b[39m` : s),
};

export function duration(ms: number): string {
  const m = Math.round(ms / 60000);
  if (ms < 60000) return `${Math.max(0, Math.round(ms / 1000))}s`;
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function bar(frac: number, width = 24): string {
  const f = Math.max(0, Math.min(1, frac));
  const full = Math.round(f * width);
  return c.cyan("█".repeat(full)) + c.dim("░".repeat(width - full));
}

export function setTitle(text: string): void {
  if (tty) process.stdout.write(`\x1b]0;${text}\x07`);
}

let liveShown = false;
/** Rewrite the current line in place (or print it, when not a console). */
export function live(line: string): void {
  if (!tty) return;
  process.stdout.write(`\r\x1b[2K${line}`);
  liveShown = true;
}

/** Print a line for good, clearing any live line first. */
export function say(line = ""): void {
  if (liveShown && tty) process.stdout.write("\r\x1b[2K");
  liveShown = false;
  console.log(line);
}

/** A progress tracker for `total` items: bar, count, rate per minute and time left. */
export function tracker(label: string, total: number, unit = "games") {
  const t0 = Date.now();
  let lastDraw = 0;
  return {
    t0,
    elapsed: () => Date.now() - t0,
    /** Estimated time left, or null before anything has finished. */
    left(done: number): number | null {
      if (done === 0) return null;
      return ((Date.now() - t0) / done) * (total - done);
    },
    draw(done: number, extra = "", force = false): void {
      const now = Date.now();
      if (!force && done < total && now - lastDraw < 250) return;
      lastDraw = now;
      const mins = (now - t0) / 60000;
      const rate = mins > 0 ? done / mins : 0;
      const left = this.left(done);
      live(`  ${label.padEnd(12)} ${bar(done / Math.max(1, total))} ${String(done).padStart(String(total).length)}/${total} ${unit}  ${c.dim(`${rate.toFixed(1)}/min`)}  ${left === null ? "" : `about ${duration(left)} left`}${extra ? `  ${extra}` : ""}`);
    },
  };
}
