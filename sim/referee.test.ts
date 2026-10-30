import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { randomAgent } from "./agents/index.js";
import { startGame } from "./engine.js";
import type { GameState } from "./engine.js";
import { properDecks } from "./logs.js";
import { mix, rng } from "./rng.js";
import { duelSetup } from "./setup.js";
import { canon, fnv64, hashLines } from "../engine/referee/canon.js";
import { rngVectors } from "./referee/rng-vectors.js";
import { diffSummaries, stateHash, summarize } from "../engine/referee/summary.js";
import { readTrace, recordTrace, replayTrace } from "./referee/trace.js";
import type { TraceLine } from "./referee/trace.js";

const dealt = (seed = 3): GameState => {
  const decks = properDecks();
  const started = startGame(duelSetup(decks[0]!, decks[1]!, seed));
  if (!started.ok) throw new Error("setup failed");
  return started.state;
};

describe("canonical JSON and FNV-1a 64", () => {
  it("matches the published FNV-1a 64 check values", () => {
    expect(fnv64("")).toBe("cbf29ce484222325");
    expect(fnv64("a")).toBe("af63dc4c8601ec8c");
    expect(fnv64("foobar")).toBe("85944171f73967e8");
    // Multi-byte UTF-8, checked against a BigInt implementation below.
    expect(fnv64("Kai'Sa – é")).toBe(fnvBig("Kai'Sa – é"));
  });

  it("sorts keys, drops undefined, keeps array order", () => {
    expect(canon({ b: 1, a: [3, undefined, 1], c: undefined, d: { z: null, y: "x" } })).toBe('{"a":[3,null,1],"b":1,"d":{"y":"x","z":null}}');
    expect(hashLines([])).toBe(fnv64(""));
  });
});

describe("state summary", () => {
  it("hashes the same after a JSON round trip", () => {
    const state = dealt();
    expect(stateHash(JSON.parse(JSON.stringify(state)) as GameState)).toBe(stateHash(state));
  });

  it("sees the order of a record, not just its contents", () => {
    const state = dealt();
    const cards = Object.fromEntries(Object.entries(state.cards).reverse());
    const reordered = { ...state, cards };
    expect(stateHash(reordered)).not.toBe(stateHash(state));
    expect(diffSummaries(summarize(state), summarize(reordered))[0]).toMatch(/^cards: order /);
  });

  it("sees the order of a Power count, which the engine reads (costing.ts:112)", () => {
    const state = dealt();
    const p1 = state.players.p1!;
    const withPool = (power: Record<string, number>): GameState => ({
      ...state,
      players: { ...state.players, p1: { ...p1, runePool: { buckets: [{ restriction: null, energy: 0, power, universalPower: 0 }] } } },
    });
    const a = withPool({ calm: 1, body: 2 });
    const b = withPool({ body: 2, calm: 1 });
    expect(stateHash(a)).not.toBe(stateHash(b));
    expect(diffSummaries(summarize(a), summarize(b))).toContain('players[p1].runePool.buckets[0].power[0][0]: "calm" -> "body"');
  });

  it("reports the field that differs", () => {
    const state = dealt();
    const p1 = state.players.p1!;
    const moved = { ...state, players: { ...state.players, p1: { ...p1, points: 3 } } };
    expect(diffSummaries(summarize(state), summarize(moved))).toEqual(["players[p1].points: 0 -> 3"]);
  });
});

describe("traces", () => {
  const record = (seed: number): TraceLine[] => {
    const decks = properDecks();
    const text: string[] = [];
    recordTrace({
      seed,
      decks: [decks[2]!, decks[3]!],
      agents: [randomAgent(), randomAgent()],
      agentSpecs: ["random", "random"],
      maxSteps: 30,
      snapshotEvery: 10,
      write: (line) => text.push(JSON.stringify(line)),
    });
    return readTrace(text.join("\n"));
  };

  it("replays identically from the seed and from the recorded JSON", () => {
    const lines = record(11);
    expect(lines.filter((l) => l.type === "step")).toHaveLength(30);
    expect(lines.filter((l) => l.type === "snapshot")).toHaveLength(3);
    expect(replayTrace(lines, "setup")).toEqual({ ok: true, steps: 30 });
    expect(replayTrace(lines, "json")).toEqual({ ok: true, steps: 30 });
  });

  it("stops at the first difference and says what it was", () => {
    const lines = record(12);
    const tampered = JSON.parse(JSON.stringify(lines)) as TraceLine[];
    const step = tampered.find((l) => l.type === "step" && l.i === 17);
    if (step?.type !== "step") throw new Error("no step 17");
    step.h[0] = "0000000000000000";
    const res = replayTrace(tampered, "json");
    expect(res.ok).toBe(false);
    expect(res.mismatch).toMatchObject({ step: 17, action: 0, what: "state hash", expected: "0000000000000000" });

    const snapped = JSON.parse(JSON.stringify(lines)) as TraceLine[];
    const snapshot = snapped.find((l) => l.type === "snapshot");
    if (snapshot?.type !== "snapshot") throw new Error("no snapshot");
    snapshot.state.players.p2!.points += 1;
    expect(replayTrace(snapped, "setup").mismatch?.diff).toContain(`players[p2].points: ${snapshot.state.players.p2!.points} -> ${snapshot.state.players.p2!.points - 1}`);
  });
});

// Independent BigInt versions of the documented algorithms (port/RNG.md), so
// the u32 descriptions a port follows are checked, not only the TypeScript.
const M32 = (1n << 32n) - 1n;
const M64 = (1n << 64n) - 1n;
function fnvBig(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) h = ((h ^ BigInt(byte)) * 0x100000001b3n) & M64;
  return h.toString(16).padStart(16, "0");
}
function mulberryBig(seed: number): () => bigint {
  let a = BigInt(seed >>> 0) || 0x9e3779b9n;
  return () => {
    a = (a + 0x6d2b79f5n) & M32;
    let t = a;
    t = ((t ^ (t >> 15n)) * (t | 1n)) & M32;
    t = t ^ ((t + (((t ^ (t >> 7n)) * (t | 61n)) & M32)) & M32);
    return t ^ (t >> 14n);
  };
}
function mixBig(seed: number, ...salts: number[]): bigint {
  let s = BigInt(seed >>> 0);
  for (const salt of salts) {
    s = ((s ^ ((BigInt(salt >>> 0) + 0x9e3779b9n + ((s << 6n) & M32) + (s >> 2n)) & M32)) * 0x85ebca6bn) & M32;
  }
  return s;
}

describe("RNG", () => {
  it("mulberry32 and mix match the u32 algorithms in port/RNG.md", () => {
    for (const seed of [0, 1, 42, 0xdeadbeef, 0xffffffff, -1, 1.5]) {
      const r = rng(seed);
      const big = mulberryBig(seed);
      for (let i = 0; i < 500; i += 1) expect(r() * 4294967296).toBe(Number(big()));
    }
    for (const seed of [0, 7, 0xdeadbeef, 0xffffffff]) {
      for (const salts of [[], [0], [1, 2], [0xa11ce], [3, 1, 17], [0xffffffff]]) expect(mix(seed, ...salts)).toBe(Number(mixBig(seed, ...salts)));
    }
  });

  it("port/rng-vectors.json is what the code produces today", () => {
    const committed = JSON.parse(readFileSync(new URL("../port/rng-vectors.json", import.meta.url), "utf8")) as unknown;
    expect(canon(rngVectors())).toBe(canon(committed));
  });
});
