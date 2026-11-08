/**
 * The trained play network (plan Phase B, `python -m rift.train`) as the viewer's bot: the
 * agent spec `net:<checkpoint>`, any file `rift.evaluate --a` accepts, played greedily.
 *
 * **With play-time search** (plan B6): `net+search:<settings>@<checkpoint>`, for example
 * `net+search:sims=256,worlds=16@runs/cloud-results/network.pt`. The shape is `make_agent`'s
 * (`kind:args@file`), and kind and settings are exactly `rift.evaluate --agent`'s
 * (`python/rift/README.md`); `net+search@<checkpoint>` takes the search's defaults. Each
 * decision samples worlds from what the bot's seat could know and searches them to the end of
 * the opponent's next turn (`LiveGame.search`).
 *
 * The network runs in Python (`python/rift/netplay.py`), one long-lived process per
 * checkpoint, started when a game first asks for it and stopped when no game has used it for
 * a while. It speaks JSON lines on stdin and stdout.
 *
 * **It sees what it was trained to see.** Its observation holds memory a state does not:
 * recent events, the cards seen, how long hidden cards were held (`port/OBS.md`). So each game
 * is mirrored in Rust (`rb_py.LiveGame`), dealt from the same seed, decks and battlefields as
 * here, and every move this side applies, the person's and the bot's, is sent there as its
 * engine actions: a person's moves include rune taps (`runeMoves`) that no bot's list has, so
 * indexes would not do. The TypeScript engine is the oracle (`engine/CLAUDE.md`): each move
 * carries this side's state hash, and the first move the two engines disagree on stops the
 * game, with both states written to `runs/netplay/` for `sim/cli/summary-diff.ts`.
 *
 * **Asynchronous.** `choose` is a promise, so the server keeps serving while the network
 * thinks, and the moves sent before it are applied there first (one pipe, in order). Sending a
 * move does not wait: its hash comes back later, and a mismatch fails the next `choose`.
 *
 * Environment: `RB_PYTHON` (default `python`), `RB_PY_DLL` (default: the newest
 * `rb_py.dll` under `riftbound-rs/`), `RB_NET_DEVICE` (`cpu`, `cuda` or `auto`, for every
 * game). Without it the network alone runs on the CPU, and a searched game on the GPU if there
 * is one (`auto`): the search asks the network about 16 positions a round, and a decision at
 * `DEFAULT_SEARCH` took 1.5 s on this PC's GPU, 2.9 s on its CPU (plan/STATUS.md, B6, "On a
 * live game"). A process is per checkpoint and device, so a searched game and a plain one have
 * a process each.
 */
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { canon, hashLines } from "../../engine/referee/canon.js";
import { stateHash, summarize } from "../../engine/referee/summary.js";
import type { Action, GameState, PlayerId } from "../engine.js";
import type { DeckSpec } from "../deck.js";
import type { Move } from "../moves.js";

export const NET_PREFIX = "net:";
/** The network with play-time search, `rift.evaluate`'s agent name. */
export const SEARCH_PREFIX = "net+search";
/**
 * The search the viewer offers for human play: the most that stayed under about 2 s a decision
 * on this PC's GPU (1.5 s on average; 512 took 2.4 s), and stronger than the network alone
 * (plan/STATUS.md, B6, "On a live game").
 */
export const DEFAULT_SEARCH = "sims=256,worlds=16";

export function isNetSpec(spec: string): boolean {
  return spec.startsWith(NET_PREFIX) || spec.startsWith(`${SEARCH_PREFIX}:`) || spec.startsWith(`${SEARCH_PREFIX}@`);
}

/** A network spec's checkpoint, and its search settings (`""` for the defaults), or null for none. */
export function parseNetSpec(spec: string): { checkpoint: string; search: string | null } {
  if (spec.startsWith(NET_PREFIX)) {
    const path = spec.slice(NET_PREFIX.length).trim();
    if (path === "") throw new Error("net: needs a checkpoint, as net:<path to .pt>");
    return { checkpoint: path, search: null };
  }
  if (!isNetSpec(spec)) throw new Error(`not a network spec: ${spec}`);
  // The settings never hold an "@", and a path may: the first one ends them.
  const at = spec.indexOf("@");
  if (at < 0) throw new Error(`${spec}: the checkpoint goes after "@", as ${SEARCH_PREFIX}:${DEFAULT_SEARCH}@<path to .pt>`);
  const head = spec.slice(0, at);
  const path = spec.slice(at + 1).trim();
  if (path === "") throw new Error(`${spec}: no checkpoint after "@"`);
  const search = head === SEARCH_PREFIX ? "" : head.slice(SEARCH_PREFIX.length + 1);
  for (const part of search === "" ? [] : search.split(",")) {
    if (!/^[a-z_]+=[^=,@]+$/.test(part)) throw new Error(`${spec}: "${part}" is not a setting, as sims=256`);
  }
  return { checkpoint: path, search };
}

/** How long a process is kept after its last game ends, so the next game starts at once. */
const IDLE_MS = Number(process.env.RB_NET_IDLE_MS ?? 10 * 60_000);
/** A game nobody has moved in for this long is let go (the viewer never deletes a session). */
const ABANDON_MS = Number(process.env.RB_NET_ABANDON_MS ?? 60 * 60_000);
/** Loading Torch and a checkpoint takes about 6 seconds on this PC; a busy one may take longer. */
const READY_MS = 180_000;

interface Reply {
  id: number | null;
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

interface Ready {
  ready: boolean;
  error?: string;
  checkpoint?: string;
  update?: number;
  device?: string;
  seconds?: number;
}

function newest(paths: string[]): string | undefined {
  const found = paths.filter((p) => existsSync(p));
  return found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

/** `RB_PY_DLL`, or the newest build under `riftbound-rs/` (`python/rift/README.md`). */
export function findDll(root = resolve(".")): string | undefined {
  if (process.env.RB_PY_DLL) return resolve(process.env.RB_PY_DLL);
  const file = process.platform === "win32" ? "rb_py.dll" : "librb_py.so";
  // Every profile's folder, not a fixed list: builds use their own profiles (coord-rel, bc-fast,
  // ...) and old ones are deleted, and a fixed list fell back to a build from before `LiveGame`.
  return newest(
    ["target-shared", "target"].flatMap((t) => {
      const base = join(root, "riftbound-rs", t);
      return existsSync(base) ? readdirSync(base).map((p) => join(base, p, file)) : [];
    }),
  );
}

/** One Python process serving one checkpoint, shared by every game that plays it. */
class NetProcess {
  readonly ready: Promise<Ready>;
  users = 0;
  private child: ChildProcessByStdio<Writable, Readable, Readable>;
  private waiting = new Map<number, (reply: Reply) => void>();
  private queue: string[] = [];
  private live = false;
  private next = 1;
  private stderr: string[] = [];
  private gone: string | null = null;
  private idle: NodeJS.Timeout | null = null;

  constructor(
    readonly key: string,
    checkpoint: string,
    device: string,
  ) {
    const root = resolve(".");
    const dll = findDll(root);
    const python = process.env.RB_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
    const spawned = Date.now();
    this.child = spawn(python, ["-m", "rift.netplay", "--checkpoint", checkpoint, "--device", device], {
      cwd: join(root, "python"),
      env: { ...process.env, ...(dll !== undefined ? { RB_PY_DLL: dll } : {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const lines = createInterface({ input: this.child.stdout });
    let started: (r: Ready) => void = () => {};
    let refused: (e: Error) => void = () => {};
    this.ready = new Promise<Ready>((ok, no) => {
      started = ok;
      refused = no;
    });
    // A rejection nobody awaits yet is not an error of its own: every request reports it.
    this.ready.catch(() => {});
    const timer = setTimeout(() => refused(new Error(`the network did not start within ${READY_MS / 1000} s${this.tail()}`)), READY_MS);
    timer.unref();
    lines.on("line", (line) => {
      let value: Reply & Ready;
      try {
        value = JSON.parse(line) as Reply & Ready;
      } catch {
        this.stderr.push(line);
        return;
      }
      if (!this.live && "ready" in value) {
        clearTimeout(timer);
        if (value.ready) {
          this.live = true;
          console.log(`net: ${checkpoint} (update ${value.update ?? "?"}) on ${value.device}, ready ${((Date.now() - spawned) / 1000).toFixed(1)} s after it started`);
          for (const text of this.queue.splice(0)) this.child.stdin.write(text);
          started(value);
        } else refused(new Error(value.error ?? "the network refused to start"));
        return;
      }
      const answer = typeof value.id === "number" ? this.waiting.get(value.id) : undefined;
      if (answer !== undefined) {
        this.waiting.delete(value.id as number);
        answer(value);
      }
    });
    this.child.stderr.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line.trim() === "") continue;
        this.stderr.push(line);
        if (this.stderr.length > 40) this.stderr.shift();
      }
    });
    const end = (why: string) => {
      if (this.gone !== null) return;
      this.gone = why;
      processes.delete(this.key);
      clearTimeout(timer);
      refused(new Error(`${why}${this.tail()}`));
      for (const [id, answer] of this.waiting) answer({ id, ok: false, error: `${why}${this.tail()}` });
      this.waiting.clear();
    };
    this.child.on("error", (e) => end(`the network's process could not run (${python}): ${e.message}`));
    this.child.on("exit", (code) => end(`the network's process exited (code ${code})`));
  }

  private tail(): string {
    return this.stderr.length > 0 ? `\n${this.stderr.slice(-12).join("\n")}` : "";
  }

  /** Send one request; replies come back in order. Waits for the process to be ready. */
  request(op: string, body: Record<string, unknown>): Promise<Reply> {
    if (this.gone !== null) return Promise.resolve({ id: null, ok: false, error: this.gone });
    const id = this.next++;
    const text = `${JSON.stringify({ id, op, ...body })}\n`;
    const reply = new Promise<Reply>((ok) => this.waiting.set(id, ok));
    if (this.live) this.child.stdin.write(text);
    else this.queue.push(text);
    // Not yet started: the request is answered by the refusal, if that is how it ends.
    if (!this.live) this.ready.catch((e: Error) => this.waiting.get(id)?.({ id, ok: false, error: e.message }));
    return reply;
  }

  hold(): void {
    this.users += 1;
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = null;
  }

  letGo(): void {
    this.users -= 1;
    if (this.users > 0) return;
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    this.idle.unref();
  }

  stop(): void {
    if (this.gone !== null) return;
    if (this.live) this.child.stdin.write(`${JSON.stringify({ id: 0, op: "quit" })}\n`);
    this.child.stdin.end();
    processes.delete(this.key);
  }
}

const processes = new Map<string, NetProcess>();
const games = new Set<NetBot>();
let counter = 0;

/** Every game let go after `ABANDON_MS` untouched, checked once a minute. */
const sweep = setInterval(() => {
  const now = Date.now();
  for (const bot of games) if (now - bot.touched > ABANDON_MS) bot.close();
}, 60_000);
sweep.unref();

/** What a mismatch writes: this side's state, as a summary `summary-diff.ts` reads. */
function dumpOurs(game: string, step: number, state: GameState): string {
  const dir = join(resolve("."), "runs", "netplay");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${game}-step${step}-ts.json`);
  writeFileSync(file, JSON.stringify(summarize(state)));
  return file;
}

/** The network playing one seat of one game. */
export class NetBot {
  readonly name: string;
  readonly checkpoint: string;
  /** The search's settings as the spec names them (`""` for the defaults), or null for the network alone. */
  readonly search: string | null;
  /** Decisions the network was asked, the simulations searched for them, and the seconds they took there. */
  asked = 0;
  sims = 0;
  thinking = 0;
  /** Moves whose hash this side and Rust agreed on. */
  checked = 0;
  /** Moves sent to Rust so far. */
  sent = 0;
  /** Decisions where the two engines' move lists differed in order or content, though the move was found. */
  listsDiffered = 0;
  /** The network's last estimate that it wins, or undefined for a forced move. */
  lastValue: number | undefined;
  touched = Date.now();
  private proc: NetProcess;
  private game: string;
  private failure: Error | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private closed = false;

  /** Start (or share) the process for this spec's checkpoint. Nothing is awaited here. */
  constructor(spec: string) {
    const parsed = parseNetSpec(spec);
    this.search = parsed.search;
    this.checkpoint = resolve(parsed.checkpoint);
    if (!existsSync(this.checkpoint)) throw new Error(`no checkpoint ${this.checkpoint}`);
    this.name = spec;
    const device = process.env.RB_NET_DEVICE ?? (this.search === null ? "cpu" : "auto");
    const key = `${this.checkpoint}|${device}`;
    let proc = processes.get(key);
    if (proc === undefined) {
      proc = new NetProcess(key, this.checkpoint, device);
      processes.set(key, proc);
    }
    proc.hold();
    this.proc = proc;
    this.game = `n${Date.now().toString(36)}${counter++}`;
    games.add(this);
  }

  /** Resolves once the network is loaded, or rejects with why it is not (a checkpoint this build refuses). */
  async ready(): Promise<void> {
    await this.proc.ready;
  }

  private fail(error: Error): Error {
    this.failure ??= error;
    return this.failure;
  }

  private check(): void {
    if (this.failure !== null) throw this.failure;
    if (this.closed) throw new Error("the network has let this game go");
  }

  /** The network's battlefield for `mine` against `theirs`, chosen before the deal as `MatchEnv` asks it. */
  async battlefield(mine: DeckSpec, theirs: DeckSpec, seed: number): Promise<string> {
    const r = await this.proc.request("battlefield", { mine: JSON.stringify(mine), theirs: JSON.stringify(theirs), seed });
    if (!r.ok) throw new Error(`the network's battlefield: ${r.error}`);
    return String(r.battlefield);
  }

  /** Deal the mirror: the same `startGame(duelSetup(...))` as the viewer's, checked by its hash. */
  async start(decks: [DeckSpec, DeckSpec], seed: number, picks: [string | undefined, string | undefined], state: GameState): Promise<void> {
    const want = stateHash(state);
    const r = await this.proc.request("new", { game: this.game, decks: decks.map((d) => JSON.stringify(d)), seed, picks: picks.map((p) => p ?? null), ...(this.search !== null ? { search: this.search } : {}) });
    if (!r.ok) throw this.fail(new Error(`the network could not deal this game: ${r.error}`));
    if (r.hash !== want) {
      const file = dumpOurs(this.game, 0, state);
      throw this.fail(new Error(`the Rust mirror dealt a different game: the viewer's state hash is ${want}, Rust's ${String(r.hash)}. The viewer's state is in ${file}`));
    }
  }

  /** A move this side applied, reaching `state`: sent on at once, its hash checked when Rust answers. */
  forward(actions: readonly Action[], state: GameState): void {
    if (this.failure !== null || this.closed) return;
    this.touched = Date.now();
    const step = ++this.sent;
    const want = stateHash(state);
    this.last = this.proc.request("apply", { game: this.game, actions: JSON.stringify(actions), hash: want }).then((r) => {
      if (r.ok && r.hash === want) {
        this.checked += 1;
        return;
      }
      const file = dumpOurs(this.game, step, state);
      this.fail(new Error(`${r.error ?? `the Rust mirror went out of step at move ${step}: the viewer's hash is ${want}, Rust's ${String(r.hash)}`}. The viewer's state is in ${file}`));
    });
  }

  /** Every move sent so far is checked: throws the first mismatch, if there was one. */
  async settled(): Promise<void> {
    await this.last;
    if (this.failure !== null) throw this.failure;
  }

  /**
   * The network's move for `actor`, as an index into `moves`, the viewer's list. Rust's list
   * should be the same list in the same order (port parity, `port/REFEREE.md` section 3): the
   * pick is taken by index when the lists' hashes agree, and by its engine actions otherwise,
   * which is counted and said.
   */
  async choose(actor: PlayerId, moves: Move[]): Promise<number> {
    this.check();
    this.touched = Date.now();
    if (moves.length === 1) {
      this.lastValue = undefined;
      return 0;
    }
    const r = await this.proc.request("choose", { game: this.game, seat: actor });
    await this.settled();
    if (!r.ok) throw this.fail(new Error(`the network: ${r.error}`));
    this.lastValue = typeof r.win === "number" ? r.win : undefined;
    this.asked += 1;
    this.sims += typeof r.sims === "number" ? r.sims : 0;
    this.thinking += typeof r.seconds === "number" ? r.seconds : 0;
    const items = moves.map((m) => canon(m.actions));
    const pick = Number(r.pick);
    if (r.o === hashLines(items) && items[pick] === r.actions) return pick;
    const at = items.indexOf(String(r.actions));
    if (at < 0) throw this.fail(new Error(`the network chose a move the viewer does not have: ${String(r.actions)} (Rust has ${String(r.count)} moves, the viewer ${moves.length})`));
    this.listsDiffered += 1;
    console.error(`net: game ${this.game}: Rust's legal moves differ from the viewer's (${String(r.count)} there, ${moves.length} here); the move was found by its actions`);
    return at;
  }

  /** Done with this game: Rust forgets it, and the process stops once no game has used it for a while. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    games.delete(this);
    const proc = this.proc;
    void this.last.finally(() => proc.request("close", { game: this.game })).finally(() => proc.letGo());
  }
}

/** Stop every network process now (tests; a server shutting down). */
export function stopNetworks(): void {
  for (const bot of [...games]) bot.close();
  for (const proc of [...processes.values()]) proc.stop();
}

/**
 * Checkpoints the viewer can offer: `RB_NET_CHECKPOINT`, each run's newest in `runs/ppo/`, and
 * the cloud job's, which is offered with play-time search as well (`search`: its settings).
 */
export function knownNetworks(root = resolve(".")): { spec: string; label: string; search?: string }[] {
  const out: { spec: string; label: string; search?: string }[] = [];
  const add = (file: string, label: string) => {
    if (existsSync(file) && !out.some((o) => o.spec === `${NET_PREFIX}${file}`)) out.push({ spec: `${NET_PREFIX}${file}`, label });
  };
  for (const file of (process.env.RB_NET_CHECKPOINT ?? "").split(";").filter(Boolean)) add(resolve(file), `${basename(dirname(resolve(file)))}/${basename(file)}`);
  const cloud = join(root, "runs", "cloud-results", "network.pt");
  add(cloud, "cloud-results/network.pt");
  if (existsSync(cloud)) out.push({ spec: `${SEARCH_PREFIX}:${DEFAULT_SEARCH}@${cloud}`, label: "cloud-results/network.pt", search: DEFAULT_SEARCH });
  const ppo = join(root, "runs", "ppo");
  if (existsSync(ppo)) {
    const runs = readdir(ppo).filter((d) => statSync(join(ppo, d)).isDirectory());
    const newestFirst = runs.sort((a, b) => statSync(join(ppo, b)).mtimeMs - statSync(join(ppo, a)).mtimeMs);
    for (const run of newestFirst) {
      const files = readdir(join(ppo, run)).filter((f) => /^u\d+\.pt$/.test(f));
      const best = files.sort((a, b) => Number(b.slice(1, -3)) - Number(a.slice(1, -3)))[0];
      if (best !== undefined) add(join(ppo, run, best), `${run}/${best}`);
    }
  }
  return out;
}

function readdir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
