import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { ALL_CARDS } from "./all-cards.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * Rulings from the older FAQs still in force, as far as a later Core Rules has not
 * replaced them: Spiritforged (2026-01-14) and Unleashed (2026-04-29). See
 * `reference/older-faqs-audit.md` for what was covered and how.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 40, power: { fury: 9, calm: 9, mind: 9, body: 9, chaos: 9, order: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4"];
const FILLER = DECK.map((id) => unit(id));

const named = (name: string, id?: string): CardInstance => {
  const card = ALL_CARDS.find((each) => each.name === name);
  if (card === undefined) throw new Error(`no card ${name}`);
  return { ...card, id: id ?? card.id };
};

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 80; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options, state) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    } else if (state.showdown !== null) {
      next = { type: "passFocus", playerId: state.showdown.focus };
    }
    if (next === undefined) break;
    const step = take(state, next);
    state = step.state;
    events.push(...step.events);
  }
  return { state, events };
}

const naming = (id: CardId) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect, extra.keywords?.includes("reaction") ? "reaction" : "default"), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playUnitFromHand", playerId, cardId, ...extra });
const onTurn = (state: GameState, player: PlayerId): GameState => ({ ...state, turn: { player, phase: "main", number: 2 } });
const toPlayer = (state: GameState, player: PlayerId): GameState => {
  let current = state;
  for (let guard = 0; guard < 6 && current.priority !== player && current.priority !== null; guard += 1) {
    current = take(current, { type: "passPriority", playerId: current.priority }).state;
  }
  return current;
};
const patch = (state: GameState, cardId: CardId, change: Partial<GameState["permanents"][string]>): GameState => ({
  ...state,
  permanents: { ...state.permanents, [cardId]: { ...state.permanents[cardId]!, ...change } },
});

describe("Spiritforged FAQ", () => {
  it("Pickpocket can kill a Gold token: a token's cost is 0", () => {
    const state = makeState({
      p1: { hand: ["pp"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Pickpocket", "pp"), { ...unit("gold", { type: "gear", isToken: true }) }, ...FILLER],
      permanents: [{ cardId: "gold", controller: "p2" }],
    });
    const done = settle(playUnit(state, "pp"), (options) => yes(options) ?? naming("gold")(options)).state;
    expect(done.permanents.gold).toBeUndefined();
  });

  it("Rumble, Hotheaded can recycle a Mech token, and its Might still reduces the cost", () => {
    const mech = unit("mech", { might: 3, isToken: true, tags: ["Mech"] });
    const other = unit("bot", { might: 1, tags: ["Mech"], cost: { energy: 5, power: {}, anyPower: 0 } });
    const state = makeState({
      p1: { runePool: pool({ energy: 2 }), trash: ["bot"], mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Rumble, Hotheaded", "rumble"), mech, other, ...FILLER],
      permanents: [{ cardId: "rumble" }, { cardId: "mech" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "rumble", destination: NORTH }), (options) => yes(options) ?? naming("mech")(options) ?? naming("bot")(options)).state;
    expect(done.permanents.mech).toBeUndefined();
    expect(done.permanents.bot).toBeDefined();
  });

  it("Temporal Portal and Find Your Center: the reduction applies once, the [Repeat] cost is the printed cost", () => {
    const state = makeState({
      p1: { hand: ["fyc"], runePool: pool({ energy: 4, universalPower: 1 }), mainDeck: DECK, runeDeck: ["r1", "r2"] },
      p2: { mainDeck: DECK, points: 6 },
      cards: [named("Temporal Portal", "portal"), named("Find Your Center", "fyc"), runeCard("r1", "calm"), runeCard("r2", "calm"), ...FILLER],
      permanents: [{ cardId: "portal" }],
    });
    const portal = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "portal", abilityIndex: 0 })).state;
    const cast = applyAction(portal, { type: "playSpell", playerId: "p1", cardId: "fyc", payRepeats: [0] });
    expect(cast.ok).toBe(true);
    const left = seatOf((cast as { state: GameState }).state, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0);
    expect(left).toBe(0);
  });
});

describe("Unleashed FAQ", () => {
  it("Reckoner's Arena: Yone's 'that was uncontrolled' is checked, so he does not trigger on a hold", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Reckoner's Arena", "arena"), named("Yone, Blademaster", "yone"), unit("foe", { might: 9 }), ...FILLER],
      permanents: [{ cardId: "yone", location: { kind: "battlefield", id: "arena" } }, { cardId: "foe", controller: "p2" }],
      battlefields: [["arena", "p1"]],
    });
    const start: GameState = { ...state, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(start, { type: "endTurn", playerId: "p2" }));
    expect(done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "yone")).toHaveLength(0);
    expect(done.state.permanents.foe?.damage ?? 0).toBe(0);
  });

  it("Turn to Dust on an attached Equipment: granted [Temporary] is active, and it dies in the Beginning Phase", () => {
    const state = makeState({
      p1: { hand: ["dust"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Turn to Dust", "dust"), unit("host"), unit("blade", { type: "gear", tags: ["Equipment"], attachment: { mightBonus: 1 } }), ...FILLER],
      permanents: [{ cardId: "host" }, { cardId: "blade", attachedTo: "host" }],
    });
    const cast = settle(playSpell(state, "dust", { targets: ["blade"] })).state;
    const theirs = settle(take(cast, { type: "endTurn", playerId: "p1" })).state;
    const back = settle(take(theirs, { type: "endTurn", playerId: "p2" })).state;
    expect(back.permanents.blade).toBeUndefined();
    expect(back.permanents.host).toBeDefined();
  });

  it("Singularity countered: the Energy was spent, so Jhin, Meticulous Killer can be played for [Mind]", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["sing", "jhin"], runePool: pool({ energy: 6, power: { mind: 3 } }), mainDeck: DECK },
        p2: { hand: ["no"], runePool: RICH, mainDeck: DECK },
        cards: [named("Singularity", "sing"), named("Jhin, Meticulous Killer", "jhin"), spellDoing("no", { op: "counterSpell", targetIndex: 0 }, [{ type: "spellOnChain" }], { keywords: ["reaction"] }), unit("foe"), ...FILLER],
        permanents: [{ cardId: "foe", controller: "p2" }],
      }),
      "p1",
    );
    const cast = playSpell(state, "sing", { targets: ["foe", "none"] }).state;
    const countered = settle(playSpell(toPlayer(cast, "p2"), "no", { targets: ["sing"] }, "p2")).state;
    expect(countered.permanents.foe?.damage ?? 0).toBe(0);
    expect(legalActions(countered, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "jhin")).toBe(true);
  });

  it("Deceiver with Zilean, Time Mage: two ready Reflections, both copies with [Temporary], and no more", () => {
    const state = makeState({
      p1: { legend: "dec", hand: ["toss"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Deceiver", "dec"), named("Zilean, Time Mage", "zilean"), unit("toss"), ...FILLER],
      permanents: [{ cardId: "zilean" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "zilean", destination: NORTH }), (options, now) => {
      if (now.pending?.prompt.kind === "chooseCost") return naming("toss")(options);
      return yes(options) ?? naming("zilean")(options);
    }).state;
    const reflections = Object.values(done.permanents).filter((p) => done.cards[p.cardId]?.name === "Reflection" || p.cardId.includes("reflection"));
    expect(reflections).toHaveLength(2);
    expect(reflections.every((p) => p.exhausted === false)).toBe(true);
  });

  it("Rift Herald: a player cannot be made to play a card from a hand they keep private, so it may be declined", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["kill"], runePool: RICH, mainDeck: DECK },
        p2: { hand: ["kept"], mainDeck: DECK },
        cards: [named("Rift Herald", "herald"), unit("kept", { cost: { energy: 5, power: {}, anyPower: 0 } }), spellDoing("kill", { op: "kill", targetIndex: 0 }, [{ type: "unit" }]), ...FILLER],
        permanents: [{ cardId: "herald", controller: "p2" }],
      }),
      "p1",
    );
    let current = playSpell(state, "kill", { targets: ["herald"] }).state;
    let declined = false;
    for (let guard = 0; guard < 20; guard += 1) {
      if (current.pending !== null) {
        const options = legalActions(current, current.pending.player).filter((a) => a.type === "decide");
        const none = options.find((a) => a.type === "decide" && (a.perform === false || a.targets?.includes("none")));
        if (current.pending.player === "p2" && none !== undefined) declined = true;
        current = take(current, none ?? options[0]!).state;
      } else if (current.priority !== null) {
        current = take(current, { type: "passPriority", playerId: current.priority }).state;
      } else break;
    }
    expect(declined).toBe(true);
    expect(current.permanents.kept).toBeUndefined();
  });
});
