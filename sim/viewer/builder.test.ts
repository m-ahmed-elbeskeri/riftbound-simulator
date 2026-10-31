import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { completeDeck, mainCount, randomDeck, satisfies, validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { eligibleMain } from "../cards.js";
import { card } from "../cards.js";
import { rng } from "../rng.js";
import type { Job } from "./jobs.js";
import { JobManager } from "./jobs.js";

// Decks these tests save go here (under the git-ignored runs/), not into decks/.
const DECKS = `runs/builder-test-decks-${process.pid}`;
process.env.RB_BUILDER_DECKS = DECKS;
process.env.PORT = "0";
process.env.WORKERS = "2";

const LEGEND = "wuju-bladesman";
const made: string[] = [];
let base = "";
let close: () => void = () => {};

beforeAll(async () => {
  const { server } = await import("./server.js");
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once("listening", () => resolve())));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  for (const id of made) rmSync(join("runs", id), { recursive: true, force: true });
  rmSync(DECKS, { recursive: true, force: true });
});

async function call<T = Record<string, never>>(path: string, body?: unknown): Promise<{ status: number; json: T & { error?: string; details?: string[] } }> {
  const res = await fetch(base + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as T & { error?: string; details?: string[] } };
}

const legalDeck = (seed = 1): DeckSpec => {
  // Not every random list comes out legal (signature limits); take the first that does.
  for (let i = 0; i < 50; i += 1) {
    const spec = randomDeck(rng(seed + i), LEGEND);
    if (validateSpec(spec).length === 0) return spec;
  }
  throw new Error("no legal random deck");
};

async function runJob(body: Record<string, unknown>): Promise<Job> {
  const { status, json } = await call<Job>("/api/builder/jobs", { pilot: "greedy", seed: 11, field: { kind: "picked", refs: ["yi"] }, ...body });
  expect(json.error, json.details?.join("; ")).toBeUndefined();
  expect(status).toBe(200);
  made.push(json.id);
  for (let i = 0; i < 600; i += 1) {
    const { json: job } = await call<Job>(`/api/builder/jobs/${json.id}`);
    if (job.status !== "queued" && job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("job never finished");
}

describe("deck builder: pool and legality", () => {
  it("serves the page and its files", async () => {
    for (const path of ["/builder", "/builder.js", "/builder.css", "/md.js"]) {
      expect((await fetch(base + path)).status, path).toBe(200);
    }
  });

  it("gives a Legend the same pool deck.ts does", async () => {
    const { json } = await call<{ main: { id: string }[]; champions: string[]; battlefields: unknown[] }>(`/api/builder/pool?legend=${LEGEND}`);
    expect(json.main.map((c) => c.id).sort()).toEqual(eligibleMain(card(LEGEND)).map((c) => c.id).sort());
    expect(json.champions.length).toBeGreaterThan(0);
    expect(json.battlefields.length).toBeGreaterThan(3);
    expect((await call("/api/builder/pool?legend=nobody")).status).toBe(400);
  });

  it("judges a legal deck legal, and agrees with validateSpec on a broken one", async () => {
    const deck = legalDeck();
    const good = await call<{ legal: boolean; errors: string[]; stats: { main: number; curve: unknown[]; runes: number } }>("/api/builder/check", { spec: deck });
    expect(good.json.legal).toBe(true);
    expect(good.json.stats.main).toBe(40);
    expect(good.json.stats.runes).toBe(12);
    expect(good.json.stats.curve).toHaveLength(8);

    const broken = { ...deck, runes: { [Object.keys(deck.runes)[0]!]: 3 } };
    const bad = await call<{ legal: boolean; errors: string[]; codes: string[] }>("/api/builder/check", { spec: broken });
    expect(bad.json.legal).toBe(false);
    expect(bad.json.codes).toEqual(validateSpec(broken));
    expect(bad.json.errors.join(" ")).toContain("runes");
  });

  it("reads an unfinished draft without a champion or battlefields", async () => {
    const { status, json } = await call<{ legal: boolean; errors: string[]; stats: { main: number } }>("/api/builder/check", { spec: { legend: LEGEND, main: {} } });
    expect(status).toBe(200);
    expect(json.legal).toBe(false);
    expect(json.errors).toContain("Choose a champion.");
    expect(json.errors.join(" ")).toContain("0 of 40");
    expect(json.stats.main).toBe(0);
  });

  it("marks a card whose next copy would break a rule, by asking validateSpec", async () => {
    const deck = legalDeck();
    const unused = eligibleMain(card(LEGEND)).find((c) => (deck.main[c.id] ?? 0) === 0)!;
    const spec = { ...deck, name: "x", main: { [deck.champion]: 1, [unused.id]: 3 } };
    const { json } = await call<{ blocked: { main: Record<string, string>; side: Record<string, string> } }>("/api/builder/check", { spec });
    expect(json.blocked.main[unused.id]).toBeTruthy();
    expect(json.blocked.side[unused.id]).toBeTruthy();
    const full = await call<{ blocked: { main: Record<string, string> } }>("/api/builder/check", { spec: deck });
    expect(full.json.blocked.main[deck.champion]).toContain("already has 40");
  });

  it("checks between-games exchanges with sideboarded()", async () => {
    const deck = legalDeck();
    const inCard = eligibleMain(card(LEGEND)).find((c) => (deck.main[c.id] ?? 0) === 0 && c.supertypes?.includes("signature") !== true)!;
    const out = Object.keys(deck.main).find((id) => id !== deck.champion)!;
    const spec = { ...deck, sideboard: { [inCard.id]: 1 } };
    const ok = await call<{ legal: boolean; main: number; sideboard: number }>("/api/builder/swaps", { spec, swaps: [[inCard.id, out]] });
    expect(ok.json).toMatchObject({ legal: true, main: 40, sideboard: 1 });
    const wrong = await call<{ legal: boolean; errors: string[] }>("/api/builder/swaps", { spec, swaps: [[out, out]] });
    expect(wrong.json.legal).toBe(false);
    expect(wrong.json.errors.join(" ")).toContain("not in the sideboard");
  });
});

describe("deck builder: import, export and save", () => {
  it("parses DeckSpec JSON and refuses what is not one", async () => {
    const deck = legalDeck();
    const { json } = await call<DeckSpec>("/api/builder/parse", { text: JSON.stringify({ deck }) });
    expect(json.main).toEqual(deck.main);
    expect(json.champion).toBe(deck.champion);
    expect((await call("/api/builder/parse", { text: "not json" })).status).toBe(400);
    expect((await call("/api/builder/parse", { text: JSON.stringify({ legend: LEGEND, main: { defy: -1 } }) })).status).toBe(400);
    expect((await call("/api/builder/parse", { text: "{}" })).status).toBe(400);
    expect((await call("/api/builder/parse", { text: JSON.stringify({ legend: "defy", main: {} }) })).status).toBe(400);
  });

  it("saves a legal deck, refuses an illegal one, and asks before replacing", async () => {
    const deck = { ...legalDeck(), name: "Test Save Deck" };
    const first = await call<{ ref: string }>("/api/builder/save", { spec: deck });
    expect(first.status).toBe(200);
    expect(first.json.ref).toBe(`${DECKS}/custom/test-save-deck.json`);
    expect(JSON.parse(readFileSync(first.json.ref, "utf8")).main).toEqual(deck.main);
    expect((await call("/api/builder/save", { spec: deck })).status).toBe(409);
    expect((await call("/api/builder/save", { spec: deck, overwrite: true })).status).toBe(200);

    const bad = await call("/api/builder/save", { spec: { ...deck, name: "Broken", main: {} } });
    expect(bad.status).toBe(400);
    expect(bad.json.details?.length).toBeGreaterThan(0);
    expect(existsSync(`${DECKS}/custom/broken.json`)).toBe(false);

    const list = await call<{ ref: string; group: string; legal: boolean }[]>("/api/builder/decks");
    const entries = list.json as unknown as { ref: string; group: string; legal: boolean }[];
    expect(entries.find((d) => d.ref === first.json.ref)).toMatchObject({ group: "Saved", legal: true });
    expect(entries.filter((d) => d.group === "Proper").length).toBe(4);
    const loaded = await call<DeckSpec>(`/api/builder/deck?ref=${encodeURIComponent(first.json.ref)}`);
    expect(loaded.json.main).toEqual(deck.main);
  });

  it("only reads decks from the decks folders", async () => {
    expect((await call("/api/builder/deck?ref=package.json")).status).toBe(400);
    expect((await call(`/api/builder/deck?ref=${encodeURIComponent("decks/../package.json")}`)).status).toBe(400);
    expect((await call("/api/builder/deck?ref=decks/custom/none.json")).status).toBe(404);
  });
});

describe("deck builder: constraints", () => {
  const pool = eligibleMain(card(LEGEND)).filter((c) => c.supertypes?.includes("signature") !== true);
  const must = pool[3]!.id;
  const never = pool[5]!.id;

  it("completeDeck keeps a draft and stays inside the constraints", () => {
    const draft = { legend: LEGEND, main: { [pool[7]!.id]: 2 } };
    const constraints = { include: { [must]: 2 }, exclude: [never] };
    for (let seed = 0; seed < 30; seed += 1) {
      const spec = completeDeck(draft, rng(seed), constraints);
      expect(mainCount(spec)).toBe(40);
      expect(satisfies(spec, constraints)).toBe(true);
      expect(spec.main[pool[7]!.id]).toBeGreaterThanOrEqual(2);
      expect(validateSpec(spec).filter((e) => !e.startsWith("tooManySignature"))).toEqual([]);
    }
  });

  it("refuses constraints nothing can meet", async () => {
    const both = await call("/api/builder/jobs", { kind: "build", legend: LEGEND, constraints: { include: { [must]: 1 }, exclude: [must] } });
    expect(both.status).toBe(400);
    expect(both.json.details?.join(" ")).toContain("both required and excluded");
    const tooMany = await call("/api/builder/jobs", { kind: "build", legend: LEGEND, constraints: { include: { [must]: 4 } } });
    expect(tooMany.status).toBe(400);
    expect(tooMany.json.details?.join(" ")).toContain("3 copies");
    const notInPool = await call("/api/builder/jobs", { kind: "build", legend: LEGEND, constraints: { include: { "no-such-card": 1 } } });
    expect(notInPool.status).toBe(400);
  });

  it("refuses bad job requests before they queue", async () => {
    const illegal = await call("/api/builder/jobs", { kind: "test", spec: { legend: LEGEND, main: {} } });
    expect(illegal.status).toBe(400);
    expect(illegal.json.details?.length).toBeGreaterThan(0);
    expect((await call("/api/builder/jobs", { kind: "nothing" })).status).toBe(400);
    expect((await call("/api/builder/jobs", { kind: "test", spec: legalDeck(), pilot: "wizard" })).status).toBe(400);
    expect((await call("/api/builder/jobs", { kind: "build", legend: "nobody" })).status).toBe(400);
    expect((await call("/api/builder/jobs", { kind: "test", spec: legalDeck(), field: { kind: "picked", refs: [] } })).status).toBe(400);
    expect((await call("/api/builder/jobs/nope")).status).toBe(404);
  });
});

describe("deck builder: jobs", () => {
  const pool = eligibleMain(card(LEGEND)).filter((c) => c.supertypes?.includes("signature") !== true);

  it("Test it: plays the field, reports intervals and replays that replay", async () => {
    const job = await runJob({ kind: "test", spec: legalDeck(), sizes: { games: 4 } });
    expect(job.status, job.error).toBe("done");
    const r = job.result as { games: number; lo: number; hi: number; matchups: { name: string; games: number; replays: { i: number }[] }[] };
    expect(r.games).toBeGreaterThan(0);
    expect(r.lo).toBeLessThanOrEqual(r.hi);
    expect(r.matchups).toHaveLength(1);
    const report = await call<{ report: string }>(`/api/builder/jobs/${job.id}/report`);
    expect(report.json.report).toContain("95% CI");
    expect(report.json.report).toContain("rough until the network pilot");
    const replay = r.matchups[0]!.replays[0]!;
    const game = await call<{ frames: unknown[] }>(`/api/game/${job.id}/${replay.i}`);
    expect(game.json.frames.length).toBeGreaterThan(0);
    // The run shows on the Runs tab like any other.
    const run = await call<{ games: unknown[]; report: string }>(`/api/run/${job.id}`);
    expect(run.json.games).toHaveLength(4);
  });

  it("Build for me: a legal deck in decks/built with its report, inside the constraints", async () => {
    const include = { [pool[2]!.id]: 2 };
    const exclude = [pool[4]!.id];
    const job = await runJob({ kind: "build", legend: LEGEND, constraints: { include, exclude }, sizes: { pop: 3, gens: 1, games: 2, final: 2 } });
    expect(job.status, job.error).toBe("done");
    const r = job.result as { spec: DeckSpec; deckRef: string; reportRef: string };
    expect(validateSpec(r.spec)).toEqual([]);
    expect(satisfies(r.spec, { include, exclude })).toBe(true);
    expect(r.deckRef.startsWith(`${DECKS}/built/`)).toBe(true);
    expect(JSON.parse(readFileSync(r.deckRef, "utf8")).legend).toBe(LEGEND);
    const report = readFileSync(r.reportRef, "utf8");
    expect(report).toContain("rough until the network pilot");
    expect(report).toContain("Had to include");
  });

  it("Complete my deck: keeps what was locked and fills the rest", async () => {
    const locked = { [pool[1]!.id]: 3, [pool[6]!.id]: 2 };
    const champion = eligibleMain(card(LEGEND)).find((c) => c.supertypes?.includes("champion") === true && c.tags?.some((t) => (card(LEGEND).championTags ?? card(LEGEND).tags ?? []).includes(t)))!.id;
    const draft = { name: "Half a deck", legend: LEGEND, champion, main: { ...locked, [champion]: 1 } };
    const job = await runJob({ kind: "complete", spec: draft, constraints: { include: locked, champion }, sizes: { pop: 3, gens: 1, games: 2, final: 2 } });
    expect(job.status, job.error).toBe("done");
    const r = job.result as { spec: DeckSpec };
    expect(validateSpec(r.spec)).toEqual([]);
    expect(r.spec.champion).toBe(champion);
    for (const [id, n] of Object.entries(locked)) expect(r.spec.main[id]).toBeGreaterThanOrEqual(n);
    expect(r.spec.name).toBe("Half a deck (completed)");
  });

  it("Deck doctor: reports changes with intervals and never touches a locked card", async () => {
    const deck = legalDeck();
    const keep = Object.entries(deck.main).filter(([id]) => id !== deck.champion).slice(0, 3);
    const include = Object.fromEntries(keep);
    const job = await runJob({ kind: "doctor", spec: deck, constraints: { include }, sizes: { budget: 24, climb: 1, confirm: 2 } });
    expect(job.status, job.error).toBe("done");
    const r = job.result as { spec: DeckSpec; baseline: { rate: number; lo: number; hi: number }; finalists: { label: string; lo: number; hi: number }[]; candidates: { total: number; screened: number } };
    expect(r.baseline.lo).toBeLessThanOrEqual(r.baseline.hi);
    expect(r.finalists.length).toBeGreaterThan(0);
    expect(r.candidates.screened).toBeLessThan(r.candidates.total);
    expect(validateSpec(r.spec)).toEqual([]);
    expect(satisfies(r.spec, { include })).toBe(true);
  });

  it("Deck doctor refuses a deck that breaks its own constraints", async () => {
    const deck = legalDeck();
    const absent = pool.find((c) => (deck.main[c.id] ?? 0) === 0)!.id;
    const res = await call("/api/builder/jobs", { kind: "doctor", spec: deck, pilot: "greedy", field: { kind: "picked", refs: ["yi"] }, constraints: { include: { [absent]: 1 } } });
    expect(res.status).toBe(400);
  });

  it("stops a running job, and finishes queued work in order", async () => {
    const { json: running } = await call<Job>("/api/builder/jobs", { kind: "test", spec: legalDeck(), pilot: "greedy", field: { kind: "proper" }, sizes: { games: 400 } });
    const { json: queued } = await call<Job>("/api/builder/jobs", { kind: "test", spec: legalDeck(), pilot: "greedy", field: { kind: "picked", refs: ["yi"] }, sizes: { games: 2 } });
    made.push(running.id, queued.id);
    expect(queued.status).toBe("queued");
    expect((await call<Job>(`/api/builder/jobs/${queued.id}/cancel`, {})).json.status).toBe("cancelled");
    await call(`/api/builder/jobs/${running.id}/cancel`, {});
    for (let i = 0; i < 150; i += 1) {
      const { json } = await call<Job>(`/api/builder/jobs/${running.id}`);
      if (json.status !== "running") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect((await call<Job>(`/api/builder/jobs/${running.id}`)).json.status).toBe("cancelled");
    // The worker pool is gone, and the next job still runs.
    const next = await runJob({ kind: "test", spec: legalDeck(), sizes: { games: 2 } });
    expect(next.status, next.error).toBe("done");
  });

  it("remembers finished jobs across a restart, and says which did not finish", async () => {
    const { json: list } = await call<Job[]>("/api/builder/jobs");
    const done = (list as unknown as Job[]).find((j) => j.status === "done")!;
    // A job the server was running when it stopped.
    const lost = `builder-test-lost-${process.pid}`;
    made.push(lost);
    mkdirSync(join("runs", lost), { recursive: true });
    writeFileSync(join("runs", lost, "job.json"), JSON.stringify({ ...done, id: lost, status: "running", result: undefined }));
    const reborn = new JobManager();
    expect(reborn.get(done.id).status).toBe("done");
    expect(reborn.get(done.id).result).toEqual(done.result);
    expect(reborn.get(lost).status).toBe("interrupted");
  });
});
