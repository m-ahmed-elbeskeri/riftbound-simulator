/**
 * The oracle's answers for the abilities-core part of the Rust port
 * (`abilities.rs`, `state.rs`): `fixture.json` beside this file, read by
 * `oracle.rs` (a test module of `abilities.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--cards port/cards.json] [--out <fixture.json>]
 *
 * Most of what is tested is internal to `engine/src/abilities.ts`, so the
 * engine (not ui/demo/server) is copied to a temporary directory and the copy
 * of `abilities.ts` gets one more line exporting its helpers. Nothing in
 * `engine/` is changed.
 *
 * Each case is `{ f, s, a, r }`: the function, the golden state it runs on
 * (an index into `states`, or -1), its arguments as JSON (`undefined` is
 * `null`), and the result. A `GameState` in a result is written as
 * `{ "$diff": { changed, removed } }` against the input state, top-level
 * fields only; a throw is `{ "$throws": message }`. Results over the whole
 * card pool (`modeOf`, `shiftTargets`, `withCount`) are one FNV-1a hash per
 * card of the sorted-key JSON (`h`).
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, appendFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? fallback : argv[at + 1]!;
};
const goldenDir = resolve(opt("golden", "port/golden"));
const engineDir = resolve(opt("engine", "engine/src"));
const cardsFile = resolve(opt("cards", "port/cards.json"));
const outFile = resolve(opt("out", join(import.meta.dirname, "fixture.json")));

// ---- the engine, with abilities.ts's helpers exported --------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
appendFileSync(
  join(tmp, "abilities.ts"),
  `\nexport { tokenSwapFor, extraTokenCopies, dealAfterReplacement, markSpellKill, dealt, resolveDomain, withPool, chosenOpponent, eachInTurn, deckRevealPeek, powerPips, trashCandidates, returnToOwners, recycleOutOfTrash, purposeOfSource, poolEnergyPayable, energyPayable, controlledPlaysFor, askPlayExtra, extraChosen, payChosenExtra, offerHandPlay, playOutOfHand, recycleRevealedRest, playOutOfTrash, payMoveTax, moveTaxOwed, arrivedAt, contestOnArrival, withCount, keepOneEach, deathQuestion, killTakingFirst, harmReplaced, namedTrashBonus, bonusDamageFor, bonusDamageAt, extraMinusMightFor, passiveAmount, anyPowerAvailable, payAnyPower };\n`,
);
const A: any = await import(pathToFileURL(join(tmp, "abilities.ts")).href);
const S: any = await import(pathToFileURL(join(tmp, "state.ts")).href);

// ---- the states ---------------------------------------------------------------------
type Json = any;
const all: Json[] = [];
for (const file of readdirSync(goldenDir).sort()) {
  if (!file.endsWith(".jsonl")) continue;
  for (const line of readFileSync(join(goldenDir, file), "utf8").split("\n")) {
    if (!line.startsWith('{"type":"state"')) continue;
    all.push(JSON.parse(line).state);
  }
}
const size = (s: Json) => JSON.stringify(s).length;
const anyCard = (s: Json, test: (card: Json) => boolean) => Object.values(s.cards).some((c: any) => test(c));
const hasPassive = (op: string) => (s: Json) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "passive" && a.modification.op === op));
const features: Record<string, (s: Json) => boolean> = {
  becomeUnit: (s) => s.modifiers.some((m: any) => m.modification.op === "becomeUnit"),
  addedLegends: (s) => Object.values(s.players).some((p: any) => (p.addedLegends ?? []).length > 0),
  legendStatus: (s) => Object.values(s.players).some((p: any) => p.legendExhausted !== undefined || p.legendEmpowered !== undefined),
  multi: (s) => s.turnOrder.length > 2,
  gold: (s) => anyCard(s, (c) => c.isToken === true && c.name === "Gold"),
  moveTax: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "moveTax")),
  tokenSwap: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "tokenSwap" || a.kind === "extraToken")),
  peek: hasPassive("peekDeckReveals"),
  goldExtra: hasPassive("goldExtraEnergy"),
  bonusDamage: hasPassive("bonusDamage"),
  extraMinusMight: hasPassive("extraMinusMight"),
  harm: hasPassive("harmBecomesPump"),
  revealedFromDeck: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "triggered" && a.trigger.on === "revealedFromDeck")),
  leftBoard: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "triggered" && a.trigger.on === "leftBoard")),
  attachedBonus: (s) => Object.values(s.permanents).some((p: any) => p.attachedTo !== undefined && s.cards[p.cardId]?.attachment?.bonusDamage !== undefined),
  trash: (s) => Object.values(s.players).filter((p: any) => p.trash.length > 0).length > 1,
  pool: (s) => Object.values(s.players).some((p: any) => p.runePool.buckets.some((b: any) => b.energy > 0 || b.universalPower > 0 || Object.keys(b.power).length > 0)),
  showdown: (s) => s.showdown !== null,
  battlefields: (s) => Object.values(s.battlefields).some((b: any) => b.controller !== null) && s.battlefieldOrder.length > 1,
  playedThisTurn: (s) => Object.values(s.playedThisTurn).some((l: any) => l.length > 0),
  modes: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.modes !== undefined)),
};
const chosen = new Set<number>();
const bySize = all.map((s, i) => [i, size(s)] as const).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
for (const [, test] of Object.entries(features)) {
  let taken = 0;
  for (const [i] of bySize) {
    if (taken >= 3) break;
    if (test(all[i])) {
      chosen.add(i);
      taken += 1;
    }
  }
}
// A spread of ordinary ones too.
for (let i = 0; i < all.length; i += Math.floor(all.length / 12)) if (size(all[i]) < 20000) chosen.add(i);
const states: Json[] = [...chosen].sort((a, b) => a - b).map((i) => all[i]);
const clone = (v: Json): Json => JSON.parse(JSON.stringify(v));

// ---- encoding results ---------------------------------------------------------------
const isState = (v: Json) => v !== null && typeof v === "object" && "turnOrder" in v && "permanents" in v && "chain" in v;
function diff(before: Json, after: Json): Json {
  const changed: Json = {};
  const removed: string[] = [];
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changed[key] = after[key];
  }
  for (const key of Object.keys(before)) if (!(key in after) || after[key] === undefined) removed.push(key);
  return { $diff: { changed, removed } };
}
function encode(result: Json, input: Json | undefined): Json {
  if (result === undefined) return null;
  if (input !== undefined && isState(result)) return diff(input, result);
  if (input !== undefined && result !== null && typeof result === "object" && !Array.isArray(result) && isState(result.state)) {
    return { ...result, state: diff(input, result.state) };
  }
  return result;
}

// Each function runs on a few states, those showing what it reads first, so
// the fixture stays small: [how many states, the features to prefer].
const budget: Record<string, [number, string[]]> = {
  seatOf: [5, ["multi"]],
  legendsOf: [6, ["addedLegends"]],
  nextInTurnOrder: [5, ["multi"]],
  opponentsOf: [5, ["multi"]],
  turnOrderFrom: [5, ["multi"]],
  playedBy: [5, ["playedThisTurn"]],
  permanentsControlledBy: [8, ["becomeUnit", "battlefields"]],
  legendSeat: [8, ["addedLegends", "legendStatus"]],
  legendExhausted: [8, ["addedLegends", "legendStatus"]],
  legendEmpowered: [8, ["addedLegends", "legendStatus"]],
  withLegendStatus: [6, ["addedLegends", "legendStatus"]],
  isSeated: [4, ["multi"]],
  ownerOf: [8, ["battlefields"]],
  permanentsAt: [8, ["battlefields"]],
  tokenSwapFor: [6, ["tokenSwap"]],
  extraTokenCopies: [6, ["tokenSwap"]],
  dealAfterReplacement: [8, ["harm", "bonusDamage"]],
  markSpellKill: [8, []],
  dealt: [6, []],
  bonusDamageAt: [8, ["bonusDamage"]],
  passiveAmount: [8, ["bonusDamage", "extraMinusMight"]],
  harmReplaced: [6, ["harm"]],
  resolveDomain: [3, []],
  withPool: [3, ["multi"]],
  chosenOpponent: [5, ["multi"]],
  leftBoardEvents: [8, ["leftBoard"]],
  eachInTurn: [3, ["multi"]],
  execute: [3, []],
  revealedFromDeck: [6, ["revealedFromDeck"]],
  deckRevealPeek: [5, ["peek"]],
  trashCandidates: [8, ["trash"]],
  recycleOutOfTrash: [5, ["trash"]],
  recycleRevealedRest: [5, []],
  poolEnergyPayable: [8, ["pool"]],
  energyPayable: [6, ["pool"]],
  controlledPlaysFor: [5, ["battlefields"]],
  extraMinusMightFor: [5, ["extraMinusMight"]],
  anyPowerAvailable: [6, ["pool"]],
  payAnyPower: [6, ["pool"]],
  bonusDamageFor: [8, ["bonusDamage", "attachedBonus"]],
  keepOneEach: [6, ["multi"]],
  payMoveTax: [6, ["moveTax"]],
  moveTaxOwed: [6, ["moveTax"]],
  contestOnArrival: [5, ["battlefields"]],
  playOutOfHand: [5, []],
  playOutOfTrash: [5, ["trash"]],
  offerHandPlay: [5, []],
  returnToOwners: [6, ["trash"]],
  purposeOfSource: [4, ["showdown"]],
  askPlayExtra: [5, []],
  extraChosen: [2, []],
  payChosenExtra: [5, []],
  endUnitGearsOf: [6, ["becomeUnit"]],
  deathQuestion: [8, []],
  killTakingFirst: [6, []],
  goldBonus: [6, ["gold", "goldExtra"]],
  namedTrashBonus: [6, ["trash"]],
};
const allowed: Record<string, Set<number>> = {};
for (const [f, [count, prefer]] of Object.entries(budget)) {
  const order = states.map((_, i) => i);
  const score = (i: number) => (prefer.some((name) => features[name]!(states[i])) ? 0 : 1);
  order.sort((a, b) => score(a) - score(b) || a - b);
  allowed[f] = new Set(order.slice(0, count));
}

const cases: Json[] = [];
function run(f: string, s: number, args: Json[], call: () => Json): void {
  if (s >= 0) {
    if (allowed[f] === undefined) throw new Error(`no budget for ${f}`);
    if (!allowed[f]!.has(s)) return;
  }
  const input = s >= 0 ? states[s] : undefined;
  let r: Json;
  try {
    r = encode(call(), input);
  } catch (error) {
    r = { $throws: (error as Error).message };
  }
  // Arguments as JSON, `undefined` as null (a sparse slot is not JSON).
  cases.push({ f, s, a: args.map((a) => (a === undefined ? null : a)), r: JSON.parse(JSON.stringify(r ?? null)) });
}

// ---- per-state cases ----------------------------------------------------------------
const SEATS = ["p1", "p2", "p3", "p4"];
const ctx = (controller: string, sourceId: string, extra: Json = {}) => ({ controller, sourceId, targets: [], ...extra });
const revealEffects: Json[] = [
  { op: "reveal", from: "mainDeck", count: 1 },
  { op: "reveal", from: "mainDeck", count: 2, targetIndex: 0 },
  { op: "reveal", from: "mainDeck", targetIndex: 1 },
  { op: "reveal", from: "hand" },
  { op: "revealTopsLowestDraws" },
  { op: "revealTopAgainstGuess" },
  { op: "revealTopAgainstGuess", guess: "unit" },
  { op: "revealBanishPlay", count: 1, look: true },
  { op: "revealBanishPlay", count: 2 },
  { op: "revealUntilUnitPlay" },
  { op: "revealPlayUnitHere", count: 1 },
  { op: "addEnergy", amount: 1 },
];
const trashFilters: Json[] = [
  {},
  { anyTrash: true },
  { cardType: "unit" },
  { cardType: "spell", orCardType: "gear" },
  { keyword: "action", anyTrash: true },
  { tags: ["Bird", "Poro", "Yordle", "Mech"] },
];

states.forEach((state, s) => {
  const st = () => clone(state);
  const seats: string[] = state.turnOrder;
  const p0 = seats[0];
  const permIds = Object.keys(state.permanents);
  const cardIds = Object.keys(state.cards);
  const legendIds = seats.flatMap((p) => S.legendsOf(state, p));
  const spells = cardIds.filter((id) => state.cards[id].type === "spell" && state.permanents[id] === undefined);
  const spell = spells[0] ?? cardIds[0] ?? "missing";
  const firstPerm = permIds[0];

  // state.ts
  for (const p of SEATS) {
    run("seatOf", s, [p], () => S.seatOf(st(), p));
    run("legendsOf", s, [p], () => S.legendsOf(st(), p));
    run("nextInTurnOrder", s, [p], () => S.nextInTurnOrder(st(), p));
    run("opponentsOf", s, [p], () => S.opponentsOf(st(), p));
    run("turnOrderFrom", s, [p], () => S.turnOrderFrom(st(), p));
  }
  for (const p of seats) {
    run("playedBy", s, [p], () => S.playedBy(st(), p));
    run("permanentsControlledBy", s, [p], () => S.permanentsControlledBy(st(), p));
  }
  for (const id of [undefined, ...legendIds, firstPerm ?? "missing"]) run("legendSeat", s, [id], () => S.legendSeat(st(), id));
  for (const id of [...legendIds, firstPerm ?? "missing"]) {
    run("legendExhausted", s, [id], () => S.legendExhausted(st(), id));
    run("legendEmpowered", s, [id], () => S.legendEmpowered(st(), id));
    for (const status of [{ exhausted: true }, { empowered: true }, { exhausted: false, empowered: false }, {}]) {
      run("withLegendStatus", s, [id, status], () => S.withLegendStatus(st(), id, status));
    }
  }
  for (const id of ["p1", "p2", "p3", "p4", "x", undefined, cardIds[0]]) run("isSeated", s, [id], () => S.isSeated(st(), id));
  for (const id of permIds.slice(0, 4)) run("ownerOf", s, [id], () => S.ownerOf(st().permanents[id]));
  const places = [...seats.map((p) => ({ kind: "base", player: p })), ...state.battlefieldOrder.map((id: string) => ({ kind: "battlefield", id }))];
  for (const place of places) run("permanentsAt", s, [place], () => S.permanentsAt(st(), place));

  // abilities.ts, 3144-3593
  for (const p of seats) {
    run("tokenSwapFor", s, [p], () => A.tokenSwapFor(st(), p));
    for (const kind of ["recruit", "gold"]) run("extraTokenCopies", s, [p, kind], () => A.extraTokenCopies(st(), p, kind));
  }
  for (const target of permIds.slice(0, 3)) {
    const c = ctx(p0, spell, { targets: [target] });
    for (const order of [undefined, []]) run("dealAfterReplacement", s, [target, 2, c, order], () => A.dealAfterReplacement(st(), target, 2, c, order));
    for (const source of [spell, target]) {
      const k = ctx(p0, source);
      run("markSpellKill", s, [target, k, 5], () => A.markSpellKill(st(), target, k, 5));
    }
    for (const amount of [0, 2]) {
      const replaced = { amount, events: [{ type: "damageDealt", playerId: p0, cardId: target, amount: 1 }].slice(0, amount) };
      run("dealt", s, [target, replaced, target, c], () => {
        const base = st();
        return A.dealt(base, base.permanents[target], replaced, target, c);
      });
    }
    run("bonusDamageAt", s, [target], () => A.bonusDamageAt(st(), target));
    for (const op of ["bonusDamage", "extraMinusMight"]) {
      for (const dealer of [undefined, target, spell]) {
        run("passiveAmount", s, [target, op, dealer], () => {
          const base = st();
          return A.passiveAmount(base, base.permanents[target], op, dealer);
        });
      }
    }
    for (const sourceIsTarget of [false, true]) {
      const c2 = ctx(p0, sourceIsTarget ? target : spell, { targets: [target] });
      run("harmReplaced", s, [target, c2], () => A.harmReplaced(st(), target, c2));
    }
    run("harmReplaced", s, [target, ctx(p0, spell)], () => A.harmReplaced(st(), target, ctx(p0, spell)));
  }
  for (const domain of ["fury", "calm", "mind", "body", "chaos", "order", "any", "selfDomain"]) {
    for (const source of [...cardIds.slice(0, 4), "missing"]) {
      const c = ctx(p0, source);
      run("resolveDomain", s, [domain, c], () => A.resolveDomain(st(), domain, c));
    }
  }
  const pool = { buckets: [{ restriction: null, energy: 1, power: { fury: 1 }, universalPower: 0 }] };
  for (const p of SEATS) run("withPool", s, [p, pool], () => A.withPool(st(), p, () => clone(pool)));
  for (const p of seats) {
    const c = ctx(p, spell, { targets: ["p2", "p1", "x", "p3"] });
    for (const index of [undefined, 0, 1, 2, 3, 7]) run("chosenOpponent", s, [c, index], () => A.chosenOpponent(st(), c, index));
  }
  for (const gone of permIds.slice(0, 4)) {
    for (const already of [[], [{ type: "leftBoard", playerId: p0, cardId: gone, location: state.permanents[gone].location, abilities: [] }]]) {
      run("leftBoardEvents", s, [gone, already], () => {
        const before = st();
        const after = clone(before);
        delete after.permanents[gone];
        return A.leftBoardEvents(before, after, already);
      });
    }
  }
  run("leftBoardEvents", s, [null, []], () => {
    const before = st();
    return A.leftBoardEvents(before, before, []);
  });
  run("eachInTurn", s, [{ op: "addEnergy", amount: 1 }, ctx(p0, spell, { targets: ["t1"] }), seats, 1], () =>
    A.eachInTurn(st(), { op: "addEnergy", amount: 1 }, ctx(p0, spell, { targets: ["t1"] }), seats, 1),
  );
  run("execute", s, [{ op: "addEnergy", amount: 1 }, ctx(p0, spell)], () => A.execute(st(), { op: "addEnergy", amount: 1 }, ctx(p0, spell)));

  // abilities.ts, 12019-12846
  for (const p of seats) {
    const seat = state.players[p];
    const ids = [...seat.mainDeck.slice(0, 3), "missing", ...seat.trash.slice(0, 1)];
    run("revealedFromDeck", s, [p, ids], () => A.revealedFromDeck(st(), p, ids));
    for (const effect of revealEffects) {
      const c = ctx(p, spell, { targets: [seats[1] ?? p, "x"] });
      run("deckRevealPeek", s, [effect, c], () => A.deckRevealPeek(st(), effect, c));
    }
    const peeked = ctx(p, spell, { deckPeeked: true });
    run("deckRevealPeek", s, [revealEffects[0], peeked], () => A.deckRevealPeek(st(), revealEffects[0], peeked));
    for (const filter of trashFilters) run("trashCandidates", s, [p, filter], () => A.trashCandidates(st(), p, filter));
    for (const take of [0, 2]) {
      const ids2 = seat.trash.slice(0, take);
      run("recycleOutOfTrash", s, [p, ids2], () => A.recycleOutOfTrash(st(), p, ids2));
    }
    const revealed = [...seat.mainDeck.slice(0, 2), "missing", ...seat.mainDeck.slice(-1)];
    run("recycleRevealedRest", s, [p, revealed], () => A.recycleRevealedRest(st(), p, revealed));
    for (const purpose of [
      { kind: "activateAbility", inShowdown: false },
      { kind: "playCard", cardType: "spell", inShowdown: true },
      { kind: "hide" },
    ]) {
      run("poolEnergyPayable", s, [p, purpose], () => A.poolEnergyPayable(st().players[p].runePool, purpose));
    }
    run("energyPayable", s, [ctx(p, spell)], () => A.energyPayable(st(), ctx(p, spell)));
    for (const cardId of [...seat.hand.slice(0, 2), spell]) {
      for (const at of [undefined, ...st().battlefieldOrder.slice(0, 2)]) run("controlledPlaysFor", s, [p, cardId, at], () => A.controlledPlaysFor(st(), p, cardId, at));
    }
    run("extraMinusMightFor", s, [p], () => A.extraMinusMightFor(st(), p));
    run("anyPowerAvailable", s, [p], () => A.anyPowerAvailable(st(), p));
    for (const amount of [0, 1, 3]) run("payAnyPower", s, [p, amount], () => A.payAnyPower(st(), p, amount));
    for (const source of [undefined, firstPerm, spell]) run("bonusDamageFor", s, [p, source], () => A.bonusDamageFor(st(), p, source));
    run("keepOneEach", s, [ctx(p, spell), [], seats], () => A.keepOneEach(st(), ctx(p, spell), [], seats));
    for (const place of places) {
      if (place.kind === "battlefield") {
        run("payMoveTax", s, [place, p], () => A.payMoveTax(st(), place, p));
        run("moveTaxOwed", s, [place, p], () => A.moveTaxOwed(st(), place, p));
      } else {
        run("payMoveTax", s, [place, p], () => A.payMoveTax(st(), place, p));
        run("moveTaxOwed", s, [place, p], () => A.moveTaxOwed(st(), place, p));
      }
      run("contestOnArrival", s, [place, p], () => A.contestOnArrival(st().battlefields, place, p));
    }
    // A card no one holds: every play helper returns before pricing anything.
    const home = { kind: "base", player: p };
    run("playOutOfHand", s, ["missing", home, 0, undefined], () => A.playOutOfHand(st(), p, "missing", home, 0));
    run("playOutOfTrash", s, ["missing", home, undefined, undefined, undefined, undefined], () => A.playOutOfTrash(st(), p, "missing", home, undefined));
    for (const cardId of seat.hand.slice(0, 1)) {
      run("playOutOfHand", s, [cardId, home, 1, true], () => A.playOutOfHand(st(), p, cardId, home, 1, true));
      run("offerHandPlay", s, [ctx(p, spell), cardId, home, 1], () => A.offerHandPlay(st(), ctx(p, spell), cardId, home, 1));
    }
    for (const cardId of seat.trash.slice(0, 1)) {
      run("playOutOfTrash", s, [cardId, home, "all", "trash", 1, true], () => A.playOutOfTrash(st(), p, cardId, home, "all", "trash", 1, true));
    }
  }
  const trashed = seats.flatMap((p) => state.players[p].trash.slice(0, 3));
  run("returnToOwners", s, [[...trashed, "missing", ...trashed.slice(0, 1)]], () => A.returnToOwners(st(), [...trashed, "missing", ...trashed.slice(0, 1)]));
  for (const source of [...cardIds.slice(0, 3), "missing"]) run("purposeOfSource", s, [ctx(p0, source)], () => A.purposeOfSource(st(), ctx(p0, source)));
  for (const cardId of [...cardIds.slice(0, 2), spell]) {
    const asked = ctx(p0, spell, { playExtras: { [cardId]: false }, answer: ["x"] });
    const fresh = ctx(p0, spell, { answer: ["x"] });
    const effect = { op: "addEnergy", amount: 1 };
    run("askPlayExtra", s, [asked, effect, cardId, undefined], () => A.askPlayExtra(st(), asked, effect, cardId));
    run("askPlayExtra", s, [fresh, effect, cardId, seats[1]], () => A.askPlayExtra(st(), fresh, effect, cardId, seats[1]));
    for (const c of [fresh, ctx(p0, spell, { playExtras: { [cardId]: true } })]) {
      run("extraChosen", s, [c, cardId], () => A.extraChosen(c, cardId));
      run("payChosenExtra", s, [c, cardId, "trash", undefined], () => A.payChosenExtra(st(), c, cardId, "trash"));
    }
  }
  for (const m of state.modifiers) {
    if (m.modification.op !== "becomeUnit") continue;
    for (const except of [undefined, m.targetId]) {
      run("endUnitGearsOf", s, [m.modification.by, except], () => A.endUnitGearsOf(st(), m.modification.by, except));
    }
  }
  run("endUnitGearsOf", s, ["missing", undefined], () => A.endUnitGearsOf(st(), "missing", undefined));
  run("deathQuestion", s, [permIds, {}], () => A.deathQuestion(st(), permIds, {}));
  run("killTakingFirst", s, [permIds.slice(0, 2), {}], () => A.killTakingFirst(st(), permIds.slice(0, 2), {}));
  for (const source of [...cardIds.filter((id) => state.cards[id].isToken === true && state.cards[id].name === "Gold").slice(0, 1), spell]) {
    for (const p of seats) run("goldBonus", s, [ctx(p, source)], () => A.goldBonus(st(), ctx(p, source)));
  }
  for (const per of [undefined, 1, 2]) {
    for (const source of [...seats.flatMap((p) => state.players[p].trash.slice(0, 1)), spell, "missing"]) {
      run("namedTrashBonus", s, [per, ctx(p0, source)], () => A.namedTrashBonus(st(), per, ctx(p0, source)));
    }
  }
});

// ---- pure cases ---------------------------------------------------------------------
const locs = [
  { kind: "base", player: "p1" },
  { kind: "base", player: "p2" },
  { kind: "battlefield", id: "b1" },
  { kind: "battlefield", id: "b2" },
];
for (const a of locs) for (const b of locs) run("sameLocation", -1, [a, b], () => S.sameLocation(a, b));
const moved = [
  { type: "unitMoved", playerId: "p1", cardId: "u1", from: { kind: "base", player: "p1" }, to: { kind: "battlefield", id: "b1" } },
  { type: "unitMoved", playerId: "p1", cardId: "u2", from: { kind: "battlefield", id: "b1" }, to: { kind: "base", player: "p1" } },
  { type: "cardDrawn", playerId: "p1", cardId: "u3" },
];
for (const events of [[], moved, moved.slice(1)]) for (const id of ["b1", "b2"]) run("arrivedAt", -1, [events, id], () => A.arrivedAt(events, id));
for (const cost of [
  { energy: 2, power: {}, anyPower: 0 },
  { energy: 0, power: { fury: 1, calm: 2 }, anyPower: 1 },
  { energy: 1, power: { order: 0 }, anyPower: 3 },
]) {
  run("powerPips", -1, [cost], () => A.powerPips(cost));
}

// ---- the card pool ------------------------------------------------------------------
function canonical(v: Json): Json {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === "object") {
    const out: Json = {};
    for (const key of Object.keys(v).sort()) if (v[key] !== undefined) out[key] = canonical(v[key]);
    return out;
  }
  return v;
}
function fnv(v: Json): string {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(JSON.stringify(canonical(v ?? null)), "utf8")) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
const pool = JSON.parse(readFileSync(cardsFile, "utf8"));
const poolCases: Json[] = [];
for (const card of pool.cards) {
  const abilities: Json[] = card.abilities;
  if (!abilities.some((a) => a.effect !== undefined)) continue;
  const modes = abilities.map((a) =>
    a.effect === undefined ? null : [0, 1, 2, 5].map((i) => A.modeOf({ effect: a.effect, targeting: a.targeting, modes: a.modes }, i)),
  );
  const shifted = abilities.map((a) => (a.effect === undefined ? null : [1, 2].map((offset) => A.shiftTargets(a.effect, offset))));
  const counted = abilities.map((a) => (a.effect === undefined ? null : A.withCount(a.effect, 3)));
  poolCases.push({ card: card.id, modeOf: fnv(modes), shiftTargets: fnv(shifted), withCount: fnv(counted) });
}

// Keep only the states a case runs on, renumbered.
const used = [...new Set(cases.map((c) => c.s).filter((s) => s >= 0))].sort((a, b) => a - b);
const renumber = new Map(used.map((s, i) => [s, i]));
for (const c of cases) if (c.s >= 0) c.s = renumber.get(c.s);
const kept = used.map((s) => states[s]);
writeFileSync(outFile, JSON.stringify({ format: "abilities-core-oracle/1", states: kept, cases, pool: poolCases }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const by: Record<string, number> = {};
for (const c of cases) by[c.f] = (by[c.f] ?? 0) + 1;
console.log(`${kept.length} states, ${cases.length} cases, ${poolCases.length} pool cards -> ${outFile}`);
console.log(by);
if (!existsSync(outFile)) process.exit(1);
