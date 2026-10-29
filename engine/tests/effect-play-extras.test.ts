import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import { legalActions } from "../src/legal.js";
import type { CardInstance, GameState, Location, RunePool } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { legionRearguard } from "../src/decks/fury-ogn.js";
import { rekSaiBreacher } from "../src/decks/fury-sfd.js";
import { theHarrowing } from "../src/decks/kennen.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * R419.3.b: a card an effect plays is played with "all steps of Play as
 * normal", and R355.1.a makes the choice of an optional additional cost one of
 * those steps. R356.1.b.3's example is this file's first test: Legion
 * Rearguard played "ignoring its costs", its controller still choosing to pay
 * its [Accelerate].
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 30, power: { fury: 9, chaos: 9 }, universalPower: 9 });

function take(state: GameState, action: Action): GameState {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return result.state;
}

/** Plays out answers and priority. `answer` picks by the first target it is given; `asked` notes each pay-or-skip question. */
function settle(from: GameState, answers: string[], asked: { player: string; legal: string[] }[] = []): GameState {
  let state = from;
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const prompt = state.pending.prompt;
      if (prompt.kind === "chooseOne" && prompt.legal.includes("pay")) asked.push({ player: state.pending.player, legal: [...prompt.legal] });
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = options.find((a) => a.type === "decide" && answers.includes(a.targets?.[0] ?? "")) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    } else if (state.showdown !== null) {
      next = { type: "passFocus", playerId: state.showdown.focus };
    }
    if (next === undefined) break;
    state = take(state, next);
  }
  return state;
}

const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});
const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const energy = (state: GameState, player: "p1" | "p2" = "p1") => seatOf(state, player).runePool.buckets.reduce((n, b) => n + b.energy, 0);
const furyPower = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((n, b) => n + (b.power.fury ?? 0), 0);
const chaosPower = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((n, b) => n + (b.power.chaos ?? 0), 0);
const universal = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((n, b) => n + b.universalPower, 0);
const named = (state: GameState, name: string) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);

const rearguard: CardInstance = { ...legionRearguard, id: "lr" };
const freePlay = spellDoing("free", { op: "playFromTrash", ignore: "all", toBase: true });

describe("a unit played from the trash by an effect", () => {
  const board = (runePool: RunePool = RICH, cards: CardInstance[] = [rearguard]) =>
    makeState({ p1: { hand: ["free"], trash: cards.map((c) => c.id), runePool }, cards: [freePlay, ...cards] });

  it("R356.1.b.3: ignoring its cost, Legion Rearguard's [Accelerate] may still be paid, and it enters ready", () => {
    const asked: { player: string; legal: string[] }[] = [];
    const before = board();
    const done = settle(play(before, "free"), ["lr", "pay"], asked);
    expect(asked).toEqual([{ player: "p1", legal: ["pay", "skip"] }]);
    expect(done.permanents.lr?.exhausted).toBe(false);
    expect(done.permanents.lr?.paidAdditionalCost).toBe(true);
    // [1][Fury]: the additional cost alone, the base cost ignored.
    expect(energy(before) - energy(done)).toBe(1);
    expect(furyPower(before) - furyPower(done)).toBe(1);
  });
  it("skipped, it enters exhausted and nothing is paid", () => {
    const before = board();
    const done = settle(play(before, "free"), ["lr", "skip"]);
    expect(done.permanents.lr?.exhausted).toBe(true);
    expect(energy(done)).toBe(energy(before));
  });
  it("R356.2.b.1: chosen but unpayable, the unit is played without it", () => {
    const done = settle(play(board(pool()), "free"), ["lr", "pay"]);
    expect(done.permanents.lr?.exhausted).toBe(true);
  });
  it("a unit with no optional additional cost is not asked about one", () => {
    const asked: { player: string; legal: string[] }[] = [];
    const done = settle(play(board(RICH, [unit("plain")]), "free"), ["plain"], asked);
    expect(asked).toEqual([]);
    expect(done.permanents.plain?.exhausted).toBe(true);
  });
  it("The Harrowing (Energy ignored, Power paid): the [Accelerate] cost is added to what is owed", () => {
    const before = makeState({ p1: { hand: ["th"], trash: ["lr"], runePool: RICH }, cards: [{ ...theHarrowing, id: "th", cost: { energy: 0, power: {}, anyPower: 0 } }, rearguard] });
    const done = settle(play(before, "th"), ["lr", "pay", "p1"]);
    expect(done.permanents.lr?.exhausted).toBe(false);
    expect(energy(before) - energy(done)).toBe(1);
  });
});

describe("Rek'Sai, Breacher: friendly units played from anywhere other than a hand have [Accelerate]", () => {
  const rek: CardInstance = { ...rekSaiBreacher, id: "rs" };
  it("a unit an effect plays from the trash is offered it", () => {
    const before = makeState({
      p1: { hand: ["free"], trash: ["plain"], runePool: RICH },
      cards: [freePlay, rek, unit("plain", { domains: ["fury"] })],
      permanents: [{ cardId: "rs" }],
    });
    const asked: { player: string; legal: string[] }[] = [];
    const done = settle(play(before, "free"), ["plain", "pay"], asked);
    expect(asked).toHaveLength(1);
    expect(done.permanents.plain?.exhausted).toBe(false);
    expect(energy(before) - energy(done)).toBe(1);
  });
  it("without her, the same unit is not", () => {
    const before = makeState({ p1: { hand: ["free"], trash: ["plain"], runePool: RICH }, cards: [freePlay, unit("plain", { domains: ["fury"] })] });
    const asked: { player: string; legal: string[] }[] = [];
    settle(play(before, "free"), ["plain", "pay"], asked);
    expect(asked).toEqual([]);
  });
  it("R185.2.a: a unit token is played, and from no hand: each is offered [1][A] to enter ready", () => {
    const before = makeState({
      p1: { hand: ["tok"], runePool: RICH },
      cards: [spellDoing("tok", { op: "createToken", token: "recruit", count: 2, to: "base" }), rek],
      permanents: [{ cardId: "rs" }],
    });
    const asked: { player: string; legal: string[] }[] = [];
    let turn = 0;
    // Pay for the first Recruit, skip the second.
    let state = play(before, "tok");
    for (let guard = 0; guard < 20; guard += 1) {
      if (state.pending !== null) {
        const prompt = state.pending.prompt;
        const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
        if (prompt.kind === "chooseOne" && prompt.legal.includes("pay")) {
          asked.push({ player: state.pending.player, legal: [...prompt.legal] });
          const want = turn === 0 ? "pay" : "skip";
          turn += 1;
          state = take(state, options.find((a) => a.type === "decide" && a.targets?.[0] === want)!);
        } else state = take(state, options[0]!);
      } else if (state.chain.length > 0 && state.priority !== null) state = take(state, { type: "passPriority", playerId: state.priority });
      else break;
    }
    expect(asked).toHaveLength(2);
    expect(named(state, "Recruit").map((p) => p.exhausted)).toEqual([false, true]);
    expect(energy(before) - energy(state)).toBe(1);
    // [A] is any Power: one came out of the pool, whichever kind.
    expect(universal(before) + furyPower(before) + chaosPower(before) - universal(state) - furyPower(state) - chaosPower(state)).toBe(1);
  });
  it("a gear token is not a unit: no question", () => {
    const before = makeState({
      p1: { hand: ["tok"], runePool: RICH },
      cards: [spellDoing("tok", { op: "createToken", token: "gold", count: 1 }), rek],
      permanents: [{ cardId: "rs" }],
    });
    const asked: { player: string; legal: string[] }[] = [];
    settle(play(before, "tok"), ["pay"], asked);
    expect(asked).toEqual([]);
  });
  it("a token that enters ready anyway has nothing to buy", () => {
    const before = makeState({
      p1: { hand: ["tok"], runePool: RICH },
      cards: [spellDoing("tok", { op: "createToken", token: "sprite", count: 1, ready: true, to: "base" }), rek],
      permanents: [{ cardId: "rs" }],
    });
    const asked: { player: string; legal: string[] }[] = [];
    settle(play(before, "tok"), ["pay"], asked);
    expect(asked).toEqual([]);
  });
});

describe("the other effect plays", () => {
  it("out of the Main Deck (reveal until a unit, play it): offered and paid", () => {
    const before = makeState({
      p1: { hand: ["s"], mainDeck: ["lr"], runePool: RICH },
      cards: [spellDoing("s", { op: "revealUntilUnitPlay" }), rearguard],
    });
    const asked: { player: string; legal: string[] }[] = [];
    const done = settle(play(before, "s"), ["pay"], asked);
    expect(asked).toHaveLength(1);
    expect(done.permanents.lr?.exhausted).toBe(false);
    expect(energy(before) - energy(done)).toBe(1);
  });
  it("a unit that plays itself from the deck (playSourceFromDeck)", () => {
    const before = makeState({ p1: { mainDeck: ["lr"], runePool: RICH }, cards: [rearguard] });
    // Driven directly: the op is a trigger's effect, resolved here as it would be.
    const first = execute(before, { op: "playSourceFromDeck" }, { controller: "p1", sourceId: "lr", targets: [] });
    expect(first.pause?.decision.prompt).toMatchObject({ kind: "chooseOne", legal: ["pay", "skip"] });
    const second = execute(first.state, first.pause!.resume, { ...first.pause!.context, answer: ["pay"] });
    expect(second.state.permanents.lr?.exhausted).toBe(false);
    expect(energy(before) - energy(second.state)).toBe(1);
  });
  it("banished and played again by its owner: asked afresh, and what was paid the first time is not carried over", () => {
    const base = makeState({
      p1: { hand: ["s"], runePool: RICH },
      cards: [spellDoing("s", { op: "banishThenPlay", targetIndex: 0 }, [{ type: "unit" }]), rearguard],
      permanents: [{ cardId: "lr", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const before: GameState = { ...base, permanents: { ...base.permanents, lr: { ...base.permanents.lr!, paidAdditionalCost: true } } };
    const skipped = settle(play(before, "s", { targets: ["lr"] }), ["skip"]);
    expect(skipped.permanents.lr?.exhausted).toBe(true);
    expect(skipped.permanents.lr?.paidAdditionalCost).not.toBe(true);
    const paid = settle(play(before, "s", { targets: ["lr"] }), ["pay"]);
    expect(paid.permanents.lr?.exhausted).toBe(false);
    expect(paid.permanents.lr?.paidAdditionalCost).toBe(true);
    expect(energy(before) - energy(paid)).toBe(1);
  });
  it("a unit the opponent is made to play from their hand: the opponent is the one asked, and pays", () => {
    const before = makeState({
      p1: { hand: ["s"], runePool: RICH },
      p2: { hand: ["lr"], runePool: RICH },
      cards: [spellDoing("s", { op: "opponentPlaysFromHand", battlefieldIndex: 0 }, [{ type: "battlefield" }]), rearguard],
      battlefields: ["bf-north"],
    });
    const asked: { player: string; legal: string[] }[] = [];
    const done = settle(play(before, "s", { targets: ["bf-north"] }), ["lr", "pay"], asked);
    expect(asked).toEqual([{ player: "p2", legal: ["pay", "skip"] }]);
    expect(done.permanents.lr?.controller).toBe("p2");
    expect(done.permanents.lr?.paidAdditionalCost).toBe(true);
    expect(energy(before, "p2") - energy(done, "p2")).toBe(1);
    expect(energy(done, "p1")).toBe(energy(before, "p1"));
  });
});
