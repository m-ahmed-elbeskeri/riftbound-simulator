/**
 * The trained network as the viewer's bot (`net:<checkpoint>`, netbot.ts), on a tiny untrained
 * network built here: whole games through a viewer session with every move's state hash checked
 * against the Rust mirror, a person's own rune taps among the moves, a mirror fed the wrong
 * state failing loudly, and a checkpoint from another observation refused.
 *
 * Needs RB_PY_DLL (`python/rift/README.md`) and Python with torch: skipped without RB_PY_DLL.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeAgent } from "../agents/index.js";
import { startGame } from "../engine.js";
import { resolveDeck } from "../logs.js";
import { legalMoves, runeMoves, whoActs } from "../moves.js";
import { rng } from "../rng.js";
import { duelSetup } from "../setup.js";
import { act, decisionOf, netStatus, startSession, viewWithCoach } from "./human.js";
import { NetBot, stopNetworks } from "./netbot.js";

const DLL = process.env.RB_PY_DLL;
const PYTHON = process.env.RB_PYTHON ?? (process.platform === "win32" ? "python" : "python3");

function tinyNetwork(path: string, mismatch = false): void {
  const done = spawnSync(PYTHON, ["-m", "rift.netplay", "--tiny", path, ...(mismatch ? ["--mismatch"] : [])], { cwd: "python", encoding: "utf8" });
  if (done.status !== 0) throw new Error(`could not build a tiny network: ${done.stderr}`);
}

/**
 * Play the person's seat with the greedy bot until the game ends. With `taps`, a rune move
 * (`runeMoves`, which only people have) is taken first that often when there is one.
 */
async function playOut(id: string, taps: number, seed: number): Promise<number> {
  const agent = makeAgent("greedy");
  const r = rng(seed);
  let tapped = 0;
  for (let guard = 0; guard < 3000; guard += 1) {
    const d = decisionOf(id);
    if (d === null) break;
    // The person's list is the legal moves, then the rune moves.
    const runes = runeMoves(d.state, d.actor).length;
    const real = d.moves.slice(0, d.moves.length - runes);
    if (runes > 0 && r() < taps) {
      tapped += 1;
      await act(id, real.length + Math.floor(r() * runes));
      continue;
    }
    await act(id, agent.choose(d.state, d.actor, real, r));
  }
  return tapped;
}

describe.skipIf(!DLL)("the network as the viewer's bot", () => {
  let folder = "";
  let spec = "";

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "netbot-"));
    tinyNetwork(join(folder, "tiny.pt"));
    spec = `net:${join(folder, "tiny.pt")}`;
  }, 120_000);

  afterAll(() => {
    stopNetworks();
    rmSync(folder, { recursive: true, force: true });
  });

  it("plays a whole game against a TypeScript bot, every hash checked", async () => {
    const yi = resolveDeck("yi");
    const id = await startSession({ deck: yi, botDeck: resolveDeck("vex"), bot: spec, seat: 0, seed: 11, autoPass: true, autoEnd: false, battlefield: yi.battlefields[0], keep: false });
    await playOut(id, 0, 11);
    const status = netStatus(id)!;
    expect(status.failure).toBeNull();
    expect(status.winner).not.toBeNull();
    expect(status.sent).toBe(status.steps);
    expect(status.checked).toBe(status.sent);
    expect(status.listsDiffered).toBe(0);
    expect(status.steps).toBeGreaterThan(30);
  }, 300_000);

  it("coaches from the network: each move's chance it plays it, from the person's seat", async () => {
    const yi = resolveDeck("yi");
    const id = await startSession({ deck: yi, botDeck: resolveDeck("vex"), bot: spec, seat: 0, seed: 12, autoPass: true, autoEnd: false, battlefield: yi.battlefields[0], keep: false });
    let coached = 0;
    for (let guard = 0; guard < 40 && coached < 5; guard += 1) {
      const d = decisionOf(id);
      if (d === null) break;
      const v = await viewWithCoach(id, true);
      expect(v.coach).toBe("network");
      const hints = v.moves.map((m) => m.hint);
      const known = hints.filter((h): h is number => h !== null);
      // Rust's list holds every move but the person's own rune taps, which get no hint.
      expect(known.length).toBe(v.moves.length - runeMoves(d.state, d.actor).length);
      expect(known.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 3);
      expect(v.moves.filter((m) => m.best)).toHaveLength(1);
      expect(v.winChance).toBeGreaterThan(0);
      expect(v.winChance).toBeLessThan(1);
      // Asked once a decision: a second look is the same advice.
      expect((await viewWithCoach(id, true)).moves.map((m) => m.hint)).toEqual(hints);
      coached += 1;
      await act(id, v.moves.findIndex((m) => m.best));
    }
    expect(coached).toBe(5);
    expect(netStatus(id)!.failure).toBeNull();
  }, 300_000);

  it("follows a person's own rune taps", async () => {
    const id = await startSession({ deck: resolveDeck("kennen"), botDeck: resolveDeck("irelia"), bot: spec, seat: 1, seed: 4, autoPass: true, autoEnd: false, keep: false });
    const tapped = await playOut(id, 0.35, 4);
    const status = netStatus(id)!;
    expect(tapped).toBeGreaterThan(3);
    expect(status.failure).toBeNull();
    expect(status.winner).not.toBeNull();
    expect(status.checked).toBe(status.steps);
    expect(status.listsDiffered).toBe(0);
  }, 300_000);

  it("stops at the first move the two engines disagree on", async () => {
    const yi = resolveDeck("yi");
    const vex = resolveDeck("vex");
    const started = startGame(duelSetup(yi, vex, 5));
    if (!started.ok) throw new Error("setup");
    const net = new NetBot(spec);
    await net.ready();
    await net.start([yi, vex], 5, [undefined, undefined], started.state);
    const move = legalMoves(started.state, whoActs(started.state))[0]!;
    // The state before the move is not where it leads.
    net.forward(move.actions, started.state);
    const error = await net.settled().then(() => null, (e: Error) => e);
    expect(error?.message).toMatch(/out of step at move 1/);
    await expect(net.choose(whoActs(move.next), legalMoves(move.next, whoActs(move.next)))).rejects.toThrow(/out of step/);
    net.close();
    // Both states were written down, for summary-diff.ts.
    const dumps = [...(error?.message ?? "").matchAll(/state is in (\S+?\.json)/g)].map((m) => m[1]!);
    expect(dumps).toHaveLength(2);
    for (const file of dumps) {
      expect(existsSync(file)).toBe(true);
      rmSync(file);
    }
  }, 120_000);

  it("refuses a checkpoint from another observation", async () => {
    const bad = join(folder, "other.pt");
    tinyNetwork(bad, true);
    await expect(startSession({ deck: resolveDeck("yi"), botDeck: resolveDeck("vex"), bot: `net:${bad}`, seat: 0, seed: 1, keep: false })).rejects.toThrow(/different observation[\s\S]*effect vocabulary/);
  }, 120_000);
});
