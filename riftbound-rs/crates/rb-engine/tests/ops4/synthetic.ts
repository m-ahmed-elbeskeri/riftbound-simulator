/**
 * Hand-made `executeEffect` calls, for the ops no golden scenario reaches and
 * the branches the scenarios leave out (see gen-fixture.ts). The answers are
 * still the TypeScript's; the boards are made here, not played to. One small
 * board, with a tweak per call where a branch needs one.
 */
type Json = any;
type Run = (state: Json, effect: Json, context: Json, label: string, from: Json) => void;

const FREE = { energy: 0, power: {}, anyPower: 0 };
const ONE = { energy: 1, power: {}, anyPower: 0 };
const card = (id: string, type: string, extra: Json = {}): Json => ({ id, name: id, type, cost: FREE, abilities: [], keywords: [], ...extra });
const at = (id: string): Json => ({ kind: "battlefield", id });
const base = (player: string): Json => ({ kind: "base", player });
const unit = (cardId: string, controller: string, location: Json, extra: Json = {}): Json => ({ cardId, controller, exhausted: false, location, damage: 0, ...extra });
const emptyPool = { buckets: [] };
const pool = (energy: number, anyPower = 0): Json => ({ buckets: [{ restriction: null, energy, power: {}, universalPower: anyPower }] });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** The board: both players at `bf-a` and in their bases; decks, hands, trashes, runes. */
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
    card("oleg", "legend"),
    card("r-fury", "rune", { domain: "fury" }),
    card("r-calm", "rune", { domain: "calm" }),
    card("r-fury2", "rune", { domain: "fury" }),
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
    "r-fury2": { cardId: "r-fury2", domain: "fury", exhausted: false },
  };
  const seat = (id: string, extra: Json): Json => ({ ...s.players[id], id, mainDeck: [], hand: [], trash: [], banished: [], runeDeck: [], runes: [], runePool: emptyPool, points: 0, xp: 0, legend: null, champion: null, ...extra });
  s.players = {
    p1: seat("p1", {
      mainDeck: ["d-unit", "d-spell", "d-gear", "d-small"],
      hand: ["h1", "h2"],
      trash: ["t-spell", "t-spell2", "t-unit"],
      runes: ["r-fury", "r-calm", "r-fury2"],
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
  s.delayed = [];
  s.damageReplacements = [];
  s.pending = null;
  s.showdown = null;
  s.winner = null;
  s.priority = "p1";
  s.priorityPasses = 0;
  s.playedThisTurn = {};
  s.triggeredThisTurn = {};
  s.tokensCreated = 0;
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
  const answerOr = (answer: Json, extra: Json = {}): Json => ctx(answer === undefined ? extra : { ...extra, answer });

  // Small boards the branches need.
  const alone = (s: Json): void => {
    s.turnOrder = ["p1"];
    delete s.players.p2;
    delete s.permanents.e1;
    delete s.permanents.e2;
    delete s.permanents.e3;
  };
  const three = (s: Json): void => {
    s.cards["p3-top"] = card("p3-top", "unit", { might: 2 });
    s.players.p3 = { ...clone(s.players.p2), id: "p3", mainDeck: ["p3-top"], hand: [], trash: [], legend: null, legendExhausted: false };
    s.turnOrder = ["p1", "p2", "p3"];
  };
  const ownsA = (s: Json): void => {
    s.battlefields["bf-a"].controller = "p1";
  };
  const ownsBoth = (s: Json): void => {
    s.battlefields["bf-a"].controller = "p1";
    s.battlefields["bf-b"].controller = "p1";
  };
  const extraCost = (id: string) => (s: Json): void => {
    s.cards[id].abilities = [{ kind: "additionalCost", optional: true, costs: [{ kind: "pay", cost: ONE }] }];
  };
  const unplayable = (id: string) => (s: Json): void => {
    s.cards[id].abilities = [{ kind: "playRestriction", when: { kind: "not", of: { kind: "sourceAtBattlefield" } } }];
  };
  const baron = (id: string) => (s: Json): void => {
    s.cards[id].abilities = [{ kind: "entryReplacement", enterAt: "baronPit" }];
  };
  /** Three seats, `bf-b` under p1's control and staged for a fight p1 is not in: closed to p1 (R462.2). */
  const closedB = (s: Json): void => {
    three(s);
    s.battlefields["bf-b"].controller = "p1";
    s.battlefields["bf-b"].contestedBy = "p2";
  };
  const both = (...tweaks: ((s: Json) => void)[]) => (s: Json): void => {
    for (const t of tweaks) t(s);
  };
  const addMod = { op: "nextSpellRepeat" };
  const asking = { op: "putFromHandOnDeck" };

  // moveSourceWithUnit
  for (const targets of [[], ["gone"], ["u2"], ["e3"], ["u3"]]) call({ op: "moveSourceWithUnit", targetIndex: 0 }, ctx({ targets }));
  call({ op: "moveSourceWithUnit", targetIndex: 0 }, ctx({ sourceId: "gone", targets: ["u2"] }));
  call({ op: "moveSourceWithUnit", targetIndex: 0 }, ctx({ sourceId: "u3", targets: ["u2"] }));
  // opponentPlaysFromHand, opponentPlaysChosen
  for (const targets of [[], ["nope"], ["bf-b"]]) call({ op: "opponentPlaysFromHand", battlefieldIndex: 0 }, ctx({ targets }));
  call({ op: "opponentPlaysFromHand", battlefieldIndex: 0 }, ctx({ targets: ["bf-b"] }), alone);
  call({ op: "opponentPlaysFromHand", battlefieldIndex: 0 }, ctx({ targets: ["bf-b"] }), (s) => (seat(s, "p2").hand = ["oh2"]));
  call({ op: "opponentPlaysFromHand", battlefieldIndex: 0 }, ctx({ targets: ["bf-b"] }), (s) => (seat(s, "p2").hand = []));
  const chosenPlay = { op: "opponentPlaysChosen", player: "p2", battlefieldId: "bf-b", legal: ["oh1"] };
  for (const answer of [undefined, ["none"], ["oh2"], ["oh1"]]) call(chosenPlay, answerOr(answer));
  call(chosenPlay, ctx({ answer: ["oh1"] }), (s) => (seat(s, "p2").hand = ["oh2"]));
  call(chosenPlay, ctx({ answer: ["oh1"] }), extraCost("oh1"));
  call(chosenPlay, ctx({ answer: ["oh1"], playExtras: { oh1: false } }), extraCost("oh1"));
  call(chosenPlay, ctx({ answer: ["oh1"], playExtras: { oh1: true } }), extraCost("oh1"));
  call(chosenPlay, ctx({ answer: ["oh1"], playExtras: { oh1: true } }), both(extraCost("oh1"), (s) => (seat(s, "p2").runePool = pool(2))));
  // playFromTrashUpToPaid
  for (const paidWith of [undefined, [], ["gone"], ["t-unit"], ["t-spell"]]) call({ op: "playFromTrashUpToPaid" }, ctx(paidWith === undefined ? {} : { paidWith }));
  // investigateHand, investigatePick
  call({ op: "investigateHand", xp: 0 });
  call({ op: "investigateHand", xp: 2 });
  call({ op: "investigateHand", xp: 2 }, ctx(), (s) => (seat(s).xp = 2));
  call({ op: "investigateHand", xp: 0 }, ctx(), (s) => (seat(s, "p2").hand = []));
  call({ op: "investigateHand", xp: 0 }, ctx(), alone);
  const pick = { op: "investigatePick", player: "p2", from: ["oh1", "oh2"], xp: 1 };
  for (const answer of [undefined, ["none"], ["oh2"]]) call(pick, answerOr(answer), (s) => (seat(s).xp = 3));
  call(pick, ctx({ answer: ["oh1"] }));
  // isolate
  for (const targets of [[], ["gone"], ["u3"], ["e1"], ["u1"]]) call({ op: "isolate", targetIndex: 0 }, ctx({ targets }));
  // moveSourceIfStronger
  const enemyA = (s: Json): void => {
    s.battlefields["bf-a"].controller = "p2";
  };
  const big = { op: "moveSourceIfStronger", battlefieldIndex: 0 };
  call(big, ctx({ targets: [] }));
  call(big, ctx({ targets: ["bf-a"] }));
  call(big, ctx({ targets: ["bf-a"] }), ownsA);
  call(big, ctx({ targets: ["bf-a"], sourceId: "gone" }), enemyA);
  call(big, ctx({ targets: ["bf-b"] }), (s) => (s.battlefields["bf-b"].controller = "p2"));
  call(big, ctx({ targets: ["bf-a"], sourceId: "u2" }), enemyA);
  call(big, ctx({ targets: ["bf-a"], sourceId: "u2" }), both(enemyA, (s) => delete s.permanents.e2));
  // nameTag, setNamedTag
  const tagged = (s: Json): void => {
    s.cards.u1.tags = ["Yordle", "Demacia"];
    s.cards.u2.tags = ["Demacia", "Beast"];
  };
  call({ op: "nameTag" });
  call({ op: "nameTag", gain: true }, ctx(), tagged);
  call({ op: "nameTag", among: ["Zed", "Abe"] });
  call({ op: "nameTag", among: [] });
  call({ op: "nameTag" }, ctx(), (s) => {
    delete s.cards.g1.tags;
    delete s.cards.g2.tags;
  });
  call({ op: "setNamedTag" }, ctx({ answer: ["Beast"] }));
  call({ op: "setNamedTag" });
  call({ op: "setNamedTag" }, ctx({ answer: ["Beast"], sourceId: "gone" }));
  call({ op: "setNamedTag", gain: true }, ctx({ answer: ["Beast"] }));
  call({ op: "setNamedTag", gain: true }, ctx({ answer: ["Beast"] }), (s) => {
    s.modifiers = [
      { id: "namedTag-u1", targetId: "u1", modification: { layer: "trait", op: "addTag", tag: "Old" }, duration: "permanent" },
      { id: "keep", targetId: "u2", modification: { layer: "trait", op: "addTag", tag: "Keep" }, duration: "permanent" },
    ];
  });
  // nameSpell, setNamedSpell
  call({ op: "nameSpell" });
  call({ op: "nameSpell" }, ctx(), (s) => {
    for (const c of Object.values<Json>(s.cards)) if (c.type === "spell") c.type = "gear";
  });
  call({ op: "nameSpell" }, ctx(), (s) => (s.cards.h2.name = "d-spell"));
  call({ op: "setNamedSpell" }, ctx({ answer: ["d-spell"] }));
  call({ op: "setNamedSpell" });
  call({ op: "setNamedSpell" }, ctx({ answer: ["d-spell"], sourceId: "gone" }));
  // giveSourceControl
  for (const targets of [[], ["nobody"], ["p2"], ["p1"]]) call({ op: "giveSourceControl", targetIndex: 0 }, ctx({ sourceId: "g2", targets }));
  call({ op: "giveSourceControl", targetIndex: 0 }, ctx({ sourceId: "gone", targets: ["p2"] }));
  call({ op: "giveSourceControl", targetIndex: 0 }, ctx({ sourceId: "g2", targets: ["p2"], answer: ["stale"] }));
  // linkCopy
  const link = { op: "linkCopy", gear: "g1", host: "u1" };
  call(link);
  call(link, ctx({ answer: ["stale"] }));
  call({ op: "linkCopy", gear: "gone", host: "u1" });
  call({ op: "linkCopy", gear: "g1", host: "u2" });
  call(link, ctx(), (s) => delete s.permanents.u3);
  call(link, ctx(), (s) => {
    delete s.permanents.u2;
    delete s.permanents.u3;
  });
  for (const answer of [undefined, ["none"], ["e1"], ["u2"], ["u3"], ["u3", "u2"]]) call({ ...link, legal: ["u2", "u1", "e1"] }, answerOr(answer));
  // banishTrashUnitsWithSource
  call({ op: "banishTrashUnitsWithSource" });
  call({ op: "banishTrashUnitsWithSource" }, ctx({ sourceId: "gone" }));
  call({ op: "banishTrashUnitsWithSource" }, ctx(), (s) => (seat(s).trash = ["t-spell"]));
  call({ op: "banishTrashUnitsWithSource" }, ctx(), (s) => {
    s.permanents.u1.banishedWith = ["e3"];
    seat(s).trash = ["t-unit", "t-spell", "h1"];
  });
  // playBanishedWithSource, grantBanishmentPlay
  const heldTwo = (s: Json): void => {
    s.permanents.u1.banishedWith = ["t-unit", "t-spell", "h1", "gone"];
    seat(s).banished = ["t-unit", "t-spell", "h1"];
    seat(s).trash = [];
    seat(s).hand = [];
  };
  call({ op: "playBanishedWithSource" });
  call({ op: "playBanishedWithSource" }, ctx(), heldTwo);
  call({ op: "playBanishedWithSource" }, ctx(), (s) => {
    heldTwo(s);
    seat(s).banished = ["t-unit", "t-spell"];
  });
  call({ op: "playBanishedWithSource" }, ctx({ sourceId: "gone" }), heldTwo);
  for (const answer of [undefined, ["t-spell"], ["t-unit"]]) call({ op: "grantBanishmentPlay", legal: ["t-unit"] }, answerOr(answer));
  call({ op: "grantBanishmentPlay", legal: ["t-unit"] }, ctx({ answer: ["t-unit"] }), (s) => {
    s.modifiers = [{ id: "keep", targetId: "u2", modification: { layer: "trait", op: "addTag", tag: "Keep" }, duration: "permanent" }];
  });
  // banishWithSource
  const token = (s: Json): void => {
    s.cards.e1.isToken = true;
  };
  for (const targets of [[], ["gone"], ["e1"], ["u1"]]) call({ op: "banishWithSource", targetIndex: 0 }, ctx({ targets }));
  call({ op: "banishWithSource", targetIndex: 0 }, ctx({ targets: ["e1"] }), token);
  call({ op: "banishWithSource", targetIndex: 0 }, ctx({ targets: ["e1"], sourceId: "gone" }));
  call({ op: "banishWithSource", targetIndex: 0 }, ctx({ targets: ["e1"] }), (s) => (s.permanents.u1.banishedWith = ["old"]));
  // playBanishedTarget
  const inBanishment = (s: Json): void => {
    seat(s).banished = ["t-unit", "t-spell", "d-gear"];
  };
  const pbt = { op: "playBanishedTarget", targetIndex: 0 };
  for (const targets of [[], ["gone"], ["t-unit"]]) call(pbt, ctx({ targets }));
  call(pbt, ctx({ targets: ["t-unit"] }), inBanishment);
  call(pbt, ctx({ targets: ["t-spell"] }), inBanishment);
  call(pbt, ctx({ targets: ["d-gear"] }), inBanishment);
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, ownsA));
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, ownsBoth));
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, baron("t-unit")));
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, ownsA, baron("t-unit")));
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, unplayable("t-unit")));
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, closedB));
  call(pbt, ctx({ targets: ["d-gear"] }), both(inBanishment, ownsA));
  call(pbt, ctx({ targets: ["ot-unit"] }), (s) => (seat(s, "p2").banished = ["ot-unit"]));
  call(pbt, ctx({ targets: ["ot-unit"] }), both(ownsA, (s) => (seat(s, "p2").banished = ["ot-unit"])));
  for (const answer of [undefined, ["bf-b"], ["p1"], ["bf-a"]]) call({ ...pbt, places: ["p1", "bf-a"] }, answerOr(answer, { targets: ["t-unit"] }), both(inBanishment, ownsA));
  call({ ...pbt, places: ["p1"] }, ctx({ targets: ["t-unit"], answer: ["p1"] }), both(inBanishment, extraCost("t-unit")));
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, extraCost("t-unit")));
  call(pbt, ctx({ targets: ["t-unit"], playExtras: { "t-unit": true } }), both(inBanishment, extraCost("t-unit")));
  call(pbt, ctx({ targets: ["t-unit"], playExtras: { "t-unit": true } }), both(inBanishment, extraCost("t-unit"), (s) => (seat(s).runePool = pool(2))));
  call(pbt, ctx({ targets: ["t-unit"], playExtras: { "t-unit": false } }), both(inBanishment, extraCost("t-unit")));
  // A restriction on a unit Baron Nashor's replacement sends to the pit (port/MISMATCHES.md).
  const baronUnplayable = (s: Json): void => {
    s.cards["t-unit"].abilities = [
      { kind: "entryReplacement", enterAt: "baronPit" },
      { kind: "playRestriction", when: { kind: "not", of: { kind: "sourceAtBattlefield" } } },
    ];
  };
  call(pbt, ctx({ targets: ["t-unit"] }), both(inBanishment, baronUnplayable));
  // asOpponent
  call({ op: "asOpponent", effect: addMod });
  call({ op: "asOpponent", effect: addMod }, ctx(), alone);
  call({ op: "asOpponent", effect: asking });
  // pickUnitsWithin, actOnChosenWithin
  call({ op: "pickUnitsWithin", maxMight: 3, then: "kill" });
  call({ op: "pickUnitsWithin", maxMight: 3, then: "returnToHand", controller: "enemy" });
  call({ op: "pickUnitsWithin", maxMight: 0, then: "kill" });
  call({ op: "pickUnitsWithin", maxMight: 9, then: "kill", domain: "fury" });
  call({ op: "pickUnitsWithin", maxMight: 9, then: "kill", domain: "fury" }, ctx(), (s) => {
    s.cards.e1.domains = ["calm", "fury"];
    s.cards.u2.domains = ["calm"];
    s.cards.u3.domain = "fury";
  });
  for (const then of ["kill", "returnToHand"]) {
    const act = { op: "actOnChosenWithin", legal: ["e1", "e2", "gone"], maxMight: 4, then };
    for (const answer of [undefined, [], ["u1"], ["e1"], ["e2", "e1"], ["gone"], ["e2", "u1"]]) call(act, answerOr(answer));
  }
  // burnThenPump
  call({ op: "burnThenPump", targetIndex: 0 }, ctx({ targets: ["u2"] }));
  call({ op: "burnThenPump", targetIndex: 0 }, ctx({ targets: ["u2"] }), (s) => (seat(s).mainDeck = ["d-spell"]));
  call({ op: "burnThenPump", targetIndex: 0 }, ctx({ targets: ["u2"] }), (s) => (seat(s).mainDeck = []));
  call({ op: "burnThenPump", targetIndex: 0 }, ctx({ targets: ["u2"] }), (s) => delete s.cards["d-unit"].might);
  call({ op: "burnThenPump", targetIndex: 4 }, ctx({ targets: ["u2"] }));
  // playFromOpponentTrash, playTheirTrashChosen
  call({ op: "playFromOpponentTrash" });
  call({ op: "playFromOpponentTrash" }, ctx(), alone);
  call({ op: "playFromOpponentTrash" }, ctx(), (s) => (seat(s, "p2").trash = ["ot-spell"]));
  const theirs = { op: "playTheirTrashChosen", player: "p2", legal: ["ot-unit"] };
  for (const answer of [undefined, ["none"], ["ot-spell"], ["ot-unit"]]) call(theirs, answerOr(answer));
  call(theirs, ctx({ answer: ["ot-unit"] }), (s) => (seat(s, "p2").trash = []));
  call({ op: "playTheirTrashChosen", player: "p1", legal: ["t-unit"] }, ctx({ answer: ["t-unit"] }));
  call(theirs, ctx({ answer: ["ot-unit"] }), extraCost("ot-unit"));
  call(theirs, ctx({ answer: ["ot-unit"], playExtras: { "ot-unit": true } }), both(extraCost("ot-unit"), (s) => (seat(s).runePool = pool(2))));
  // moveToAllyLocation
  const ally = { op: "moveToAllyLocation", targetIndex: 0, locationIndex: 1 };
  for (const targets of [[], ["u3"], ["gone", "bf-a"], ["u3", "bf-a"], ["u3", "bf-b"], ["u3", "nowhere"], ["u1", "p1"], ["e1", "p2"], ["e1", "p1"]]) call(ally, ctx({ targets }));
  // dealDamageUnless
  const unless = { op: "dealDamageUnless", amount: 1, targetIndex: 0, unless: "e2" };
  for (const targets of [[], ["e2"], ["e1"]]) call(unless, ctx({ targets }));
  // grantDeathShield
  const shield = { op: "grantDeathShield", targetIndex: 0, instead: addMod };
  for (const targets of [[], ["gone"], ["u1"]]) call(shield, ctx({ targets }));
  call({ ...shield, cost: ONE }, ctx({ targets: ["u1"] }));
  // payCost
  call({ op: "payCost", cost: ONE });
  call({ op: "payCost", cost: { energy: 9, power: {}, anyPower: 0 } });
  call({ op: "payCost", cost: { energy: 0, power: { fury: 1 }, anyPower: 0 } });
  call({ op: "payCost", cost: ONE }, ctx(), (s) => (seat(s).runePool = pool(1)));
  // playSourceFromTrash
  for (const sourceId of ["u1", "t-spell", "t-unit"]) call({ op: "playSourceFromTrash" }, ctx({ sourceId }));
  call({ op: "playSourceFromTrash" }, ctx({ sourceId: "g3" }), (s) => (seat(s).trash = ["g3"]));
  // discardThenDealCost, dealDiscardedCost
  call({ op: "discardThenDealCost", targetIndex: 0 }, ctx({ targets: ["e1"] }));
  call({ op: "discardThenDealCost", targetIndex: 0 }, ctx({ targets: ["e1"] }), (s) => (seat(s).hand = []));
  call({ op: "discardThenDealCost", targetIndex: 0 }, ctx({ targets: ["e1"] }), (s) => (seat(s).hand = ["t-spell"]));
  const discard = { op: "dealDiscardedCost", targetIndex: 0, from: ["h1", "t-spell", "gone"] };
  const handOf = (s: Json): void => {
    seat(s).hand = ["h1", "t-spell"];
    seat(s).trash = [];
  };
  for (const answer of [undefined, ["none"], ["h1"], ["t-spell"], ["gone", "t-spell"], ["d-unit"]]) call(discard, answerOr(answer, { targets: ["e1"] }), handOf);
  // damageUnlessDraw, resolveDamageUnlessDraw
  const dud = { op: "damageUnlessDraw", targetIndex: 0, amount: 3, draw: 2 };
  for (const targets of [[], ["gone"], ["e1"], ["u1"]]) call(dud, ctx({ targets }));
  const rdud = { op: "resolveDamageUnlessDraw", targetIndex: 0, amount: 3, draw: 2, drawOption: "Let them draw 2" };
  for (const answer of [undefined, ["Let them draw 2"], ["Take 3 damage"]]) call(rdud, answerOr(answer, { targets: ["e1"] }));
  // revealOpponentsTopToPlay, banishOpponentRevealedToPlay
  call({ op: "revealOpponentsTopToPlay" });
  call({ op: "revealOpponentsTopToPlay" }, ctx(), three);
  call({ op: "revealOpponentsTopToPlay" }, ctx(), (s) => (seat(s, "p2").mainDeck = []));
  const blind = { op: "banishOpponentRevealedToPlay", revealed: ["x-unit"] };
  for (const answer of [undefined, ["none"], ["x-unit"]]) call(blind, answerOr(answer));
  call(blind, ctx({ answer: ["x-unit"] }), ownsA);
  call(blind, ctx({ answer: ["x-unit"] }), baron("x-unit"));
  call(blind, ctx({ answer: ["x-unit"] }), both(ownsA, baron("x-unit")));
  call(blind, ctx({ answer: ["x-unit"] }), unplayable("x-unit"));
  call(blind, ctx({ answer: ["x-unit"] }), closedB);
  call({ op: "banishOpponentRevealedToPlay", revealed: ["x-unit", "p3-top"] }, ctx({ answer: ["p3-top"] }), three);
  call({ op: "banishOpponentRevealedToPlay", revealed: ["x-unit", "p3-top"] }, ctx(), three);
  call({ op: "banishOpponentRevealedToPlay", revealed: ["x-unit", "p3-top", "stale"] }, ctx({ answer: ["stale", "x-unit"] }), three);
  const topIs = (id: string) => (s: Json): void => {
    seat(s, "p2").mainDeck = [id, "x-unit"];
  };
  call({ op: "banishOpponentRevealedToPlay", revealed: ["d-gear"] }, ctx({ answer: ["d-gear"] }), topIs("d-gear"));
  call({ op: "banishOpponentRevealedToPlay", revealed: ["ot-spell"] }, ctx({ answer: ["ot-spell"] }), topIs("ot-spell"));
  call({ op: "banishOpponentRevealedToPlay", revealed: ["ot-spell"] }, ctx({ answer: ["ot-spell"] }), both(topIs("ot-spell"), (s) => (s.spellOwners = { other: "p1" })));
  call({ op: "banishOpponentRevealedToPlay", revealed: ["ot-spell"] }, ctx({ answer: ["ot-spell"] }), both(topIs("ot-spell"), (s) => {
    s.modifiers = [{ id: "keep", targetId: "u2", modification: { layer: "trait", op: "addTag", tag: "Keep" }, duration: "permanent" }];
  }));
  // placeBanishedPlay
  const pbp = { op: "placeBanishedPlay", cardId: "t-unit", legal: ["p1", "bf-a"], owner: "p2" };
  const banishedUnit = (s: Json): void => {
    seat(s).banished = ["t-unit"];
    seat(s).trash = [];
  };
  for (const answer of [undefined, ["bf-b"], ["p1"], ["bf-a"]]) call(pbp, answerOr(answer), banishedUnit);
  call(pbp, ctx({ answer: ["p1"] }));
  call({ ...pbp, legal: ["p2"] }, ctx({ answer: ["p2"] }), banishedUnit);
  call(pbp, ctx({ answer: ["p1"] }), both(banishedUnit, extraCost("t-unit")));
  call(pbp, ctx({ answer: ["p1"], playExtras: { "t-unit": true } }), both(banishedUnit, extraCost("t-unit"), (s) => (seat(s).runePool = pool(2))));
  // nextUnitKeyword, nextUnitPlayedBonus, nextSpellBonusDamage, unitsEnterReadyThisTurn, buffBonus
  call({ op: "nextUnitKeyword", keyword: "accelerate" });
  call({ op: "nextUnitPlayedBonus" });
  call({ op: "nextUnitPlayedBonus", readyOnly: true }, ctx({ controller: "p2" }));
  call({ op: "nextSpellBonusDamage", amount: 2 });
  call({ op: "unitsEnterReadyThisTurn" }, ctx({ controller: "p2" }));
  call({ op: "buffBonus", amount: 1, duration: "thisTurn" });
  call({ op: "buffBonus", amount: 2, duration: "permanent" }, ctx({ controller: "p2" }));
  // revealUntilUnitPlay
  call({ op: "revealUntilUnitPlay" });
  call({ op: "revealUntilUnitPlay" }, ctx(), (s) => (seat(s).mainDeck = []));
  call({ op: "revealUntilUnitPlay" }, ctx(), (s) => (seat(s).mainDeck = ["d-spell", "d-gear"]));
  const spellsFirst = (s: Json): void => {
    seat(s).mainDeck = ["d-spell", "d-gear", "d-unit", "d-small", "t-spell"];
  };
  call({ op: "revealUntilUnitPlay" }, ctx(), spellsFirst);
  call({ op: "revealUntilUnitPlay" }, ctx({ answer: ["stale"] }), spellsFirst);
  call({ op: "revealUntilUnitPlay" }, ctx(), both(spellsFirst, ownsA));
  call({ op: "revealUntilUnitPlay" }, ctx({ answer: ["stale"] }), both(spellsFirst, ownsBoth));
  call({ op: "revealUntilUnitPlay" }, ctx(), both(spellsFirst, baron("d-unit")));
  call({ op: "revealUntilUnitPlay" }, ctx(), both(spellsFirst, ownsA, baron("d-unit")));
  call({ op: "revealUntilUnitPlay" }, ctx(), both(spellsFirst, unplayable("d-unit")));
  call({ op: "revealUntilUnitPlay" }, ctx(), both(spellsFirst, closedB));
  call({ op: "revealUntilUnitPlay" }, ctx(), both(spellsFirst, extraCost("d-unit")));
  // spendBuffsToReady, readyChosenSpendingBuffs, removeBuff
  const buffed = (s: Json): void => {
    s.permanents.u1.buffed = true;
    s.permanents.u3.buffed = true;
    s.permanents.u3.extraBuffs = 1;
    s.permanents.e1.buffed = true;
    s.permanents.g2.buffed = true;
  };
  call({ op: "spendBuffsToReady" });
  call({ op: "spendBuffsToReady" }, ctx(), buffed);
  const rcsb = { op: "readyChosenSpendingBuffs", legal: ["u1", "u3", "u2"] };
  for (const answer of [undefined, [], ["u2"], ["u3"], ["u3", "u1"], ["e1"], ["u3", "u3"]]) call(rcsb, answerOr(answer), buffed);
  const rb = { op: "removeBuff", targetIndex: 0 };
  for (const targets of [[], ["gone"], ["u2"], ["u1"], ["u3"]]) call(rb, ctx({ targets }), buffed);
  call(rb, ctx({ targets: ["u1"] }), (s) => {
    s.permanents.u1.buffed = true;
    s.permanents.u1.extraBuffs = 0;
  });
  // modifyMightPerTags
  const mmpt = { op: "modifyMightPerTags", targetIndex: 0, tags: ["Yordle", "Beast"], duration: "thisTurn" };
  call(mmpt, ctx({ targets: ["u1"] }));
  call(mmpt, ctx({ targets: ["u1"] }), tagged);
  call(mmpt, ctx({ targets: ["u1"], controller: "p2" }), tagged);
  // pullEnemyHere, moveChosenHere, moveSourceToUnit
  call({ op: "pullEnemyHere" });
  call({ op: "pullEnemyHere" }, ctx({ sourceId: "u3" }));
  call({ op: "pullEnemyHere" }, ctx({ sourceId: "gone" }));
  call({ op: "pullEnemyHere" }, ctx(), (s) => delete s.permanents.e3);
  for (const answer of [undefined, ["none"], ["e3"], ["e1"]]) call({ op: "moveChosenHere", battlefieldId: "bf-a", legal: ["e3"] }, answerOr(answer));
  for (const targets of [[], ["gone"], ["u3"], ["e1"]]) call({ op: "moveSourceToUnit", targetIndex: 0 }, ctx({ sourceId: "u3", targets }));
  call({ op: "moveSourceToUnit", targetIndex: 0 }, ctx({ sourceId: "gone", targets: ["e1"] }));
  // moveUnitsWithin, moveChosenWithin
  call({ op: "moveUnitsWithin", locationIndex: 0, maxMight: 2 }, ctx({ targets: ["bf-b"] }));
  call({ op: "moveUnitsWithin", locationIndex: 1, maxMight: 2 }, ctx({ targets: ["bf-b"] }));
  call({ op: "moveUnitsWithin", locationIndex: 0, maxMight: 0 }, ctx({ targets: ["bf-b"] }));
  const mcw = { op: "moveChosenWithin", legal: ["e1", "e2", "e3", "u1", "gone"], maxMight: 5, to: "bf-b" };
  for (const answer of [undefined, [], ["gone"], ["e1"], ["e1", "e2"], ["e1", "u1", "e3"], ["u1", "e1"], ["e2", "e3"], ["d-unit"]]) call(mcw, answerOr(answer));
  // Gravity Field — "to a single location": the second unit owes no second toll (R204.4).
  const tolled = (s: Json): void => {
    s.cards.e3.abilities = [{ kind: "moveTax", cost: ONE }];
    s.permanents.e3.location = at("bf-b");
    seat(s).runePool = pool(5);
  };
  const ownMove = { op: "moveChosenWithin", legal: ["u1", "u3"], maxMight: 9, to: "bf-b" };
  call(ownMove, ctx({ answer: ["u1"] }), tolled);
  call(ownMove, ctx({ answer: ["u1", "u3"] }), tolled);
  call(ownMove, ctx({ answer: ["u1", "u3"], tollPaid: true }), tolled);
  // replaceWithBrush, restoreBattlefield
  call({ op: "replaceWithBrush" });
  call({ op: "replaceWithBrush" }, ctx({ eventLocation: base("p1") }));
  call({ op: "replaceWithBrush" }, ctx({ eventLocation: at("nope") }));
  call({ op: "replaceWithBrush" }, ctx({ eventLocation: at("bf-a") }));
  call({ op: "replaceWithBrush" }, ctx({ eventLocation: at("bf-a") }), (s) => (s.cards["bf-a"].name = "Brush"));
  const replacedA = (s: Json): void => {
    s.battlefields["bf-a"].replaced = card("bf-orig", "battlefield");
  };
  call({ op: "restoreBattlefield" }, ctx({ sourceId: "bf-a" }));
  call({ op: "restoreBattlefield" }, ctx({ sourceId: "bf-a" }), replacedA);
  call({ op: "restoreBattlefield" }, ctx({ sourceId: "gone" }));
  // banishSpellWithSource, takeControlOfSpell, retargetSpell
  const spellItem = (cardId: string, controller: string, targets: string[], extra: Json = {}): Json => ({ kind: "spell", cardId, controller, targets, ...extra });
  const trigItem: Json = { kind: "trigger", sourceId: "u1", ability: { kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: addMod }, controller: "p1", targets: [] };
  const onChain = (s: Json): void => {
    s.chain = [trigItem, spellItem("d-spell", "p2", ["u1", "u2"]), spellItem("h2", "p2", [])];
  };
  for (const targets of [[], ["gone"], ["u1"], ["d-spell"], ["h2"]]) call({ op: "banishSpellWithSource", targetIndex: 0 }, ctx({ targets }), onChain);
  const aimable = (s: Json): void => {
    onChain(s);
    s.cards["d-spell"].abilities = [{ kind: "activated", timing: "default", costs: [], effect: addMod, targeting: { filters: [{ type: "unit", controller: "friendly" }] } }];
    s.cards.h2.abilities = [{ kind: "activated", timing: "default", costs: [], effect: addMod, targeting: { filters: [{ type: "unit" }] } }];
  };
  for (const targets of [[], ["gone"], ["u1"], ["h2"], ["d-spell"]]) call({ op: "takeControlOfSpell", targetIndex: 0 }, ctx({ targets }), aimable);
  call({ op: "takeControlOfSpell", targetIndex: 0 }, ctx({ targets: ["d-spell"] }), onChain);
  call({ op: "takeControlOfSpell", targetIndex: 0 }, ctx({ targets: ["d-spell"], controller: "p2" }), aimable);
  call({ op: "takeControlOfSpell", targetIndex: 0 }, ctx({ targets: ["d-spell"] }), both(aimable, (s) => {
    delete s.permanents.u2;
    delete s.permanents.u3;
  }));
  const retarget = { op: "retargetSpell", spellId: "d-spell", legal: ["u3"] };
  for (const answer of [undefined, ["none"], ["u3"]]) call(retarget, answerOr(answer), onChain);
  call({ op: "retargetSpell", spellId: "h2", legal: ["u3"] }, ctx({ answer: ["u3"] }), onChain);
  // killUnitsWithin, killChosenWithin
  const kuw = { op: "killUnitsWithin", battlefieldIndex: 0, maxMight: 3 };
  for (const targets of [[], ["nope"], ["bf-a"], ["bf-b"]]) call(kuw, ctx({ targets }));
  const kcw = { op: "killChosenWithin", legal: ["e1", "u1", "gone"], maxMight: 3 };
  for (const answer of [undefined, [], ["gone"], ["e2"], ["e1"], ["e1", "u1"], ["u1"]]) call(kcw, answerOr(answer));
  // eachUnitHere
  const readied = { op: "ready", targetIndex: 0 };
  const exhausting = { op: "exhaust", targetIndex: 0 };
  const hereCalls: Json[] = [
    {},
    { anywhere: true },
    { atBattlefields: true },
    { inBases: true },
    { includeGear: true },
    { gearOnly: true },
    { gearOnly: true, anywhere: true },
    { controller: "friendly" },
    { controller: "enemy" },
    { inCombat: true },
    { damaged: true },
    { excludeSource: true },
    { exceptTargetIndex: 0 },
    { exceptTargetIndex: 5 },
    { atTargetIndex: 0 },
    { atTargetIndex: 1 },
  ];
  const marked = (s: Json): void => {
    s.permanents.u2.designation = "attacker";
    s.permanents.e2.damage = 1;
  };
  for (const options of hereCalls) call({ op: "eachUnitHere", effect: readied, ...options }, ctx({ targets: ["e1"] }), marked);
  call({ op: "eachUnitHere", effect: readied, atTargetIndex: 0 }, ctx({ targets: ["bf-b"] }));
  call({ op: "eachUnitHere", effect: readied, atTargetIndex: 0 }, ctx({ targets: ["bf-a"] }));
  call({ op: "eachUnitHere", effect: readied }, ctx({ sourceId: "gone" }));
  call({ op: "eachUnitHere", effect: readied }, ctx({ sourceId: "gone", sourceLocation: at("bf-a") }));
  call({ op: "eachUnitHere", effect: readied, anywhere: true }, ctx({ sourceId: "gone" }));
  call({ op: "eachUnitHere", effect: readied, inBases: true }, ctx({ sourceId: "gone" }));
  call({ op: "eachUnitHere", effect: readied, atBattlefields: true }, ctx({ sourceId: "gone" }));
  call({ op: "eachUnitHere", effect: exhausting, anywhere: true }, ctx({ answer: ["stale"] }));
  call({ op: "eachUnitHere", effect: { op: "kill", targetIndex: 0 }, controller: "enemy" });
  call({ op: "eachUnitHere", effect: asking, controller: "enemy" });
  const mordekaiser = (s: Json): void => {
    s.cards.e1.abilities = [{ kind: "replacement", on: "dies", scope: { target: "self" }, killToApply: { type: "unit", controller: "friendly" }, instead: { op: "nextSpellRepeat" } }];
  };
  call({ op: "eachUnitHere", effect: { op: "kill", targetIndex: 0 }, controller: "enemy" }, ctx(), mordekaiser);
  // recycleFromTrash, takeTrashRecycled
  for (const count of [0, -1, 1, 2, 3, 9]) call({ op: "recycleFromTrash", count });
  call({ op: "recycleFromTrash", count: 1 }, ctx(), (s) => (seat(s).trash = []));
  for (const answer of [undefined, [], ["t-unit"], ["t-spell", "t-unit"], ["gone"]]) call({ op: "takeTrashRecycled", count: 2 }, answerOr(answer));
  call({ op: "takeTrashRecycled", count: 1 }, ctx({ answer: ["t-unit"] }));
  // raiseMightTo, takeExtraTurn
  const raise = { op: "raiseMightTo", targetIndex: 0, otherIndex: 1, duration: "thisTurn" };
  for (const targets of [[], ["u1"], ["u1", "u1"], ["gone", "u2"], ["u1", "gone"], ["u1", "u2"], ["u2", "u1"], ["u1", "u3"]]) call(raise, ctx({ targets }));
  call({ op: "takeExtraTurn" });
  call({ op: "takeExtraTurn" }, ctx({ controller: "p2" }), (s) => (s.extraTurns = ["p1"]));
  // promiseLook, promiseChosen
  call({ op: "promiseLook", count: 2 }, ctx({ targets: ["u1", "p1"] }));
  call({ op: "promiseLook", count: 9 }, ctx({ targets: ["p2"] }));
  call({ op: "promiseLook", count: 2 });
  call({ op: "promiseLook", count: 2 }, ctx({ targets: ["u1"] }));
  call({ op: "promiseLook", count: 0 }, ctx({ targets: ["p1"] }));
  call({ op: "promiseLook", count: -1 }, ctx({ targets: ["p1"] }));
  call({ op: "promiseLook", count: 2 }, ctx({ targets: ["p1"] }), (s) => (seat(s).mainDeck = []));
  const chosenPromise = { op: "promiseChosen", player: "p1", seen: ["d-unit", "d-spell", "stale"] };
  for (const answer of [undefined, [], ["stale"], ["d-spell"], ["x-unit", "d-unit"]]) call(chosenPromise, answerOr(answer));
  call(chosenPromise, ctx({ answer: ["d-unit"] }), (s) => (s.banishedWith = { other: ["z"], u1: ["t-unit"] }));
  // promisePlay
  const noted = (id: string, extra: Json = {}) => (s: Json): void => {
    s.banishedWith = { u1: [id, "h1"], other: ["z"], ...extra };
    seat(s).banished = [id];
  };
  const pp = { op: "promisePlay" };
  call(pp);
  call(pp, ctx({ targets: ["p1"] }));
  call(pp, ctx({ targets: ["nobody"] }), noted("t-unit"));
  call(pp, ctx({ targets: ["p1"] }), noted("t-unit"));
  call(pp, ctx({ targets: ["p1"], answer: ["stale"] }), both(noted("t-unit"), ownsA));
  call(pp, ctx({ targets: ["p1"] }), both(noted("t-unit"), ownsBoth));
  call(pp, ctx({ targets: ["p1"] }), both(noted("t-unit"), ownsA, unplayable("t-unit")));
  call(pp, ctx({ targets: ["p1"] }), noted("d-gear"));
  call(pp, ctx({ targets: ["p1"] }), noted("t-spell"));
  call(pp, ctx({ targets: ["p1"] }), noted("r-fury"));
  call(pp, ctx({ targets: ["p1"] }), (s) => {
    s.banishedWith = { u1: ["gone", "t-unit", "h1"] };
    seat(s).banished = ["t-unit", "h1"];
  });
  call(pp, ctx({ targets: ["p1"] }), (s) => {
    s.banishedWith = { u1: ["t-unit"] };
    seat(s).banished = ["t-unit"];
  });
  // promisePlace
  const place = { op: "promisePlace", player: "p1", cardId: "t-unit", legal: ["p1", "bf-a"] };
  const held = (s: Json): void => {
    seat(s).banished = ["t-unit"];
    seat(s).trash = [];
  };
  for (const answer of [undefined, ["bf-b"], ["p1"], ["bf-a"]]) call(place, answerOr(answer), held);
  call(place, ctx({ answer: ["p1"] }));
  call({ ...place, legal: ["p2"] }, ctx({ answer: ["p2"] }), held);
  const pricey = (s: Json): void => {
    held(s);
    s.cards["t-unit"].cost = { energy: 3, power: { fury: 1 }, anyPower: 0 };
  };
  call(place, ctx({ answer: ["p1"] }), pricey);
  call(place, ctx({ answer: ["p1"] }), both(pricey, (s) => (seat(s).runePool = { buckets: [{ restriction: null, energy: 0, power: { fury: 1 }, universalPower: 0 }] })));
  call(place, ctx({ answer: ["p1"] }), both(held, extraCost("t-unit")));
  call(place, ctx({ answer: ["p1"], playExtras: { "t-unit": true } }), both(held, extraCost("t-unit")));
  call(place, ctx({ answer: ["p1"], playExtras: { "t-unit": true } }), both(held, extraCost("t-unit"), (s) => (seat(s).runePool = pool(2))));
  // promiseCast
  const cast = { op: "promiseCast", player: "p1", cardId: "t-spell", chosen: [] };
  const toCast = (ability: Json, extra: Json = {}) => (s: Json): void => {
    seat(s).banished = ["t-spell"];
    seat(s).trash = [];
    seat(s).runePool = { buckets: [{ restriction: null, energy: 0, power: { fury: 1 }, universalPower: 0 }] };
    s.cards["t-spell"].abilities = [{ kind: "activated", timing: "default", costs: [], effect: addMod, ...ability }];
    Object.assign(s, extra);
  };
  const pickUnit = { filters: [{ type: "unit", controller: "enemy" }] };
  const pickTwo = { filters: [{ type: "unit", controller: "enemy" }, { type: "unit", controller: "friendly" }] };
  const onSpell = { filters: [{ type: "spellOnChain" }, { type: "unit", controller: "enemy" }] };
  const twoModes = { modes: [{ effect: addMod }, { effect: { op: "winGame" }, targeting: pickUnit }] };
  call(cast, ctx());
  call(cast, ctx(), (s) => {
    seat(s).banished = ["t-spell"];
    s.cards["t-spell"].abilities = [{ kind: "entryReplacement", enterAt: "baronPit" }];
  });
  call(cast, ctx(), toCast({}));
  call(cast, ctx({ answer: ["stale"] }), toCast({}));
  call(cast, ctx(), toCast({ banishThis: true }));
  call(cast, ctx(), toCast({}, { showdown: { battlefieldId: "bf-a", attacker: "p1", focus: "p1", consecutivePasses: 0 } }));
  call(cast, ctx(), toCast({ targeting: pickUnit }));
  call(cast, ctx(), toCast({ targeting: pickTwo }));
  call({ ...cast, chosen: ["e1"] }, ctx({ answer: ["u2"] }), toCast({ targeting: pickTwo }));
  call(cast, ctx({ answer: ["e2"] }), toCast({ targeting: pickUnit }));
  call(cast, ctx(), toCast({ targeting: pickUnit }, { permanents: {} }));
  call(cast, ctx(), toCast({ targeting: { filters: [{ type: "unit", controller: "enemy", maxMight: 1 }] } }));
  call(cast, ctx(), toCast(twoModes));
  call(cast, ctx({ answer: ["Mode 2"] }), toCast(twoModes));
  call(cast, ctx({ answer: ["Mode 9"] }), toCast(twoModes));
  call({ ...cast, mode: 1 }, ctx(), toCast(twoModes));
  call({ ...cast, mode: 0 }, ctx(), toCast(twoModes));
  call({ ...cast, mode: 1 }, ctx({ answer: ["e2"] }), toCast(twoModes));
  call(cast, ctx(), toCast({ modes: [{ effect: addMod }] }));
  call({ ...cast, chosen: ["d-spell", "e2"] }, ctx(), toCast({ targeting: onSpell }, { chain: [spellItem("d-spell", "p2", [])] }));
  call({ ...cast, chosen: ["none"] }, ctx(), toCast({ targeting: { filters: [{ type: "unit", controller: "enemy", optional: true }] } }));
  call(cast, ctx(), (s) => {
    toCast({})(s);
    seat(s).runePool = emptyPool;
  });
  call(cast, ctx(), (s) => {
    toCast({})(s);
    s.playedThisTurn = { p2: ["oh1"], p1: ["h1"] };
  });
  // readySelf, payLegendCost
  call({ op: "readySelf" }, ctx({ sourceId: "u3", targets: ["e1"] }));
  call({ op: "readySelf" }, ctx({ sourceId: "leg1" }));
  call({ op: "readySelf" }, ctx({ sourceId: "leg1" }), (s) => (seat(s).legendExhausted = true));
  call({ op: "readySelf" }, ctx({ sourceId: "oleg" }));
  call({ op: "payLegendCost", cost: ONE }, ctx({ sourceId: "leg1" }));
  call({ op: "payLegendCost", cost: ONE }, ctx({ sourceId: "leg1" }), (s) => (seat(s).runePool = pool(3)));
  call({ op: "payLegendCost", cost: ONE }, ctx({ sourceId: "leg1" }), (s) => {
    seat(s).runePool = pool(3);
    s.showdown = { battlefieldId: "bf-a", attacker: "p1", focus: "p1", consecutivePasses: 0 };
  });
  // killToGiveMight
  const ktgm = { op: "killToGiveMight", killIndex: 0, targetIndex: 1, duration: "thisTurn" };
  for (const targets of [[], ["gone", "u1"], ["e2", "u1"]]) call(ktgm, ctx({ targets }));
  call(ktgm, ctx({ targets: ["e1", "u1"] }), mordekaiser);
  call({ ...ktgm, replacementAsked: true }, ctx({ targets: ["e1", "u1"], answer: ["none"] }), mordekaiser);
  call(ktgm, ctx({ targets: ["u1", "u1"] }));
  // attachGear, stealGear, detachNamedFromSource, detachOneFrom
  const attach = { op: "attachGear", gearIndex: 0, unitIndex: 1 };
  for (const targets of [[], ["g2"], ["g2", "u2"]]) call(attach, ctx({ targets }));
  call(attach, ctx({ targets: ["g2", "u2"], answer: ["stale"] }));
  const steal = { op: "stealGear", targetIndex: 0 };
  const theirGear = (s: Json): void => {
    s.permanents.g3 = unit("g3", "p2", base("p2"));
    s.permanents.g2.controller = "p2";
    s.permanents.g2.attachedTo = "e1";
    s.permanents.g2.location = at("bf-a");
  };
  for (const targets of [[], ["gone"], ["e1"], ["g3"], ["g2"], ["g1"]]) call(steal, ctx({ targets }), theirGear);
  call(steal, ctx({ targets: ["g3"], sourceId: "gone" }), theirGear);
  call(steal, ctx({ targets: ["g2"], answer: ["stale"] }), theirGear);
  call({ op: "detachNamedFromSource", name: "g1" });
  call({ op: "detachNamedFromSource", name: "g9" });
  call({ op: "detachNamedFromSource", name: "g1" }, ctx({ sourceId: "u2" }));
  const detach = { op: "detachOneFrom", targetIndex: 0 };
  for (const targets of [[], ["u2"], ["u1"]]) call(detach, ctx({ targets }));
  const twoGear = (s: Json): void => {
    s.permanents.g2.attachedTo = "u1";
    s.permanents.g2.location = at("bf-a");
    s.permanents.g3 = unit("g3", "p1", at("bf-a"), { attachedTo: "u1" });
  };
  call(detach, ctx({ targets: ["u1"] }), twoGear);
  call(detach, ctx({ targets: ["u1"], answer: ["stale"] }), twoGear);
  // eachOpponentChooses, opponentChose
  const options = [{ name: "Win", effect: { op: "winGame" } }, { name: "Mod", effect: addMod }, { name: "Ask", effect: asking }];
  call({ op: "eachOpponentChooses", options });
  call({ op: "eachOpponentChooses", options }, ctx(), three);
  call({ op: "eachOpponentChooses", options }, ctx(), alone);
  call({ op: "eachOpponentChooses", options }, ctx({ answer: ["stale"] }));
  for (const answer of [undefined, ["Mod"], ["nope"], ["Ask"], ["Win"]]) {
    call({ op: "opponentChose", options, chooser: "p2", rest: [] }, answerOr(answer));
    call({ op: "opponentChose", options, chooser: "p2", rest: ["p3"] }, answerOr(answer), three);
    call({ op: "opponentChose", options, chooser: "p2", rest: ["p3", "p4"] }, answerOr(answer), three);
  }
  // onSource
  call({ op: "onSource", effect: readied }, ctx({ sourceId: "u3", targets: ["e1"] }));
  call({ op: "onSource", effect: asking });
  call({ op: "onSource", effect: { op: "onSource", effect: asking } });
  call({ op: "onSource", effect: addMod }, ctx({ sourceId: "gone" }));
  // payXEnergyAddPower, takeXEnergyAddPower
  call({ op: "payXEnergyAddPower" });
  call({ op: "payXEnergyAddPower" }, ctx(), (s) => {
    seat(s).runes = [];
  });
  call({ op: "payXEnergyAddPower" }, ctx(), (s) => (seat(s).runePool = pool(2)));
  const takeX = { op: "takeXEnergyAddPower", most: 4 };
  const twoInPool = (s: Json): void => {
    seat(s).runePool = pool(2);
  };
  for (const answer of [undefined, ["0"], ["-1"], ["1.5"], ["x"], ["1"], ["2"], ["3"], ["4"], ["5"], [" 2 "], ["0x2"], ["1e0"], ["Infinity"]]) call(takeX, answerOr(answer), twoInPool);
  call(takeX, ctx({ answer: ["2"] }));
  call(takeX, ctx({ answer: ["1"] }), (s) => {
    seat(s).runePool = { buckets: [{ restriction: { kind: "onlyCardType", cardType: "unit" }, energy: 4, power: {}, universalPower: 0 }] };
  });
  // playUnitFromHandTo, takeHandPlay, placeHandPlay, payHandPlayExtra, playExtraAnswered
  call({ op: "playUnitFromHandTo", reduceEnergy: 1 });
  call({ op: "playUnitFromHandTo", reduceEnergy: 1 }, ctx(), ownsA);
  call({ op: "playUnitFromHandTo", reduceEnergy: 1 }, ctx(), both(ownsA, unplayable("h1")));
  const thp = { op: "takeHandPlay", legal: ["h1", "h2"], reduceEnergy: 1 };
  for (const answer of [undefined, ["none"], ["d-unit"], ["h1"]]) call(thp, answerOr(answer), ownsA);
  call(thp, ctx({ answer: ["h1"] }));
  call(thp, ctx({ answer: ["h1"] }), ownsBoth);
  call(thp, ctx({ answer: ["h1"] }), (s) => {
    ownsA(s);
    seat(s).hand = ["h2"];
  });
  call(thp, ctx({ answer: ["h1"] }), both(ownsA, extraCost("h1")));
  const phpy = { op: "placeHandPlay", cardId: "h1", legal: ["bf-a", "bf-b"], reduceEnergy: 1 };
  for (const answer of [undefined, ["p1"], ["bf-a"], ["bf-b"]]) call(phpy, answerOr(answer), ownsBoth);
  call(phpy, ctx({ answer: ["bf-a"] }), (s) => {
    ownsBoth(s);
    seat(s).hand = [];
  });
  call({ ...phpy, legal: ["nope"] }, ctx({ answer: ["nope"] }), ownsBoth);
  call(phpy, ctx({ answer: ["bf-a"] }), both(ownsBoth, extraCost("h1")));
  const pricedH1 = (s: Json): void => {
    ownsA(s);
    s.cards.h1.cost = { energy: 2, power: {}, anyPower: 0 };
    seat(s).runePool = pool(2);
  };
  call(phpy, ctx({ answer: ["bf-a"] }), pricedH1);
  const phe = { op: "payHandPlayExtra", cardId: "h1", battlefieldId: "bf-a", reduceEnergy: 0 };
  call(phe, ctx(), ownsA);
  call(phe, ctx({ answer: ["skip"] }), ownsA);
  call(phe, ctx({ answer: ["pay"] }), both(ownsA, extraCost("h1")));
  call(phe, ctx({ answer: ["pay"] }), both(ownsA, extraCost("h1"), (s) => (seat(s).runePool = pool(2))));
  call(phe, ctx({ answer: ["pay"] }), (s) => (seat(s).hand = []));
  const pea = { op: "playExtraAnswered", cardId: "h1", then: addMod };
  for (const answer of [undefined, ["pay"], ["skip"]]) call(pea, answerOr(answer));
  call({ ...pea, answer: ["p1"] }, ctx({ answer: ["pay"], playExtras: { other: false } }));
  call({ ...pea, then: asking, answer: [] }, ctx({ answer: ["skip"] }));
  // lendKeywordsAndMight
  const lend = { op: "lendKeywordsAndMight", targetIndex: 0, duration: "thisTurn" };
  for (const targets of [[], ["gone"], ["u2"]]) call(lend, ctx({ targets }));
  call(lend, ctx({ targets: ["u2"], sourceId: "gone" }));
  call(lend, ctx({ targets: ["u2"] }), (s) => {
    s.cards.u1.keywords = ["assault", "ganking", "shield", "hunt", "deflect", "disarm"];
    s.cards.u1.assault = 2;
    s.cards.u1.shield = 1;
    s.cards.u1.hunt = 3;
    s.cards.u1.deflect = 1;
    s.cards.u1.disarm = 4;
  });
  // dancingGrenade, grenadeAgain
  const grenade = { op: "dancingGrenade", amount: 2, targetIndex: 0 };
  for (const targets of [[], ["gone"], ["e2"], ["u2"]]) call(grenade, ctx({ sourceId: "h2", targets }));
  call(grenade, ctx({ sourceId: "h2", targets: ["e2"] }), (s) => (seat(s, "p2").runes = []));
  call({ ...grenade, again: true }, ctx({ sourceId: "h2", targets: ["e2"] }), (s) => (s.triggeredThisTurn["grenadeHits:h2"] = 2));
  call(grenade, ctx({ sourceId: "h2", targets: ["e2"] }), (s) => (s.triggeredThisTurn["grenadeHits:h2"] = 2));
  call({ ...grenade, amount: 0 }, ctx({ sourceId: "h2", targets: ["e2"] }));
  // The damage stops to ask (R372): counted as a hit, and the offer rides behind the answer.
  const orderedDamage = (s: Json): void => {
    s.damageReplacements = [
      { id: "dr1", sourceId: "u1", from: "any", op: { kind: "scale", factor: 2 }, duration: "thisTurn" },
      { id: "dr2", sourceId: "u2", from: "any", op: { kind: "scale", factor: 2 }, duration: "thisTurn" },
    ];
  };
  call(grenade, ctx({ sourceId: "h2", targets: ["e2"] }), orderedDamage);
  call({ ...grenade, again: true }, ctx({ sourceId: "h2", targets: ["e2"] }), both(orderedDamage, (s) => (s.triggeredThisTurn["grenadeHits:h2"] = 1)));
  // The loop of `eachUnitHere` keeps no pause: a unit whose damage stops to ask takes none (port/MISMATCHES.md).
  call({ op: "eachUnitHere", effect: { op: "dealDamage", amount: 2, targetIndex: 0 }, controller: "enemy" }, ctx(), orderedDamage);
  const again = { op: "grenadeAgain", amount: 2, player: "p2", legal: [] };
  const p2Runes = (s: Json): void => {
    seat(s, "p2").runes = ["r-calm"];
  };
  call(again, ctx({ sourceId: "h2" }));
  call(again, ctx({ sourceId: "h2" }), p2Runes);
  call(again, ctx({ sourceId: "h2" }), (s) => (seat(s, "p2").runePool = pool(0, 1)));
  call({ ...again, player: "p4" }, ctx({ sourceId: "h2" }));
  call(again, ctx({ sourceId: "h2" }), both(p2Runes, unplayable("h2")));
  const offered = { ...again, legal: ["e1", "u2"] };
  const anyTwo = (s: Json): void => {
    seat(s, "p2").runePool = pool(0, 2);
  };
  for (const answer of [undefined, ["none"], ["gone"], ["e1"], ["u2"]]) call(offered, answerOr(answer, { sourceId: "h2" }), anyTwo);
  call({ ...offered, legal: ["gone"] }, ctx({ sourceId: "h2", answer: ["gone"] }), anyTwo);
  call(offered, ctx({ sourceId: "h2", answer: ["e1"] }));
  call(offered, ctx({ sourceId: "h2", answer: ["u2"] }), both(anyTwo, (s) => {
    s.cards.u2.keywords = ["deflect"];
    s.cards.u2.deflect = 1;
  }));
  call(offered, ctx({ sourceId: "h2", answer: ["u2"] }), both(anyTwo, (s) => {
    s.cards.u2.keywords = ["deflect"];
    s.cards.u2.deflect = 2;
  }));
  call(offered, ctx({ sourceId: "h2", answer: ["e1"] }), both(anyTwo, (s) => (s.playedThisTurn = { p1: ["h1"] })));
  // seq
  call({ op: "seq", steps: [] });
  call({ op: "seq", steps: [addMod, addMod] });
  call({ op: "seq", steps: [asking] });
  call({ op: "seq", steps: [addMod, asking] });
  call({ op: "seq", steps: [asking, addMod, { op: "winGame" }] });
  call({ op: "seq", steps: [addMod, asking, addMod] });
  call({ op: "seq", steps: [{ op: "seq", steps: [asking, addMod] }, addMod] });
  call({ op: "seq", steps: [{ op: "seq", steps: [asking, addMod] }] });
  call({ op: "seq", steps: [readied, { op: "winGame" }] }, ctx({ targets: ["u3"] }));
  // putFromHandOnDeck, putChosenOnDeck, placeOnDeck
  call({ op: "putFromHandOnDeck" });
  call({ op: "putFromHandOnDeck" }, ctx(), (s) => (seat(s).hand = []));
  for (const answer of [undefined, ["none"], ["h1"], ["oh1"]]) call({ op: "putChosenOnDeck", legal: ["h1", "oh1"] }, answerOr(answer));
  for (const answer of [undefined, ["top"], ["bottom"], ["sideways"]]) call({ op: "placeOnDeck", cardId: "h1" }, answerOr(answer));
  call({ op: "placeOnDeck", cardId: "oh1" }, ctx({ answer: ["top"] }));
  // moveFriendlyTokensHere
  const tokens = (s: Json): void => {
    s.cards["token-a-1"] = card("token-a-1", "unit", { isToken: true, might: 1 });
    s.cards["token-a-2"] = card("token-a-2", "unit", { isToken: true, might: 1 });
    s.cards["token-b-3"] = card("token-b-3", "unit", { isToken: true, might: 1 });
    s.permanents["token-a-1"] = unit("token-a-1", "p1", base("p1"));
    s.permanents["token-a-2"] = unit("token-a-2", "p1", at("bf-a"));
    s.permanents["token-b-3"] = unit("token-b-3", "p2", base("p2"));
    s.tokensCreated = 4;
  };
  call({ op: "moveFriendlyTokensHere" });
  call({ op: "moveFriendlyTokensHere" }, ctx(), tokens);
  call({ op: "moveFriendlyTokensHere" }, ctx({ sourceId: "u3" }), tokens);
  call({ op: "moveFriendlyTokensHere" }, ctx({ sourceId: "gone", sourceLocation: at("bf-b") }), tokens);
  call({ op: "moveFriendlyTokensHere" }, ctx({ sourceId: "gone" }), tokens);
  // mayPayThen, paidThen
  const mpt = { op: "mayPayThen", cost: ONE, then: addMod };
  call(mpt, ctx({ targets: ["e1"] }));
  call({ ...mpt, onNewestToken: true }, ctx({ targets: ["e1"] }));
  call({ ...mpt, onNewestToken: true }, ctx({ targets: ["e1"] }), (s) => {
    tokens(s);
    s.tokensCreated = 3;
  });
  call({ ...mpt, onNewestToken: true }, ctx({ targets: ["e1"] }), (s) => {
    tokens(s);
    s.tokensCreated = 4;
    s.cards["token-b-3"].isToken = undefined;
  });
  const paid = { op: "paidThen", cost: ONE, then: addMod, targets: ["e1"] };
  for (const answer of [undefined, ["none"], ["u1"]]) call(paid, answerOr(answer));
  call(paid, ctx({ answer: ["u1"] }), (s) => (seat(s).runePool = pool(2)));
  call({ ...paid, then: asking }, ctx({ answer: ["u1"] }), (s) => (seat(s).runePool = pool(2)));
  call(paid, ctx({ answer: ["u1"] }), (s) => {
    seat(s).runePool = pool(2);
    s.showdown = { battlefieldId: "bf-a", attacker: "p1", focus: "p1", consecutivePasses: 0 };
  });
  // createTokensAtChosen
  call({ op: "createTokensAtChosen", token: "gold", count: 1 });
  call({ op: "createTokensAtChosen", token: "gold", count: 2, ready: true });
  // grantPlayerTrigger
  const trig = { kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: addMod };
  call({ op: "grantPlayerTrigger", ability: trig, duration: "thisTurn" });
  call({ op: "grantPlayerTrigger", ability: trig, duration: "permanent", times: 2 });
  const granted = (s: Json): void => {
    s.modifiers = [
      { id: "playerTrigger-0-u1", targetId: "p1", modification: { layer: "ability", op: "playerTrigger", ability: trig, sourceId: "u1" }, duration: "thisTurn" },
      { id: "keep", targetId: "u2", modification: { layer: "trait", op: "addTag", tag: "Keep" }, duration: "permanent" },
      { id: "playerTrigger-2-u2", targetId: "p1", modification: { layer: "ability", op: "playerTrigger", ability: trig, sourceId: "u2" }, duration: "thisTurn" },
    ];
  };
  call({ op: "grantPlayerTrigger", ability: trig, duration: "thisTurn" }, ctx(), granted);
  call({ op: "grantPlayerTrigger", ability: trig, duration: "thisTurn", times: 1 }, ctx(), granted);
}
