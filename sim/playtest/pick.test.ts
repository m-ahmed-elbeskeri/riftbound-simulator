import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closest, pickMove } from "./pick.mjs";

/**
 * `m "=exact label"` used to fail quietly when no move had that label (a
 * second copy of a unit renames the first to "Name #1"): the board was
 * reprinted and the exit code was 0. A word that names no move is now one
 * clear error line and a non-zero exit.
 */
const moves = [
  { label: "end turn" },
  { label: "move Yasuo #1 to Emperor's Dais" },
  { label: "move Yasuo #2 to Emperor's Dais" },
  { label: "cast Defy -> Gust {tap 1, recycle 1: 1 rune}" },
  { label: "play Pit Rookie at base {tap 2}" },
];

describe("picking a move by word", () => {
  it("an exact label, an index, a fragment and \"end\" still pick as before", () => {
    expect(pickMove(moves, "=move Yasuo #2 to Emperor's Dais")).toEqual({ i: 2 });
    expect(pickMove(moves, "4")).toEqual({ i: 4 });
    expect(pickMove(moves, "pit rookie")).toEqual({ i: 4 });
    expect(pickMove(moves, "end")).toEqual({ i: 0 });
  });

  it("an exact label nothing has: an error that names the closest labels", () => {
    // The label from before the second Yasuo arrived.
    const picked = pickMove(moves, "=move Yasuo to Emperor's Dais");
    expect(picked.i).toBeUndefined();
    expect(picked.error).toBe(`no move labelled "move Yasuo to Emperor's Dais"; closest: 1: "move Yasuo #1 to Emperor's Dais" | 2: "move Yasuo #2 to Emperor's Dais"`);
    // A payment that changed is the same move with another price.
    expect(pickMove(moves, "=cast Defy -> Gust {tap 2}").error).toContain(`closest: 3: "cast Defy -> Gust {tap 1, recycle 1: 1 rune}"`);
    expect(pickMove(moves, "=zzzzzz").error).toBe(`no move labelled "zzzzzz"; nothing close (run v for the list)`);
  });

  it("an index past the end of the list is an error too", () => {
    expect(pickMove(moves, "5").error).toBe("no move 5: indexes run from 0 to 4");
    expect(pickMove(moves, "99").error).toBe("no move 99: indexes run from 0 to 4");
  });

  it("a fragment nothing contains, and an empty list", () => {
    expect(pickMove(moves, "Tideturner").error).toMatch(/^no move matching "Tideturner"; /);
    expect(pickMove([], "=end turn").error).toBe(`no move labelled "end turn"; there are no moves (not your decision: run wait)`);
    expect(pickMove([], "0").error).toContain("there are no moves");
  });

  it("only the word \"end\" ends the turn", () => {
    expect(pickMove(moves, "0").error).toBe(`refused: "0" would end the turn; send "end"`);
    expect(pickMove(moves, "=end turn").error).toContain("would end the turn");
    expect(pickMove(moves.slice(1), "end").error).toMatch(/^no "end turn" move right now/);
  });

  it("\"end\" with something open says why there is no \"end turn\" and what to send instead", () => {
    // A trigger of yours on the chain, on your turn, with a reaction you could still cast.
    const onChain = [{ label: "pass priority" }, { label: "cast Defy -> Gust {tap 1, recycle 1: 1 rune}" }];
    const chain = [{ name: "Gust", kind: "spell", controller: "p2" }, { name: "Void Burrower", kind: "trigger", controller: "p1" }];
    const reason = pickMove(onChain, "end", { chain, active: "p1", me: "p1", prompt: null, showdown: null }).error!;
    expect(reason).toBe(
      `no "end turn" move right now: the chain holds your Void Burrower (trigger), then their Gust (spell), and the turn can end only once it is empty. Let it resolve with m "=pass priority", then send end when it is your decision again`,
    );
    // A question first, the other player's turn, and a showdown.
    expect(pickMove([{ label: "confirmOptional (Void Burrower) yes" }], "end", { prompt: "confirmOptional", me: "p1", active: "p1" }).error).toBe(
      `no "end turn" move right now: a question is open (confirmOptional); answer it first, then send end`,
    );
    expect(pickMove(onChain, "end", { chain, active: "p2", me: "p1" }).error).toBe(`no "end turn" move right now: it is the other player's turn; only they can end it`);
    expect(pickMove([{ label: "pass focus" }, { label: "cast Punch First -> Yi {tap 2, recycle 2: 2 runes}" }], "end", { showdown: { at: "Star Spring" }, active: "p1", me: "p1" }).error).toBe(
      `no "end turn" move right now: the showdown at Star Spring is still open, and the turn can end only after it. Close it with m "=pass focus", then send end when it is your decision again`,
    );
    // Nothing is ever played in place of the end: these are errors, with no index.
    expect(pickMove(onChain, "end", { chain, active: "p1", me: "p1" }).i).toBeUndefined();
    for (const text of [reason]) expect(text).not.toMatch(/[—→\n]/);
  });

  it("the closest list is short, ordered, and plain text", () => {
    expect(closest(moves, "move Yasuo to Emperor's Dais")).toHaveLength(2);
    expect(closest(moves, "yasuo").length).toBeLessThanOrEqual(3);
    for (const m of [pickMove(moves, "=nope nope"), pickMove(moves, "77")]) expect(m.error).not.toMatch(/[—→\n]/);
  });
});

/** The client itself, against a stand-in for the game API that serves one fixed view. */
describe("rb.mjs m", () => {
  const view = {
    id: "g-test", seed: 1, human: "p1", twoHumans: true, waitingFor: "p1", winner: null, prompt: null, winChance: 0.5, log: [],
    board: { turn: 3, phase: "main", active: "p1", victory: 8, players: [], battlefields: [], chain: [], priority: null, showdown: null },
    moves: moves.map((m, i) => ({ i, ...m })),
  };
  const runWith = async (served: unknown, ...words: string[]): Promise<{ code: number; out: string; posted: string[] }> => {
    const posted: string[] = [];
    const server = createServer((req, res) => {
      posted.push(req.url ?? "");
      req.resume();
      req.on("end", () => res.end(JSON.stringify(served)));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const slot = `pick-test-${process.pid}`;
    const dir = fileURLToPath(new URL("../../runs/playtest/", import.meta.url));
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const idFile = `${dir}game-id-${slot}.txt`;
    writeFileSync(idFile, "g-test p1");
    try {
      return await new Promise((done) => {
        execFile(
          process.execPath,
          [fileURLToPath(new URL("./rb.mjs", import.meta.url)), "m", ...words],
          { env: { ...process.env, RB_PORT: String((server.address() as AddressInfo).port), RB_SLOT: slot } },
          (err, stdout) => done({ code: err === null ? 0 : Number((err as { code?: number }).code ?? 1), out: stdout, posted }),
        );
      });
    } finally {
      rmSync(idFile, { force: true });
      await new Promise((done) => server.close(done));
    }
  };

  const run = (...words: string[]) => runWith(view, ...words);

  it("\"end\" with a trigger on the chain: the board, then why, exit code 1, and nothing is played", async () => {
    const player = (id: string, hand: unknown[]) => ({
      id, points: 3, xp: 0, runes: [{ id: `${id}-r1`, domain: "body", exhausted: false }], runeDeck: 9, pool: "0", deck: 30, trash: 0,
      legend: "Void Burrower", legendExhausted: true, addedLegends: [], champion: null, base: [], hand, trashCards: [],
    });
    const chainView = {
      ...view,
      board: {
        ...view.board,
        players: [player("p1", [{ name: "Defy", cost: "1 1C", might: null, speed: "reaction" }]), player("p2", [null, null])],
        chain: [{ name: "Void Burrower", controller: "p1", kind: "trigger", targets: [], extra: false, repeats: 0 }],
        priority: "p1",
      },
      moves: [{ i: 0, label: "pass priority" }, { i: 1, label: "hide Defy at Star Spring {tap 0, recycle 1}" }],
    };
    const { code, out, posted } = await runWith(chainView, "end");
    const lines = out.trimEnd().split("\n");
    expect(code).toBe(1);
    expect(out).toContain("CHAIN: ME:Void Burrower(trigger) priority=ME");
    expect(out).toContain("hand: Defy(1 1C)[reaction]");
    expect(lines[lines.length - 1]).toBe(
      `ERROR no "end turn" move right now: the chain holds your Void Burrower (trigger), and the turn can end only once it is empty. Let it resolve with m "=pass priority", then send end when it is your decision again`,
    );
    expect(posted.some((url) => url.endsWith("/move"))).toBe(false);
  });

  it("a label no move has: one ERROR line last, exit code 1, and nothing is played", async () => {
    const { code, out, posted } = await run("=move Yasuo to Emperor's Dais");
    const lines = out.trimEnd().split("\n");
    expect(code).toBe(1);
    expect(lines[lines.length - 1]).toBe(`ERROR no move labelled "move Yasuo to Emperor's Dais"; closest: 1: "move Yasuo #1 to Emperor's Dais" | 2: "move Yasuo #2 to Emperor's Dais"`);
    expect(lines.filter((l) => l.startsWith("ERROR"))).toHaveLength(1);
    expect(posted.some((url) => url.endsWith("/move"))).toBe(false);
  });

  it("an out-of-range index: the same", async () => {
    const { code, out, posted } = await run("42");
    expect(code).toBe(1);
    expect(out.trimEnd().split("\n").pop()).toBe("ERROR no move 42: indexes run from 0 to 4");
    expect(posted.some((url) => url.endsWith("/move"))).toBe(false);
  });

  it("a move that exists is played, with exit code 0", async () => {
    const { code, out, posted } = await run("=move Yasuo #2 to Emperor's Dais");
    expect(code).toBe(0);
    expect(out).toContain("> move Yasuo #2 to Emperor's Dais");
    expect(out).not.toContain("ERROR");
    expect(posted.some((url) => url.endsWith("/move"))).toBe(true);
  });
});
