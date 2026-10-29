import { describe, expect, it } from "vitest";
import { legalMoves } from "./moves.js";
import { makeState, runeCard, unit } from "../engine/tests/fixtures.js";
import { sandsweptTomb } from "../engine/src/decks/neutral.js";
import { starCrossed } from "../engine/src/decks/vex.js";
import type { GameState } from "./engine.js";

/**
 * The auto-payer keeps one rune plan per card. A cost aura that prices by the
 * chosen target (Sandswept Tomb: "Each spell that chooses one or more units
 * here that are friendly to it costs [A] less") makes the same card cost
 * different amounts for different targets, so the plan has to be per price.
 */
describe("the payer prices a spell per target", () => {
  const board = (order: string[]): GameState => {
    const at = (id: string) => (id === "home" ? {} : { location: { kind: "battlefield" as const, id: "bf-north" } });
    const base = makeState({
      p1: { hand: ["sc"], runes: ["r1", "r2", "r3", "r4"] },
      cards: [
        { ...sandsweptTomb, id: "bf-north" },
        { ...starCrossed, id: "sc" },
        ...order.map((id) => unit(id)),
        unit("foe"),
        runeCard("r1", "chaos"),
        runeCard("r2", "chaos"),
        runeCard("r3", "chaos"),
        runeCard("r4", "chaos"),
      ],
      permanents: [...order.map((id) => ({ cardId: id, ...at(id) })), { cardId: "foe", controller: "p2" as const }],
      battlefields: [["bf-north", "p1"]],
    });
    const rune = (id: string) => ({ cardId: id, domain: "chaos" as const, exhausted: false });
    return { ...base, runes: { r1: rune("r1"), r2: rune("r2"), r3: rune("r3"), r4: rune("r4") } };
  };
  const recycles = (state: GameState, friendly: string): number => {
    const move = legalMoves(state, "p1").find((m) => m.kind === "spell" && m.label.includes(friendly));
    expect(move, `Star-Crossed on ${friendly}`).toBeDefined();
    return move!.actions.filter((a) => a.type === "activateAbility" && a.abilityIndex === 1).length;
  };

  it("a unit at Sandswept Tomb gets the discount whatever was priced before it", () => {
    // The order from the reported game: a base unit is priced between the Tomb units.
    for (const order of [["rengar", "fan", "home", "grim"], ["home", "rengar", "fan", "grim"], ["rengar", "fan", "grim", "home"]]) {
      const state = board(order);
      for (const here of ["rengar", "fan", "grim"]) expect(recycles(state, here), `${here} in ${order.join()}`).toBe(0);
      expect(recycles(state, "home"), `home in ${order.join()}`).toBe(1);
    }
  });
});

describe("a legend that asks a question when a rune is recycled", () => {
  it("doesn't hide cards that only need Energy (Battle Mistress)", async () => {
    const { battleMistress } = await import("../engine/src/decks/legends.js");
    const base = makeState({
      p1: { hand: ["cheap"], runes: ["r1", "r2"], legend: "bm" },
      cards: [{ ...battleMistress, id: "bm" }, unit("cheap", { cost: { energy: 2, power: {}, anyPower: 0 } }), runeCard("r1", "body"), runeCard("r2", "body")],
    });
    const rune = (id: string) => ({ cardId: id, domain: "body" as const, exhausted: false });
    const state: GameState = { ...base, runes: { r1: rune("r1"), r2: rune("r2") } };
    const play = legalMoves(state, "p1").find((m) => m.kind === "play");
    expect(play?.label).toContain("{tap 2}");
  });
});

describe("a cost any Domain can pay", () => {
  it("recycles the Domain there is most of, not the only rune of another", () => {
    const anyCost = unit("gearish", { cost: { energy: 0, power: {}, anyPower: 1 } });
    const base = makeState({
      p1: { hand: ["gearish"], runes: ["o1", "f1", "f2", "f3"] },
      cards: [anyCost, runeCard("o1", "order"), runeCard("f1", "fury"), runeCard("f2", "fury"), runeCard("f3", "fury")],
    });
    const rune = (id: string, domain: "order" | "fury") => ({ cardId: id, domain, exhausted: false });
    const state: GameState = { ...base, runes: { o1: rune("o1", "order"), f1: rune("f1", "fury"), f2: rune("f2", "fury"), f3: rune("f3", "fury") } };
    const play = legalMoves(state, "p1").find((m) => m.kind === "play")!;
    const recycled = play.actions.filter((a) => a.type === "activateAbility" && a.abilityIndex === 1).map((a) => (a as { sourceId: string }).sourceId);
    expect(recycled).toHaveLength(1);
    expect(recycled[0]).toMatch(/^f/);
  });
});

describe("Hard Bargain's \"unless its controller pays [2]\"", () => {
  it("offers a pay answer that taps runes, and the spell then resolves", async () => {
    const { hardBargain } = await import("../engine/src/decks/diana.js");
    const { applyAction } = await import("../engine/src/actions.js");
    const zap = { ...unit("zap"), type: "spell" as const, cost: { energy: 0, power: {}, anyPower: 0 }, abilities: [{ kind: "activated" as const, costs: [], effect: { op: "draw" as const, count: 1 } }] } as unknown as import("./engine.js").CardInstance;
    const base = makeState({
      p1: { hand: ["zap"], runes: ["r1", "r2"], mainDeck: ["d1"] },
      p2: { hand: ["hb"], runePool: { buckets: [{ restriction: null, energy: 2, power: {}, universalPower: 0 }] } },
      cards: [zap, { ...hardBargain, id: "hb" }, runeCard("r1", "body"), runeCard("r2", "body"), unit("d1")],
    });
    const rune = (id: string) => ({ cardId: id, domain: "body" as const, exhausted: false });
    let state: GameState = { ...base, runes: { r1: rune("r1"), r2: rune("r2") } };
    const act = (a: Parameters<typeof applyAction>[1]) => {
      const r = applyAction(state, a);
      expect(r.ok, JSON.stringify(a)).toBe(true);
      if (r.ok) state = r.state;
    };
    act({ type: "playSpell", playerId: "p1", cardId: "zap", targets: [] });
    if (state.priority === "p1") act({ type: "passPriority", playerId: "p1" });
    act({ type: "playSpell", playerId: "p2", cardId: "hb", targets: ["zap"] });
    // Both pass: Hard Bargain resolves and asks p1.
    for (let i = 0; i < 4 && state.pending === null && state.chain.length > 1 && state.priority !== null; i += 1) act({ type: "passPriority", playerId: state.priority });
    expect(state.pending?.prompt.kind).toBe("payOrDecline");
    const pay = legalMoves(state, "p1").find((m) => m.label.startsWith("payOrDecline pay"));
    expect(pay, "a pay answer").toBeDefined();
    expect(pay!.label).not.toContain("can't pay");
    expect(pay!.events.some((e) => e.type === "spellCountered")).toBe(false);
    expect(pay!.actions.filter((a) => a.type === "activateAbility")).toHaveLength(2);
  });
});

/**
 * Energy can come from any rune. The payer taps the runes of the Domain whose
 * Power the player needs least, and keeps the others ready.
 */
describe("generic Energy is paid from the runes needed least", () => {
  type D = "calm" | "body" | "fury" | "order";
  const LETTER: Record<string, D> = { C: "calm", B: "body", F: "fury", O: "order" };
  /** Runes in board order, one letter each; a lower-case letter is an exhausted rune. */
  const board = async (runes: string, hand: string[], extra: Partial<Parameters<typeof makeState>[0]> = {}): Promise<GameState> => {
    const vex = await import("../engine/src/decks/vex.js");
    const yi = await import("../engine/src/decks/masteryi.js");
    const real: Record<string, import("./engine.js").CardInstance> = { enGarde: vex.enGarde, discipline: vex.discipline, defy: vex.defy, charm: yi.charm };
    const ids = [...runes].map((c, i) => ({ id: `r${i}`, domain: LETTER[c.toUpperCase()]!, exhausted: c !== c.toUpperCase() }));
    const base = makeState({
      ...extra,
      p1: { hand, runes: ids.map((r) => r.id), ...(extra.p1 ?? {}) },
      cards: [
        ...hand.map((id) => (real[id] !== undefined ? { ...real[id]!, id } : unit(id, { cost: { energy: 2, power: {}, anyPower: 0 } }))),
        unit("ally"),
        unit("foe"),
        ...ids.map((r) => runeCard(r.id, r.domain)),
        ...(extra.cards ?? []),
      ],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2" as const }, ...(extra.permanents ?? [])],
    });
    return { ...base, runes: Object.fromEntries(ids.map((r) => [r.id, { cardId: r.id, domain: r.domain, exhausted: r.exhausted }])) };
  };
  /** The Domains of the runes a move taps for Energy, in order. */
  const tappedFor = (state: GameState, label: string): string[] => {
    const move = legalMoves(state, "p1").find((m) => m.label.startsWith(label));
    expect(move, label).toBeDefined();
    return move!.actions.filter((a) => a.type === "activateAbility" && a.abilityIndex === 0).map((a) => state.runes[(a as { sourceId: string }).sourceId]!.domain);
  };

  it("taps Body for En Garde and Discipline while Charm and Defy are held (the reported hand)", async () => {
    // More Calm runes than Body ones, and Calm first on the board: both used to pick Calm.
    for (const runes of ["CCCCCBB", "CCCCBB", "BBCCCCC", "CBCBCCC"]) {
      const state = await board(runes, ["enGarde", "discipline", "charm", "defy"]);
      expect(tappedFor(state, "cast En Garde"), runes).toEqual(["body"]);
      expect(tappedFor(state, "cast Discipline"), runes).toEqual(["body", "body"]);
    }
  });

  it("goes on to the spare runes of the needed Domain before the ones kept back", async () => {
    // Two Calm kept for Charm and Defy; the third is spare and pays after the one Body rune.
    const state = await board("CCCB", ["discipline", "charm", "defy"]);
    const move = legalMoves(state, "p1").find((m) => m.label.startsWith("cast Discipline"))!;
    const tapped = move.actions.filter((a) => a.type === "activateAbility").map((a) => (a as { sourceId: string }).sourceId);
    expect(tapped).toEqual(["r3", "r0"]);
  });

  it("does not spend the only rune of a Domain the hand needs because another Domain is needed more", async () => {
    // Body Power is wanted twice and Calm once, but there are six Body runes and one Calm.
    const twoBody = unit("bruiser", { cost: { energy: 0, power: { body: 2 }, anyPower: 0 } });
    const state = await board("CBBBBBB", ["discipline", "defy", "bruiser"], { cards: [twoBody] });
    expect(tappedFor(state, "cast Discipline")).toEqual(["body", "body"]);
  });

  it("counts the Power an ability on the Legend or the board needs", async () => {
    const { activated, exhaustSelf, draw } = await import("../engine/src/builders.js");
    const legend = { ...unit("lg"), type: "legend" as const, abilities: [activated([{ kind: "pay" as const, cost: { energy: 0, power: { calm: 1 }, anyPower: 0 } }, exhaustSelf], draw(1))] };
    const withLegend = await board("CCBB", ["discipline"], { p1: { legend: "lg" }, cards: [legend as import("./engine.js").CardInstance] });
    expect(tappedFor(withLegend, "cast Discipline")).toEqual(["body", "body"]);
    const gear = { ...unit("gadget"), type: "gear" as const, abilities: [activated([{ kind: "pay" as const, cost: { energy: 0, power: { body: 1 }, anyPower: 0 } }, exhaustSelf], draw(1))] };
    const withGear = await board("BBCC", ["discipline"], { cards: [gear as import("./engine.js").CardInstance], permanents: [{ cardId: "gadget" }] });
    expect(tappedFor(withGear, "cast Discipline")).toEqual(["calm", "calm"]);
  });

  it("keeps board order when nothing tells the Domains apart, and gives the same answer every time", async () => {
    const state = await board("BCBC", ["discipline"]);
    const pick = () => legalMoves(state, "p1").find((m) => m.label.startsWith("cast Discipline"))!.actions.filter((a) => a.type === "activateAbility").map((a) => (a as { sourceId: string }).sourceId);
    expect(pick()).toEqual(["r0", "r1"]);
    expect(pick()).toEqual(pick());
  });

  it("still taps the rune it recycles, and leaves the label's format alone", async () => {
    // Defy costs [1][Calm]: one rune pays both, and the Body rune stays ready.
    const state = await board("BC", ["defy"], { cards: [{ ...unit("zap"), type: "spell" as const }], p2: { hand: [] } });
    const withSpell: GameState = { ...state, chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: [] } as unknown as GameState["chain"][number]], priority: "p1" };
    const move = legalMoves(withSpell, "p1").find((m) => m.label.startsWith("cast Defy"));
    expect(move, "Defy on the spell").toBeDefined();
    expect(move!.label).toMatch(/\{tap 1, recycle 1: 1 rune\}$/);
    expect(move!.next.runes.r0?.exhausted).toBe(false);
    const plain = await board("CCBB", ["discipline", "charm"]);
    expect(legalMoves(plain, "p1").find((m) => m.label.startsWith("cast Discipline"))!.label).toMatch(/^cast Discipline -> \w+ \{tap 2\}$/);
  });
});

/**
 * "(can't pay, fizzles)" marks an answer that comes to nothing for want of
 * payment. Assigning combat damage is never that: the label used to appear
 * on every option when the combat it finished ended in a conquer whose
 * trigger (Emperor's Dais: "you may pay [1]") the attacker could not pay.
 */
describe("combat damage assignment is never labelled as an unpaid cost", () => {
  it("the defender's options read plainly, and choosing one assigns the damage", async () => {
    const { emperorsDais } = await import("../engine/src/decks/rengar.js");
    const { whoActs } = await import("./moves.js");
    const NORTH = { kind: "battlefield" as const, id: "bf-north" };
    let state: GameState = makeState({
      cards: [{ ...emperorsDais, id: "bf-north" }, unit("ally", { might: 3 }), unit("ally2", { might: 3 }), unit("foe", { might: 1 })],
      permanents: [{ cardId: "ally" }, { cardId: "ally2" }, { cardId: "foe", controller: "p2" as const, location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const moved = legalMoves(state, "p1").find((m) => m.label === "move ally + ally2 to Emperor's Dais");
    expect(moved, "the group move").toBeDefined();
    state = moved!.next;
    for (let guard = 0; guard < 6 && state.pending === null; guard += 1) {
      state = legalMoves(state, whoActs(state)).find((m) => m.kind === "focus" || m.kind === "pass")!.next;
    }
    expect(state.pending?.prompt.kind).toBe("assignCombatDamage");
    const options = legalMoves(state, whoActs(state));
    expect(options.map((m) => m.label).sort()).toEqual(["assignCombatDamage [ally2]", "assignCombatDamage [ally]"]);
    // Choosing one deals the defender's 1 damage and the combat goes on to the conquer.
    const after = options[0]!;
    expect(after.events.some((e) => e.type === "combatDamageDealt" || e.type === "damageDealt" || e.type === "battlefieldScored")).toBe(true);
    expect(after.next.battlefields["bf-north"]?.controller).toBe("p1");
  });
});

/**
 * Gate round 2 (2026-10-10) reports, re-checked on this payer. Runes are
 * written one letter each in board order (B Body, C Calm, M Mind); a
 * lower-case letter is an exhausted rune.
 */
describe("round 2 payment reports", () => {
  type D = "calm" | "body" | "mind";
  const LETTER: Record<string, D> = { B: "body", C: "calm", M: "mind" };
  const board = (runes: string, hand: import("./engine.js").CardInstance[]): GameState => {
    const ids = [...runes].map((c, i) => ({ id: `r${i}`, domain: LETTER[c.toUpperCase()]!, exhausted: c !== c.toUpperCase() }));
    const base = makeState({
      p1: { hand: hand.map((c) => c.id), runes: ids.map((r) => r.id) },
      cards: [...hand, unit("ally"), unit("foe"), ...ids.map((r) => runeCard(r.id, r.domain))],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2" as const }],
    });
    return { ...base, runes: Object.fromEntries(ids.map((r) => [r.id, { cardId: r.id, domain: r.domain, exhausted: r.exhausted }])) };
  };
  const uses = (state: GameState, move: { actions: import("./engine.js").Action[] }, index: 0 | 1): string[] =>
    move.actions.flatMap((a) => (a.type === "activateAbility" && a.abilityIndex === index && state.runes[a.sourceId] !== undefined ? [a.sourceId] : []));
  const energyLeft = (s: GameState): number => s.players.p1!.runePool.buckets.reduce((n, b) => n + b.energy, 0);
  const readyLeft = (s: GameState): number => s.players.p1!.runes.filter((id) => s.runes[id]?.exhausted === false).length;

  it("Punch First ([1][B][B]) recycles an exhausted Body rune before a ready one, and leaves no Energy over", async () => {
    const { punchFirst } = await import("../engine/src/decks/rengar.js");
    for (const runes of ["bBBCC", "BBbCC", "CCbBB", "BbB", "bbBC"]) {
      const state = board(runes, [{ ...punchFirst, id: "pf" }]);
      const move = legalMoves(state, "p1").find((m) => m.label.startsWith("cast Punch First -> ally"))!;
      const exhaustedBody = Object.values(state.runes).filter((r) => r.domain === "body" && r.exhausted).map((r) => r.cardId);
      // Every exhausted Body rune (up to the two the cost needs) pays the Power.
      expect(uses(state, move, 1).filter((id) => exhaustedBody.includes(id)), runes).toHaveLength(Math.min(2, exhaustedBody.length));
      expect(energyLeft(move.next), runes).toBe(0);
      // One rune's worth of ready runes is all the [1] costs, whoever pays it.
      expect(readyLeft(move.next), runes).toBe(readyLeft(state) - 1);
    }
  });

  it("with every Body rune ready, each is tapped before it is recycled, so 1 Energy is left in the pool (the reported casts)", async () => {
    const { punchFirst } = await import("../engine/src/decks/rengar.js");
    // Game 2 turn 12 against Darius (eight ready runes), and game 2 against
    // Ornn (two Calm runes exhausted: Calm cannot pay [Body]).
    for (const runes of ["BBBBBCBC", "ccBCBC"]) {
      const state = board(runes, [{ ...punchFirst, id: "pf" }]);
      const move = legalMoves(state, "p1").find((m) => m.label.startsWith("cast Punch First -> ally"))!;
      expect(move.label, runes).toMatch(/\{tap 2, recycle 2: 2 runes\}$/);
      // Two runes leave the board, both Body; nothing else is tapped.
      expect(uses(state, move, 1).map((id) => state.runes[id]!.domain), runes).toEqual(["body", "body"]);
      expect(new Set(uses(state, move, 0)), runes).toEqual(new Set(uses(state, move, 1)));
      expect(move.next.players.p1!.runes, runes).toHaveLength(runes.length - 2);
      expect(readyLeft(move.next), runes).toBe(readyLeft(state) - 2);
      // The second tap's Energy was free (the rune was leaving anyway) and floats.
      expect(energyLeft(move.next), runes).toBe(1);
    }
  });

  it("an Energy cost taps the Mind runes and keeps the Body runes Repulse needs (Jayce, game 2 turn 11)", async () => {
    const { jayceManOfProgress } = await import("../engine/src/decks/mind-ven.js");
    const { repulse } = await import("../engine/src/decks/body-unl.js");
    // The reported board: the old payer tapped four Body runes for Jayce.
    const state = board("MbBBMBB", [{ ...jayceManOfProgress, id: "jayce" }, { ...repulse, id: "repulse" }]);
    const move = legalMoves(state, "p1").find((m) => m.label === "play Jayce, Man of Progress at base {tap 4}")!;
    expect(move, "Jayce from runes").toBeDefined();
    expect(uses(state, move, 0).map((id) => state.runes[id]!.domain).sort()).toEqual(["body", "body", "mind", "mind"]);
    expect(move.next.players.p1!.runes.filter((id) => move.next.runes[id]?.domain === "body" && !move.next.runes[id]!.exhausted)).toHaveLength(2);
  });
});

/**
 * "(can't pay, fizzles)" is for an answer that comes to nothing for want of
 * payment, and only this answer's own ability counts.
 */
describe("the label of an optional trigger's \"yes\"", () => {
  it("Void Burrower's yes is a plain yes when a Hall of Legends trigger beside it can't be paid", async () => {
    const { voidBurrower } = await import("../engine/src/decks/legends.js");
    const { hallOfLegends } = await import("../engine/src/decks/battlefields-extra.js");
    const { whoActs } = await import("./moves.js");
    const base = makeState({
      p1: { legend: "vb", runes: ["r1", "r2"], mainDeck: ["d1", "d2", "d3"] },
      cards: [{ ...voidBurrower, id: "vb" }, { ...hallOfLegends, id: "hall" }, unit("ally"), unit("d1"), unit("d2"), unit("d3"), runeCard("r1", "fury"), runeCard("r2", "order")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["hall"],
    });
    // Every rune exhausted: Hall of Legends' "you may pay [1]" can't be paid,
    // and Void Burrower's cost (exhaust the Legend) can.
    let state: GameState = { ...base, runes: { r1: { cardId: "r1", domain: "fury", exhausted: true }, r2: { cardId: "r2", domain: "order", exhausted: true } } };
    state = legalMoves(state, "p1").find((m) => m.label === "move ally to Hall of Legends")!.next;
    for (let guard = 0; guard < 6 && state.pending === null; guard += 1) {
      state = legalMoves(state, whoActs(state)).find((m) => m.kind === "focus" || m.kind === "pass")!.next;
    }
    expect(state.pending?.prompt).toEqual({ kind: "confirmOptional", chainIndex: 0 });
    const labels = legalMoves(state, "p1").map((m) => m.label);
    expect(labels).toEqual(["confirmOptional (Void Burrower) yes", "confirmOptional (Void Burrower) no"]);
    // The yes is paid: the Legend is exhausted and the trigger waits on the chain.
    const yes = legalMoves(state, "p1")[0]!;
    expect(yes.next.players.p1!.legendExhausted).toBe(true);
    expect(yes.next.chain.some((item) => item.kind === "trigger" && item.sourceId === "vb")).toBe(true);
  });

  // Since 2026-10-15 the engine does not ask such a "you may" at all (R355.8
  // takes it off the chain whatever the answer), so there is no label to show.
  it("a trigger with no cost and no legal target is not asked at all (Pickpocket, no gear)", async () => {
    const { pickpocket } = await import("../engine/src/decks/mind-sfd.js");
    const base = makeState({
      p1: { hand: ["pp"], runes: ["r1", "r2", "r3", "r4"] },
      cards: [{ ...pickpocket, id: "pp" }, ...["r1", "r2", "r3", "r4"].map((id) => runeCard(id, "mind"))],
    });
    const state: GameState = { ...base, runes: Object.fromEntries(["r1", "r2", "r3", "r4"].map((id) => [id, { cardId: id, domain: "mind" as const, exhausted: false }])) };
    const played = legalMoves(state, "p1").find((m) => m.label.startsWith("play Pickpocket at base"))!.next;
    expect(played.pending?.prompt.kind).not.toBe("confirmOptional");
    expect(legalMoves(played, "p1").some((m) => m.label.startsWith("confirmOptional (Pickpocket)"))).toBe(false);
  });
});

describe("a \"you may pay [1]\" is funded from the runes needed least too", () => {
  it("Emperor's Dais's [1] taps a Fury rune and keeps the only Calm rune for Defy", async () => {
    const { emperorsDais } = await import("../engine/src/decks/rengar.js");
    const { defy } = await import("../engine/src/decks/vex.js");
    const { whoActs } = await import("./moves.js");
    const NORTH = { kind: "battlefield" as const, id: "bf-north" };
    const base = makeState({
      p1: { hand: ["defy"], runes: ["c1", "f1", "f2"] },
      cards: [{ ...emperorsDais, id: "bf-north" }, { ...defy, id: "defy" }, unit("ally"), runeCard("c1", "calm"), runeCard("f1", "fury"), runeCard("f2", "fury")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const rune = (id: string, domain: "calm" | "fury") => ({ cardId: id, domain, exhausted: false });
    let state: GameState = { ...base, runes: { c1: rune("c1", "calm"), f1: rune("f1", "fury"), f2: rune("f2", "fury") } };
    state = legalMoves(state, "p1").find((m) => m.label === "move ally to Emperor's Dais")!.next;
    for (let guard = 0; guard < 6 && state.pending === null; guard += 1) {
      state = legalMoves(state, whoActs(state)).find((m) => m.kind === "focus" || m.kind === "pass")!.next;
    }
    expect(state.pending?.prompt.kind).toBe("confirmOptional");
    let yes = legalMoves(state, "p1").find((m) => m.label.startsWith("confirmOptional (Emperor's Dais) yes"))!;
    // The cost comes due when the answer that finishes the ability is given.
    for (let guard = 0; guard < 3 && yes.next.pending !== null; guard += 1) {
      state = yes.next;
      yes = legalMoves(state, "p1").find((m) => m.kind === "decide")!;
    }
    expect(yes.label).not.toContain("can't pay");
    expect(yes.next.runes.c1?.exhausted).toBe(false);
    expect([yes.next.runes.f1?.exhausted, yes.next.runes.f2?.exhausted].filter(Boolean)).toHaveLength(1);
    // Paid, so the trigger is on the chain waiting to resolve.
    expect(yes.next.chain.some((item) => item.kind === "trigger" && item.sourceId === "bf-north")).toBe(true);
    // Vendetta errata: returning the unit is part of the cost now, not a
    // target, so with one unit there the "yes" finishes the ability and the
    // unit is already back in hand.
    expect(yes.label).toMatch(/^confirmOptional \(Emperor's Dais\) yes/);
    expect(yes.next.players.p1?.hand).toContain("ally");
  });
});
