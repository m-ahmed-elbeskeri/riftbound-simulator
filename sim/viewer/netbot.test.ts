/**
 * The trained network as the viewer's bot (`net:<checkpoint>`, and with play-time search
 * `net+search:<settings>@<checkpoint>`, netbot.ts), on a tiny untrained network built here:
 * whole games through a viewer session with every move's state hash checked against the Rust
 * mirror, a person's own rune taps among the moves, a searched game, a mirror fed the wrong
 * state failing loudly, and a checkpoint from another observation refused. The spec's syntax
 * and the networks offered are checked without Python.
 *
 * The games need RB_PY_DLL (`python/rift/README.md`) and Python with torch: skipped without RB_PY_DLL.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeAgent } from "../agents/index.js";
import { startGame } from "../engine.js";
import { resolveDeck } from "../logs.js";
import { legalMoves, runeMoves, whoActs } from "../moves.js";
import { rng } from "../rng.js";
import { duelSetup } from "../setup.js";
import { act, decisionOf, netStatus, startSession } from "./human.js";
import { DEFAULT_SEARCH, NetBot, isNetSpec, knownNetworks, parseNetSpec, stopNetworks } from "./netbot.js";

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

describe("the network's bot spec", () => {
  it("reads net: and net+search: specs, make_agent's kind:args@file", () => {
    expect(parseNetSpec("net:runs/x/u3.pt")).toEqual({ checkpoint: "runs/x/u3.pt", search: null });
    expect(parseNetSpec("net:C:/a b/network.pt")).toEqual({ checkpoint: "C:/a b/network.pt", search: null });
    expect(parseNetSpec("net+search:sims=256,worlds=16@C:/runs/network.pt")).toEqual({ checkpoint: "C:/runs/network.pt", search: "sims=256,worlds=16" });
    expect(parseNetSpec("net+search@runs/a@b.pt")).toEqual({ checkpoint: "runs/a@b.pt", search: "" });
    expect(parseNetSpec("net+search:sims=64,sampler=heads@x.pt").search).toBe("sims=64,sampler=heads");
    for (const spec of ["net:x.pt", "net+search:sims=8@x.pt", "net+search@x.pt"]) expect(isNetSpec(spec)).toBe(true);
    for (const spec of ["greedy", "policy@value=x.json", "net+searchy:x", "tree:ms=2200,sims=96@value=x.json"]) expect(isNetSpec(spec)).toBe(false);
    expect(() => parseNetSpec("net:")).toThrow(/needs a checkpoint/);
    expect(() => parseNetSpec("net+search:sims=256")).toThrow(/after "@"/);
    expect(() => parseNetSpec("net+search:sims=256@")).toThrow(/no checkpoint/);
    expect(() => parseNetSpec("net+search:sims@x.pt")).toThrow(/not a setting/);
  });

  it("offers the cloud checkpoint alone and with search", () => {
    const root = mkdtempSync(join(tmpdir(), "netbot-root-"));
    try {
      expect(knownNetworks(root)).toEqual([]);
      const cloud = join(root, "runs", "cloud-results", "network.pt");
      mkdirSync(join(root, "runs", "cloud-results"), { recursive: true });
      writeFileSync(cloud, "");
      const nets = knownNetworks(root);
      expect(nets).toEqual([
        { spec: `net:${cloud}`, label: "cloud-results/network.pt" },
        { spec: `net+search:${DEFAULT_SEARCH}@${cloud}`, label: "cloud-results/network.pt", search: DEFAULT_SEARCH },
      ]);
      expect(parseNetSpec(nets[1]!.spec)).toEqual({ checkpoint: cloud, search: DEFAULT_SEARCH });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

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

  it("plays a whole game with play-time search, a person's rune taps among the moves", async () => {
    const id = await startSession({ deck: resolveDeck("irelia"), botDeck: resolveDeck("yi"), bot: `net+search:sims=8,worlds=2@${spec.slice("net:".length)}`, seat: 0, seed: 23, autoPass: true, autoEnd: false, keep: false });
    const tapped = await playOut(id, 0.25, 23);
    const status = netStatus(id)!;
    expect(status.failure).toBeNull();
    expect(status.winner).not.toBeNull();
    expect(status.checked).toBe(status.steps);
    expect(status.listsDiffered).toBe(0);
    expect(tapped).toBeGreaterThan(0);
    expect(status.search).toBe("sims=8,worlds=2");
    // Every decision with a choice was searched: at least one simulation each.
    expect(status.asked).toBeGreaterThan(10);
    expect(status.sims).toBeGreaterThanOrEqual(status.asked);
  }, 600_000);

  it("refuses a search setting it does not know", async () => {
    await expect(startSession({ deck: resolveDeck("yi"), botDeck: resolveDeck("vex"), bot: `net+search:sims=8,depth=3@${spec.slice("net:".length)}`, seat: 0, seed: 2, keep: false })).rejects.toThrow(/no setting depth=3/);
  }, 120_000);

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
