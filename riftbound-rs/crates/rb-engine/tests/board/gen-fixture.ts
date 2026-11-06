/**
 * The oracle's answers for the board part of the Rust port (`zones.rs`,
 * `enter.rs`, `leave.rs`, `hidden.rs`, `show_off.rs`, `builders.rs`):
 * `fixture.json` beside this file, read by `oracle.rs` (a test module of
 * `zones.rs`).
 *
 * Run from the worktree or the main checkout (the golden files are generated
 * and live in the main checkout):
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--out <fixture.json>]
 *
 * The engine (not ui/demo/server) is copied to a temporary directory. The
 * copies of zones.ts, enter.ts, leave.ts, hidden.ts, show-off.ts and
 * builders.ts get one more line exporting their internal helpers, and every
 * exported function of the copied builders.ts is wrapped to record its calls.
 * Nothing in `engine/` is changed.
 *
 * Three kinds of case, each `{ f, s, a, r }` (the function, the state it runs
 * on as an index into `states` or -1, its arguments as JSON with `undefined`
 * as `null`, and the result):
 *
 * - golden states (port/golden), picked for what they hold;
 * - augmented states: golden boards with facedown cards, a second card in a
 *   Facedown Zone, play permissions, "next unit" riders, tallies, targets
 *   waiting on the chain and in delayed effects, legends added "while on the
 *   board", [Show Off] abilities, all written in deterministically;
 * - builders: every call the card files make while they load (deduplicated,
 *   one per argument shape and a few more), and a hand-written set covering
 *   each builder's defaults and options.
 *
 * A `GameState` in a result is `{ "$diff": { changed, removed } }` against the
 * input state (top-level fields); a throw is `{ "$throws": message }`.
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

type Json = any;

// ---- the engine, with internals exported and builders recorded -----------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-board-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
appendFileSync(join(tmp, "zones.ts"), `\nexport { grantedTrashPlays, alternatePlays, grantedHandPlays };\n`);
appendFileSync(join(tmp, "enter.ts"), `\nexport { takeNextUnitKeywords, contested };\n`);
appendFileSync(join(tmp, "leave.ts"), `\nexport { tallyNames };\n`);
appendFileSync(join(tmp, "hidden.ts"), `\nexport { trashFacedown };\n`);
appendFileSync(join(tmp, "show-off.ts"), `\nexport { answers };\n`);

const clone = (v: Json): Json => JSON.parse(JSON.stringify(v));
const asArgs = (args: Json[]): Json => JSON.parse(JSON.stringify(args.map((a) => (a === undefined ? null : a))));
{
  // Every exported function `f` of builders.ts becomes `f(...args)` that
  // calls the original (renamed `f__impl`, still hoisted) and records the call.
  const file = join(tmp, "builders.ts");
  const source = readFileSync(file, "utf8").replace(
    /^export function (\w+)\(/gm,
    (_, name: string) =>
      `export function ${name}(...__args: any[]): any { return __record(${JSON.stringify(name)}, __args, (${name}__impl as any)(...__args)); }\nfunction ${name}__impl(`,
  );
  const prelude = `const __calls: any[] = ((globalThis as any).__builderCalls ??= []);\nfunction __record(f: string, args: any[], r: any): any { __calls.push({ f, a: JSON.parse(JSON.stringify(args.map((a) => (a === undefined ? null : a)))), r: JSON.parse(JSON.stringify(r)) }); return r; }\n`;
  writeFileSync(file, prelude + source + `\nexport { asAbilityCost };\n`);
}
const B: any = await import(pathToFileURL(join(tmp, "builders.ts")).href);
for (const file of readdirSync(join(tmp, "decks")).sort()) {
  if (file.endsWith(".ts")) await import(pathToFileURL(join(tmp, "decks", file)).href);
}
const recorded: Json[] = [...((globalThis as any).__builderCalls as Json[])];
const Z: any = await import(pathToFileURL(join(tmp, "zones.ts")).href);
const E: any = await import(pathToFileURL(join(tmp, "enter.ts")).href);
const L: any = await import(pathToFileURL(join(tmp, "leave.ts")).href);
const H: any = await import(pathToFileURL(join(tmp, "hidden.ts")).href);
const O: any = await import(pathToFileURL(join(tmp, "show-off.ts")).href);
const S: any = await import(pathToFileURL(join(tmp, "state.ts")).href);

// ---- the states ---------------------------------------------------------------------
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
const hasAbility = (kind: string) => (s: Json) => anyCard(s, (c) => c.abilities.some((a: any) => a.kind === kind));
const hasModifier = (op: string) => (s: Json) => s.modifiers.some((m: any) => m.modification.op === op);
const features: Record<string, (s: Json) => boolean> = {
  facedown: (s) => Object.keys(s.facedown ?? {}).length > 0,
  facedownExtra: (s) => s.facedownExtra !== undefined,
  playFromTrash: hasModifier("playFromTrash"),
  playFromHand: hasModifier("playFromHand"),
  playFromBanishment: hasModifier("playFromBanishment"),
  nextUnitPlayed: hasModifier("nextUnitPlayed"),
  nextUnitPlayedBonus: hasModifier("nextUnitPlayedBonus"),
  unitsEnterReady: hasModifier("unitsEnterReady"),
  trashPlay: hasAbility("trashPlay"),
  alternateCost: hasAbility("alternateCost"),
  flow: (s) => hasAbility("flow")(s) && Object.values(s.players).some((p: any) => p.trash.length > 0),
  showOff: hasAbility("showOff"),
  facedownCapacity: hasAbility("facedownCapacity"),
  hideCost: hasAbility("hideCost"),
  entryReplacement: hasAbility("entryReplacement"),
  tallies: (s) => Object.keys(s.triggeredThisTurn).length > 0,
  mightSeen: (s) => s.mightSeen !== undefined && Object.keys(s.mightSeen).length > 0,
  chainTargets: (s) => s.chain.some((i: any) => i.targets.length > 0),
  addedLegends: (s) => Object.values(s.players).some((p: any) => (p.addedLegends ?? []).length > 0),
  damageRepl: (s) => s.damageReplacements.some((d: any) => d.targetId !== undefined),
  banished: (s) => Object.values(s.players).some((p: any) => p.banished.length > 0),
  champion: (s) => Object.values(s.players).some((p: any) => p.champion !== null),
  baronPit: (s) => anyCard(s, (c) => c.name === "Baron Pit"),
  showdown: (s) => s.showdown !== null,
  staged: (s) => Object.values(s.permanents).some((p: any) => p.designation !== undefined),
  hiddenInHand: (s) => Object.values(s.players).some((p: any) => p.hand.some((id: string) => s.cards[id]?.keywords.includes("hidden"))),
  controlled: (s) => Object.values(s.battlefields).filter((b: any) => b.controller !== null).length > 1,
  multi: (s) => s.turnOrder.length > 2,
};
const chosen = new Set<number>();
const bySize = all.map((s, i) => [i, size(s)] as const).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
for (const [, test] of Object.entries(features)) {
  let taken = 0;
  for (const [i] of bySize) {
    if (taken >= 2) break;
    if (test(all[i])) {
      chosen.add(i);
      taken += 1;
    }
  }
}
for (let i = 0; i < all.length; i += Math.floor(all.length / 6)) if (size(all[i]) < 20000) chosen.add(i);
const golden: Json[] = [...chosen].sort((a, b) => a - b).map((i) => all[i]);

// ---- augmented states ---------------------------------------------------------------
const firstWhere = (test: (s: Json) => boolean): Json | undefined => {
  for (const [i] of bySize) if (test(all[i])) return all[i];
  return undefined;
};
const turnPlayer = (s: Json): string => s.turn.player;
const opponent = (s: Json): string => s.turnOrder.find((p: string) => p !== s.turn.player) ?? s.turn.player;
const triggered = (on: string, subject: string): Json => ({ kind: "triggered", trigger: { on, subject }, effect: { op: "draw", count: 1 } });
const cost = (energy: number, power: Json = {}, anyPower = 0): Json => ({ energy, power, anyPower });

/** Facedown cards: one at a battlefield its controller holds, one beside it, one the controller lost. */
function withFacedown(base: Json): Json {
  const s = clone(base);
  const p = turnPlayer(s);
  const q = opponent(s);
  const [b1, b2] = s.battlefieldOrder;
  if (b1 === undefined) return s;
  s.battlefields[b1].controller = p;
  const take = (who: string): string | undefined => {
    const seat = s.players[who];
    const id = seat.hand.find((card: string) => s.cards[card]?.keywords.includes("hidden")) ?? seat.hand[0] ?? seat.mainDeck[0];
    if (id === undefined) return undefined;
    seat.hand = seat.hand.filter((card: string) => card !== id);
    seat.mainDeck = seat.mainDeck.filter((card: string) => card !== id);
    return id;
  };
  const first = take(p);
  const second = take(p);
  const third = take(q);
  s.facedown = { ...s.facedown };
  if (first !== undefined) s.facedown[b1] = { cardId: first, controller: p, hiddenOnTurn: s.turn.number - 1 };
  if (second !== undefined) s.facedownExtra = { [b1]: [{ cardId: second, controller: p, hiddenOnTurn: s.turn.number }] };
  if (b2 !== undefined && third !== undefined) {
    s.battlefields[b2].controller = p;
    s.facedown[b2] = { cardId: third, controller: q, hiddenOnTurn: s.turn.number - 2 };
  }
  s.modifiers = [...s.modifiers, { id: `free-hide-${p}`, targetId: p, modification: { layer: "ability", op: "hideIgnoringCost" }, duration: "thisTurn" }];
  return s;
}

/** Play permissions, riders and waiting discounts for the turn player. */
function withGrants(base: Json): Json {
  const s = clone(base);
  const p = turnPlayer(s);
  const seat = s.players[p];
  const banishedId = seat.trash[0] ?? seat.mainDeck[0];
  if (banishedId !== undefined && !seat.banished.includes(banishedId)) {
    seat.trash = seat.trash.filter((id: string) => id !== banishedId);
    seat.mainDeck = seat.mainDeck.filter((id: string) => id !== banishedId);
    seat.banished = [...seat.banished, banishedId];
  }
  const trashId = seat.hand[0];
  if (trashId !== undefined) {
    seat.hand = seat.hand.slice(1);
    seat.trash = [...seat.trash, trashId];
  }
  const bf = s.battlefieldOrder[0];
  const m = (id: string, modification: Json, targetId = p): Json => ({ id, targetId, modification: { layer: "ability", ...modification }, duration: "thisTurn" });
  s.modifiers = [
    ...s.modifiers,
    m("hand-any", { op: "playFromHand", waiveEnergy: true }),
    m("hand-unit", { op: "playFromHand", cardType: "unit", maxEnergy: 3, ignoreCost: true, anyTiming: true, ...(bf === undefined ? {} : { destination: { kind: "battlefield", id: bf } }) }),
    m("hand-gear", { op: "playFromHand", cardType: "gear", destination: { kind: "base", player: p } }),
    m("hand-kw", { op: "playFromHand", keyword: "hidden" }),
    m("trash-any", { op: "playFromTrash", waiveEnergy: true, recycleOnLeave: true }),
    m("trash-spell", { op: "playFromTrash", cardType: "spell", maxEnergy: 3, alternateCost: cost(1, { calm: 1 }), banishOnLeave: true, anyTiming: true }),
    ...(trashId === undefined ? [] : [m("trash-one", { op: "playFromTrash", cardId: trashId, immediate: true })]),
    ...(banishedId === undefined
      ? []
      : [
          m("ban-plain", { op: "playFromBanishment", cardId: banishedId }),
          m("ban-all", { op: "playFromBanishment", cardId: banishedId, ignoreCost: true, reduceEnergy: 2, anyTiming: true, empower: true, waiveEnergy: true, alternateCost: cost(0, {}, 1) }),
          m("ban-other", { op: "playFromBanishment", cardId: banishedId }, opponent(s)),
        ]),
    m("kw-1", { op: "nextUnitKeyword", keyword: "accelerate" }),
    m("kw-2", { op: "nextUnitKeyword", keyword: "assault" }),
    m("rider-1", { op: "nextUnitPlayed", grants: [triggered("unitPlayed", "self"), triggered("buffed", "self")] }),
    m("rider-2", { op: "nextUnitPlayed" }),
    m("bonus", { op: "nextUnitPlayedBonus", readyOnly: true }),
    m("bonus-2", { op: "nextUnitPlayedBonus" }),
    m("ready", { op: "unitsEnterReady" }),
    m("kw-other", { op: "nextUnitKeyword", keyword: "accelerate" }, opponent(s)),
  ];
  s.pendingDiscounts = [
    ...s.pendingDiscounts,
    { player: opponent(s), reduce: cost(1), cardType: "unit" },
    { player: p, reduce: cost(1) },
    { player: p, reduce: cost(2), cardType: "unit" },
    { player: p, reduce: cost(3), cardType: "unit" },
  ];
  // An Endless Riches-like permanent: "You may play cards from your trash."
  const perm = Object.values(s.permanents).find((x: any) => x.controller === p) as Json;
  if (perm !== undefined) {
    s.cards[perm.cardId] = {
      ...s.cards[perm.cardId],
      abilities: [...s.cards[perm.cardId].abilities, { kind: "passive", scope: { target: "self" }, modification: { layer: "ability", op: "playFromTrash" } }],
    };
  }
  // Printed alternative plays on a hand card and a trash card.
  const handCard = seat.hand[0];
  if (handCard !== undefined) {
    s.cards[handCard] = {
      ...s.cards[handCard],
      abilities: [...s.cards[handCard].abilities, { kind: "alternateCost", cost: cost(0, { mind: 1 }) }, { kind: "alternateCost", cost: cost(1), when: { kind: "yourTurn" } }],
    };
  }
  if (trashId !== undefined) {
    s.cards[trashId] = {
      ...s.cards[trashId],
      abilities: [...s.cards[trashId].abilities, { kind: "trashPlay", cost: cost(3, { fury: 1 }) }, { kind: "trashPlay", cost: cost(1), when: { kind: "yourTurn" } }],
    };
  }
  return s;
}

/** Everything `forgetObjects` drops, kept under permanent ids. */
function withTracking(base: Json): Json {
  const s = clone(base);
  const ids = Object.keys(s.permanents);
  const p = turnPlayer(s);
  const [a, b] = ids;
  if (a === undefined) return s;
  s.triggeredThisTurn = {
    ...s.triggeredThisTurn,
    [`${a}#0`]: 1,
    [`uses:${a}`]: 2,
    [`x:${a}#1`]: 1,
    [`m:${a}:2`]: 1,
    [`${a}x#0`]: 1,
    [`unitDied:${p}`]: 1,
    ...(b === undefined ? {} : { [`once:${b}`]: 1, [`${b}`]: 1 }),
  };
  s.mightSeen = { ...(s.mightSeen ?? {}), [a]: 3, ...(b === undefined ? {} : { [b]: 1 }) };
  s.delayed = [
    ...s.delayed,
    { id: "d1", at: "endOfTurn", controller: p, sourceId: a, effect: { op: "draw", count: 1 }, targets: [a, "x", ...(b === undefined ? [] : [b])] },
    { id: "d2", at: "endOfTurn", controller: p, sourceId: a, effect: { op: "draw", count: 1 }, targets: ["x"] },
  ];
  const spellId = Object.keys(s.cards).find((id) => s.cards[id].type === "spell" && s.permanents[id] === undefined);
  if (spellId !== undefined) s.chain = [...s.chain, { kind: "spell", cardId: spellId, controller: p, targets: [a, p] }];
  s.damageReplacements = [
    ...s.damageReplacements,
    { id: "r1", sourceId: a, targetId: a, from: "any", op: { kind: "prevent", amount: 1 }, duration: "thisTurn" },
    { id: "r2", sourceId: a, from: "any", op: { kind: "prevent", amount: 1 }, duration: "thisTurn" },
  ];
  s.modifiers = [
    ...s.modifiers,
    { id: "watch", targetId: a, modification: { layer: "arithmetic", op: "addMight", amount: 2 }, duration: "thisTurn" },
    { id: "src", targetId: p, modification: { layer: "ability", op: "unitsEnterReady" }, duration: "thisTurn" },
  ];
  if (b !== undefined) {
    const seat = s.players[p];
    const legend = Object.keys(s.cards).find((id) => s.cards[id].type === "legend") ?? "legend-x";
    seat.addedLegends = [...(seat.addedLegends ?? []), { cardId: legend, whileOnBoard: b, exhausted: false, empowered: false }];
    s.modifiers = [...s.modifiers, { id: "on-legend", targetId: legend, modification: { layer: "arithmetic", op: "addMight", amount: 1 }, duration: "permanent" }];
  }
  return s;
}

/** Permanents played from facedown, at a battlefield and in a base. */
function withFacedownPlays(base: Json): Json {
  const s = clone(base);
  const ids = Object.keys(s.permanents);
  const bf = s.battlefieldOrder[0];
  if (ids[0] !== undefined && bf !== undefined) {
    s.permanents[ids[0]] = { ...s.permanents[ids[0]], playedFrom: "facedown", location: { kind: "battlefield", id: bf } };
  }
  if (ids[1] !== undefined) s.permanents[ids[1]] = { ...s.permanents[ids[1]], playedFrom: "facedown" };
  return s;
}

/** [Show Off] on every card in hand, with a spread of requirements. */
function withShowOff(base: Json): Json {
  const s = clone(base);
  const matches: Json[] = [{}, { type: "unit" }, { type: "gear" }, { card: true }, { tag: "Mech" }, { card: true, keyword: "hidden" }, { minEnergy: 3 }, { type: "unit", card: true }];
  let n = 0;
  for (const p of s.turnOrder) {
    for (const id of s.players[p].hand) {
      s.cards[id] = { ...s.cards[id], abilities: [...s.cards[id].abilities, { kind: "showOff", match: matches[n % matches.length] }] };
      n += 1;
    }
  }
  // R185 — "Tokens are not cards": one permanent is a token, for "[Show Off] a card".
  const firstUnit = Object.keys(s.permanents)[0];
  if (firstUnit !== undefined) s.cards[firstUnit] = { ...s.cards[firstUnit], isToken: true };
  return s;
}

/**
 * Two crowded Facedown Zones (three cards and two), so a card moving up leaves
 * `facedownExtra` in a new key order, with one twist on the board:
 * - "capacity": a Bushwhack Trap's `facedownCapacity` at the first zone;
 * - "banish": Endless Riches' `trashToBanishment` on the zones' controller;
 * - "noReveal": Noxus Saboteur's `beRevealed` aura from the opponent.
 */
function withCrowded(base: Json, twist: "capacity" | "banish" | "noReveal"): Json {
  const s = clone(base);
  const p = turnPlayer(s);
  const q = opponent(s);
  const [b1, b2] = s.battlefieldOrder;
  if (b1 === undefined || b2 === undefined) return s;
  s.battlefields[b1].controller = p;
  s.battlefields[b2].controller = p;
  const seat = s.players[p];
  const pool = [...seat.mainDeck, ...seat.hand].slice(0, 5);
  seat.mainDeck = seat.mainDeck.filter((id: string) => !pool.includes(id));
  seat.hand = seat.hand.filter((id: string) => !pool.includes(id));
  const card = (cardId: string): Json => ({ cardId, controller: p, hiddenOnTurn: s.turn.number - 1 });
  const [c1, c2, c3, c4, c5] = pool.map(card);
  s.facedown = { ...s.facedown };
  if (c1 !== undefined) s.facedown[b1] = c1;
  if (c4 !== undefined) s.facedown[b2] = c4;
  const extra: Json = {};
  if (c2 !== undefined) extra[b1] = [c2, ...(c3 === undefined ? [] : [c3])];
  if (c5 !== undefined) extra[b2] = [c5];
  if (Object.keys(extra).length > 0) s.facedownExtra = extra;
  const ids = Object.keys(s.permanents);
  if (ids[0] !== undefined) {
    const id = ids[0];
    const added: Json =
      twist === "capacity"
        ? { kind: "facedownCapacity", extra: 1 }
        : twist === "banish"
          ? { kind: "passive", scope: { target: "self" }, modification: { layer: "ability", op: "trashToBanishment" } }
          : { kind: "restrictionAura", what: "beRevealed", affects: "enemy", here: true };
    const controller = twist === "noReveal" ? q : p;
    s.permanents[id] = { ...s.permanents[id], controller, location: { kind: "battlefield", id: b1 } };
    s.cards[id] = { ...s.cards[id], abilities: [...s.cards[id].abilities, added] };
  }
  return s;
}

/**
 * Room for a second card in a Facedown Zone, in an open state, so a hide goes
 * through and lands in `facedownExtra`: with the cost waived, or paid (from a
 * pool that can pay it, with a Legend's alternative on offer). A second
 * capacity ability stands there under the opponent's control, and counts for
 * nothing. Three zones, so taking the first out shows the record's order.
 */
function withRoom(base: Json, paying: boolean): Json {
  const s = clone(base);
  const p = turnPlayer(s);
  const q = opponent(s);
  const [b1, b2] = s.battlefieldOrder;
  if (b1 === undefined || b2 === undefined) return s;
  s.turn.phase = "main";
  s.chain = [];
  s.showdown = null;
  s.pending = null;
  s.battlefields[b1].controller = p;
  s.battlefields[b2].controller = p;
  const b3 = "bf-third";
  s.cards[b3] = { id: b3, name: "Third Battlefield", type: "battlefield", cost: cost(0), abilities: [], keywords: [] };
  s.battlefields[b3] = { cardId: b3, controller: q, contestedBy: null };
  s.battlefieldOrder = [...s.battlefieldOrder, b3];
  const seat = s.players[p];
  const deck: string[] = seat.mainDeck.slice(0, 4);
  seat.mainDeck = seat.mainDeck.slice(4);
  const card = (cardId: string, controller = p): Json => ({ cardId, controller, hiddenOnTurn: s.turn.number - 1 });
  s.facedown = { ...s.facedown };
  if (deck[0] !== undefined) s.facedown[b1] = card(deck[0]);
  if (deck[1] !== undefined) s.facedown[b2] = card(deck[1]);
  if (deck[2] !== undefined) s.facedown[b3] = card(deck[2], q);
  if (deck[3] !== undefined) s.facedownExtra = { [b2]: [card(deck[3])] };
  for (const id of seat.hand) s.cards[id] = { ...s.cards[id], keywords: [...new Set([...s.cards[id].keywords, "hidden"])] };
  const ids = Object.keys(s.permanents);
  const capacity = { kind: "facedownCapacity", extra: 1 };
  if (ids[0] !== undefined) {
    s.permanents[ids[0]] = { ...s.permanents[ids[0]], controller: p, location: { kind: "battlefield", id: b1 } };
    s.cards[ids[0]] = { ...s.cards[ids[0]], abilities: [...s.cards[ids[0]].abilities, capacity] };
  }
  if (ids[1] !== undefined) {
    s.permanents[ids[1]] = { ...s.permanents[ids[1]], controller: q, location: { kind: "battlefield", id: b2 } };
    s.cards[ids[1]] = { ...s.cards[ids[1]], abilities: [...s.cards[ids[1]].abilities, capacity] };
  }
  if (paying) {
    seat.runePool = { buckets: [{ restriction: null, energy: 2, power: {}, universalPower: 2 }] };
    if (seat.legend !== null) s.cards[seat.legend] = { ...s.cards[seat.legend], abilities: [...s.cards[seat.legend].abilities, { kind: "hideCost", cost: cost(1) }] };
  } else {
    s.modifiers = [...s.modifiers, { id: `free-hide-${p}`, targetId: p, modification: { layer: "ability", op: "hideIgnoringCost" }, duration: "thisTurn" }];
  }
  return s;
}

/** How units enter: Baron Nashor's replacement, Entrenched Boar's, a carried [Quick Draw]. */
function withEntries(base: Json): Json {
  const s = clone(base);
  const p = turnPlayer(s);
  const seat = s.players[p];
  const [first, second, third] = seat.hand;
  const add = (id: string | undefined, patch: Json, ability: Json): void => {
    if (id !== undefined) s.cards[id] = { ...s.cards[id], ...patch, abilities: [...s.cards[id].abilities, ability] };
  };
  add(first, { type: "unit", might: 2 }, { kind: "entryReplacement", enterAt: "baronPit" });
  add(second, { type: "unit", might: 2 }, { kind: "entryReplacement", ready: true, thenCantMove: true });
  add(third, { type: "gear" }, { kind: "entryReplacement", exhausted: true });
  // Jax, Unmatched — gear in hand has [Quick-Draw], carried onto the board as it enters.
  const friend = Object.values(s.permanents).find((x: any) => x.controller === p) as Json;
  if (friend !== undefined) {
    add(friend.cardId, {}, { kind: "passive", scope: { target: "self" }, modification: { layer: "ability", op: "handKeyword", keyword: "quickDraw", cardType: "gear" } });
  }
  s.modifiers = [
    ...s.modifiers,
    { id: "bonus", targetId: p, modification: { layer: "ability", op: "nextUnitPlayedBonus" }, duration: "thisTurn" },
    { id: "kw", targetId: p, modification: { layer: "ability", op: "nextUnitKeyword", keyword: "assault" }, duration: "thisTurn" },
  ];
  return s;
}

const augmented: Json[] = [];
const bases = [
  firstWhere((s) => s.battlefieldOrder.length >= 2 && Object.values(s.players).every((p: any) => p.hand.length >= 2) && features.hiddenInHand!(s)),
  firstWhere((s) => s.battlefieldOrder.length >= 2 && Object.values(s.players).every((p: any) => p.hand.length >= 3) && Object.keys(s.permanents).length >= 2),
  firstWhere((s) => Object.keys(s.permanents).length >= 3 && Object.values(s.players).some((p: any) => p.trash.length > 0)),
  firstWhere((s) => features.facedownCapacity!(s) && s.battlefieldOrder.length >= 1),
  firstWhere((s) => features.showOff!(s)),
  firstWhere((s) => s.turnOrder.length > 2 && s.battlefieldOrder.length >= 2),
].filter((s) => s !== undefined);
for (const base of bases) {
  augmented.push(withFacedown(base), withGrants(base), withTracking(base), withFacedownPlays(base), withShowOff(base));
}
augmented.push(withTracking(withFacedown(withGrants(bases[0]))));

/**
 * The first base has decks, hands, Legends and two battlefields but nothing on
 * the board. Two of each hand become units in their player's base, so the
 * variants below have decks, zones and permanents all at once.
 */
function withUnits(base: Json): Json {
  const s = clone(base);
  for (const p of s.turnOrder) {
    const seat = s.players[p];
    const taken: string[] = seat.hand.slice(0, 2);
    seat.hand = seat.hand.slice(2);
    for (const id of taken) {
      s.cards[id] = { ...s.cards[id], type: "unit", might: 2 };
      s.permanents[id] = { cardId: id, controller: p, exhausted: false, location: { kind: "base", player: p }, damage: 0 };
    }
  }
  return s;
}
const rich = withUnits(bases[0]);
augmented.push(withFacedown(rich), withGrants(rich), withTracking(rich), withFacedownPlays(rich), withShowOff(rich));
for (const base of [rich, bases[1]]) {
  for (const twist of ["capacity", "banish", "noReveal"] as const) augmented.push(withCrowded(base, twist));
  augmented.push(withEntries(base), withRoom(base, false), withRoom(base, true));
}
const stagedBase = firstWhere((s) => features.staged!(s) && Object.values(s.players).some((p: any) => p.hand.length > 0));
if (stagedBase !== undefined) augmented.push(withEntries(stagedBase));

const states: Json[] = [...golden, ...augmented];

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

const cases: Json[] = [];
// Their results carry whole `players` and `permanents` records, so these two
// run on every 5th case of a golden state and every 2nd of an augmented one,
// to keep the file in git small.
const sparse: Record<string, [number, number]> = { enterBoard: [5, 2], leaveZone: [5, 2] };
const sparseSeen: Record<string, number> = {};
function run(f: string, s: number, args: Json[], call: () => Json): void {
  const stride = sparse[f];
  if (stride !== undefined && s >= 0) {
    const key = `${f}#${s}`;
    const n = sparseSeen[key] ?? 0;
    sparseSeen[key] = n + 1;
    if (n % (s < golden.length ? stride[0] : stride[1]) !== 0) return;
  }
  const input = s >= 0 ? states[s] : undefined;
  let r: Json;
  try {
    r = encode(call(), input);
  } catch (error) {
    r = { $throws: (error as Error).message };
  }
  cases.push({ f, s, a: asArgs(args), r: JSON.parse(JSON.stringify(r ?? null)) });
}

// ---- per-state cases ----------------------------------------------------------------
const SEATS = ["p1", "p2", "p3", "p4"];
states.forEach((state, s) => {
  const st = () => clone(state);
  const seats: string[] = state.turnOrder;
  const p0: string = state.turn.player;
  const permIds = Object.keys(state.permanents);
  const cardIds = Object.keys(state.cards);
  const bfs: string[] = state.battlefieldOrder;
  const facedown: Json[] = H.everyFacedown(state);
  const places = [...seats.map((p) => ({ kind: "base", player: p })), ...bfs.map((id) => ({ kind: "battlefield", id }))];

  // zones.ts
  for (const p of seats) {
    const seat = state.players[p];
    const ids = [
      ...seat.hand.slice(0, 4),
      ...(seat.champion === null ? [] : [seat.champion]),
      ...facedown.map((e) => e.cardId),
      ...seat.trash.slice(0, 4),
      ...seat.banished.slice(0, 2),
      "missing",
    ];
    for (const id of ids) {
      run("playZonesFor", s, [p, id], () => Z.playZonesFor(st(), p, id));
      let zones: Json[] = [];
      try {
        zones = Z.playZonesFor(st(), p, id);
      } catch {
        zones = [];
      }
      for (const zone of zones) {
        run("hiddenBattlefieldOf", -1, [zone], () => Z.hiddenBattlefieldOf(zone));
        run("leaveZone", s, [p, id, zone], () => Z.leaveZone(st(), p, id, zone));
      }
    }
    for (const id of [...seat.hand.slice(0, 3), ...seat.trash.slice(0, 3), "missing"]) {
      run("grantedTrashPlays", s, [p, id], () => Z.grantedTrashPlays(st(), p, id));
      run("grantedHandPlays", s, [p, id], () => Z.grantedHandPlays(st(), p, id));
      for (const source of ["hand", "champion"]) run("alternatePlays", s, [p, id, source], () => Z.alternatePlays(st(), p, id, source));
    }
    // Zones written by hand: each source, with and without a grant to spend.
    const grant = state.modifiers[0]?.id ?? "no-such-grant";
    const synthetic: Array<[string, Json]> = [
      ...seat.hand.slice(0, 1).flatMap((id: string) => [[id, { source: "hand" }], [id, { source: "hand", consumesGrant: grant }]] as Array<[string, Json]>),
      ["missing", { source: "hand", consumesGrant: grant }],
      ...(seat.champion === null ? [] : [[seat.champion, { source: "champion" }] as [string, Json]]),
      ...seat.trash.slice(0, 1).flatMap((id: string) => [[id, { source: "trash" }], [id, { source: "trash", consumesGrant: grant }]] as Array<[string, Json]>),
      ...seat.mainDeck.slice(0, 1).map((id: string) => [id, { source: "mainDeck" }] as [string, Json]),
      ...seat.banished.slice(0, 1).flatMap((id: string) => [[id, { source: "banished" }], [id, { source: "banished", consumesGrant: grant }]] as Array<[string, Json]>),
      ...facedown.slice(0, 2).map((e) => [e.cardId, { source: "facedown" }] as [string, Json]),
      ["missing", { source: "facedown" }],
    ];
    for (const [id, zone] of synthetic) run("leaveZone", s, [p, id, zone], () => Z.leaveZone(st(), p, id, zone));
  }
  run("leaveZone", s, ["p4", "missing", { source: "hand" }], () => Z.leaveZone(st(), "p4", "missing", { source: "hand" }));
  for (const p of SEATS) run("playZonesFor", s, [p, "missing"], () => Z.playZonesFor(st(), p, "missing"));

  // enter.ts
  run("baronPitOnBoard", s, [], () => E.baronPitOnBoard(st()));
  for (const p of seats) {
    for (const place of places) run("contested", s, [place, p], () => E.contested(st(), place, p));
    for (const id of [...permIds.slice(0, 1), "fresh-unit"]) {
      run("takeNextUnitRiders", s, [p, id], () => E.takeNextUnitRiders(st(), p, id));
      run("takeNextUnitKeywords", s, [p, id], () => E.takeNextUnitKeywords(st(), p, id));
    }
    const seat = state.players[p];
    const entering = [...seat.hand.filter((id: string) => ["unit", "gear"].includes(state.cards[id]?.type)).slice(0, 3), ...(seat.champion === null ? [] : [seat.champion])];
    for (const id of entering) {
      const shown = { cardId: "shown", from: "hand", name: "Shown", type: "unit", might: 3, energy: 2, power: 1, tags: ["Mech"], keywords: [] };
      const optionsList: Json[] = [{ playedFrom: "hand" }, { playedFrom: "facedown", paidAdditionalCost: true, shownOff: shown }, { playedFrom: "champion", paidAdditionalCost: false }];
      for (const place of places.slice(0, 3)) {
        for (const options of optionsList) run("enterBoard", s, [p, id, place, options], () => E.enterBoard(st(), p, id, place, options));
      }
    }
  }

  // leave.ts
  const tracked = [...new Set([...permIds.slice(0, 3), ...state.modifiers.map((m: Json) => m.targetId).slice(0, 3)])];
  for (const ids of [[], ...tracked.map((id) => [id]), tracked, ["missing"]]) run("forgetObjects", s, [ids], () => L.forgetObjects(st(), ids));
  for (const gone of [[], permIds.slice(0, 1), permIds.slice(1, 3)]) {
    const make = () => {
      const after = st();
      for (const id of gone) delete after.permanents[id];
      return after;
    };
    run("departed", s, [gone], () => L.departed(st(), make()));
    run("forgetDeparted", s, [gone], () => L.forgetDeparted(st(), make()));
  }

  // hidden.ts
  for (const bf of [...bfs, "missing"]) {
    run("facedownCardsAt", s, [bf], () => H.facedownCardsAt(st(), bf));
    run("facedownCapacity", s, [bf], () => H.facedownCapacity(st(), bf));
    for (const id of [undefined, ...H.facedownCardsAt(state, bf).map((e: Json) => e.cardId), "missing"]) {
      run("clearFacedown", s, [bf, id], () => H.clearFacedown(st(), bf, id));
    }
    run("trimFacedown", s, [bf, H.facedownCardsAt(state, bf).map((e: Json) => e.cardId).reverse()], () =>
      H.trimFacedown(st(), bf, H.facedownCardsAt(state, bf).map((e: Json) => e.cardId).reverse()),
    );
    run("trimFacedown", s, [bf, ["missing"]], () => H.trimFacedown(st(), bf, ["missing"]));
  }
  run("everyFacedown", s, [], () => H.everyFacedown(st()));
  run("overfullFacedown", s, [], () => H.overfullFacedown(st()));
  run("sweepFacedown", s, [], () => H.sweepFacedown(st()));
  for (const entry of facedown) {
    run("facedownAt", s, [entry.cardId], () => H.facedownAt(st(), entry.cardId));
    run("trashFacedown", s, [entry], () => H.trashFacedown(st(), entry));
    for (const owner of seats) run("revealFacedown", s, [entry.cardId, entry.battlefieldId, owner], () => H.revealFacedown(st(), entry.cardId, entry.battlefieldId, owner));
  }
  run("facedownAt", s, ["missing"], () => H.facedownAt(st(), "missing"));
  for (const p of SEATS) {
    run("alternativeHideCost", s, [p], () => H.alternativeHideCost(st(), p));
    run("hidesForFree", s, [p], () => H.hidesForFree(st(), p));
  }
  for (const p of seats) {
    for (const entry of [...facedown, { cardId: "missing" }]) run("playableFromFacedown", s, [p, entry.cardId], () => H.playableFromFacedown(st(), p, entry.cardId));
    const seat = state.players[p];
    const hideable = [...seat.hand.slice(0, 3), ...(seat.champion === null ? [] : [seat.champion]), "missing"];
    for (const id of hideable) {
      for (const bf of [...bfs.slice(0, 2), "missing"]) {
        for (const alternative of [undefined, true]) run("hide", s, [p, id, bf, alternative], () => H.hide(st(), p, id, bf, alternative));
      }
    }
  }
  const legal = [...permIds.slice(0, 5), ...bfs, ...seats.slice(0, 1), "none"];
  for (const bf of [undefined, ...bfs, "missing"]) {
    for (const gone of [false, true]) {
      run("narrowToHiddenBattlefield", s, [legal, bf, gone], () => H.narrowToHiddenBattlefield(st(), legal, bf, gone));
      run("narrowToHiddenBattlefield", s, [legal.slice(0, -1), bf, gone], () => H.narrowToHiddenBattlefield(st(), legal.slice(0, -1), bf, gone));
    }
  }
  for (const bf of [...bfs.slice(0, 2), "missing"]) {
    for (const id of [...permIds.slice(0, 4), bf, "none", "missing"]) {
      run("atHiddenBattlefield", s, [id, bf], () => H.atHiddenBattlefield(st(), id, bf));
    }
    const items: Json[] = [{}, { hiddenAt: bf }, { hiddenAt: bf, hiddenFree: [0] }, { hiddenAt: bf, hiddenFree: [1, 2] }];
    for (const item of items) {
      for (const [index, id] of [...permIds.slice(0, 3), bf, "none"].entries()) {
        for (const gone of [false, true]) run("leftHiddenBattlefield", s, [item, index, id, gone], () => H.leftHiddenBattlefield(st(), item, index, id, gone));
      }
    }
  }
  const abilities: Json[] = [
    triggered("unitPlayed", "self"),
    triggered("cardPlayed", "self"),
    triggered("unitPlayed", "friendly"),
    triggered("exhausted", "self"),
  ];
  const playedId = permIds[0] ?? "missing";
  const incitings: Json[] = [
    ...[...bfs.slice(0, 2)].flatMap((bf) => [
      { type: "unitPlayed", playerId: "p1", cardId: playedId, location: { kind: "battlefield", id: bf }, from: "facedown" },
      { type: "unitPlayed", playerId: "p1", cardId: playedId, location: { kind: "battlefield", id: bf }, from: "hand" },
      { type: "unitPlayed", playerId: "p1", cardId: playedId, location: { kind: "battlefield", id: bf } },
    ]),
    { type: "unitPlayed", playerId: "p1", cardId: playedId, location: { kind: "base", player: "p1" }, from: "facedown" },
    { type: "unitPlayed", playerId: "p1", cardId: playedId, from: "facedown" },
    { type: "spellPlayed", playerId: "p1", cardId: playedId, from: "facedown" },
  ];
  for (const ability of abilities) {
    for (const inciting of incitings) run("hiddenPlayEffectBattlefield", s, [ability, inciting], () => H.hiddenPlayEffectBattlefield(ability, inciting));
  }

  // show-off.ts
  for (const id of cardIds.slice(0, 40)) run("showOffOf", s, [id], () => O.showOffOf(st(), id));
  const matches: Json[] = [{}, { type: "unit" }, { type: "gear" }, { card: true }, { tag: "Mech" }, { keyword: "hidden" }, { minEnergy: 3 }];
  const looked = [...seats.flatMap((p) => state.players[p].hand.slice(0, 2)), ...permIds.slice(0, 4), ...seats.flatMap((p) => S.legendsOf(state, p)), "missing"];
  for (const id of looked) for (const match of matches) run("answers", s, [id, match], () => O.answers(st(), id, match));
  for (const p of seats) {
    for (const id of [...state.players[p].hand.slice(0, 4), ...cardIds.filter((c) => state.cards[c].abilities.some((a: Json) => a.kind === "showOff")).slice(0, 2)]) {
      run("showOffChoices", s, [p, id], () => O.showOffChoices(st(), p, id));
    }
    for (const id of looked) run("snapshotShownOff", s, [p, id], () => O.snapshotShownOff(st(), p, id));
  }
});

// ---- pure cases ---------------------------------------------------------------------
for (const [key, id] of [
  ["a#0", "a"],
  ["uses:a", "a"],
  ["x:a#1", "a"],
  ["m:a:2", "a"],
  ["ab#0", "a"],
  ["b:ab", "a"],
  ["b:ab:a", "a"],
  ["unitDied:p1", "p1"],
  ["p1-unit-1#0", "p1-unit-1"],
  ["p1-unit-10#0", "p1-unit-1"],
  ["once:p1-unit-1", "p1-unit-1"],
  ["x-p1-unit-1:y", "p1-unit-1"],
  ["a:a", "a"],
  ["aa", "a"],
  ["", "a"],
]) {
  run("tallyNames", -1, [key, id], () => L.tallyNames(key, id));
}
for (const bf of ["b1", "bf-2"]) run("forcedDestination", -1, [bf], () => H.forcedDestination(bf));
for (const zone of [
  { source: "facedown", destination: { kind: "battlefield", id: "b1" } },
  { source: "facedown", destination: { kind: "base", player: "p1" } },
  { source: "facedown" },
  { source: "hand", destination: { kind: "battlefield", id: "b1" } },
]) {
  run("hiddenBattlefieldOf", -1, [zone], () => Z.hiddenBattlefieldOf(zone));
}

// ---- builders -----------------------------------------------------------------------
// Every recorded call, deduplicated; per builder the first 12 distinct calls
// and the first of every argument shape (the arguments with each primitive
// replaced by its type).
const shape = (v: Json): Json => {
  if (Array.isArray(v)) return v.map(shape);
  if (v !== null && typeof v === "object") {
    const out: Json = {};
    for (const key of Object.keys(v).sort()) out[key] = shape(v[key]);
    return out;
  }
  return v === null ? null : typeof v;
};
const seen = new Set<string>();
const shapes = new Set<string>();
const perBuilder: Record<string, number> = {};
let builderCalls = 0;
for (const call of recorded) {
  builderCalls += 1;
  const key = `${call.f} ${JSON.stringify(call.a)}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const shapeKey = `${call.f} ${JSON.stringify(shape(call.a))}`;
  const n = perBuilder[call.f] ?? 0;
  if (n >= 12 && shapes.has(shapeKey)) continue;
  shapes.add(shapeKey);
  perBuilder[call.f] = n + 1;
  cases.push({ f: call.f, s: -1, a: call.a, r: call.r });
}

// By hand: each builder with its defaults and with every option.
const effect = { op: "draw", count: 1 };
const effect2 = { op: "buff", targetIndex: 0 };
const condition = { kind: "yourTurn" };
const filter = { type: "unit", controller: "friendly" };
const handCases: Array<[string, Json[]]> = [
  ["addEnergy", [1]],
  ["addEnergy", [2, { kind: "onlyDuringShowdown" }]],
  ["addPower", ["fury", 1]],
  ["addPower", ["any", 2, { kind: "onlyCardType", cardType: "spell" }]],
  ["onlyFor", ["spell"]],
  ["onlyFor", ["gear", true]],
  ["onSource", [effect]],
  ["seq", []],
  ["seq", [effect, effect2]],
  ["discardCost", []],
  ["discardCost", [2]],
  ["chosenCost", ["kill", filter]],
  ["chosenCost", ["discard", filter, "any"]],
  ["chosenCost", ["recycle", filter, 3]],
  ["activated", [[], effect]],
  ["activated", [[{ kind: "exhaustSelf" }], effect, "reaction"]],
  ["dealDamage", [2]],
  ["dealDamage", [3, 1]],
  ["dealMightDamage", ["source"]],
  ["dealMightDamage", [1, 0]],
  ["draw", [1]],
  ["draw", [2, 1]],
  ["counterSpell", []],
  ["counterSpell", [2]],
  ["modifyMight", [2, "thisTurn"]],
  ["modifyMight", [-2, "thisTurn", { min: 1 }]],
  ["modifyMight", [3, "permanent", { min: 0, max: 5 }, 1]],
  ["modifyMight", [1, "thisCombat", {}, 2]],
  ["doubleMight", ["thisTurn"]],
  ["doubleMight", ["thisCombat", 1]],
  ["grantKeywordFor", ["shield", "thisCombat"]],
  ["grantKeywordFor", ["assault", "thisTurn", 2, 1]],
  ["createToken", ["recruit"]],
  ["createToken", ["mech", 2, { to: "base" }]],
  ["createToken", ["bomb", 3, { together: true }]],
  ["createToken", ["recruit", 1, { ready: true, to: "sourceLocation", copyOfTarget: 0, copyOfSource: true, grants: ["assault"], together: true }]],
  ["ifYouDo", [effect, effect2]],
  ["ifYouDo", [effect, effect2, [0, 1]]],
  ["takeControl", ["thisTurn"]],
  ["takeControl", ["permanent", { recall: true }, 1]],
  ["delay", ["endOfTurn", effect]],
  ["recall", []],
  ["recall", [1]],
  ["returnToHand", []],
  ["kill", [2]],
  ["banish", []],
  ["ready", [1]],
  ["buff", []],
  ["stun", [1]],
  ["entersReady", []],
  ["entersReady", [condition]],
  ["controlsOtherUnits", [2]],
  ["scaleDamage", [2, "thisTurn"]],
  ["scaleDamage", [2, "thisTurn", 1]],
  ["preventDamage", [1, "thisTurn"]],
  ["preventDamage", ["all", "thisTurn", { from: "spellOrAbility" }]],
  ["preventDamage", [2, "thisCombat", { targetIndex: 1 }]],
  ["heal", []],
  ["exhaust", [1]],
  ["replacesDeath", [{ target: "otherFriendlyUnits", here: true }, effect2]],
  ["replacesDeath", [{ target: "self" }, effect2, { oncePerTurn: true }]],
  ["gainXP", [2]],
  ["swapMight", ["thisTurn"]],
  ["swapMight", ["thisTurn", 2, 3]],
  ["swapLocations", []],
  ["mutualDamage", []],
  ["mutualDamage", [1, 0]],
  ["readyRunes", [2]],
  ["drawPerBattlefield", []],
  ["drawPerBattlefield", [{ excludeSource: true }]],
  ["addEnergyToEach", [1]],
  ["seeFacedown", []],
  ["seeFacedown", ["permanent"]],
  ["restrictMovement", ["thisTurn"]],
  ["restrictMovement", ["thisTurn", 1]],
  ["banishThenPlay", []],
  ["banishThenPlay", [1, 2]],
  ["banishThenReplay", []],
  ["banishThenReplay", [1]],
  ["dealDamagePerRevealed", [1, "hidden"]],
  ["dealDamagePerRevealed", [2, "accelerate", 1]],
  ["recycleRevealed", []],
  ["returnFromTrash", [2]],
  ["returnFromTrash", [2, "hidden"]],
  ["hideIgnoringCosts", []],
  ["hideIgnoringCosts", ["permanent"]],
  ["alternativeHideCost", [cost(1)]],
  ["attachSelf", []],
  ["scorePoint", []],
  ["scorePoint", [2, 0]],
  ["reveal", ["hand"]],
  ["reveal", ["mainDeck", 3, 1]],
  ["discard", [1]],
  ["discard", [2, 0]],
  ["burn", [2]],
  ["burn", [1, 0]],
  ["recycleFromHand", [1]],
  ["predict", []],
  ["predict", [2]],
  ["lookAtTop", [3, 1]],
  ["recycleFromOpponentHand", []],
  ["recycleFromOpponentHand", ["unit", 1]],
  ["moveUnit", []],
  ["moveUnit", ["base", 1]],
  ["playPermission", [{ kind: "openBattlefield" }]],
  ["playPermission", [{ kind: "taggedHere", tag: "Mech", cost: cost(1) }]],
  ["ifThen", [condition, effect]],
  ["ifThen", [condition, effect, effect2]],
  ["legionCostReduction", [{ energy: 2 }]],
  ["legionCostReduction", [{ power: { order: 1 }, anyPower: 1 }]],
  ["repeat", [{ energy: 2 }]],
  ["repeat", [{ energy: 1, power: { chaos: 1 } }, { kind: "exhaustSelf" }, { kind: "pay", cost: cost(1) }]],
  ["grantCostKeyword", ["repeat", { energy: 2, power: { chaos: 1 } }]],
  ["grantCostKeyword", ["flow"]],
  ["asAbilityCost", [{ energy: 2 }]],
  ["asAbilityCost", [{ power: { fury: 1, calm: 0 } }]],
  ["asAbilityCost", [{}]],
  ["asAbilityCost", [{ kind: "spendXP", amount: 2 }]],
  ["costAura", [{ affects: "enemy", match: { type: "spell" }, increase: { energy: 1 } }]],
  ["costAura", [{ affects: "friendly", reduce: { energy: 1 }, minimum: { energy: 1 }, oncePerTurn: true, optional: true, when: condition }]],
  ["keywordAura", [{ affects: "friendly", keyword: "repeat", costs: [{ energy: 2, power: { chaos: 1 } }] }]],
  ["keywordAura", [{ affects: "friendly", match: { type: "spell" }, keyword: "flow", costs: [{ kind: "exhaustSelf" }], when: condition }]],
  ["forEachPlayer", [effect]],
  ["forEachPlayer", [effect, "eachOpponent"]],
  ["restrict", [{ what: "move" }]],
  ["restrict", [{ what: "move", to: "base" }, { target: "allUnits" }]],
  ["restrict", [{ what: "beReadied" }, { target: "self" }, { when: "empowered" }]],
  ["restrictionAura", ["play", "enemy"]],
  ["restrictionAura", ["score", "enemy", { here: true, anyPoints: true, untilTurn: 3 }]],
  ["restrictPlayer", [{ what: "play" }]],
  ["restrictPlayer", [{ what: "play" }, "permanent", 1]],
  ["untargetable", []],
  ["untargetable", ["any"]],
  ["untargetable", ["enemy", { when: "empowered" }]],
  ["mode", [effect]],
  ["mode", [effect, { filters: [filter] }]],
  ["empower", [{ energy: 2 }]],
  ["empower", [{ energy: 1 }, { kind: "exhaustSelf" }]],
  ["empowered", [{ kind: "triggered", trigger: { on: "empowered", subject: "self" }, effect }]],
  ["level", [6, { kind: "activated", timing: "default", costs: [], effect }]],
  ["flow", [{ energy: 2, power: { calm: 1 } }]],
  ["flow", [{ kind: "exhaustSelf" }, { energy: 1 }]],
  ["additionalCost", [cost(0, { fury: 1 })]],
  ["additionalCost", [cost(1), false]],
  ["additionalCost", [[cost(1), { kind: "exhaustSelf" }]]],
  ["additionalCost", [{ kind: "chosen", does: "discard", count: 1 }, true]],
  ["discountNextCard", [cost(2, {}, 2)]],
  ["allOf", []],
  ["allOf", [condition, { kind: "paidAdditionalCost" }]],
  ["playedFrom", ["hand"]],
  ["otherUnitsTotalMight", [5]],
  ["aloneThere", ["source", "friendly"]],
  ["aloneThere", ["target", "enemy", 1]],
  ["passive", [{ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }]],
  ["passive", [{ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "empowered" }]],
  ["anthemMight", [1]],
  ["anthemMight", [2, false]],
  ["mightPerUnit", [1, { keyword: "temporary" }]],
  ["anthemKeyword", ["assault"]],
  ["anthemKeyword", ["shield", false, 2]],
  ["spell", ["s1", "Spell One", cost(1), effect]],
  ["spell", ["s2", "Spell Two", cost(2, { fury: 1 }), effect, ["action"]]],
  ...["fury", "calm", "mind", "body", "chaos", "order"].map((domain) => ["basicRune", [`rune-${domain}`, domain]] as [string, Json[]]),
  ["channel", [1]],
  ["channel", [2, { exhausted: true, ifShort: effect }]],
  ["raiseVictoryScore", [1]],
  ["detach", []],
  ["nearVictory", ["you", 2]],
  ["nearVictory", ["anyOpponent", 1]],
  ["showOff", []],
  ["showOff", [{ card: true, keyword: "hidden" }]],
  ["showOff", [{ type: "gear", tag: "Mech", minEnergy: 7 }]],
  ["withShownOff", ["might", { op: "dealDamage", amount: 0, targetIndex: 0 }]],
  ["withShownOff", ["power", { op: "predict", count: 0 }]],
  ["banishTopToPlay", []],
  ["banishTopToPlay", ["now", { ignoreEnergy: true }]],
  ["setBaseMight", [5]],
  ["setBaseMight", [{ energyCostOf: 0 }, "thisTurn", "source"]],
  ["setBaseMight", [3, "permanent", 1]],
  ["playThisFromTrashFor", [cost(1, { chaos: 2 })]],
  ["playThisFromTrashFor", [cost(1), { banish: true }]],
];
for (const [f, args] of handCases) {
  if (typeof B[f] !== "function") throw new Error(`no builder ${f}`);
  run(f, -1, args, () => B[f](...clone(args)));
}
// The constants, as the card files see them.
const constants: Record<string, Json> = {};
for (const name of ["onlyInShowdowns", "exhaustSelf", "recycleSelf", "ambushEnemyBattlefields", "onYourTurn", "paidAdditionalCost", "atBattlefield", "showedOff", "whenIBecomeExhausted"]) {
  constants[name] = clone(B[name]);
}

// Keep only the states a case runs on, renumbered.
const used = [...new Set(cases.map((c) => c.s).filter((s) => s >= 0))].sort((a, b) => a - b);
const renumber = new Map(used.map((s, i) => [s, i]));
for (const c of cases) if (c.s >= 0) c.s = renumber.get(c.s);
const kept = used.map((s) => states[s]);
writeFileSync(outFile, JSON.stringify({ format: "board-oracle/1", states: kept, constants, cases }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const by: Record<string, number> = {};
for (const c of cases) by[c.f] = (by[c.f] ?? 0) + 1;
console.log(`${kept.length} states (${golden.length} golden, ${augmented.length} augmented), ${cases.length} cases, ${builderCalls} builder calls recorded -> ${outFile}`);
console.log(by);
if (!existsSync(outFile)) process.exit(1);
