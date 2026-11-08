import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, discard, draw, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as chaos from "../src/decks/chaos-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";
import { RIFTBOUND_TAGS } from "../src/tags.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { calm: 9, mind: 9 }, universalPower: 9 });

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `collection-abilities.ts`.
// ---------------------------------------------------------------------------

const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

function record(events: GameEvent[]): void {
  for (const event of events) {
    if (event.type !== "abilityTriggered" && event.type !== "spellResolved") continue;
    const card = UNDER_TEST.get(event.cardId);
    if (card === undefined) continue;
    const kind = event.type === "abilityTriggered" ? "triggered" : "activated";
    card.abilities.forEach((ability, index) => {
      if (ability.kind === kind) EXERCISED.add(`${card.name}#${index}`);
    });
  }
}

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  record(result.events);
  if (action.type === "activateAbility") {
    const card = UNDER_TEST.get(action.sourceId);
    if (card?.abilities[action.abilityIndex]?.kind === "activated") {
      EXERCISED.add(`${card.name}#${action.abilityIndex}`);
    }
  }
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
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

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

/** p1 holds bf-north at the start of their turn, with `here` standing on it. */
function holding(cards: CardInstance[], here: string[], extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"], ...extra },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });

const CHAOS_RICH = pool({ energy: 30, power: { chaos: 9, fury: 9 }, universalPower: 9 });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });

const playable = (state: GameState, cardId: string) =>
  legalActions(state, "p1").some((a) => (a.type === "playSpell" || a.type === "playUnitFromHand") && a.cardId === cardId);

describe("Angler Beast", () => {
  it("returns every unit with 2 Might or less to its owner's hand", () => {
    const state = makeState({
      p1: { hand: ["ab"], runePool: CHAOS_RICH },
      cards: [as(chaos.anglerBeast, "ab"), unit("small", { might: 2 }), unit("tiny", { might: 1 }), unit("big", { might: 3 })],
      permanents: [{ cardId: "small" }, { cardId: "tiny", controller: "p2", location: NORTH }, { cardId: "big", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(playUnit(state, "ab")).state;
    expect(seatOf(done, "p1").hand).toEqual(["small"]);
    expect(seatOf(done, "p2").hand).toEqual(["tiny"]);
    expect(done.permanents.big).toBeDefined();
    expect(done.permanents.ab).toBeDefined();
  });
});

describe("Bewitching Spirit", () => {
  it("the chosen player discards 1", () => {
    const state = makeState({ p1: { hand: ["bs"], runePool: CHAOS_RICH }, p2: { hand: ["x"] }, cards: [as(chaos.bewitchingSpirit, "bs"), unit("x")] });
    const done = settle(playUnit(state, "bs"), naming("p2")).state;
    expect(seatOf(done, "p2").trash).toEqual(["x"]);
  });
});

describe("Blast Cone", () => {
  it("may move an enemy unit when played; then exhausts to stun an enemy unit you move", () => {
    const state = makeState({
      p1: { hand: ["bc"], runePool: CHAOS_RICH },
      cards: [as(chaos.blastCone, "bc"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(playUnit(state, "bc"), (o) => yes(o) ?? naming("foe")(o) ?? naming("p2")(o)).state;
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
    expect(done.permanents.foe?.stunned).toBe(true);
    expect(done.permanents.bc?.exhausted).toBe(true);
  });
});

describe("Bone Skewer", () => {
  it("the opponent plays the chosen unit from hand to that battlefield, stunned", () => {
    const state = makeState({
      p1: { hand: ["skewer"], runePool: CHAOS_RICH },
      p2: { hand: ["their"] },
      cards: [as(chaos.boneSkewer, "skewer"), unit("their", { cost: { energy: 9, power: {}, anyPower: 0 } })],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "skewer", { targets: ["bf-north"] }), naming("their")).state;
    expect(done.permanents.their?.location).toEqual(NORTH);
    expect(controllerOf(done, "their")).toBe("p2");
    expect(done.permanents.their?.stunned).toBe(true);
  });
});

describe("Conscription", () => {
  const board = (might: number, xp: number) =>
    makeState({
      p1: { hand: ["con"], runePool: CHAOS_RICH, xp },
      cards: [as(chaos.conscription, "con"), unit("foe", { might })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("takes, exhausts and recalls an enemy unit with 3 Might or less", () => {
    const done = settle(play(board(3, 0), "con", { targets: ["foe"] })).state;
    expect(controllerOf(done, "foe")).toBe("p1");
    expect(done.permanents.foe?.location).toEqual(BASE);
    expect(done.permanents.foe?.exhausted).toBe(true);
  });
  it("a bigger one only when 5 XP was spent", () => {
    expect(controllerOf(settle(play(board(6, 0), "con", { targets: ["foe"] })).state, "foe")).toBe("p2");
    const paid = settle(play(board(6, 5), "con", { targets: ["foe"], payOptional: true })).state;
    expect(controllerOf(paid, "foe")).toBe("p1");
    expect(seatOf(paid, "p1").xp).toBe(0);
  });
});

describe("Crescent Guardian", () => {
  it("after a spell this turn, may pay [Chaos] to enter ready", () => {
    const base = makeState({ p1: { hand: ["cg"], runePool: CHAOS_RICH }, cards: [as(chaos.crescentGuardian, "cg"), unit("s", { type: "spell" })] });
    expect(applyAction(base, { type: "playUnitFromHand", playerId: "p1", cardId: "cg", payOptional: true }).ok).toBe(false);
    const after: GameState = { ...base, playedThisTurn: { p1: ["s"] } };
    const done = playUnit(after, "cg", { payOptional: true }).state;
    expect(done.permanents.cg?.exhausted).toBe(false);
  });
});

describe("Cursed Sarcophagus", () => {
  it("banishes your trash's units, then exhausts to let you play one of them", () => {
    const state = makeState({
      p1: { hand: ["cs"], trash: ["dead", "spell"], runePool: CHAOS_RICH },
      cards: [as(chaos.cursedSarcophagus, "cs"), unit("dead"), unit("spell", { type: "spell" })],
    });
    let now = settle(playUnit(state, "cs")).state;
    expect(seatOf(now, "p1").banished).toEqual(["dead"]);
    expect(seatOf(now, "p1").trash).toEqual(["spell"]);
    now = { ...now, permanents: { ...now.permanents, cs: { ...now.permanents.cs!, exhausted: false } } };
    now = settle(take(now, { type: "activateAbility", playerId: "p1", sourceId: "cs", abilityIndex: 1 })).state;
    expect(playable(now, "dead")).toBe(true);
  });
});

describe("Death from Below", () => {
  const board = (might: number) =>
    makeState({
      p1: { hand: ["dfb"], runePool: CHAOS_RICH },
      cards: [as(chaos.deathFromBelow, "dfb"), unit("foe", { might }), unit("next")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "next", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("kills a unit at a battlefield; a small one lets you play it again from the trash", () => {
    const done = settle(play(board(3), "dfb", { targets: ["foe"] })).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("dfb");
    expect(playable(done, "dfb")).toBe(true);
  });
  it("a big one does not", () => {
    expect(playable(settle(play(board(4), "dfb", { targets: ["foe"] })).state, "dfb")).toBe(false);
  });
});

describe("Evershade Stalker and Lunar Boon", () => {
  it("Evershade Stalker: discard 1, then draw 1", () => {
    const state = makeState({ p1: { hand: ["es", "junk"], mainDeck: ["d1"], runePool: CHAOS_RICH }, cards: [as(chaos.evershadeStalker, "es"), unit("junk"), unit("d1")] });
    const done = settle(playUnit(state, "es")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("Lunar Boon: discard 1, then draw 2", () => {
    const state = makeState({ p1: { hand: ["lb", "junk"], mainDeck: ["d1", "d2"], runePool: CHAOS_RICH }, cards: [as(chaos.lunarBoon, "lb"), unit("junk"), unit("d1"), unit("d2")] });
    const done = settle(play(state, "lb")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("Heedless Resurrection", () => {
  it("kills a friendly unit as a cost; plays a trash unit costing no more, free", () => {
    const state = makeState({
      p1: { hand: ["hr"], trash: ["cheap", "dear"], runePool: pool({ energy: 2, power: { chaos: 1 } }) },
      cards: [
        as(chaos.heedlessResurrection, "hr"),
        unit("fodder", { cost: { energy: 3, power: {}, anyPower: 0 } }),
        unit("cheap", { cost: { energy: 3, power: {}, anyPower: 0 } }),
        unit("dear", { cost: { energy: 5, power: {}, anyPower: 0 } }),
      ],
      permanents: [{ cardId: "fodder" }],
    });
    const done = settle(play(state, "hr", { costChoices: [["fodder"]] }), (o) => naming("cheap")(o)).state;
    expect(done.permanents.fodder).toBeUndefined();
    expect(done.permanents.cheap).toBeDefined();
    expect(done.permanents.dear).toBeUndefined();
  });
});

describe("Insightful Investigator", () => {
  it("pays 2 XP to make the opponent discard the chosen card and draw 1", () => {
    const state = makeState({
      p1: { hand: ["ii"], runePool: CHAOS_RICH, xp: 2 },
      p2: { hand: ["a", "b"], mainDeck: ["e1"] },
      cards: [as(chaos.insightfulInvestigator, "ii"), unit("a"), unit("b"), unit("e1")],
    });
    const done = settle(playUnit(state, "ii"), naming("b")).state;
    expect(seatOf(done, "p2").trash).toEqual(["b"]);
    expect(seatOf(done, "p2").hand).toEqual(["a", "e1"]);
    expect(seatOf(done, "p1").xp).toBe(0);
  });
});

describe("Isolate", () => {
  it("sends an enemy unit home, and draws if one enemy is left alone there", () => {
    const state = makeState({
      p1: { hand: ["iso"], mainDeck: ["d1"], runePool: CHAOS_RICH },
      cards: [as(chaos.isolate, "iso"), unit("f1"), unit("f2"), unit("d1")],
      permanents: [{ cardId: "f1", controller: "p2", location: NORTH }, { cardId: "f2", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "iso", { targets: ["f1"] })).state;
    expect(done.permanents.f1?.location).toEqual({ kind: "base", player: "p2" });
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("Maduli the Gatekeeper", () => {
  const board = (enemyMight: number) =>
    makeState({
      p1: { runePool: CHAOS_RICH },
      cards: [as(chaos.maduliTheGatekeeper, "mad"), unit("foe", { might: enemyMight })],
      permanents: [{ cardId: "mad" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  const go = (s: GameState) => settle(take(s, { type: "activateAbility", playerId: "p1", sourceId: "mad", abilityIndex: 1, targets: ["bf-north"] })).state;
  it("moves to an occupied enemy battlefield when it out-Mights the enemies there", () => {
    expect(go(board(5)).permanents.mad?.location).not.toEqual(BASE);
    expect(go(board(6)).permanents.mad?.location).toEqual(BASE);
  });
  it("can't be readied", () => {
    const s = board(1);
    const tired: GameState = { ...s, permanents: { ...s.permanents, mad: { ...s.permanents.mad!, exhausted: true } } };
    const out = execute(tired, { op: "ready", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["mad"] });
    expect(out.state.permanents.mad?.exhausted).toBe(true);
  });
});

describe("Megatusk", () => {
  it("spends 3 XP to give your units here [Ganking] this turn", () => {
    const state = makeState({
      p1: { xp: 3 },
      cards: [as(chaos.megatusk, "mt"), unit("ally")],
      permanents: [{ cardId: "mt" }, { cardId: "ally" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "mt", abilityIndex: 0 })).state;
    expect(keywordsOf(done, "ally")).toContain("ganking");
    expect(seatOf(done, "p1").xp).toBe(0);
  });
});

describe("Mister Root", () => {
  it("gains 2 XP when it moves to a battlefield", () => {
    const state = makeState({ cards: [as(chaos.misterRoot, "mr")], permanents: [{ cardId: "mr" }], battlefields: ["bf-north"] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "mr", destination: NORTH })).state;
    expect(seatOf(done, "p1").xp).toBe(2);
  });
});

describe("Scryer's Bloom", () => {
  it("enters exhausted; kill it, [1], exhaust: predict 2, draw 1, gain 1 XP", () => {
    const state = makeState({ p1: { hand: ["sb"], mainDeck: ["d1", "d2", "d3"], runePool: CHAOS_RICH }, cards: [as(chaos.scryersBloom, "sb"), unit("d1"), unit("d2"), unit("d3")] });
    let now = settle(playUnit(state, "sb")).state;
    expect(now.permanents.sb?.exhausted).toBe(true);
    now = { ...now, permanents: { ...now.permanents, sb: { ...now.permanents.sb!, exhausted: false } } };
    const done = settle(take(now, { type: "activateAbility", playerId: "p1", sourceId: "sb", abilityIndex: 1 })).state;
    expect(done.permanents.sb).toBeUndefined();
    expect(seatOf(done, "p1").hand.length).toBe(1);
    expect(seatOf(done, "p1").xp).toBe(1);
  });
});

describe("Sinister Poro", () => {
  it("when it attacks, may pay [1] to send an enemy unit there home", () => {
    const state = makeState({
      p1: { runePool: CHAOS_RICH },
      cards: [as(chaos.sinisterPoro, "sp"), unit("foe")],
      permanents: [{ cardId: "sp" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "sp", destination: NORTH }), (o) => yes(o) ?? naming("foe")(o)).state;
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("Syndra, Transcendent", () => {
  it("in a showdown, your spells have [Repeat]", () => {
    const zap: CardInstance = { ...unit("zap", { type: "spell", keywords: ["action"] }), abilities: [{ ...activated([], dealDamage(1, 0), "action"), targeting: { filters: [{ type: "unit" }] } }] };
    const base = makeState({
      p1: { hand: ["zap"], runePool: CHAOS_RICH },
      cards: [as(chaos.syndraTranscendent, "syn"), zap, unit("foe", { might: 9 })],
      permanents: [{ cardId: "syn" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const can = (st: GameState) => legalActions(st, "p1").some((a) => a.type === "playSpell" && a.cardId === "zap" && (a.payRepeats?.length ?? 0) > 0);
    expect(can(base)).toBe(false);
    const open = take(base, { type: "standardMove", playerId: "p1", cardId: "syn", destination: NORTH }).state;
    expect(open.showdown).not.toBeNull();
    expect(can(open)).toBe(true);
  });
});

describe("The List", () => {
  it("names a tag as it enters; exhaust gives a unit with that tag -2 Might", () => {
    const state = makeState({
      p1: { hand: ["list"], runePool: CHAOS_RICH },
      cards: [as(chaos.theList, "list"), unit("yordle", { might: 5, tags: ["Yordle"] }), unit("other", { might: 5, tags: ["Noxus"] })],
      permanents: [{ cardId: "yordle", controller: "p2" }, { cardId: "other", controller: "p2" }],
    });
    let now = settle(playUnit(state, "list"), (o) => naming("Yordle")(o)).state;
    expect(now.permanents.list?.namedTag).toBe("Yordle");
    expect(applyAction(now, { type: "activateAbility", playerId: "p1", sourceId: "list", abilityIndex: 1, targets: ["other"] }).ok).toBe(false);
    now = settle(take(now, { type: "activateAbility", playerId: "p1", sourceId: "list", abilityIndex: 1, targets: ["yordle"] })).state;
    expect(mightOf(now, "yordle")).toBe(3);
  });

  /**
   * R763 — any tag on a card or token in Riftbound may be named. The offer was this game's tags, so a
   * tag only the opponent's hidden deck carried showed in it (found by `rb-sim`'s `obs_hidden`).
   */
  it("offers every tag in Riftbound, the chooser's own first, whatever the opponent hides", () => {
    const offered = (theirDeckTag: string) => {
      const state = makeState({
        p1: { hand: ["list"], runePool: CHAOS_RICH },
        p2: { mainDeck: ["hidden"] },
        cards: [as(chaos.theList, "list"), unit("mine", { tags: ["Zaun"] }), unit("hidden", { tags: [theirDeckTag] })],
        permanents: [{ cardId: "mine" }],
      });
      let legal: string[] = [];
      settle(playUnit(state, "list"), (_options, now) => {
        const asked = now.pending?.prompt;
        if (asked?.kind === "chooseOne") legal = [...asked.legal];
        return undefined;
      });
      return legal;
    };
    const withDemon = offered("Demon");
    expect(withDemon).toEqual(offered("Noxus"));
    expect(withDemon).toEqual(["Zaun", ...RIFTBOUND_TAGS.filter((tag) => tag !== "Zaun")]);
  });
});

describe("Vicious Snapjaws", () => {
  it("gains 1 XP when another friendly unit dies, not itself", () => {
    const state = makeState({
      p1: { hand: ["slay"] },
      cards: [as(chaos.viciousSnapjaws, "vs"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("ally")],
      permanents: [{ cardId: "vs" }, { cardId: "ally" }],
    });
    expect(seatOf(settle(play(state, "slay", { targets: ["ally"] })).state, "p1").xp).toBe(1);
  });
});

describe("Void Assault", () => {
  it("moves a friendly unit, then an enemy unit", () => {
    const state = makeState({
      p1: { hand: ["va"], runePool: CHAOS_RICH },
      cards: [as(chaos.voidAssault, "va"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    const done = settle(play(state, "va", { targets: ["ally", "bf-south", "foe", "p2"] })).state;
    expect(done.permanents.ally?.location).toEqual(SOUTH);
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });

  /**
   * "(If they both move to a battlefield you don't control, you're the
   * attacker.)" Two instructions, each choosing its own destination, so the
   * second may name the battlefield the first did. Found in a playtest, where
   * the move list never offered it.
   */
  it("may move both units to the same battlefield", () => {
    const state = makeState({
      p1: { hand: ["va"], runePool: CHAOS_RICH },
      cards: [as(chaos.voidAssault, "va"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    const offered = legalActions(state, "p1").some(
      (action) => action.type === "playSpell" && action.cardId === "va" && JSON.stringify(action.targets) === JSON.stringify(["ally", "bf-south", "foe", "bf-south"]),
    );
    expect(offered).toBe(true);
    const { events } = settle(play(state, "va", { targets: ["ally", "bf-south", "foe", "bf-south"] }));
    const movedTo = (id: CardId) => events.find((e) => e.type === "unitMoved" && e.cardId === id);
    expect(movedTo("ally")).toMatchObject({ to: SOUTH });
    expect(movedTo("foe")).toMatchObject({ to: SOUTH });
    // The reminder text: both at a battlefield p1 doesn't control, so p1 attacks.
    expect(events.find((e) => e.type === "showdownOpened")).toMatchObject({ battlefieldId: "bf-south", attacker: "p1" });
  });
});

describe("Walking Roost", () => {
  it("the opponent plays a 1 Might Bird token with [Deflect]", () => {
    const state = makeState({ p1: { hand: ["wr"], runePool: CHAOS_RICH }, cards: [as(chaos.walkingRoost, "wr")] });
    const done = settle(playUnit(state, "wr")).state;
    const bird = unitsNamed(done, "Bird")[0];
    expect(bird).toBeDefined();
    expect(controllerOf(done, bird!.cardId)).toBe("p2");
    expect(keywordsOf(done, bird!.cardId)).toContain("deflect");
  });
});

describe("Diana, No Longer Human", () => {
  it("gets +2 Might this turn when you play a spell", () => {
    const state = makeState({
      p1: { hand: ["s"], runePool: CHAOS_RICH },
      cards: [as(chaos.dianaNoLongerHuman, "diana"), spellDoing("s", draw(0))],
      permanents: [{ cardId: "diana" }],
    });
    expect(mightOf(settle(play(state, "s")).state, "diana")).toBe(5);
  });
});

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["chaos-unl"] ?? [])].sort());
  });
});
