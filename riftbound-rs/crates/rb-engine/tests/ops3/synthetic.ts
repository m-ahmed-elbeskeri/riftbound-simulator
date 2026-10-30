/**
 * Hand-made `executeEffect` calls, for the ops no golden scenario reaches and
 * the branches the scenarios leave out (see gen-fixture.ts). The answers are
 * still the TypeScript's; the boards are made here, not played to. One small
 * board, with a tweak per call where a branch needs one.
 */
type Json = any;
type Run = (state: Json, effect: Json, context: Json, label: string, from: Json) => void;

const FREE = { energy: 0, power: {}, anyPower: 0 };
const card = (id: string, type: string, extra: Json = {}): Json => ({ id, name: id, type, cost: FREE, abilities: [], keywords: [], ...extra });
const at = (id: string): Json => ({ kind: "battlefield", id });
const base = (player: string): Json => ({ kind: "base", player });
const unit = (cardId: string, controller: string, location: Json, extra: Json = {}): Json => ({ cardId, controller, exhausted: false, location, damage: 0, ...extra });
const emptyPool = { buckets: [] };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** The board: both players at `bf`, a battlefield, and in their bases; decks, hands, trashes, runes. */
function makeBoard(golden: Json): Json {
  const s = clone(golden);
  const list: Json[] = [
    card("u1", "unit", { might: 3 }),
    card("u2", "unit", { might: 5 }),
    card("u3", "unit", { might: 2 }),
    card("e1", "unit", { might: 1 }),
    card("e2", "unit", { might: 4 }),
    card("e3", "unit", { might: 2 }),
    card("g1", "gear", { tags: ["Equipment"] }),
    card("g2", "gear", { tags: ["Equipment"] }),
    card("g3", "gear"),
    card("d-unit", "unit", { might: 6 }),
    card("d-spell", "spell", { cost: { energy: 2, power: {}, anyPower: 0 } }),
    card("d-gear", "gear"),
    card("d-small", "unit", { might: 2, cost: { energy: 9, power: {}, anyPower: 0 } }),
    card("x-unit", "unit", { might: 1 }),
    card("h1", "unit", { might: 1 }),
    card("h2", "spell"),
    card("oh1", "unit", { might: 1 }),
    card("oh2", "spell"),
    card("t-spell", "spell", { cost: { energy: 3, power: { fury: 1 }, anyPower: 0 } }),
    card("t-spell2", "spell"),
    card("t-unit", "unit", { might: 2 }),
    card("ot-spell", "spell"),
    card("ot-unit", "unit", { might: 2 }),
    card("leg1", "legend"),
    card("leg2", "legend"),
    card("leg3", "legend"),
    card("oleg", "legend"),
    card("champ", "unit", { might: 3 }),
    card("r-fury", "rune", { domain: "fury" }),
    card("r-calm", "rune", { domain: "calm" }),
    card("r-fury2", "rune", { domain: "fury" }),
    card("rd-fury", "rune", { domain: "fury" }),
    card("rd-mind", "rune", { domain: "mind" }),
    card("rd-order", "rune", { domain: "order" }),
    card("rd-calm", "rune", { domain: "calm" }),
    card("bf-a", "battlefield"),
    card("bf-b", "battlefield"),
  ];
  s.cards = Object.fromEntries(list.map((c) => [c.id, c]));
  s.battlefieldOrder = ["bf-a", "bf-b"];
  s.battlefields = {
    "bf-a": { cardId: "bf-a", controller: null, contestedBy: null },
    "bf-b": { cardId: "bf-b", controller: null, contestedBy: null },
  };
  s.permanents = Object.fromEntries(
    [
      unit("u1", "p1", at("bf-a")),
      unit("u2", "p1", at("bf-a")),
      unit("u3", "p1", base("p1"), { exhausted: true }),
      unit("e1", "p2", at("bf-a")),
      unit("e2", "p2", at("bf-a")),
      unit("e3", "p2", base("p2")),
      unit("g1", "p1", at("bf-a"), { attachedTo: "u1" }),
      unit("g2", "p1", base("p1")),
    ].map((p) => [p.cardId, p]),
  );
  s.runes = {
    "r-fury": { cardId: "r-fury", domain: "fury", exhausted: false },
    "r-calm": { cardId: "r-calm", domain: "calm", exhausted: true },
    "r-fury2": { cardId: "r-fury2", domain: "fury", exhausted: true },
  };
  const seat = (id: string, extra: Json): Json => ({ ...s.players[id], id, mainDeck: [], hand: [], trash: [], banished: [], runeDeck: [], runes: [], runePool: emptyPool, points: 0, legend: null, champion: null, ...extra });
  s.players = {
    p1: seat("p1", {
      mainDeck: ["d-unit", "d-spell", "d-gear", "d-small"],
      hand: ["h1", "h2"],
      trash: ["t-spell", "t-spell2", "t-unit"],
      runes: ["r-fury", "r-calm", "r-fury2"],
      runeDeck: ["rd-fury", "rd-mind", "rd-order", "rd-calm"],
      legend: "leg1",
      legendExhausted: false,
    }),
    p2: seat("p2", {
      mainDeck: ["x-unit"],
      hand: ["oh1", "oh2"],
      trash: ["ot-spell", "ot-unit"],
      legend: "oleg",
      legendExhausted: true,
    }),
  };
  s.turnOrder = ["p1", "p2"];
  s.turn = { player: "p1", phase: "main", number: 3 };
  s.modifiers = [];
  s.chain = [];
  s.tasks = [];
  s.pending = null;
  s.showdown = null;
  s.winner = null;
  return s;
}

export function runSynthetic(bases: Json[], run: Run): void {
  const golden = bases.find((b) => b.turnOrder.length === 2 && Object.keys(b.players).length === 2);
  if (golden === undefined) throw new Error("no small two-player golden state");
  const board = makeBoard(golden);
  const ctx = (extra: Json = {}): Json => ({ controller: "p1", sourceId: "u1", targets: [], ...extra });
  let n = 0;
  const call = (effect: Json, context: Json = ctx(), tweak?: (s: Json) => void): void => {
    n += 1;
    const state = tweak === undefined ? board : clone(board);
    if (tweak !== undefined) tweak(state);
    run(state, effect, context, `#${n}`, board);
  };
  const seat = (s: Json, id = "p1"): Json => s.players[id];
  const no = (s: Json): Json => s;

  // grantFlowFromTrash, takeFlowGrant
  call({ op: "grantFlowFromTrash", duration: "thisTurn" });
  call({ op: "grantFlowFromTrash", duration: "thisTurn" }, ctx({ controller: "p2" }), (s) => (seat(s, "p2").trash = ["ot-spell"]));
  call({ op: "grantFlowFromTrash", duration: "thisTurn" }, ctx(), (s) => (seat(s).trash = ["t-unit"]));
  for (const answer of [undefined, [], ["t-spell"], ["ot-spell"], ["d-spell"]]) call({ op: "takeFlowGrant", duration: "permanent", legal: ["t-spell", "ot-spell"] }, ctx(answer === undefined ? {} : { answer }));
  // grantPlayFromHand, grantFreeHide
  call({ op: "grantPlayFromHand", duration: "thisTurn" });
  call({ op: "grantPlayFromHand", cardType: "unit", maxEnergy: 2, waiveEnergy: true, duration: "thisTurn", keyword: "hidden", ignoreCost: true, here: true, anyTiming: true, immediate: true });
  call({ op: "grantPlayFromHand", duration: "thisTurn", here: true }, ctx({ sourceId: "gone", sourceLocation: at("bf-b") }));
  call({ op: "grantPlayFromHand", duration: "thisTurn", here: true }, ctx({ sourceId: "gone" }));
  call({ op: "grantFreeHide", duration: "permanent" }, ctx({ controller: "p2" }));
  // conditional
  const yes = { kind: "sourceAtBattlefield" };
  const never = { kind: "not", of: yes };
  const addMod = { op: "nextSpellRepeat" };
  call({ op: "conditional", test: yes, then: addMod });
  call({ op: "conditional", test: never, then: addMod });
  call({ op: "conditional", test: never, then: addMod, otherwise: { op: "winGame" } });
  // splitDamage, splitDamageRest, killLethallyDamaged
  const enemies = { type: "unit", controller: "enemy" };
  call({ op: "splitDamage", targetIndex: 0, among: enemies }, ctx({ targets: ["gone"] }));
  call({ op: "splitDamage", targetIndex: 3, among: enemies }, ctx({ targets: ["u1"] }));
  call({ op: "splitDamage", targetIndex: 0, among: enemies }, ctx({ targets: ["u2"] }));
  call({ op: "splitDamage", targetIndex: 0, among: enemies, amount: 0 });
  call({ op: "splitDamage", targetIndex: 0, among: enemies, amount: 2, oneBattlefield: true, perKill: { op: "winGame" } });
  call({ op: "splitDamageRest", remaining: 2, assigned: [], among: enemies }, ctx({ answer: ["stale"] }));
  call({ op: "splitDamageRest", remaining: 3, assigned: ["e3"], among: enemies, oneBattlefield: true });
  call({ op: "splitDamageRest", remaining: 2, assigned: ["e1"], among: enemies, oneBattlefield: true }, ctx({ answer: ["e2"] }));
  call({ op: "splitDamageRest", remaining: 2, assigned: [], among: { type: "unit", controller: "enemy", location: "base" } });
  call({ op: "splitDamageRest", remaining: 0, assigned: ["gone"], among: enemies });
  call({ op: "splitDamageRest", remaining: 0, assigned: ["e1", "e2", "e1"], among: enemies, perKill: addMod });
  call({ op: "killLethallyDamaged" }, ctx({ targets: ["u1", "gone"] }));
  call({ op: "killLethallyDamaged" }, ctx({ targets: ["e1"] }), (s) => (s.permanents.e1.damage = 1));
  call({ op: "killLethallyDamaged", perKill: addMod }, ctx({ targets: ["e1", "e2"] }), (s) => {
    s.permanents.e1.damage = 1;
    s.permanents.e2.damage = 4;
  });
  call({ op: "killLethallyDamaged", perKill: addMod }, ctx({ targets: ["e2"] }), (s) => (s.permanents.e2.damage = 1));
  // revealBanishPlay, banishRevealedToPlay
  call({ op: "revealBanishPlay", count: 2 });
  call({ op: "revealBanishPlay", count: 0 });
  call({ op: "revealBanishPlay", count: 2 }, ctx(), (s) => (seat(s).mainDeck = []));
  call({ op: "revealBanishPlay", count: 3, look: true, onlyType: "unit", maxMight: 3, ignoreCost: true, empower: true, reduceEnergy: 1, rest: "draw" });
  call({ op: "revealBanishPlay", count: 4, onlyType: "spell", orType: "gear" });
  call({ op: "revealBanishPlay", count: 4, onlyType: "gear" }, ctx({ deckPeeked: true }));
  const revealed = ["d-unit", "d-spell", "gone"];
  for (const answer of [undefined, ["none"], ["d-unit"], ["x-unit"], ["d-small", "d-unit"]]) {
    call({ op: "banishRevealedToPlay", revealed }, ctx(answer === undefined ? {} : { answer }));
    call({ op: "banishRevealedToPlay", revealed, rest: "draw", empower: true, ignoreCost: true, reduceEnergy: 2 }, ctx(answer === undefined ? {} : { answer }));
  }
  // setLegend, addChosenLegend
  call({ op: "setLegend", who: "you", exhausted: true });
  call({ op: "setLegend", who: "you", exhausted: false });
  call({ op: "setLegend", who: "opponent", exhausted: false });
  call({ op: "setLegend", who: "opponent", exhausted: false }, ctx(), (s) => {
    s.turnOrder = ["p1"];
    delete s.players.p2;
    delete s.permanents.e1;
    delete s.permanents.e2;
    delete s.permanents.e3;
  });
  const twoLegends = (s: Json): void => {
    seat(s).addedLegends = [{ cardId: "leg2", whileOnBoard: "u2", exhausted: false, empowered: false }];
  };
  call({ op: "setLegend", who: "you", exhausted: true }, ctx(), twoLegends);
  call({ op: "setLegend", who: "you", exhausted: true, chosen: true }, ctx({ answer: ["leg2"] }), twoLegends);
  call({ op: "setLegend", who: "you", exhausted: true, chosen: true }, ctx({ answer: ["oleg"] }), twoLegends);
  call({ op: "setLegend", who: "you", exhausted: true, chosen: true }, ctx(), twoLegends);
  const chosenLegends = (list: string[]) => (s: Json): void => {
    seat(s).chosenLegends = list;
  };
  call({ op: "addChosenLegend" }, ctx({ sourceId: "gone" }), chosenLegends(["leg2"]));
  call({ op: "addChosenLegend" }, ctx(), no);
  call({ op: "addChosenLegend" }, ctx(), chosenLegends(["leg2"]));
  call({ op: "addChosenLegend" }, ctx(), chosenLegends(["leg2", "leg3", "leg1", "h1"]));
  call({ op: "addChosenLegend", chosen: true }, ctx({ answer: ["leg3"] }), chosenLegends(["leg2", "leg3"]));
  call({ op: "addChosenLegend", chosen: true }, ctx({ answer: ["leg1"] }), chosenLegends(["leg2", "leg3"]));
  call({ op: "addChosenLegend" }, ctx(), (s) => {
    seat(s).chosenLegends = ["leg2"];
    seat(s).addedLegends = [{ cardId: "leg2", whileOnBoard: "u1", exhausted: true, empowered: false }, { cardId: "leg3", whileOnBoard: "u2", exhausted: false, empowered: false }];
  });
  // Another player's Neeko: their choices, their Legend Zone.
  call({ op: "addChosenLegend" }, ctx({ sourceId: "e1" }), (s) => (seat(s, "p2").chosenLegends = ["leg2"]));
  // revealTopDrawIf
  const hideTop = (s: Json): void => {
    seat(s).mainDeck = [];
  };
  call({ op: "revealTopDrawIf", cardType: "unit" }, ctx(), hideTop);
  call({ op: "revealTopDrawIf", cardType: "unit" });
  call({ op: "revealTopDrawIf", cardType: "spell" });
  call({ op: "revealTopDrawIf", cardType: "unit", mighty: true });
  call({ op: "revealTopDrawIf", cardType: "unit", mighty: true }, ctx(), (s) => (seat(s).mainDeck = ["d-small", "d-unit"]));
  call({ op: "revealTopDrawIf", cardType: "spell", otherwise: { trash: true } });
  call({ op: "revealTopDrawIf", cardType: "spell", otherwise: { trash: true, then: addMod } });
  call({ op: "revealTopDrawIf", cardType: "spell", otherwise: { trash: true, then: { op: "youMay", name: "Go", effect: addMod } } });
  // opponentGuessesTopType, revealTopAgainstGuess
  call({ op: "opponentGuessesTopType" });
  call({ op: "opponentGuessesTopType" }, ctx(), hideTop);
  call({ op: "opponentGuessesTopType", playerIndex: 0 }, ctx({ targets: ["p2"] }));
  call({ op: "opponentGuessesTopType", playerIndex: 0 }, ctx({ targets: ["p1"] }));
  for (const answer of [undefined, ["Guess unit"], ["Guess gear"], ["Guess spell"], ["nonsense"]]) call({ op: "revealTopAgainstGuess" }, ctx(answer === undefined ? {} : { answer }));
  call({ op: "revealTopAgainstGuess", guess: "spell" });
  call({ op: "revealTopAgainstGuess", guess: "unit" }, ctx({ answer: ["ignored"] }));
  call({ op: "revealTopAgainstGuess", guess: "unit" }, ctx(), hideTop);
  // moveFriendlyHomeFrom, moveChosenHome, moveUnitsHereHome
  call({ op: "moveFriendlyHomeFrom", battlefieldIndex: 0 }, ctx({ targets: ["bf-a"] }));
  call({ op: "moveFriendlyHomeFrom", battlefieldIndex: 0 }, ctx({ targets: ["bf-b"] }));
  call({ op: "moveFriendlyHomeFrom", battlefieldIndex: 2 }, ctx({ targets: ["bf-a"] }));
  call({ op: "moveChosenHome", legal: ["u1", "u2"] }, ctx({ answer: ["u2", "e1", "gone", "u1"] }));
  call({ op: "moveChosenHome", legal: ["u1", "gone"] }, ctx({ answer: ["gone"] }));
  call({ op: "moveUnitsHereHome", controller: "enemy" });
  call({ op: "moveUnitsHereHome", controller: "friendly" });
  call({ op: "moveUnitsHereHome", controller: "enemy", maxMight: 1 });
  call({ op: "moveUnitsHereHome", controller: "enemy", maxMight: 0 });
  call({ op: "moveUnitsHereHome", controller: "enemy" }, ctx({ sourceId: "u3" }));
  call({ op: "moveUnitsHereHome", controller: "enemy" }, ctx({ sourceId: "gone", sourceLocation: at("bf-a") }));
  call({ op: "moveUnitsHereHome", controller: "enemy" }, ctx({ sourceId: "gone" }));
  // raiseSourceMightTo
  call({ op: "raiseSourceMightTo", targetIndex: 0, duration: "thisTurn" }, ctx({ targets: ["u2"] }));
  call({ op: "raiseSourceMightTo", targetIndex: 0, duration: "thisTurn" }, ctx({ targets: ["e1"] }));
  call({ op: "raiseSourceMightTo", targetIndex: 0, duration: "thisTurn" }, ctx({ targets: ["gone"] }));
  call({ op: "raiseSourceMightTo", targetIndex: 0, duration: "thisTurn" }, ctx({ sourceId: "gone", targets: ["u2"] }));
  // eachKeepsOneUnit, keepChosenUnit
  call({ op: "eachKeepsOneUnit" });
  call({ op: "eachKeepsOneUnit" }, ctx({ controller: "p2" }));
  call({ op: "keepChosenUnit", kept: [], players: ["p2"], legal: ["u1", "u2", "u3"] }, ctx({ answer: ["u2"] }));
  call({ op: "keepChosenUnit", kept: ["u2"], players: [], legal: ["e1", "e2", "e3"] }, ctx({ answer: ["none"] }));
  // soldiersPerEquipment
  call({ op: "soldiersPerEquipment", ready: 2 });
  call({ op: "soldiersPerEquipment", ready: 2 }, ctx({ controller: "p2" }));
  const soldiers = (s: Json): void => {
    s.cards["token-a-5"] = card("token-a-5", "unit", { isToken: true, might: 2 });
    s.cards["token-a-6"] = card("token-a-6", "unit", { isToken: true, might: 2 });
    s.cards["token-a-7"] = card("token-a-7", "unit", { isToken: true, might: 2 });
    s.permanents["token-a-5"] = unit("token-a-5", "p1", at("bf-a"), { exhausted: true });
    s.permanents["token-a-6"] = unit("token-a-6", "p1", base("p1"), { exhausted: true });
    s.permanents["token-a-7"] = unit("token-a-7", "p1", base("p1"), { exhausted: false });
    s.tokensCreated = 8;
  };
  call({ op: "soldiersPerEquipment", ready: 1, from: 5, readyLeft: 1 }, ctx(), soldiers);
  call({ op: "soldiersPerEquipment", ready: 1, from: 5, readyLeft: 1 }, ctx({ answer: ["token-a-6"] }), soldiers);
  call({ op: "soldiersPerEquipment", ready: 2, from: 5, readyLeft: 0 }, ctx({ answer: ["none"] }), soldiers);
  call({ op: "soldiersPerEquipment", ready: 2, from: 5, resumed: addMod }, ctx(), soldiers);
  call({ op: "soldiersPerEquipment", ready: 1, from: 5, resumed: { op: "youMay", name: "Go", effect: addMod } }, ctx(), soldiers);
  // takeEquipmentFrom, attachChosenToSource, dealPerEquipment, pairBonus, addModifier
  call({ op: "takeEquipmentFrom", targetIndex: 0 }, ctx({ sourceId: "u2", targets: ["u1"] }));
  call({ op: "takeEquipmentFrom", targetIndex: 0 }, ctx({ sourceId: "gone", targets: ["u1"] }));
  call({ op: "takeEquipmentFrom", targetIndex: 0 }, ctx({ sourceId: "u2", targets: ["u3"] }));
  call({ op: "takeEquipmentFrom", targetIndex: 1 }, ctx({ sourceId: "u2", targets: ["u1"] }));
  call({ op: "attachChosenToSource", legal: ["g1"] }, ctx({ sourceId: "u2", answer: ["g1"] }));
  call({ op: "attachChosenToSource", legal: ["g1"] }, ctx({ sourceId: "u2", answer: ["none"] }));
  call({ op: "attachChosenToSource", legal: ["g1"] }, ctx({ sourceId: "u2" }));
  call({ op: "dealPerEquipment", amount: 2, targetIndex: 0 }, ctx({ targets: ["e1"] }));
  call({ op: "dealPerEquipment", amount: 2, targetIndex: 0 }, ctx({ sourceId: "u2", targets: ["e1"] }));
  call({ op: "pairBonus", battlefieldIndex: 0, amount: 1 }, ctx({ targets: ["bf-a"] }));
  call({ op: "pairBonus", battlefieldIndex: 0, amount: 1 }, ctx({ targets: ["bf-b"] }));
  call({ op: "pairBonus", battlefieldIndex: 1, amount: 1 }, ctx({ targets: ["bf-a"] }));
  const addMight = { layer: "arithmetic", op: "addMight", amount: 1 };
  call({ op: "addModifier", targetIndex: 0, modification: addMight, duration: "thisCombat" }, ctx({ targets: ["u1"] }));
  call({ op: "addModifier", targetIndex: 0, modification: addMight, duration: "thisTurn" }, ctx({ targets: ["gone"] }));
  call({ op: "addModifier", targetIndex: 1, modification: addMight, duration: "thisTurn" }, ctx({ targets: ["u1"] }));
  // revealPlayUnitHere, playRevealedHere, placeRevealedHere
  call({ op: "revealPlayUnitHere", count: 2 });
  call({ op: "revealPlayUnitHere", count: 0 });
  call({ op: "revealPlayUnitHere", count: 1 }, ctx(), (s) => {
    s.cards["d-rune"] = card("d-rune", "rune", { domain: "fury" });
    seat(s).mainDeck = ["d-rune", "d-unit"];
  });
  const shown = ["d-unit", "d-spell", "d-gear"];
  for (const answer of [undefined, [], ["none"], ["d-spell"], ["d-gear"], ["d-unit"], ["x-unit"]]) call({ op: "playRevealedHere", revealed: shown }, ctx(answer === undefined ? {} : { answer }));
  call({ op: "playRevealedHere", revealed: shown }, ctx({ sourceId: "u3", answer: ["d-unit"] }));
  call({ op: "playRevealedHere", revealed: shown }, ctx({ sourceId: "gone", answer: ["d-unit"] }));
  call({ op: "playRevealedHere", revealed: shown }, ctx({ answer: ["d-unit"] }), (s) => (seat(s).mainDeck = ["d-spell"]));
  const banishedTop = (s: Json): void => {
    seat(s).mainDeck = ["d-spell", "d-gear"];
    seat(s).banished = ["d-unit"];
  };
  const place = { op: "placeRevealedHere", revealed: shown, cardId: "d-unit", legal: ["p1", "bf-a"] };
  call(place, ctx({ answer: ["p1"] }), banishedTop);
  call(place, ctx({ answer: ["bf-a"] }), banishedTop);
  call(place, ctx({ answer: ["bf-b"] }), banishedTop);
  call(place, ctx(), banishedTop);
  call(place, ctx({ answer: ["p1"] }));
  call({ ...place, cardId: "d-small" }, ctx({ answer: ["p1"] }), (s) => {
    seat(s).mainDeck = ["d-unit"];
    seat(s).banished = ["d-small"];
  });
  // chooseThenTrade, tradeWithChosen, dealExcess
  call({ op: "chooseThenTrade", anchorIndex: 0 }, ctx({ targets: ["u1"] }));
  call({ op: "chooseThenTrade", anchorIndex: 0 }, ctx({ targets: ["u3"] }));
  call({ op: "chooseThenTrade", anchorIndex: 0 }, ctx({ targets: ["gone"] }));
  call({ op: "chooseThenTrade", anchorIndex: 1 }, ctx({ targets: ["u1"] }));
  call({ op: "tradeWithChosen", anchorId: "u1", legal: ["e1"] }, ctx({ answer: ["e1"] }));
  call({ op: "tradeWithChosen", anchorId: "u1", legal: ["e1"] }, ctx({ answer: ["e2"] }));
  const excess = (s: Json): void => {
    s.lastCombatExcess = { battlefieldId: "bf-a", byPlayer: { p1: 2 } };
  };
  call({ op: "dealExcess", targetIndex: 0 }, ctx({ targets: ["e1"] }));
  call({ op: "dealExcess", targetIndex: 0 }, ctx({ targets: ["e1"] }), excess);
  call({ op: "dealExcess", targetIndex: 0 }, ctx({ targets: ["e1"], controller: "p2" }), excess);
  call({ op: "dealExcess", targetIndex: 0 }, ctx({ targets: ["e1"], sourceId: "u3" }), excess);
  call({ op: "dealExcess", targetIndex: 0 }, ctx({ targets: ["e1"], sourceId: "gone", eventLocation: at("bf-a") }), excess);
  call({ op: "dealExcess", targetIndex: 0 }, ctx({ targets: ["e1"], sourceId: "gone" }), excess);
  // banishFromTrashThen, banishTrashChosen
  call({ op: "banishFromTrashThen", then: addMod });
  call({ op: "banishFromTrashThen", then: addMod, cardType: "unit", keepTargets: true });
  call({ op: "banishFromTrashThen", then: addMod, anyTrash: true });
  call({ op: "banishFromTrashThen", then: addMod, anyTrash: true, cardType: "gear" });
  call({ op: "banishFromTrashThen", then: addMod }, ctx({ controller: "p2" }), (s) => (seat(s, "p2").trash = []));
  const fromTrash = { op: "banishTrashChosen", legal: ["t-spell", "ot-unit"], then: addMod };
  call(fromTrash, ctx({ answer: ["t-spell"] }));
  call(fromTrash, ctx({ answer: ["ot-unit"] }));
  call(fromTrash, ctx({ answer: ["t-spell2"] }));
  call(fromTrash, ctx({ answer: ["none"] }));
  call(fromTrash, ctx());
  call({ ...fromTrash, keepTargets: true, then: { op: "youMay", name: "Go", effect: addMod } }, ctx({ answer: ["t-spell"], targets: ["u2"] }));
  call({ ...fromTrash, then: { op: "youMay", name: "Go", effect: addMod } }, ctx({ answer: ["t-spell"], targets: ["u2"] }));
  // grantDeathChannel, grantDeathEffect, asGranter
  call({ op: "grantDeathChannel", targetIndex: 0 }, ctx({ targets: ["u1"] }));
  call({ op: "grantDeathChannel", targetIndex: 0 }, ctx({ targets: ["gone"] }));
  call({ op: "grantDeathEffect", targetIndex: 0, effect: addMod }, ctx({ targets: ["e1"] }));
  call({ op: "grantDeathEffect", targetIndex: 1, effect: addMod }, ctx({ targets: ["e1"] }));
  call({ op: "asGranter", player: "p2", effect: addMod });
  call({ op: "asGranter", player: "p3", effect: addMod });
  // returnSourceFromTrash, returnTargetFromTrash, banishSourceFromDeckToPlay, playSourceFromDeck
  call({ op: "returnSourceFromTrash" }, ctx({ sourceId: "t-unit" }));
  call({ op: "returnSourceFromTrash" }, ctx({ sourceId: "ot-unit" }));
  call({ op: "returnTargetFromTrash", targetIndex: 0 }, ctx({ targets: ["ot-unit"] }));
  call({ op: "returnTargetFromTrash", targetIndex: 1 }, ctx({ targets: ["ot-unit"] }));
  const altCost = { energy: 1, power: { fury: 1 }, anyPower: 0 };
  call({ op: "banishSourceFromDeckToPlay", alternateCost: altCost }, ctx({ sourceId: "d-unit" }));
  call({ op: "banishSourceFromDeckToPlay", alternateCost: altCost }, ctx({ sourceId: "x-unit" }));
  call({ op: "playSourceFromDeck" }, ctx({ sourceId: "d-unit" }));
  call({ op: "playSourceFromDeck" }, ctx({ sourceId: "d-spell" }));
  call({ op: "playSourceFromDeck" }, ctx({ sourceId: "x-unit" }));
  call({ op: "playSourceFromDeck" }, ctx({ sourceId: "d-unit", playExtras: { "d-unit": true } }));
  // spendBuffsFor, spendChosenBuffs
  const buffed = (s: Json): void => {
    s.permanents.u1.buffed = true;
    s.permanents.u2.buffed = true;
    s.permanents.u2.extraBuffs = 1;
    s.permanents.e1.buffed = true;
  };
  call({ op: "spendBuffsFor", each: addMod });
  call({ op: "spendBuffsFor", each: addMod }, ctx(), buffed);
  const spend = { op: "spendChosenBuffs", legal: ["u1", "u2", "u3"], each: addMod };
  call(spend, ctx({ answer: ["u2", "u1", "u2", "u3", "e1"] }), buffed);
  call(spend, ctx({ answer: ["u3"] }), buffed);
  call(spend, ctx(), buffed);
  call({ ...spend, each: { op: "youMay", name: "Go", effect: addMod } }, ctx({ answer: ["u1", "u2"] }), buffed);
  call(spend, ctx({ answer: ["u2"] }), (s) => {
    buffed(s);
    s.permanents.u2.extraBuffs = 0;
  });
  // killThenRevealBanishPlay
  call({ op: "killThenRevealBanishPlay", targetIndex: 0, count: 2, plusMight: 1 }, ctx({ targets: ["gone"] }));
  call({ op: "killThenRevealBanishPlay", targetIndex: 0, count: 2, plusMight: 1 }, ctx({ targets: ["e1"] }));
  // keepChosenRecycleRest, keepChosenNext
  call({ op: "keepChosenRecycleRest", playerIndex: 0, keep: 1 }, ctx({ targets: ["p2"], answer: ["stale"] }));
  call({ op: "keepChosenRecycleRest", playerIndex: 0, keep: 1 }, ctx({ targets: ["p3"] }));
  call({ op: "keepChosenRecycleRest", playerIndex: 2, keep: 1 }, ctx({ targets: ["p1"] }));
  const everything = ["unit", "gear", "rune", "hand"];
  call({ op: "keepChosenNext", player: "p1", keep: 1, kinds: everything, kept: [] });
  call({ op: "keepChosenNext", player: "p1", keep: 9, kinds: everything, kept: [] });
  call({ op: "keepChosenNext", player: "p1", keep: 2, kinds: ["gear", "rune", "hand"], kept: ["u1", "u2"], pool: ["u1", "u2", "u3"] }, ctx({ answer: ["u3", "u3", "u1", "e1"] }));
  call({ op: "keepChosenNext", player: "p1", keep: 1, kinds: [], kept: ["u1", "g1", "r-fury"], pool: ["h1", "h2"] }, ctx({ answer: ["h2"] }));
  call({ op: "keepChosenNext", player: "p2", keep: 1, kinds: ["hand"], kept: ["e3"], pool: ["e1", "e2", "e3"] }, ctx({ answer: [] }));
  call({ op: "keepChosenNext", player: "p1", keep: 0, kinds: [], kept: [] }, ctx(), (s) => {
    s.cards["token-b-1"] = card("token-b-1", "unit", { isToken: true });
    s.permanents["token-b-1"] = unit("token-b-1", "p1", at("bf-a"));
    s.permanents.e1.attachedTo = "token-b-1";
    s.permanents.u3.owner = "p2";
  });
  const unitGear = (s: Json): void => {
    s.modifiers = [{ id: "ug", targetId: "g2", modification: { layer: "trait", op: "becomeUnit", might: 2, by: "leg1" }, duration: "permanent" }];
  };
  call({ op: "keepChosenNext", player: "p1", keep: 1, kinds: everything, kept: [] }, ctx(), unitGear);
  call({ op: "keepChosenNext", player: "p1", keep: 1, kinds: ["gear"], kept: ["g2"] }, ctx(), unitGear);
  call({ op: "keepChosenNext", player: "p1", keep: 9, kinds: [], kept: ["u1"] }, ctx(), unitGear);
  // killChosenNotYours, killOwnChosen, mayReturnUnit
  call({ op: "killChosenNotYours", playerIndex: 0 }, ctx({ targets: ["p2"] }));
  call({ op: "killChosenNotYours", playerIndex: 0 }, ctx({ targets: ["p3"] }));
  call({ op: "killChosenNotYours", playerIndex: 1 }, ctx({ targets: ["p2"] }));
  call({ op: "killChosenNotYours", playerIndex: 0 }, ctx({ targets: ["p1"] }), (s) => {
    delete s.permanents.e2;
    delete s.permanents.e3;
  });
  call({ op: "killOwnChosen", cardType: "unit", playerIndex: 0 }, ctx({ targets: ["p1"] }));
  call({ op: "killOwnChosen", cardType: "gear", playerIndex: 0 }, ctx({ targets: ["p1"] }));
  call({ op: "killOwnChosen", cardType: "gear", playerIndex: 0 }, ctx({ targets: ["p2"] }));
  call({ op: "killOwnChosen", cardType: "unit", playerIndex: 0 }, ctx({ targets: ["p2"] }), (s) => {
    delete s.permanents.e2;
    delete s.permanents.e3;
  });
  call({ op: "killOwnChosen", cardType: "unit", playerIndex: 0 }, ctx({ targets: ["p1"] }), unitGear);
  call({ op: "killOwnChosen", cardType: "unit", playerIndex: 0 }, ctx({ targets: ["p4"] }));
  call({ op: "mayReturnUnit", playerIndex: 0 }, ctx({ targets: ["p2"] }));
  call({ op: "mayReturnUnit", playerIndex: 0 }, ctx({ targets: ["p3"] }));
  call({ op: "mayReturnUnit", playerIndex: 0 }, ctx({ targets: ["p1"] }), (s) => (s.permanents = {}));
  // damageOnePerLocation, damageOnePerLocationPick
  call({ op: "damageOnePerLocation", amount: 2 });
  call({ op: "damageOnePerLocation", amount: 2 }, ctx({ controller: "p2" }));
  call({ op: "damageOnePerLocation", amount: 2 }, ctx(), (s) => {
    delete s.permanents.e1;
    delete s.permanents.e2;
    delete s.permanents.e3;
  });
  const pick = { op: "damageOnePerLocationPick", amount: 2, locations: [at("bf-a"), at("bf-b"), base("p2")], picked: [] };
  call(pick, ctx({ answer: ["e1"] }));
  call(pick, ctx({ answer: ["none"] }));
  call(pick, ctx({ answer: ["gone"] }));
  call({ ...pick, locations: [at("bf-b")], picked: ["e1"] }, ctx({ answer: ["e3"] }));
  call({ ...pick, locations: [], picked: [] }, ctx());
  // playerMovesOwnUnit, movePickedTo
  call({ op: "playerMovesOwnUnit", playerIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["p2", "bf-b"] }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["p3", "bf-b"] }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["p2", "nowhere"] }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0 }, ctx({ targets: ["p2", "bf-b"] }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0, toSource: true }, ctx({ targets: ["p1"] }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0, toSource: true }, ctx({ targets: ["p2"], sourceId: "u3" }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0, toSource: true }, ctx({ targets: ["p2"], sourceId: "gone", sourceLocation: at("bf-b") }));
  call({ op: "playerMovesOwnUnit", playerIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["p2", "bf-a"] }), (s) => {
    delete s.permanents.e1;
    delete s.permanents.e2;
  });
  const taxed = (s: Json): void => {
    s.cards.field = card("field", "gear", { abilities: [{ kind: "moveTax", cost: { energy: 1, power: {}, anyPower: 1 } }] });
    s.permanents.field = unit("field", "p1", at("bf-b"));
  };
  const moved = { op: "movePickedTo", legal: ["e1", "e3"], battlefieldId: "bf-b", mover: "p2" };
  call(moved, ctx({ answer: ["e3"] }));
  call(moved, ctx({ answer: ["e2"] }));
  call(moved, ctx());
  call(moved, ctx({ answer: ["e3"] }), taxed);
  call(moved, ctx({ answer: ["e3"] }), (s) => {
    taxed(s);
    seat(s, "p2").runes = ["r-fury"];
    seat(s, "p2").runePool = { buckets: [{ restriction: null, energy: 3, power: {}, universalPower: 2 }] };
  });
  call({ ...moved, picked: "e3" }, ctx({ answer: ["Pay to move it there"] }), (s) => {
    taxed(s);
    seat(s, "p2").runePool = { buckets: [{ restriction: null, energy: 3, power: {}, universalPower: 2 }] };
  });
  call({ ...moved, picked: "e3" }, ctx({ answer: ["Don't pay (it stays)"] }), (s) => {
    taxed(s);
    seat(s, "p2").runePool = { buckets: [{ restriction: null, energy: 3, power: {}, universalPower: 2 }] };
  });
  // recycleFromOpponentTrashes, takeOpponentTrashRecycle
  call({ op: "recycleFromOpponentTrashes", count: 2 });
  call({ op: "recycleFromOpponentTrashes", count: 0 });
  call({ op: "recycleFromOpponentTrashes", count: 2, anyTrash: true });
  call({ op: "recycleFromOpponentTrashes", count: 1 }, ctx(), (s) => (seat(s, "p2").trash = []));
  call({ op: "takeOpponentTrashRecycle", count: 2 }, ctx({ answer: ["ot-spell"] }));
  call({ op: "takeOpponentTrashRecycle", count: 1 }, ctx({ answer: ["ot-spell"] }));
  call({ op: "takeOpponentTrashRecycle", count: 2 }, ctx({ answer: ["t-spell"] }));
  call({ op: "takeOpponentTrashRecycle", count: 2, anyTrash: true }, ctx({ answer: ["t-spell"] }));
  call({ op: "takeOpponentTrashRecycle", count: 2 }, ctx({ answer: ["none"] }));
  call({ op: "takeOpponentTrashRecycle", count: 2 }, ctx());
  // sendWeakerEnemiesHome
  call({ op: "sendWeakerEnemiesHome", unitIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["u2", "bf-a"] }));
  call({ op: "sendWeakerEnemiesHome", unitIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["e1", "bf-a"] }));
  call({ op: "sendWeakerEnemiesHome", unitIndex: 0, battlefieldIndex: 1 }, ctx({ targets: ["gone", "bf-a"] }));
  call({ op: "sendWeakerEnemiesHome", unitIndex: 0, battlefieldIndex: 2 }, ctx({ targets: ["u2", "bf-a"] }));
  // pickThen, onPicked
  call({ op: "pickThen", among: enemies, then: addMod }, ctx({ answer: ["stale"] }));
  call({ op: "pickThen", among: enemies, then: addMod, optional: true });
  call({ op: "pickThen", among: { type: "unit", controller: "enemy", location: "base" }, then: addMod });
  call({ op: "pickThen", among: { type: "unit", controller: "enemy", location: "base" }, then: addMod, optional: true });
  call({ op: "pickThen", among: { type: "unit", tag: "Nobody" }, then: addMod });
  call({ op: "onPicked", legal: ["e1"], then: addMod }, ctx({ answer: ["e1"] }));
  call({ op: "onPicked", legal: ["e1", "gone"], then: addMod }, ctx({ answer: ["gone"] }));
  call({ op: "onPicked", legal: ["e1"], then: addMod }, ctx({ answer: ["e2"] }));
  call({ op: "onPicked", legal: ["e1"], then: addMod }, ctx());
  // readyUpTo, readyPicked
  call({ op: "readyUpTo", count: 2 });
  call({ op: "readyUpTo", count: 0 });
  call({ op: "readyUpTo", count: 1 }, ctx(), (s) => {
    s.permanents.u3.exhausted = false;
    for (const rune of Object.values(s.runes) as Json[]) rune.exhausted = false;
  });
  const readied = { op: "readyPicked", count: 2, legal: ["u3", "r-calm", "r-fury", "r-lost", "none"] };
  call(readied, ctx({ answer: ["r-calm"] }));
  call(readied, ctx({ answer: ["r-fury"] }));
  call(readied, ctx({ answer: ["u3"] }));
  call(readied, ctx({ answer: ["none"] }));
  call(readied, ctx({ answer: ["u1"] }));
  call(readied, ctx());
  call({ ...readied, count: 1 }, ctx({ answer: ["r-calm"] }));
  call(readied, ctx({ answer: ["r-lost"], controller: "p2" }), (s) => (s.runes["r-lost"] = { cardId: "r-lost", domain: "fury", exhausted: true }));
  call(readied, ctx({ answer: ["r-calm"], controller: "p2" }));
  // toDeckTopOrBottom, placeInDeck
  call({ op: "toDeckTopOrBottom", targetIndex: 0 }, ctx({ targets: ["e1"] }));
  call({ op: "toDeckTopOrBottom", targetIndex: 0 }, ctx({ targets: ["gone"] }));
  call({ op: "toDeckTopOrBottom", targetIndex: 1 }, ctx({ targets: ["e1"] }));
  call({ op: "toDeckTopOrBottom", targetIndex: 0 }, ctx({ targets: ["e1"] }), (s) => (s.permanents.e1.owner = "p1"));
  call({ op: "placeInDeck", cardId: "e1" }, ctx({ answer: ["top"] }));
  call({ op: "placeInDeck", cardId: "e1" }, ctx({ answer: ["bottom"] }));
  call({ op: "placeInDeck", cardId: "e1" }, ctx());
  call({ op: "placeInDeck", cardId: "gone" }, ctx({ answer: ["top"] }));
  call({ op: "placeInDeck", cardId: "token-b-1" }, ctx({ answer: ["top"] }), (s) => {
    s.cards["token-b-1"] = card("token-b-1", "unit", { isToken: true });
    s.permanents["token-b-1"] = unit("token-b-1", "p1", at("bf-a"));
  });
  // loseControl, modifyMightByCost, dealMightToEnemiesAt
  const stolen = (s: Json): void => {
    s.modifiers = [
      { id: "m1", targetId: "e1", modification: { layer: "trait", op: "setController", player: "p1" }, duration: "thisTurn" },
      { id: "m2", targetId: "e1", modification: { layer: "trait", op: "setController", player: "p2" }, duration: "thisTurn" },
      { id: "m3", targetId: "e2", modification: { layer: "trait", op: "setController", player: "p1" }, duration: "thisTurn" },
    ];
  };
  call({ op: "loseControl", targetIndex: 0 }, ctx({ targets: ["e1"] }), stolen);
  call({ op: "loseControl", targetIndex: 0 }, ctx({ targets: ["u1"] }), stolen);
  call({ op: "loseControl", targetIndex: 0 }, ctx({ targets: ["gone"] }), stolen);
  call({ op: "modifyMightByCost", targetIndex: 0, otherIndex: 1, duration: "thisTurn" }, ctx({ targets: ["u1", "d-spell"] }));
  call({ op: "modifyMightByCost", targetIndex: 0, otherIndex: 1, duration: "thisTurn" }, ctx({ targets: ["u1", "h2"] }));
  call({ op: "modifyMightByCost", targetIndex: 0, otherIndex: 1, duration: "thisTurn" }, ctx({ targets: ["u1"] }));
  call({ op: "dealMightToEnemiesAt", targetIndex: 0, atTargetIndex: 1 }, ctx({ targets: ["u1", "bf-a"] }));
  call({ op: "dealMightToEnemiesAt", targetIndex: 0, atTargetIndex: 1 }, ctx({ targets: ["gone", "bf-a"] }));
  call({ op: "dealMightToEnemiesAt", targetIndex: 0, atTargetIndex: 1 }, ctx({ targets: ["u1", "bf-a"] }), (s) => (s.cards.u1.might = 0));
  // discardFromOpponentHand, fateRune
  call({ op: "discardFromOpponentHand" });
  call({ op: "discardFromOpponentHand" }, ctx(), (s) => (seat(s, "p2").hand = []));
  for (const top of ["rd-fury", "rd-mind", "rd-order", "rd-calm"]) {
    call({ op: "fateRune", targetIndex: 0 }, ctx({ targets: ["e1"] }), (s) => (seat(s).runeDeck = [top, "rd-calm"]));
    call({ op: "fateRune", targetIndex: 3 }, ctx({ targets: ["e1"] }), (s) => (seat(s).runeDeck = [top]));
  }
  call({ op: "fateRune", targetIndex: 0 }, ctx({ targets: ["e1"] }), (s) => (seat(s).runeDeck = []));
  // payXAddEnergy, addXEnergy, payXDamageAt, dealXAt
  const pool = (s: Json): void => {
    seat(s).runePool = { buckets: [{ restriction: null, energy: 1, power: { fury: 2 }, universalPower: 1 }] };
  };
  call({ op: "payXAddEnergy" });
  call({ op: "payXAddEnergy" }, ctx(), pool);
  call({ op: "payXAddEnergy" }, ctx({ controller: "p2" }));
  for (const answer of [undefined, [], ["0"], ["2"], ["2.5"], ["-1"], ["abc"], [" 3 "], ["1e0"], ["0x2"], ["9"], ["Infinity"], [""]]) {
    call({ op: "addXEnergy" }, ctx(answer === undefined ? {} : { answer }));
    call({ op: "addXEnergy" }, ctx(answer === undefined ? {} : { answer }), pool);
    call({ op: "dealXAt", battlefieldId: "bf-a" }, ctx(answer === undefined ? {} : { answer }));
    call({ op: "dealXAt", battlefieldId: "bf-a" }, ctx(answer === undefined ? {} : { answer }), pool);
  }
  call({ op: "dealXAt", battlefieldId: "bf-b" }, ctx({ answer: ["1"] }));
  call({ op: "dealXAt", battlefieldId: "bf-a" }, ctx({ answer: ["2"], controller: "p2" }), (s) => {
    seat(s, "p2").runePool = { buckets: [{ restriction: null, energy: 1, power: {}, universalPower: 2 }] };
  });
  call({ op: "payXDamageAt", battlefieldIndex: 0 }, ctx({ targets: ["bf-a"] }));
  call({ op: "payXDamageAt", battlefieldIndex: 0 }, ctx({ targets: ["bf-a"] }), pool);
  call({ op: "payXDamageAt", battlefieldIndex: 0 }, ctx({ targets: ["bf-a"], controller: "p2" }));
  call({ op: "payXDamageAt", battlefieldIndex: 0 }, ctx({ targets: ["nowhere"] }));
  call({ op: "payXDamageAt", battlefieldIndex: 1 }, ctx({ targets: ["bf-a"] }));
  // payAnyPower
  call({ op: "payAnyPower", amount: 1 });
  call({ op: "payAnyPower", amount: 2 }, ctx(), pool);
  call({ op: "payAnyPower", amount: 5 }, ctx(), pool);
  call({ op: "payAnyPower", amount: 9 });
  call({ op: "payAnyPower", amount: 0 });
  call({ op: "payAnyPower", amount: 1 }, ctx({ controller: "p2" }));
  // youMay, youMayAnswered, asChosenPlayer, winGame, returnChosenChampion
  call({ op: "youMay", name: "Go", effect: addMod });
  call({ op: "youMayAnswered", name: "Go", effect: addMod }, ctx({ answer: ["Go"] }));
  call({ op: "youMayAnswered", name: "Go", effect: addMod }, ctx({ answer: ["Decline"] }));
  call({ op: "youMayAnswered", name: "Go", effect: addMod });
  call({ op: "asChosenPlayer", playerIndex: 0, effect: addMod }, ctx({ targets: ["p2"] }));
  call({ op: "asChosenPlayer", playerIndex: 0, effect: addMod }, ctx({ targets: ["p3"] }));
  call({ op: "asChosenPlayer", playerIndex: 1, effect: addMod }, ctx({ targets: ["p2"] }));
  call({ op: "winGame" });
  call({ op: "winGame" }, ctx(), (s) => (s.winner = "p2"));
  call({ op: "winGame" }, ctx({ controller: "p3" }));
  const champion = (s: Json): void => {
    seat(s).chosenChampion = "champ";
    seat(s).trash = ["champ", "t-unit"];
  };
  call({ op: "returnChosenChampion" }, ctx(), champion);
  call({ op: "returnChosenChampion" });
  call({ op: "returnChosenChampion" }, ctx(), (s) => {
    champion(s);
    seat(s).champion = "u3";
  });
  call({ op: "returnChosenChampion" }, ctx(), (s) => (seat(s).chosenChampion = "champ"));
  // recycleRune
  call({ op: "recycleRune" });
  call({ op: "recycleRune" }, ctx({ controller: "p2" }));
  call({ op: "recycleRune" }, ctx(), (s) => (seat(s).runes = ["r-calm"]));
  call({ op: "recycleRune", chosen: true }, ctx({ answer: ["r-fury"] }));
  call({ op: "recycleRune", chosen: true }, ctx({ answer: ["rd-fury"] }));
  call({ op: "recycleRune", chosen: true });
  call({ op: "recycleRune", all: true });
  call({ op: "recycleRune", all: true }, ctx({ answer: ["stale"] }));
  call({ op: "recycleRune", all: true }, ctx({ controller: "p2" }));
  call({ op: "recycleRune", all: true, order: [] }, ctx({ answer: ["r-calm"] }));
  call({ op: "recycleRune", all: true, order: ["r-calm"] }, ctx({ answer: ["r-fury2"] }));
  call({ op: "recycleRune", all: true, order: ["r-calm", "gone"] }, ctx({ answer: ["r-calm"] }));
  call({ op: "recycleRune", all: true, order: ["r-fury"] }, ctx());
  // activateConquerHere, modifyPlayer, nextSpellRepeat
  call({ op: "activateConquerHere" }, ctx({ sourceId: "bf-a" }));
  call({ op: "activateConquerHere" }, ctx({ sourceId: "bf-b" }));
  call({ op: "activateConquerHere" });
  call({ op: "activateConquerHere" }, ctx({ sourceId: "u3" }));
  call({ op: "activateConquerHere" }, ctx({ sourceId: "gone", sourceLocation: at("bf-a") }));
  call({ op: "activateConquerHere" }, ctx({ sourceId: "gone" }));
  call({ op: "modifyPlayer", modification: { layer: "ability", op: "nextSpellRepeat" }, duration: "permanent" }, ctx({ controller: "p2" }));
  call({ op: "modifyPlayer", modification: { layer: "ability", op: "hideIgnoringCost" }, duration: "thisTurn" });
  call({ op: "nextSpellRepeat" }, ctx({ controller: "p2" }));
  // moveUnitsToBattlefield, moveChosenTo
  call({ op: "moveUnitsToBattlefield", battlefieldIndex: 0 }, ctx({ targets: ["bf-b"] }));
  call({ op: "moveUnitsToBattlefield", battlefieldIndex: 0 }, ctx({ targets: ["nowhere"] }));
  call({ op: "moveUnitsToBattlefield", battlefieldIndex: 1 }, ctx({ targets: ["bf-b"] }));
  call({ op: "moveUnitsToBattlefield", battlefieldIndex: 0 }, ctx({ targets: ["bf-a"] }), (s) => (s.permanents.u3.location = at("bf-a")));
  call({ op: "moveChosenTo", battlefieldId: "bf-b", legal: ["u1", "u3"] }, ctx({ answer: ["u3", "e1", "u1"] }));
  call({ op: "moveChosenTo", battlefieldId: "bf-b", legal: ["e1", "e3"] }, ctx({ controller: "p2", answer: ["e1", "e3"] }), (s) => {
    taxed(s);
    seat(s, "p2").runePool = { buckets: [{ restriction: null, energy: 3, power: {}, universalPower: 2 }] };
  });
  // banishWithEquipment, playAllBanishedWithSource
  const dead = (s: Json): void => {
    seat(s).trash = ["t-unit", "t-spell"];
    s.permanents.g2.detachedFrom = "t-unit";
    s.cards.g2.name = "Blade";
  };
  call({ op: "banishWithEquipment", gearName: "Blade" }, ctx({ sourceId: "t-unit" }), dead);
  call({ op: "banishWithEquipment", gearName: "Other" }, ctx({ sourceId: "t-unit" }), dead);
  call({ op: "banishWithEquipment", gearName: "Blade" }, ctx({ sourceId: "t-unit" }), (s) => {
    dead(s);
    s.banishedWith = { g2: ["ot-unit"] };
  });
  call({ op: "banishWithEquipment", gearName: "Blade" }, ctx({ sourceId: "u1" }), dead);
  call({ op: "banishWithEquipment", gearName: "Blade" }, ctx({ sourceId: "ot-unit" }), (s) => (s.banishedWith = { other: [] }));
  const linkedBanished = (s: Json): void => {
    seat(s).banished = ["t-unit"];
    seat(s).trash = ["t-spell"];
    seat(s, "p2").banished = ["ot-unit"];
    seat(s, "p2").trash = [];
    s.banishedWith = { u1: ["t-unit", "ot-unit", "t-spell", "lost"], other: ["u2"] };
  };
  call({ op: "playAllBanishedWithSource" });
  call({ op: "playAllBanishedWithSource" }, ctx(), linkedBanished);
  call({ op: "playAllBanishedWithSource" }, ctx({ playExtras: { "t-unit": false } }), linkedBanished);
  call({ op: "playAllBanishedWithSource" }, ctx({ sourceId: "other" }), linkedBanished);
  call({ op: "playAllBanishedWithSource" }, ctx({ sourceId: "g1" }), linkedBanished);
}
