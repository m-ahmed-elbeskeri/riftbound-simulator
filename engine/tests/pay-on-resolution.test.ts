import { describe, expect, it } from "vitest";
import { execute } from "../src/abilities.js";
import type { Effect, EffectContext } from "../src/abilities.js";
import { NO_TARGET } from "../src/decisions.js";
import { mightOf } from "../src/layers.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { adaptatron } from "../src/decks/calm-ogn.js";
import { overzealousFan } from "../src/decks/chaos-sfd.js";
import { pickpocket } from "../src/decks/mind-sfd.js";
import { jayceManOfProgress } from "../src/decks/mind-ven.js";
import { deathgrip } from "../src/decks/order-sfd.js";
import { makeState, unit } from "./fixtures.js";

/**
 * Cards whose price is an action on a chosen object, performed as the effect
 * resolves ("you may spend a buff to …", "you may kill a gear. If you do, …").
 * R383.3.b.1 / R359.3.e.14.b: the reward follows only if the action was
 * performed. Each is run as it would resolve: with the choice still good, with
 * the choice judged illegal (R359.3.e.5 leaves `NO_TARGET` in its place), and,
 * for a kill, with the death replaced (R369).
 *
 * The cards whose price is a *cost* in the rules' sense ("you may [do X] to
 * [do Y]", R355.10.c.1 / R383.3.b) are no longer here: Monastery of Hirana,
 * Dusk Rose Lab, Bottled Constellation, Super Mega Death Rocket! and Wildclaw
 * Shaman pay as they finalize, in `trigger-costs.test.ts`, and so does Emperor's
 * Dais since the Vendetta errata ("pay [1] and return a unit … to play").
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

/** The first triggered ability's effect (or the spell's). */
function effectOf(card: CardInstance, kind: "triggered" | "activated" = "triggered"): Effect {
  const ability = card.abilities.find((a) => a.kind === kind);
  if (ability === undefined || !("effect" in ability)) throw new Error(`${card.name} has no ${kind} ability`);
  return ability.effect as Effect;
}
const resolve = (state: GameState, effect: Effect, sourceId: string, targets: string[], extra: Partial<EffectContext> = {}) =>
  execute(state, effect, { controller: "p1", sourceId, targets, ...extra }).state;

/** R369: the next time `id` would die this turn, it is recalled instead (Zhonya's shape). */
const shielded = (state: GameState, id: string): GameState =>
  execute(
    state,
    { op: "grantDeathShield", targetIndex: 0, instead: { op: "recall", targetIndex: 0 } },
    { controller: "p1", sourceId: id, targets: [id] },
  ).state;

const hand = (state: GameState) => seatOf(state, "p1").hand;
const named = (state: GameState, name: string) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);

describe("kill a gear, if you do", () => {
  const board = (card: CardInstance) =>
    makeState({
      p1: { hand: ["big"] },
      cards: [{ ...card, id: "src" }, unit("trinket", { type: "gear" }), unit("big", { type: "gear", cost: { energy: 7, power: {}, anyPower: 0 } })],
      permanents: [{ cardId: "src" }, { cardId: "trinket" }],
    });
  it("Adaptatron buffs itself only for a gear that was killed", () => {
    const paid = resolve(board(adaptatron), effectOf(adaptatron), "src", ["trinket"]);
    expect(paid.permanents.trinket).toBeUndefined();
    expect(paid.permanents.src?.buffed).toBe(true);
    expect(resolve(board(adaptatron), effectOf(adaptatron), "src", [NO_TARGET]).permanents.src?.buffed).not.toBe(true);
  });
  it("Pickpocket plays its Gold only for a gear that was killed", () => {
    expect(named(resolve(board(pickpocket), effectOf(pickpocket), "src", ["trinket"]), "Gold")).toHaveLength(1);
    expect(named(resolve(board(pickpocket), effectOf(pickpocket), "src", [NO_TARGET]), "Gold")).toHaveLength(0);
  });
  it("Jayce, Man of Progress grants his free gear only for a gear that was killed", () => {
    const before = board(jayceManOfProgress);
    const paid = resolve(before, effectOf(jayceManOfProgress), "src", ["trinket"]);
    expect(paid.modifiers.length).toBe(before.modifiers.length + 1);
    const unpaid = resolve(before, effectOf(jayceManOfProgress), "src", [NO_TARGET]);
    expect(unpaid.modifiers.length).toBe(before.modifiers.length);
  });
});

describe("Overzealous Fan: you may kill me to move an attacking unit to its base", () => {
  const board = (withFan: boolean) =>
    makeState({
      cards: [{ ...overzealousFan, id: "fan" }, unit("raider")],
      permanents: [...(withFan ? [{ cardId: "fan", location: NORTH }] : []), { cardId: "raider", controller: "p2" as const, location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
  it("dies and sends the attacker home", () => {
    const done = resolve(board(true), effectOf(overzealousFan), "fan", ["raider"]);
    expect(done.permanents.fan).toBeUndefined();
    expect(done.permanents.raider?.location).toEqual({ kind: "base", player: "p2" });
  });
  it("already gone, or saved by a replacement: not killed, so the attacker stays", () => {
    expect(resolve(board(false), effectOf(overzealousFan), "fan", ["raider"]).permanents.raider?.location).toEqual(NORTH);
    expect(resolve(shielded(board(true), "fan"), effectOf(overzealousFan), "fan", ["raider"]).permanents.raider?.location).toEqual(NORTH);
  });
});

describe("Deathgrip: kill a friendly unit to give +Might equal to its Might to another", () => {
  const board = () =>
    makeState({
      p1: { mainDeck: ["d1"] },
      cards: [{ ...deathgrip, id: "dg" }, unit("big", { might: 4 }), unit("small", { might: 1 }), unit("d1")],
      permanents: [{ cardId: "big" }, { cardId: "small" }],
    });
  it("kills, gives its Might, draws", () => {
    const done = resolve(board(), effectOf(deathgrip, "activated"), "dg", ["big", "small"]);
    expect(done.permanents.big).toBeUndefined();
    expect(mightOf(done, "small")).toBe(5);
    expect(hand(done)).toEqual(["d1"]);
  });
  it("R359.3.e.14.b's own example: a replaced death gives no Might; the draw is not linked to it", () => {
    const done = resolve(shielded(board(), "big"), effectOf(deathgrip, "activated"), "dg", ["big", "small"]);
    expect(done.permanents.big).toBeDefined();
    expect(mightOf(done, "small")).toBe(1);
    expect(hand(done)).toEqual(["d1"]);
  });
});
