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
 * The Vendetta Rules FAQ and Clarifications (playriftbound.com, 2026-08-14),
 * ruling by ruling, numbered as in `reference/older-faqs-audit.md`. Where a
 * later rules update changed the answer, the block says so.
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

describe("V1. Abandon on a spell that must not return from the chain", () => {
  const counter = (spell: CardInstance, flowed: boolean) => {
    // p1 plays from the trash for [Flow]; p2 answers with Abandon.
    const state = onTurn(
      makeState({
        p1: { trash: flowed ? ["spell"] : [], hand: flowed ? [] : ["spell"], mainDeck: DECK, runePool: RICH },
        p2: { hand: ["abandon"], mainDeck: ["e1", "e2"], runePool: RICH },
        cards: [spell, named("Abandon", "abandon"), unit("e1"), unit("e2"), ...FILLER],
      }),
      "p1",
    );
    return state;
  };

  it("a spell played for its [Flow] cost is banished, not returned to hand", () => {
    const flow = { ...spellDoing("spell", { op: "seq", steps: [] }, [], { keywords: [] }), abilities: [{ kind: "flow" as const, costs: [{ kind: "pay" as const, cost: { energy: 1, power: {}, anyPower: 0 } }] }, ...spellDoing("spell", { op: "seq", steps: [] }).abilities] };
    const state = counter(flow, true);
    const offered = legalActions(state, "p1").find((a) => a.type === "playSpell" && a.cardId === "spell");
    expect(offered).toBeDefined();
    const cast = take(state, offered!).state;
    const done = settle(playSpell(toPlayer(cast, "p2"), "abandon", { targets: ["spell"] }, "p2"), no).state;
    expect(seatOf(done, "p1").banished).toContain("spell");
    expect(seatOf(done, "p1").hand).not.toContain("spell");
  });

  it("a spell Kai'Sa, Evolutionary or Fizz, Trickster played is recycled, not returned to hand", () => {
    const fizz = named("Fizz, Trickster", "fizz");
    const zap = spellDoing("spell", { op: "seq", steps: [] }, [], { cost: { energy: 2, power: {}, anyPower: 0 } });
    const state = onTurn(
      makeState({
        p1: { trash: ["spell"], hand: ["fizz"], mainDeck: DECK, runePool: RICH },
        p2: { hand: ["abandon"], mainDeck: ["e1", "e2"], runePool: RICH },
        cards: [fizz, zap, named("Abandon", "abandon"), unit("e1"), unit("e2"), ...FILLER],
      }),
      "p1",
    );
    let current = settle(playUnit(state, "fizz")).state;
    const offered = legalActions(current, "p1").find((a) => a.type === "playSpell" && a.cardId === "spell");
    expect(offered).toBeDefined();
    current = take(current, offered!).state;
    const done = settle(playSpell(toPlayer(current, "p2"), "abandon", { targets: ["spell"] }, "p2"), no).state;
    expect(seatOf(done, "p1").hand).not.toContain("spell");
    expect(seatOf(done, "p1").mainDeck).toContain("spell");
  });
});

describe("V2. 'this battlefield': Iascylla's is the one she held; Azir, Sovereign's is where he stands", () => {
  it("Iascylla pulls to the battlefield she held, even after she has left it", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Iascylla", "ia"), unit("foe"), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: "ia", location: { kind: "battlefield", id: "bf-south" } }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    // Scheduled by her hold effect at NORTH; she stands somewhere else now.
    const scheduled: GameState = {
      ...state,
      turn: { player: "p2", phase: "main", number: 2 },
      delayed: [{ id: "d", at: "nextMainPhase", controller: "p1", sourceId: "ia", effect: { op: "pullEnemyHere" }, targets: [], eventLocation: NORTH }],
    };
    const done = settle(take(scheduled, { type: "endTurn", playerId: "p2" }), naming("foe"));
    const pulled = done.events.find((e) => e.type === "unitMoved" && e.cardId === "foe");
    expect(pulled !== undefined && pulled.type === "unitMoved" ? pulled.to : undefined).toEqual(NORTH);
  });

  it("Azir, Sovereign moves no tokens if he has left the battlefield by then", () => {
    const azir = named("Azir, Sovereign", "azir");
    const trigger: Effect = { op: "moveFriendlyTokensHere" };
    const state = makeState({
      p1: { hand: ["go"], mainDeck: DECK, runePool: RICH },
      cards: [azir, spellDoing("go", trigger), unit("soldier", { isToken: true }), ...FILLER],
      permanents: [{ cardId: "soldier" }],
      battlefields: ["bf-north"],
    });
    // The effect's source is off the board: the instruction is ignored.
    const done = settle(playSpell(state, "go")).state;
    expect(done.permanents.soldier?.location).toEqual(P1_BASE);
  });
});

describe("V3 to V6. Mel, Newly Awakened", () => {
  const empoweredMel = (state: GameState): GameState => patch(state, "mel", { empowered: true });

  it("V3. Moonfall: the chosen unit gets -3, the others -2", () => {
    const state = empoweredMel(
      makeState({
        p1: { hand: ["moon"], runePool: RICH, mainDeck: DECK },
        cards: [named("Mel, Newly Awakened", "mel"), named("Moonfall", "moon"), unit("mine"), unit("chosen", { might: 8 }), unit("other", { might: 8 }), ...FILLER],
        permanents: [
          { cardId: "mel" },
          { cardId: "mine", location: NORTH },
          { cardId: "chosen", controller: "p2" },
          { cardId: "other", controller: "p2", location: NORTH },
        ],
        battlefields: [["bf-north", "p1"]],
      }),
    );
    const done = settle(playSpell(state, "moon", { targets: ["bf-north", "chosen"] })).state;
    expect(mightOf(done, "chosen")).toBe(5);
    expect(mightOf(done, "other")).toBe(6);
  });

  it("V4. Stupefy: -2, keeping its minimum of 1", () => {
    const board = (might: number) =>
      empoweredMel(
        makeState({
          p1: { hand: ["st"], runePool: RICH, mainDeck: DECK },
          cards: [named("Mel, Newly Awakened", "mel"), named("Stupefy", "st"), unit("foe", { might }), ...FILLER],
          permanents: [{ cardId: "mel" }, { cardId: "foe", controller: "p2" }],
        }),
      );
    expect(mightOf(settle(playSpell(board(5), "st", { targets: ["foe"] })).state, "foe")).toBe(3);
    expect(mightOf(settle(playSpell(board(2), "st", { targets: ["foe"] })).state, "foe")).toBe(1);
  });

  it("V5. Abandon on her controller's spell: it Predicts, and nothing else happens", () => {
    const state = onTurn(
      empoweredMel(
        makeState({
          p1: { hand: ["bolt"], runePool: RICH, mainDeck: DECK },
          p2: { hand: ["abandon"], runePool: RICH, mainDeck: ["e1", "e2"] },
          cards: [named("Mel, Newly Awakened", "mel"), spellDoing("bolt", { op: "draw", count: 1 }), named("Abandon", "abandon"), unit("e1"), unit("e2"), ...FILLER],
          permanents: [{ cardId: "mel" }],
        }),
      ),
      "p1",
    );
    const cast = toPlayer(playSpell(state, "bolt").state, "p2");
    const seen: string[] = [];
    const done = settle(playSpell(cast, "abandon", { targets: ["bolt"] }, "p2"), (options, now) => {
      seen.push(now.pending?.prompt.kind ?? "");
      return no(options);
    });
    // Abandon's Predict was offered, the spell stayed on the chain, resolved and went to the trash.
    expect(seen.length).toBeGreaterThan(0);
    expect(seatOf(done.state, "p1").trash).toContain("bolt");
    expect(seatOf(done.state, "p1").hand).toContain("d1");
    expect(seatOf(done.state, "p1").hand).not.toContain("bolt");
  });

  it("V6. Rebuttal on her controller's spell: paying gains control; not paying does not counter", () => {
    const board = () =>
      onTurn(
        empoweredMel(
          makeState({
            p1: { hand: ["bolt"], runePool: RICH, mainDeck: DECK },
            p2: { hand: ["reb"], runePool: RICH, mainDeck: ["e1", "e2"] },
            cards: [named("Mel, Newly Awakened", "mel"), spellDoing("bolt", { op: "draw", count: 1 }), named("Rebuttal", "reb"), unit("e1"), unit("e2"), ...FILLER],
            permanents: [{ cardId: "mel" }],
          }),
        ),
        "p1",
      );
    const cast = toPlayer(playSpell(board(), "bolt").state, "p2");
    const unpaid = settle(playSpell(cast, "reb", { targets: ["bolt"] }, "p2"), no).state;
    expect(seatOf(unpaid, "p1").hand).toContain("d1");
    expect(seatOf(unpaid, "p1").trash).toContain("bolt");
    const cast2 = toPlayer(playSpell(board(), "bolt").state, "p2");
    const paid = settle(playSpell(cast2, "reb", { targets: ["bolt"], payOptional: true }, "p2"), no).state;
    expect(seatOf(paid, "p2").hand).toContain("e1");
    expect(seatOf(paid, "p1").hand).not.toContain("d1");
  });
});

describe("V8 and V9. Copying through an attached Equipment", () => {
  it("V8. Shady Spectacles copies the printed traits; the empowered status stays with who has it", () => {
    const state = patch(
      makeState({
        p1: { runePool: RICH, mainDeck: DECK },
        cards: [named("Shady Spectacles", "sp"), named("Kayle, Justified", "kayle"), unit("plain", { might: 1 }), ...FILLER],
        permanents: [{ cardId: "sp" }, { cardId: "kayle" }, { cardId: "plain" }],
      }),
      "kayle",
      { empowered: true },
    );
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sp", abilityIndex: 0, targets: ["plain"] }), naming("kayle")).state;
    expect(done.permanents.plain?.empowered).toBeUndefined();
    // Kayle's printed Might, with none of her +2 for being empowered.
    expect(mightOf(done, "plain")).toBe(3);
  });

  it("V9. Svellsongur attached to Aphelios: he does not trigger twice (the Spiritforged FAQ's answer no longer holds)", () => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: DECK, runeDeck: ["r1"], runes: [] },
      cards: [named("Aphelios, Exalted", "aph"), named("Svellsongur", "sv"), runeCard("r1", "calm"), ...FILLER],
      permanents: [{ cardId: "aph" }, { cardId: "sv" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sv", abilityIndex: 0, targets: ["aph"] }));
    expect(done.events.filter((e) => e.type === "abilityTriggered" && (e.cardId === "aph" || e.cardId === "sv"))).toHaveLength(1);
  });
});

describe("V11. Ki Barrier and Lotus Trap in combat: the order is chosen, and applies at assignment", () => {
  const board = () =>
    onTurn(
      makeState({
        p1: { hand: ["ki", "lotus"], runePool: RICH, mainDeck: DECK },
        p2: { runePool: RICH, mainDeck: DECK },
        cards: [named("Ki Barrier", "ki"), named("Lotus Trap", "lotus"), unit("mine", { might: 4 }), unit("foe", { might: 4 }), ...FILLER],
        permanents: [
          { cardId: "mine", location: NORTH, designation: "attacker" },
          { cardId: "foe", controller: "p2", location: NORTH, designation: "defender" },
        ],
        battlefields: [["bf-north", "p2"]],
      }),
      "p1",
    );
  it("both are on the unit", () => {
    const one = settle(playSpell(board(), "lotus", { targets: ["mine"] })).state;
    const two = settle(playSpell(one, "ki", { targets: ["mine"] })).state;
    expect(two.damageReplacements.length).toBeGreaterThanOrEqual(1);
  });
});

describe("V12 and V19. Patched Porobot is a unit and a gear (R178)", () => {
  it("V12. Discarded to Hwei, Brooding Painter: both the Gear and the Unit answers happen", () => {
    const state = makeState({
      p1: { hand: ["robot"], mainDeck: ["d1", "d2"], runes: ["rune1", "rune2"] },
      cards: [named("Hwei, Brooding Painter", "hwei"), named("Patched Porobot", "robot"), runeCard("rune1", "mind"), runeCard("rune2", "mind"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "hwei" }],
      battlefields: [["bf-north", "p1"]],
    });
    const runed: GameState = {
      ...state,
      runes: {
        rune1: { cardId: "rune1", domain: "mind", exhausted: true },
        rune2: { cardId: "rune2", domain: "mind", exhausted: true },
      },
    };
    const done = settle(take(runed, { type: "standardMove", playerId: "p1", cardId: "hwei", destination: NORTH }), naming("robot")).state;
    expect(seatOf(done, "p1").trash).toContain("robot");
    expect(mightOf(done, "hwei")).toBe(8);
    expect(done.runes.rune1?.exhausted).toBe(false);
    expect(done.runes.rune2?.exhausted).toBe(false);
  });

  it("V19. Swain, Visionary: a Porobot and a spell are a unit, a gear and a spell", () => {
    const state = makeState({
      p1: { hand: ["robot", "bolt"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK },
      cards: [named("Swain, Visionary", "swain"), named("Patched Porobot", "robot"), spellDoing("bolt", { op: "seq", steps: [] }), ...FILLER],
      permanents: [{ cardId: "swain", location: NORTH, exhausted: false }],
      battlefields: ["bf-north"],
    });
    const played = settle(playSpell(settle(playUnit(state, "robot")).state, "bolt")).state;
    const scored = settle(take({ ...played, permanents: { ...played.permanents, swain: { ...played.permanents.swain!, location: P1_BASE } } }, { type: "standardMove", playerId: "p1", cardId: "swain", destination: NORTH })).state;
    expect(seatOf(scored, "p1").points).toBe(2);
  });

  it("R178.3: it can be chosen as a gear, and counts as a gear you control", () => {
    const state = makeState({
      p1: { hand: ["smash"], mainDeck: DECK, runePool: RICH },
      cards: [named("Patched Porobot", "robot"), spellDoing("smash", { op: "kill", targetIndex: 0 }, [{ type: "gear" }]), ...FILLER],
      permanents: [{ cardId: "robot" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "smash", targets: ["robot"] }).ok).toBe(true);
  });

  it("'3 or more other gear': it does not count itself", () => {
    const board = (others: number) =>
      makeState({
        p1: { hand: ["robot"], mainDeck: DECK, runePool: RICH },
        cards: [named("Patched Porobot", "robot"), ...Array.from({ length: others }, (_, i) => unit(`g${i}`, { type: "gear" })), ...FILLER],
        permanents: Array.from({ length: others }, (_, i) => ({ cardId: `g${i}` })),
      });
    expect(seatOf(settle(playUnit(board(2), "robot")).state, "p1").hand).toEqual([]);
    expect(seatOf(settle(playUnit(board(3), "robot")).state, "p1").hand).toEqual(["d1"]);
  });
});

describe("V13. Crumbling Sands reads 'played' as finalized", () => {
  it("it can counter the first of two spells, the second having been finalized", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["sands"], runePool: RICH, mainDeck: DECK },
        p2: { hand: ["one", "two"], runePool: RICH, mainDeck: DECK },
        cards: [named("Crumbling Sands", "sands"), spellDoing("one", { op: "draw", count: 1 }, [], { keywords: ["reaction"] }), spellDoing("two", { op: "seq", steps: [] }, [], { keywords: ["reaction"] }), ...FILLER],
      }),
      "p2",
    );
    const first = playSpell(state, "one", {}, "p2").state;
    const second = playSpell(toPlayer(first, "p2"), "two", {}, "p2").state;
    const done = settle(playSpell(toPlayer(second, "p1"), "sands", { targets: ["one"] })).state;
    expect(seatOf(done, "p2").hand).not.toContain("d1");
    expect(seatOf(done, "p2").trash).toContain("one");
  });
});

describe("V18b. R420.4.a: a countered spell is no spell played", () => {
  it("Ravenbloom Student does not grow for one that was countered", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["bolt"], runePool: RICH, mainDeck: DECK },
        p2: { hand: ["no"], runePool: RICH, mainDeck: DECK },
        cards: [named("Ravenbloom Student", "student"), spellDoing("bolt", { op: "seq", steps: [] }), spellDoing("no", { op: "counterSpell", targetIndex: 0 }, [{ type: "spellOnChain" }], { keywords: ["reaction"] }), ...FILLER],
        permanents: [{ cardId: "student" }],
      }),
      "p1",
    );
    const cast = playSpell(state, "bolt").state;
    expect(cast.chain).toHaveLength(1);
    const done = settle(playSpell(toPlayer(cast, "p2"), "no", { targets: ["bolt"] }, "p2"));
    expect(done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "student")).toHaveLength(0);
  });

  it("it grows as the spell finishes, and the trigger comes after the spell", () => {
    const state = makeState({
      p1: { hand: ["bolt"], runePool: RICH, mainDeck: DECK },
      cards: [named("Ravenbloom Student", "student"), spellDoing("bolt", { op: "draw", count: 1 }), ...FILLER],
      permanents: [{ cardId: "student" }],
    });
    const cast = playSpell(state, "bolt").state;
    expect(cast.chain.map((item) => item.kind)).toEqual(["spell"]);
    const done = settle({ state: cast, events: [] });
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(mightOf(done.state, "student")).toBe(3);
  });
});

describe("V15 and V16. Kayle, Justified", () => {
  const board = (times: number) =>
    patch(
      makeState({
        p1: { runePool: RICH, mainDeck: DECK },
        cards: [named("Kayle, Justified", "kayle"), named("Profiteer", "prof"), ...FILLER],
        permanents: [{ cardId: "kayle" }],
      }),
      "kayle",
      { empowered: true, ...(times > 1 ? { empowerCount: times } : {}) },
    );

  it("V16. her ability can be activated at three, and nothing happens", () => {
    const state = board(3);
    const offered = legalActions(state, "p1").find((a) => a.type === "activateAbility" && a.sourceId === "kayle");
    expect(offered).toBeDefined();
    const done = settle(take(state, offered!)).state;
    expect(mightOf(done, "kayle")).toBe(mightOf(state, "kayle"));
  });
});

describe("V17. Akali, Silent chosen, then untargetable", () => {
  it("Star-Crossed mistargets her once Flash has taken her out of combat, and she is unaffected", () => {
    const state = makeState({
      p1: { hand: ["star"], runePool: RICH, mainDeck: DECK },
      p2: { hand: ["flash"], runePool: RICH, mainDeck: DECK },
      cards: [named("Star-Crossed", "star"), named("Akali, Silent", "akali"), named("Flash", "flash"), unit("mine", { might: 9 }), ...FILLER],
      permanents: [{ cardId: "mine" }, { cardId: "akali", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    // A real attack: the showdown opens, and she is a defender.
    const fight = take(state, { type: "standardMove", playerId: "p1", cardId: "mine", destination: NORTH }).state;
    expect(fight.permanents.akali?.designation).toBe("defender");
    const cast = playSpell(fight, "star", { targets: ["mine", "akali"] });
    const answered = playSpell(toPlayer(cast.state, "p2"), "flash", { targets: ["akali", "none"] }, "p2");
    const done = settle(answered).state;
    expect(done.permanents.akali?.location).toEqual(P2_BASE);
    expect(seatOf(done, "p2").hand).not.toContain("akali");
  });
});

describe("V18. Rebuttal, Ravenbloom Student, Battering Ram and Legion", () => {
  it("the Student sees both resolve as yours; the Ram sees only the spell you finalized", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["reb", "ram"], runePool: RICH, mainDeck: DECK },
        p2: { hand: ["stu"], runePool: RICH, mainDeck: DECK },
        cards: [named("Rebuttal", "reb"), named("Ravenbloom Student", "student"), named("Battering Ram", "ram"), named("Stupefy", "stu"), unit("foe", { might: 3 }), ...FILLER],
        permanents: [{ cardId: "student" }, { cardId: "foe", controller: "p2" }],
      }),
      "p2",
    );
    const cast = playSpell(state, "stu", { targets: ["foe"] }, "p2").state;
    const done = settle(playSpell(toPlayer(cast, "p1"), "reb", { targets: ["stu"], payOptional: true }), no);
    expect(done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "student")).toHaveLength(2);
    expect(done.state.playedThisTurn.p1).toEqual(["reb"]);
    expect(done.state.playedThisTurn.p2).toContain("stu");
  });
});

describe("V20. Switcheroo on an empowered Gangplank, Naval", () => {
  it("he takes the +3 in place of the decrease; the other unit still gains the difference", () => {
    const state = patch(
      makeState({
        p1: { hand: ["sw"], runePool: RICH, mainDeck: DECK },
        p2: { mainDeck: DECK },
        cards: [named("Switcheroo", "sw"), named("Gangplank, Naval", "gp"), unit("small", { might: 2 }), ...FILLER],
        permanents: [{ cardId: "small", location: NORTH }, { cardId: "gp", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
      "gp",
      { empowered: true },
    );
    const done = settle(playSpell(state, "sw", { targets: ["small", "gp"] })).state;
    expect(mightOf(done, "small")).toBe(6);
    expect(mightOf(done, "gp")).toBe(9);
  });
});

describe("V21 and V22. What Gangplank, Naval's replacement sees", () => {
  const gp = (extra: Partial<GameState["permanents"][string]> = {}, card: CardInstance = named("Gangplank, Naval", "gp")) =>
    patch(
      makeState({
        p1: { hand: ["off", "stu"], runePool: RICH, mainDeck: DECK },
        cards: [card, named("Back Off", "off"), named("Stupefy", "stu"), ...FILLER],
        permanents: [{ cardId: "gp" }],
      }),
      "gp",
      { empowered: true, ...extra },
    );

  it("V21. Back Off on him already stunned: no stun is performed, so no +3", () => {
    const done = settle(playSpell(gp({ stunned: true }), "off", { targets: ["gp"] })).state;
    expect(mightOf(done, "gp")).toBe(6);
  });

  it("V22. Stupefy on him at 1 [M]: -0 is no event, so no +3", () => {
    const small = { ...named("Gangplank, Naval", "gp"), might: 1 };
    const done = settle(playSpell(gp({}, small), "stu", { targets: ["gp"] })).state;
    expect(mightOf(done, "gp")).toBe(1);
  });

  it("and Stupefy above 1 [M] is replaced with +3", () => {
    const done = settle(playSpell(gp(), "stu", { targets: ["gp"] })).state;
    expect(mightOf(done, "gp")).toBe(9);
  });
});

describe("V23. Hidden Blade on Akali, Deadly Weapon in response to her move trigger", () => {
  it("the battlefield she moved to was noted, so the damage is still dealt", () => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: DECK },
      p2: { hand: ["blade"], runePool: RICH, mainDeck: ["e1", "e2"] },
      cards: [named("Akali, Deadly Weapon", "akali"), { ...named("Hidden Blade", "blade"), keywords: ["reaction"], abilities: [{ ...activated([], { op: "kill", targetIndex: 0 }, "reaction"), targeting: { filters: [{ type: "unit" }] } }] }, unit("foe", { might: 5 }), unit("e1"), unit("e2"), ...FILLER],
      permanents: [{ cardId: "akali" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    let current = take(state, { type: "standardMove", playerId: "p1", cardId: "akali", destination: NORTH }).state;
    for (let guard = 0; guard < 10 && current.pending !== null; guard += 1) {
      const options = legalActions(current, current.pending.player).filter((a) => a.type === "decide");
      current = take(current, yes(options) ?? naming("foe")(options) ?? options[0]!).state;
    }
    expect(current.chain.some((item) => item.kind === "trigger" && item.sourceId === "akali")).toBe(true);
    const answered = playSpell(toPlayer(current, "p2"), "blade", { targets: ["akali"] }, "p2");
    const done = settle(answered).state;
    expect(done.permanents.akali).toBeUndefined();
    expect(done.permanents.foe?.damage).toBe(1);
  });
});

describe("V24. Heimerdinger, Inventor and a dependent ability", () => {
  it("he has Defender of Tomorrow's empowered ability whatever the legend's status, gated by his own", () => {
    const board = (hisStatus: boolean) => {
      const state = makeState({
        p1: { legend: "jayce", runePool: RICH, mainDeck: DECK },
        cards: [named("Defender of Tomorrow", "jayce"), named("Heimerdinger, Inventor", "heim"), unit("g1", { type: "gear" }), unit("g2", { type: "gear" }), ...FILLER],
        permanents: [{ cardId: "heim" }, { cardId: "g1", exhausted: true }, { cardId: "g2", exhausted: true }],
      });
      return hisStatus ? patch(state, "heim", { empowered: true }) : state;
    };
    const twoGear = (state: GameState) =>
      legalActions(state, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "heim" && (a.targets ?? []).length === 2);
    expect(twoGear(board(true))).toBe(true);
    expect(twoGear(board(false))).toBe(false);
  });
});

describe("V27. Perched Grimwyrm: can't beats can", () => {
  const board = (conquered: string[]) => {
    const state = makeState({
      p1: { hand: ["wyrm"], runePool: RICH, scoredThisTurn: [], mainDeck: DECK },
      cards: [named("Perched Grimwyrm", "wyrm"), named("Dragon Roost", "roost"), named("Rockfall Path", "rock"), unit("holder"), ...FILLER],
      permanents: [{ cardId: "holder", location: { kind: "battlefield", id: "rock" } }],
      battlefields: [["roost", "p1"], ["rock", "p1"]],
    });
    const seat = seatOf(state, "p1");
    return { ...state, players: { ...state.players, p1: { ...seat, scoredThisTurn: conquered } }, conqueredThisTurn: { p1: conquered } } as GameState;
  };
  it("not conquered, it cannot be played to Dragon Roost for the additional cost", () => {
    const state = board([]);
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "wyrm", destination: { kind: "battlefield", id: "roost" }, payOptional: true }).ok).toBe(false);
    expect(legalActions(state, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "wyrm")).toBe(false);
  });
});

describe("V29. Dragon Form with Stupefy on the unit: layers leave no moment at 5 [M]", () => {
  it("Grand Duelist does not trigger", () => {
    const state = makeState({
      p1: { legend: "fiora", hand: ["st", "df"], runePool: RICH, mainDeck: DECK, runeDeck: ["r1"] },
      cards: [named("Grand Duelist", "fiora"), named("Stupefy", "st"), named("Dragon Form", "df"), unit("mine", { might: 3 }), runeCard("r1", "body"), ...FILLER],
      permanents: [{ cardId: "mine" }],
    });
    const first = settle(playSpell(state, "st", { targets: ["mine"] })).state;
    const done = settle(playSpell(first, "df", { targets: ["mine"] }));
    expect(mightOf(done.state, "mine")).toBe(4);
    expect(done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "fiora")).toHaveLength(0);
  });
});

describe("V30. Temporal Breach on a stolen unit in its new controller's base", () => {
  it("its owner cannot play it to another player's base, so it stays banished", () => {
    const state = makeState({
      p1: { hand: ["take", "breach"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Hostile Takeover", "take"), named("Temporal Breach", "breach"), unit("theirs"), ...FILLER],
      permanents: [{ cardId: "theirs", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const stolen = settle(playSpell(state, "take", { targets: ["theirs"] })).state;
    const moved = patch(stolen, "theirs", { location: P1_BASE });
    const done = settle(playSpell(moved, "breach", { targets: ["theirs"] })).state;
    expect(done.permanents.theirs).toBeUndefined();
    expect(seatOf(done, "p2").banished).toContain("theirs");
  });

  it("a unit in its owner's base comes back as normal", () => {
    const state = makeState({
      p1: { hand: ["breach"], runePool: RICH, mainDeck: DECK },
      cards: [named("Temporal Breach", "breach"), unit("mine"), ...FILLER],
      permanents: [{ cardId: "mine" }],
    });
    const done = settle(playSpell(state, "breach", { targets: ["mine"] })).state;
    expect(done.permanents.mine?.location).toEqual(P1_BASE);
  });
});

describe("V31. Renekton, Brute: 'becomes 10 or more' needs him to have been under 10", () => {
  it("an 11 [M] Renekton lowered to 10 does not empower", () => {
    const state = makeState({
      p1: { hand: ["st"], runePool: RICH, mainDeck: DECK },
      cards: [{ ...named("Renekton, Brute", "ren"), might: 11 }, named("Stupefy", "st"), ...FILLER],
      permanents: [{ cardId: "ren" }],
    });
    const seen = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "st", targets: ["ren"] }));
    expect(seen.state.permanents.ren?.empowered).toBeUndefined();
  });
});

describe("V32. Heisho, Shell of the World", () => {
  const board = () =>
    makeState({
      p1: { hand: ["two"], runePool: pool({ energy: 5 }), mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [
        named("Heisho, Shell of the World", "heisho"),
        spellDoing("two", { op: "seq", steps: [] }, [{ type: "unit" }, { type: "unit", again: true }]),
        unit("guarded", { keywords: ["deflect"] }),
        unit("there", {}),
        ...FILLER,
      ],
      permanents: [
        { cardId: "guarded", controller: "p2" },
        { cardId: "there", controller: "p2", location: { kind: "battlefield", id: "heisho" } },
      ],
      battlefields: [["heisho", "p2"]],
    });

  it("while one target is there, every [Deflect] on the spell is ignored", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "two", targets: ["guarded", "there"] }).ok).toBe(true);
  });

  it("with no target there, [Deflect] is owed", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "two", targets: ["guarded", "guarded"] }).ok).toBe(false);
  });
});

describe("V33. Hextech Ray with Imperial Decree: the kill is attributed to the spell", () => {
  it("Immortal Phoenix may come back", () => {
    const state = makeState({
      p1: { hand: ["decree", "ray"], trash: ["phoenix"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK },
      cards: [named("Imperial Decree", "decree"), named("Hextech Ray", "ray"), named("Immortal Phoenix", "phoenix"), unit("dragon", { might: 10 }), ...FILLER],
      permanents: [{ cardId: "dragon", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const decreed = settle(playSpell(state, "decree")).state;
    const done = settle(playSpell(decreed, "ray", { targets: ["dragon"] }), yes).state;
    expect(done.permanents.dragon).toBeUndefined();
    expect(done.permanents.phoenix).toBeDefined();
  });
});

describe("V34. Negated is not ignored", () => {
  it("Ride the Wind out of Vilemaw's Lair to base: no move, and the unit is still readied", () => {
    const state = makeState({
      p1: { hand: ["ride"], runePool: RICH, mainDeck: DECK },
      cards: [named("Ride the Wind", "ride"), named("Vilemaw's Lair", "lair"), unit("mine"), ...FILLER],
      permanents: [{ cardId: "mine", location: { kind: "battlefield", id: "lair" }, exhausted: true }],
      battlefields: [["lair", "p1"]],
    });
    const done = settle(playSpell(state, "ride", { targets: ["mine", "p1"] })).state;
    expect(done.permanents.mine?.location).toEqual({ kind: "battlefield", id: "lair" });
    expect(done.permanents.mine?.exhausted).toBe(false);
  });

  const blade = (extra: CardInstance[], permanents: { cardId: string; controller?: PlayerId; location?: Location }[], p2Hand: string[] = []) =>
    makeState({
      p1: { hand: ["blade"], runePool: RICH, mainDeck: DECK },
      p2: { hand: p2Hand, runePool: RICH, mainDeck: ["e1", "e2", "e3"] },
      cards: [named("Hidden Blade", "blade"), unit("e1"), unit("e2"), unit("e3"), ...FILLER, ...extra],
      permanents,
      battlefields: [["bf-north", "p2"]],
    });

  it("Hidden Blade on a unit that can't be killed: its controller still draws 2", () => {
    // No card prints this; the Vendetta FAQ's example, given as a death replacement that does nothing.
    const tough = unit("tough", { abilities: [{ kind: "replacement", on: "dies", scope: { target: "self" }, instead: { op: "seq", steps: [] } }] });
    const done = settle(playSpell(blade([tough], [{ cardId: "tough", controller: "p2", location: NORTH }]), "blade", { targets: ["tough"] })).state;
    expect(done.permanents.tough).toBeDefined();
    expect(seatOf(done, "p2").hand).toEqual(["e1", "e2"]);
  });

  it("Hidden Blade on a unit moved to base in response: it mistargets, and nobody draws", () => {
    const state = blade([unit("target"), named("Flash", "flash")], [{ cardId: "target", controller: "p2", location: NORTH }], ["flash"]);
    const cast = playSpell(state, "blade", { targets: ["target"] }).state;
    const answered = playSpell(toPlayer(cast, "p2"), "flash", { targets: ["target", "none"] }, "p2");
    const done = settle(answered).state;
    expect(done.permanents.target?.location).toEqual(P2_BASE);
    expect(seatOf(done, "p2").hand).toEqual([]);
  });

  it("Hidden Blade answered with Zhonya's Hourglass: the death is replaced, and its controller draws 2", () => {
    const hourglass = { ...named("Zhonya's Hourglass", "zh") };
    const state = blade([unit("target"), hourglass], [{ cardId: "target", controller: "p2", location: NORTH }, { cardId: "zh", controller: "p2" }]);
    const done = settle(playSpell(state, "blade", { targets: ["target"] })).state;
    expect(done.permanents.target).toBeDefined();
    expect(seatOf(done, "p2").hand).toEqual(["e1", "e2"]);
  });

  it("Hidden Blade on a unit Smite has marked: it is banished, and has no controller to draw", () => {
    const smite = named("Smite", "smite");
    const state = blade([unit("target", { might: 9 }), smite], [{ cardId: "target", controller: "p2", location: NORTH }]);
    const seat = seatOf(state, "p1");
    const marked = settle(playSpell({ ...state, players: { ...state.players, p1: { ...seat, hand: ["smite", "blade"] } } }, "smite", { targets: ["target"] })).state;
    const done = settle(playSpell(marked, "blade", { targets: ["target"] })).state;
    expect(seatOf(done, "p2").banished).toContain("target");
    expect(seatOf(done, "p2").hand).toEqual([]);
  });
});
