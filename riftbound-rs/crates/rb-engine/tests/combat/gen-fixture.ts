/**
 * The oracle's answers for the combat part of the Rust port (`combat.rs`,
 * `showdown.rs`, `mighty.rs`, `scoring.rs`, `turn.rs`, `channel.rs`,
 * `draw.rs`, `trash.rs`): `fixture.json` beside this file, read by
 * `oracle.rs` (a test module of `combat.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--out <fixture.json>]
 *
 * Many of the functions tested are internal to their module, so the engine
 * (not ui/demo/server) is copied to a temporary directory and each copied
 * module gets one more line exporting its helpers. Nothing in `engine/` is
 * changed.
 *
 * Each case is `{ f, s, a, r }`: the function, the state it runs on (an index
 * into `states`, or -1), its arguments as JSON (`undefined` is `null`), and the
 * result. A `GameState` in a result is written as `{ "$diff": { changed,
 * removed } }` against the input state, top-level fields only; a throw is
 * `{ "$throws": message }`. A `Map` result is written as a JSON object in the
 * Map's order. Some states are variants of a golden state (damage marked, a
 * showdown opened, `mightSeen` lowered), made here so that the paths the
 * golden states never stand on are reached too; they are stored in `states`
 * like the others.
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
const outFile = resolve(opt("out", join(import.meta.dirname, "fixture.json")));

// ---- the engine, with the part's helpers exported ---------------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-combat-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
const exportsFor: Record<string, string> = {
  "combat.ts": "lethalToAnyDamageFrom, bandOf, applyDeathReplacement, killOutright, lethallyDamaged, replacementChoices, attackerRecallsAll",
  "showdown.ts": "unitsAtByController, closeShowdown, combatInProgressAt, releaseUntilLeaves",
  "mighty.ts": "currentReductions, currentMights",
  "scoring.ts": "boardVictoryScoreBonus, revealEveryFacedown",
  "turn.ts": "enterPhase, clearStuns, awaken, scoringStep, fireWhenHolds, channelTwo, skipsDrawPhase, drawOne, fireDelayed, emptyAllPools",
  "channel.ts": "extraExhaustedRunes",
};
for (const [file, names] of Object.entries(exportsFor)) appendFileSync(join(tmp, file), `\nexport { ${names} };\n`);
const load = async (file: string): Promise<any> => import(pathToFileURL(join(tmp, file)).href);
const C = await load("combat.ts");
const SD = await load("showdown.ts");
const M = await load("mighty.ts");
const SC = await load("scoring.ts");
const T = await load("turn.ts");
const CH = await load("channel.ts");
const D = await load("draw.ts");
const TR = await load("trash.ts");
const L = await load("layers.ts");
const S = await load("state.ts");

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
const clone = (v: Json): Json => JSON.parse(JSON.stringify(v));
const size = (s: Json) => JSON.stringify(s).length;
const safe = <V>(f: () => V, fallback: V): V => {
  try {
    return f();
  } catch {
    return fallback;
  }
};
const perms = (s: Json): Json[] => Object.values(s.permanents);
const units = (s: Json): Json[] => perms(s).filter((p) => safe(() => L.isUnit(s, p.cardId), false));
const unitsHere = (s: Json, bf: string): Json[] => units(s).filter((p) => p.location.kind === "battlefield" && p.location.id === bf);
const combatAt = (s: Json): string | undefined =>
  s.battlefieldOrder.find((bf: string) => new Set(unitsHere(s, bf).map((u) => u.controller)).size >= 2);
const anyCard = (s: Json, test: (card: Json) => boolean) => Object.values(s.cards).some((c: any) => test(c));
const hasPassive = (op: string) => (s: Json) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "passive" && a.modification.op === op));
const hasKeyword = (kw: string) => (s: Json) => units(s).some((u) => safe(() => L.keywordsOf(s, u.cardId).includes(kw), false));
const features: Record<string, (s: Json) => boolean> = {
  combat: (s) => combatAt(s) !== undefined,
  unitsAtBattlefield: (s) => units(s).some((u) => u.location.kind === "battlefield"),
  damaged: (s) => perms(s).some((p) => p.damage > 0),
  lethal: (s) => safe(() => C.lethallyDamaged(s).length > 0, false),
  showdown: (s) => s.showdown !== null,
  combatShowdown: (s) => s.showdown?.combat === true,
  designated: (s) => perms(s).some((p) => p.designation !== undefined),
  contested: (s) => Object.values(s.battlefields).some((b: any) => b.contestedBy !== null),
  controlled: (s) => Object.values(s.battlefields).some((b: any) => b.controller !== null),
  tank: hasKeyword("tank"),
  backline: hasKeyword("backline"),
  prevention: (s) => s.damageReplacements.some((r: Json) => r.op.kind === "prevent"),
  mightSeen: (s) => s.mightSeen !== undefined,
  reduced: (s) => safe(() => Object.keys(M.currentReductions(s)).length > 0, false),
  mightReached: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "triggered" && a.trigger.on === "mightReached")),
  delayed: (s) => s.delayed.length > 0,
  extraTurns: (s) => s.extraTurns !== undefined,
  legendExhausted: (s) => Object.values(s.players).some((p: any) => p.legendExhausted === true),
  addedLegends: (s) => Object.values(s.players).some((p: any) => (p.addedLegends ?? []).length > 0),
  exhausted: (s) => perms(s).some((p) => p.exhausted) && Object.values(s.runes).some((r: any) => r.exhausted),
  pool: (s) => Object.values(s.players).some((p: any) => p.runePool.buckets.length > 0),
  attached: (s) => perms(s).some((p) => p.attachedTo !== undefined),
  untilLeaves: (s) => s.modifiers.some((m: Json) => m.untilLeaves !== undefined),
  untilEnding: (s) => s.modifiers.some((m: Json) => m.untilEndingPhaseOf !== undefined),
  thisTurn: (s) => s.modifiers.some((m: Json) => m.duration === "thisTurn"),
  thisCombat: (s) => s.modifiers.some((m: Json) => m.duration === "thisCombat"),
  facedown: (s) => Object.keys(s.facedown).length > 0,
  tokens: (s) => perms(s).some((p) => s.cards[p.cardId]?.isToken === true),
  stunned: (s) => perms(s).some((p) => p.stunned === true),
  multi: (s) => s.turnOrder.length > 2,
  emptyDeck: (s) => Object.values(s.players).some((p: any) => p.mainDeck.length === 0),
  gearOut: (s) => perms(s).some((p) => p.location.kind === "battlefield" && s.cards[p.cardId]?.type === "gear"),
  echo: (s) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === "triggerEcho")),
  anyDamageLethal: hasPassive("anyDamageLethal"),
  ignoreTankHere: hasPassive("ignoreTankHere"),
  tieRecallsAll: hasPassive("tieRecallsAll"),
  channelExtra: hasPassive("channelExtraExhausted"),
  channelOnlyOne: hasPassive("channelOnlyOne"),
  skipDraw: hasPassive("skipDrawPhase"),
  trashToBanishment: hasPassive("trashToBanishment"),
  earlyScoreDraws: hasPassive("earlyScoreDraws"),
  victoryScoreBonus: hasPassive("victoryScoreBonus"),
  deathReplacement: (s) => perms(s).some((p) => (s.cards[p.cardId]?.abilities ?? []).some((a: any) => a.kind === "replacement")),
  beginning: (s) => s.turn.phase === "beginning",
};
const chosen = new Set<number>();
const bySize = all.map((s, i) => [i, size(s)] as const).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
for (const [, test] of Object.entries(features)) {
  let taken = 0;
  for (const [i] of bySize) {
    if (taken >= 3) break;
    if (safe(() => test(all[i]), false)) {
      chosen.add(i);
      taken += 1;
    }
  }
}
// A spread of ordinary ones too.
for (let i = 0; i < all.length; i += Math.floor(all.length / 12)) if (size(all[i]) < 20000) chosen.add(i);
const base: Json[] = [...chosen].sort((a, b) => a - b).map((i) => all[i]);

// ---- variants: the paths the golden states do not stand on ---------------------------------
const variants: Json[] = [];
for (const state of base) {
  const bf = combatAt(state) ?? state.battlefieldOrder.find((id: string) => unitsHere(state, id).length > 0);
  if (bf !== undefined) {
    // Damage marked at a battlefield: lethal on the first unit, 1 on the next,
    // by whoever else is there (R142.4.c's `damagedBy`).
    const v = clone(state);
    const here = unitsHere(v, bf);
    here.forEach((u, k) => {
      const might = safe(() => L.mightOf(v, u.cardId), 1);
      const other = v.turnOrder.find((p: string) => p !== u.controller);
      v.permanents[u.cardId] = { ...u, damage: k === 0 ? Math.max(1, might) : 1, ...(other ? { damagedBy: [other] } : {}) };
    });
    variants.push({ tag: "damaged", state: v });
    // A showdown at that battlefield, attacked by its first unit's controller.
    if (state.showdown === null) {
      const w = clone(state);
      const attacker = unitsHere(w, bf)[0].controller;
      w.showdown = { battlefieldId: bf, attacker, focus: attacker, consecutivePasses: w.turnOrder.length - 1 };
      variants.push({ tag: "showdown", state: w });
      const x = clone(w);
      x.showdown = { ...x.showdown, combat: true };
      variants.push({ tag: "combatShowdown", state: x });
      // Contested, no showdown yet: what the cleanup stages.
      const y = clone(state);
      y.battlefields[bf] = { ...y.battlefields[bf], contestedBy: attacker };
      variants.push({ tag: "contested", state: y });
    }
  }
  if (Object.keys(state.permanents).length > 0) {
    // `mightSeen` from an earlier look: every unit at 4 (so a 5 now has become
    // Mighty), the first one never seen, a departed card still remembered.
    const v = clone(state);
    const mights = safe(() => M.currentMights(v), {} as Record<string, number>);
    const ids = Object.keys(mights);
    const seen: Record<string, number> = {};
    ids.slice(1).forEach((id) => (seen[id] = 4));
    seen["departed-card"] = 2;
    v.mightSeen = seen;
    variants.push({ tag: "lowered", state: v });
  }
  // An empty Main Deck, for Burn Out.
  const e = clone(state);
  const p0 = e.turnOrder[0];
  if (e.players[p0] !== undefined) {
    e.players[p0] = { ...e.players[p0], mainDeck: [], trash: e.players[p0].trash.length > 0 ? e.players[p0].trash : [] };
    variants.push({ tag: "emptyDeck", state: e });
  }
  // A winner-to-be: the first seat at the Victory Score.
  const w = clone(state);
  if (w.players[p0] !== undefined) {
    w.players[p0] = { ...w.players[p0], points: 8 };
    variants.push({ tag: "winning", state: w });
  }
}
// Keep the variants of the smaller states, a few of each kind.
const variantStates: Json[] = [];
const kinds: Record<string, number> = {};
for (const v of variants.sort((a, b) => size(a.state) - size(b.state))) {
  if ((kinds[v.tag] ?? 0) >= 8) continue;
  kinds[v.tag] = (kinds[v.tag] ?? 0) + 1;
  variantStates.push(v.state);
}
const states: Json[] = [...base, ...variantStates];
const featureOf = (s: Json): string[] => Object.entries(features).filter(([, test]) => safe(() => test(s), false)).map(([name]) => name);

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
  if (result instanceof Map) return Object.fromEntries(result);
  if (result instanceof Set) return [...result];
  if (input !== undefined && isState(result)) return diff(input, result);
  if (input !== undefined && result !== null && typeof result === "object" && !Array.isArray(result) && isState(result.state)) {
    return { ...result, state: diff(input, result.state) };
  }
  return result;
}

// Each function runs on a few states, those showing what it reads first, so
// the fixture stays small: [how many states, the features to prefer].
const budget: Record<string, [number, string[]]> = {
  observeMight: [14, ["lowered", "mightSeen", "reduced", "mightReached"]],
  withMightSeen: [10, ["mightSeen", "reduced"]],
  currentReductions: [6, ["reduced"]],
  currentMights: [6, []],
  banishesInsteadOfTrash: [6, ["trashToBanishment"]],
  intoTrash: [6, ["trashToBanishment"]],
  banishedInsteadOfTrash: [6, ["trashToBanishment"]],
  burnOut: [6, ["emptyDeck", "multi"]],
  drawCards: [10, ["emptyDeck", "multi"]],
  extraExhaustedRunes: [6, ["channelExtra"]],
  channelRunes: [8, ["channelExtra", "multi"]],
  victoryScore: [6, ["victoryScoreBonus", "multi"]],
  boardVictoryScoreBonus: [6, ["victoryScoreBonus"]],
  score: [8, ["controlled", "earlyScoreDraws", "winning"]],
  checkForWinner: [10, ["winning", "facedown", "multi"]],
  holdControlledBattlefields: [8, ["controlled", "winning"]],
  revealEveryFacedown: [6, ["facedown"]],
  enterPhase: [4, []],
  clearStuns: [6, ["stunned", "attached"]],
  awaken: [10, ["exhausted", "legendExhausted", "addedLegends"]],
  scoringStep: [8, ["controlled", "delayed", "winning"]],
  fireWhenHolds: [6, ["delayed"]],
  channelTwo: [8, ["channelOnlyOne", "channelExtra", "multi"]],
  skipsDrawPhase: [6, ["skipDraw"]],
  drawOne: [8, ["multi", "emptyDeck"]],
  fireDelayed: [8, ["delayed"]],
  emptyAllPools: [6, ["pool"]],
  openTurn: [6, ["multi"]],
  runTurnStep: [12, ["skipDraw", "delayed", "untilEnding", "thisTurn", "extraTurns", "pool", "damaged", "exhausted"]],
  unitsAtByController: [8, ["combat", "multi"]],
  closeShowdown: [12, ["showdown", "combatShowdown", "combat", "thisCombat"]],
  stagedBattlefields: [8, ["contested", "showdown"]],
  closedToOutsiders: [8, ["multi", "combat", "contested"]],
  combatInProgressAt: [6, ["combat"]],
  openShowdown: [10, ["contested", "combat"]],
  passFocus: [10, ["showdown", "combatShowdown"]],
  releaseUntilLeaves: [6, ["untilLeaves"]],
  runCleanup: [14, ["combatShowdown", "lethal", "attached", "gearOut", "untilLeaves", "facedown", "controlled", "winning"]],
  lethalRemaining: [8, ["damaged", "anyDamageLethal"]],
  lethalToAnyDamageFrom: [6, ["anyDamageLethal"]],
  anyDamageIsLethal: [6, ["anyDamageLethal", "damaged"]],
  healed: [4, ["damaged"]],
  unitsAt: [6, ["combat"]],
  isCombatAt: [6, ["combat"]],
  bandOf: [6, ["tank", "backline"]],
  ignoresTankAt: [6, ["ignoreTankHere", "combat"]],
  nextAssignable: [8, ["tank", "backline", "combat"]],
  amountFor: [6, ["damaged", "combat"]],
  pendingPrevention: [6, ["prevention"]],
  extraFor: [6, ["prevention", "combat"]],
  assignDamage: [8, ["tank", "backline", "combat"]],
  assignDesignations: [8, ["combat", "designated"]],
  clearDesignations: [4, ["designated"]],
  defenderAt: [6, ["combat"]],
  combatSides: [8, ["combat", "stunned"]],
  ambiguousCombatDamage: [6, ["prevention", "combat"]],
  dealAssigned: [8, ["combat", "prevention"]],
  killUnits: [10, ["combat", "deathReplacement", "tokens", "attached"]],
  killOutright: [12, ["combat", "tokens", "attached", "echo", "beginning", "trashToBanishment"]],
  killLethalUnits: [8, ["lethal", "damaged"]],
  killUnitsUnasked: [6, ["deathReplacement", "combat"]],
  paidDeathChoice: [6, ["deathReplacement"]],
  payersNamed: [4, ["deathReplacement"]],
  lethallyDamaged: [8, ["lethal", "damaged", "anyDamageLethal"]],
  replacementChoices: [6, ["deathReplacement"]],
  ambiguousDeath: [6, ["lethal", "deathReplacement"]],
  healAllUnits: [6, ["damaged"]],
  attackerRecallsAll: [6, ["tieRecallsAll"]],
  resolveCombatAftermath: [12, ["damaged", "combat", "lethal", "thisCombat", "tieRecallsAll", "designated"]],
};
// Variants are tagged by their own feature names; `features` sees most of
// them already (a damaged unit, a showdown), and "lowered" / "winning" are
// told apart here.
const variantTag = new Map<Json, string>();
for (const v of variants) variantTag.set(v.state, v.tag);
const tagsOf = (s: Json): string[] => [...featureOf(s), ...(variantTag.has(s) ? [variantTag.get(s)!] : [])];
const stateTags = states.map(tagsOf);
const allowed: Record<string, Set<number>> = {};
for (const [f, [count, prefer]] of Object.entries(budget)) {
  const order = states.map((_, i) => i);
  const score = (i: number) => (prefer.some((name) => stateTags[i]!.includes(name)) ? 0 : 1);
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
const PHASES = ["awaken", "beginning", "channel", "draw", "main", "ending"];
const STEPS = ["awaken", "beginning", "scoring", "channel", "draw", "main", "ending", "expiration", "handover"];
const TIMINGS = ["endOfTurn", "nextMainPhase", "whenPlayerHolds"];

states.forEach((state, s) => {
  const st = () => clone(state);
  const seats: string[] = state.turnOrder;
  const p0 = seats[0];
  const permIds = Object.keys(state.permanents);
  const unitIds = units(state).map((u) => u.cardId);
  const bfs: string[] = state.battlefieldOrder;
  const handCard = state.players[p0]?.hand?.[0];
  // Progress inputs carry an earlier event, so appending is checked too.
  const seed = [{ type: "turnBegan", playerId: p0, turn: 9 }];
  const progress = () => ({ state: st(), events: clone(seed) });

  // mighty.ts
  run("observeMight", s, [], () => M.observeMight(st()));
  run("withMightSeen", s, [], () => M.withMightSeen(st()));
  run("currentReductions", s, [], () => M.currentReductions(st()));
  run("currentMights", s, [], () => M.currentMights(st()));

  // trash.ts
  for (const p of seats) {
    run("banishesInsteadOfTrash", s, [p], () => TR.banishesInsteadOfTrash(st(), p));
    for (const ids of [[], handCard === undefined ? ["some-card"] : [handCard, "another-card"]]) {
      run("intoTrash", s, [p, ids], () => TR.intoTrash(st(), S.seatOf(state, p), ids));
      run("banishedInsteadOfTrash", s, [p, ids], () => TR.banishedInsteadOfTrash(st(), p, ids));
    }
  }

  // draw.ts
  for (const p of seats) {
    run("burnOut", s, [p], () => D.burnOut(st(), p));
    for (const n of [0, 1, 3]) run("drawCards", s, [p, n], () => D.drawCards(st(), p, n));
  }

  // channel.ts
  for (const p of seats) {
    run("extraExhaustedRunes", s, [p], () => CH.extraExhaustedRunes(st(), p));
    for (const [n, exhausted] of [[0, undefined], [2, undefined], [3, true], [1, false]] as const) {
      run("channelRunes", s, [p, n, exhausted], () => CH.channelRunes(st(), p, n, exhausted));
    }
  }

  // scoring.ts
  run("victoryScore", s, [], () => SC.victoryScore(st()));
  run("boardVictoryScoreBonus", s, [], () => SC.boardVictoryScoreBonus(st()));
  for (const p of seats) {
    for (const bf of bfs) {
      run("score", s, [p, bf, "hold", undefined], () => SC.score(st(), p, bf, "hold"));
      run("score", s, [p, bf, "conquer", undefined], () => SC.score(st(), p, bf, "conquer"));
      run("score", s, [p, bf, "conquer", true], () => SC.score(st(), p, bf, "conquer", true));
    }
    run("holdControlledBattlefields", s, [p], () => SC.holdControlledBattlefields(st(), p));
  }
  run("checkForWinner", s, [], () => SC.checkForWinner(st()));
  run("revealEveryFacedown", s, [], () => SC.revealEveryFacedown(st()));

  // turn.ts
  for (const phase of PHASES) run("enterPhase", s, [seed, p0, phase], () => T.enterPhase(progress(), p0, phase));
  run("clearStuns", s, [], () => T.clearStuns(st()));
  for (const p of seats) {
    run("awaken", s, [seed, p], () => T.awaken(progress(), p));
    run("scoringStep", s, [seed, p], () => T.scoringStep(progress(), p));
    run("fireWhenHolds", s, [seed, p], () => T.fireWhenHolds(progress(), p));
    for (const n of [1, 2, 3]) run("channelTwo", s, [seed, p, n], () => T.channelTwo(progress(), p, n));
    run("skipsDrawPhase", s, [p], () => T.skipsDrawPhase(st(), p));
    for (const n of [1, 2]) run("drawOne", s, [seed, p, n], () => T.drawOne(progress(), p, n));
    for (const at of TIMINGS) {
      run("fireDelayed", s, [seed, at, undefined], () => T.fireDelayed(progress(), at));
      run("fireDelayed", s, [seed, at, p], () => T.fireDelayed(progress(), at, p));
    }
    run("openTurn", s, [p, 7], () => T.openTurn(st(), p, 7));
    for (const step of STEPS) run("runTurnStep", s, [p, step, 2], () => T.runTurnStep(st(), p, step, 2));
  }
  run("emptyAllPools", s, [seed], () => T.emptyAllPools(progress()));

  // showdown.ts
  for (const bf of bfs) {
    run("unitsAtByController", s, [bf], () => SD.unitsAtByController(st(), bf));
    run("combatInProgressAt", s, [bf], () => SD.combatInProgressAt(st(), bf));
    run("openShowdown", s, [bf], () => SD.openShowdown(st(), bf));
    for (const p of seats) run("closedToOutsiders", s, [bf, p], () => SD.closedToOutsiders(st(), bf, p));
  }
  run("closeShowdown", s, [], () => SD.closeShowdown(st()));
  run("stagedBattlefields", s, [], () => SD.stagedBattlefields(st()));
  for (const p of seats) run("passFocus", s, [p], () => SD.passFocus(st(), p));
  run("releaseUntilLeaves", s, [], () => SD.releaseUntilLeaves(st()));
  run("runCleanup", s, [undefined], () => SD.runCleanup(st()));

  // combat.ts
  for (const id of permIds) {
    run("lethalRemaining", s, [id], () => C.lethalRemaining(st(), state.permanents[id]));
    run("lethalToAnyDamageFrom", s, [id], () => C.lethalToAnyDamageFrom(st(), state.permanents[id]));
    run("anyDamageIsLethal", s, [id], () => C.anyDamageIsLethal(st(), state.permanents[id]));
    run("healed", s, [id], () => C.healed(state.permanents[id]));
    run("bandOf", s, [id, undefined], () => C.bandOf(st(), state.permanents[id]));
    run("bandOf", s, [id, true], () => C.bandOf(st(), state.permanents[id], true));
    run("pendingPrevention", s, [id], () => C.pendingPrevention(st(), id));
    for (const remaining of [0, 1, 3, 10]) {
      for (const last of [false, true]) {
        run("amountFor", s, [id, remaining, last], () => C.amountFor(st(), state.permanents[id], remaining, last));
        run("extraFor", s, [id, remaining, last], () => C.extraFor(st(), state.permanents[id], remaining, last));
      }
    }
    run("paidDeathChoice", s, [id, undefined], () => C.paidDeathChoice(st(), id));
    run("paidDeathChoice", s, [id, [permIds[0]]], () => C.paidDeathChoice(st(), id, new Set([permIds[0]])));
    run("replacementChoices", s, [id, unitIds], () => C.replacementChoices(st(), id, unitIds));
  }
  for (const bf of bfs) {
    const here = unitsHere(state, bf).map((u) => u.cardId);
    run("unitsAt", s, [bf], () => C.unitsAt(st(), bf));
    run("isCombatAt", s, [bf], () => C.isCombatAt(st(), bf));
    for (const assigned of [[], here.length > 0 ? [{ cardId: here[0], amount: 2 }] : []]) {
      for (const ignore of [undefined, true]) {
        run("nextAssignable", s, [here, assigned, ignore], () =>
          C.nextAssignable(st(), here.map((id) => state.permanents[id]), assigned, ignore),
        );
      }
    }
    for (const total of [0, 3, 20]) {
      run("assignDamage", s, [total, here], () => C.assignDamage(st(), total, here.map((id) => state.permanents[id])));
    }
    const allOne = here.map((id) => ({ cardId: id, amount: 1 }));
    const heavy = here.map((id, k) => ({ cardId: id, amount: k === 0 ? 5 : 0 }));
    run("ambiguousCombatDamage", s, [allOne, {}], () => C.ambiguousCombatDamage(st(), allOne, {}));
    run("dealAssigned", s, [allOne, undefined], () => C.dealAssigned(st(), allOne));
    run("dealAssigned", s, [[...heavy, ...allOne.slice(0, 1)], {}], () => C.dealAssigned(st(), [...heavy, ...allOne.slice(0, 1)], {}));
    run("killUnits", s, [here, undefined], () => C.killUnits(st(), here));
    run("killOutright", s, [here], () => C.killOutright(st(), here));
    run("killUnitsUnasked", s, [here, undefined], () => C.killUnitsUnasked(st(), here));
    for (const p of seats) {
      run("ignoresTankAt", s, [p, bf], () => C.ignoresTankAt(st(), p, bf));
      run("assignDesignations", s, [bf, p], () => C.assignDesignations(st(), bf, p));
      run("defenderAt", s, [bf, p], () => C.defenderAt(st(), bf, p));
      run("combatSides", s, [bf, p], () => C.combatSides(st(), bf, p));
      run("resolveCombatAftermath", s, [bf, p, undefined], () => C.resolveCombatAftermath(st(), bf, p));
    }
  }
  // Every permanent at once, units with their attachments and tokens.
  run("killOutright", s, [permIds], () => C.killOutright(st(), permIds));
  run("killUnits", s, [unitIds, undefined], () => C.killUnits(st(), unitIds));
  run("clearDesignations", s, [], () => C.clearDesignations(st()));
  run("killLethalUnits", s, [undefined], () => C.killLethalUnits(st()));
  run("payersNamed", s, [{}], () => C.payersNamed(st(), {}));
  if (permIds.length > 1) run("payersNamed", s, [{ [permIds[0]]: permIds[1] }], () => C.payersNamed(st(), { [permIds[0]]: permIds[1] }));
  run("lethallyDamaged", s, [], () => C.lethallyDamaged(st()));
  run("ambiguousDeath", s, [{}], () => C.ambiguousDeath(st(), {}));
  run("healAllUnits", s, [], () => C.healAllUnits(st()));
  for (const p of seats) run("attackerRecallsAll", s, [p], () => C.attackerRecallsAll(st(), p));
});

// Pure helpers.
for (const by of [undefined, [], ["p1"], ["p2", "p1"]]) {
  for (const dealer of ["p1", "p2"]) run("withDealer", -1, [by, dealer], () => C.withDealer(by, dealer));
}

// Keep only the states a case runs on, renumbered.
const used = [...new Set(cases.map((c) => c.s).filter((s) => s >= 0))].sort((a, b) => a - b);
const renumber = new Map(used.map((s, i) => [s, i]));
for (const c of cases) if (c.s >= 0) c.s = renumber.get(c.s);
const kept = used.map((s) => states[s]);
writeFileSync(outFile, JSON.stringify({ format: "combat-oracle/1", states: kept, cases }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const by: Record<string, number> = {};
for (const c of cases) by[c.f] = (by[c.f] ?? 0) + 1;
console.log(`${kept.length} states (${base.length} golden, ${variantStates.length} variants made), ${cases.length} cases -> ${outFile}`);
console.log(by);
if (!existsSync(outFile)) process.exit(1);
