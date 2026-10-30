/**
 * The oracle's answers for the play part of the Rust port (`legal.rs`,
 * `replacements.rs`, `chain.rs`, `play.rs`, `deck.rs`, `concede.rs`,
 * `match.rs`, `modes_of_play.rs`): `fixture.json` beside this file, read by
 * `oracle.rs` (a test module of `legal.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--cards port/cards.json] [--out <fixture.json>]
 *
 * The engine (not ui/demo/server) is copied to a temporary directory and the
 * copies of the eight files get one more line exporting their internal
 * helpers. Nothing in `engine/` is changed.
 *
 * Each case is `{ f, s, a, r }`: the function, the state it runs on (an index
 * into `states`, or -1), its arguments as JSON (`undefined` is `null`), and
 * the result. A `GameState` in a result is written as
 * `{ "$diff": { changed, removed } }` against the input state, top-level
 * fields only; a throw is `{ "$throws": message }`. `validateDeck` takes the
 * index of its card registry in `cardSets` as its second argument.
 *
 * Besides the golden states as recorded, some are variants made here to reach
 * branches no recorded board reaches: a Last Caress grant, a conquest noted
 * this turn, an enemy-controlled contested battlefield with an attacker, and
 * damage replacements on a unit. They are listed in `states` like any other.
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, appendFileSync, writeFileSync, rmSync } from "node:fs";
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

// ---- the engine, with the internal helpers exported ---------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-play-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
const exportsOf: Record<string, string[]> = {
  "legal.ts": [
    "locations",
    "filtersOf",
    "targetTuples",
    "modeChoices",
    "repeatedTargetTuples",
    "subsets",
    "orderings",
    "costChoiceTuples",
    "fundingActions",
    "answersTo",
    "withLegendChoices",
    "paysYourLegend",
    "optionalCostAuraInPlay",
    "showOffAnswers",
    "abilityCostChoiceTuples",
    "abilityTargetTuples",
  ],
  "match.ts": ["timesPresented", "hasPresentedAll", "mayReuse"],
  "play.ts": ["conqueredThisTurn", "unitsAt", "grants", "roostFor", "validUnpaid", "grantedPermissions"],
  "concede.ts": ["tokenBattlefield", "cardOwner", "chainSourceOf", "belongsTo"],
  "replacements.ts": ["replacementCovers"],
  "deck.ts": ["emptyPlayer"],
};
for (const [file, names] of Object.entries(exportsOf)) appendFileSync(join(tmp, file), `\nexport { ${names.join(", ")} };\n`);
const load = async (file: string): Promise<any> => import(pathToFileURL(join(tmp, file)).href);
const L = await load("legal.ts");
const R = await load("replacements.ts");
const CH = await load("chain.ts");
const P = await load("play.ts");
const D = await load("deck.ts");
const C = await load("concede.ts");
const M = await load("match.ts");
const MO = await load("modes-of-play.ts");
const DK = await load("decks/index.ts");
const LY = await load("layers.ts");

type Json = any;
const clone = (v: Json): Json => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const pool: Json = JSON.parse(readFileSync(cardsFile, "utf8"));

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
const anyAbility = (s: Json, test: (a: Json) => boolean) => anyCard(s, (c) => c.abilities.some(test) || (c.attachment?.abilities ?? []).some(test));
const features: Record<string, (s: Json) => boolean> = {
  replacement: (s) => anyAbility(s, (a) => a.kind === "replacement"),
  killToApply: (s) => anyAbility(s, (a) => a.kind === "replacement" && a.killToApply !== undefined),
  altar: (s) => anyAbility(s, (a) => a.kind === "replacement" && a.unitControllerPays !== undefined),
  legendCost: (s) => anyAbility(s, (a) => a.kind === "replacement" && a.legendCost !== undefined),
  attachedReplacement: (s) => anyCard(s, (c) => (c.attachment?.abilities ?? []).some((a: Json) => a.kind === "replacement")),
  deathShield: (s) => s.modifiers.some((m: Json) => m.modification.op === "deathShield"),
  entryReplacement: (s) => anyAbility(s, (a) => a.kind === "entryReplacement"),
  forOther: (s) => anyAbility(s, (a) => a.kind === "entryReplacement" && (a.forOtherUnits === true || a.forFriendlyUnits === true)),
  forTokens: (s) => anyAbility(s, (a) => a.kind === "entryReplacement" && a.forFriendlyTokens === true),
  cantMove: (s) => anyAbility(s, (a) => a.kind === "entryReplacement" && a.thenCantMove === true),
  accelerate: (s) => anyCard(s, (c) => c.keywords.includes("accelerate")),
  damage: (s) => s.damageReplacements.length > 0,
  permission: (s) => anyAbility(s, (a) => a.kind === "playPermission"),
  ambush: (s) => anyCard(s, (c) => c.keywords.includes("ambush")),
  deploy: (s) => anyCard(s, (c) => c.keywords.includes("deploy")),
  roost: (s) => anyAbility(s, (a) => a.kind === "playPermission" && a.permission.kind === "taggedHere"),
  anywhere: (s) => s.modifiers.some((m: Json) => m.modification.op === "nextUnitPlayed" && m.modification.anyBattlefield === true),
  chain: (s) => s.chain.length > 0,
  spellOnChain: (s) => s.chain.some((i: Json) => i.kind === "spell"),
  multi: (s) => s.turnOrder.length > 2,
  facedown: (s) => Object.keys(s.facedown).length > 0,
  tasks: (s) => s.tasks.length > 0,
  showdown: (s) => s.showdown !== null,
  priority: (s) => s.priority !== null,
  addedLegends: (s) => Object.values(s.players).some((p: any) => (p.addedLegends ?? []).length > 0),
  owners: (s) => Object.values(s.battlefields).some((b: any) => b.owner !== undefined),
  pending: (s) => s.pending !== null,
  trash: (s) => Object.values(s.players).some((p: any) => p.trash.length > 0),
};
const chosen = new Set<number>();
const bySize = all.map((s, i) => [i, size(s)] as const).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
for (const test of Object.values(features)) {
  let taken = 0;
  for (const [i] of bySize) {
    if (taken >= 3) break;
    if (test(all[i])) {
      chosen.add(i);
      taken += 1;
    }
  }
}
for (let i = 0; i < all.length; i += Math.floor(all.length / 10)) if (size(all[i]) < 20000) chosen.add(i);
const states: Json[] = [...chosen].sort((a, b) => a - b).map((i) => all[i]);

// Variants reaching branches the recorded boards do not.
function variant(base: Json, change: (s: Json) => void): void {
  const s = clone(base);
  change(s);
  states.push(s);
}
const units = (s: Json) => Object.values(s.permanents).filter((p: any) => s.cards[p.cardId]?.type === "unit") as Json[];
const playBase = states.find((s) => s.battlefieldOrder.length >= 2 && units(s).some((u) => u.location.kind === "battlefield"));
if (playBase !== undefined) {
  const p = playBase.turnOrder[0];
  const q = playBase.turnOrder[1];
  const [bf0, bf1] = playBase.battlefieldOrder;
  variant(playBase, (s) => {
    s.modifiers.push({ id: "mod-oracle-anywhere", targetId: p, modification: { layer: "ability", op: "nextUnitPlayed", anyBattlefield: true }, duration: "thisTurn" });
  });
  variant(playBase, (s) => {
    s.triggeredThisTurn[`conquered:${p}:${bf1}`] = 1;
    s.battlefields[bf0].controller = q;
    s.battlefields[bf0].contestedBy = p;
    s.battlefields[bf1].controller = null;
    for (const u of units(s)) if (u.location.kind === "battlefield" && u.controller === p) u.designation = "attacker";
  });
}
const damageBase = states.find((s) => units(s).length >= 2);
if (damageBase !== undefined) {
  const [a, b] = units(damageBase);
  variant(damageBase, (s) => {
    s.damageReplacements = [
      { id: "dr-1", sourceId: a.cardId, targetId: b.cardId, from: "any", op: { kind: "prevent", amount: 2 }, duration: "thisTurn" },
      { id: "dr-2", sourceId: b.cardId, from: "spellOrAbility", op: { kind: "scale", factor: 2 }, duration: "thisTurn" },
      { id: "dr-3", sourceId: a.cardId, targetId: a.cardId, from: "any", op: { kind: "prevent", amount: "all" }, duration: "thisTurn", once: true },
      { id: "dr-4", sourceId: "elsewhere", targetId: b.cardId, from: "any", op: { kind: "prevent", amount: 1 }, duration: "thisCombat", once: true },
      { id: "dr-1", sourceId: a.cardId, from: "spellOrAbility", op: { kind: "prevent", amount: "all" }, duration: "thisTurn" },
    ];
  });
}

// Virtuoso: three spells already banished with it, so the fourth (`banishWith`,
// which no golden state carries) puts them in the trash, channels 4 and draws 1.
// Hand-built boards rarely have decks to draw and channel from, so any seat with
// a hand will do (R430.3: "channel as many as possible"); the pile's ids are made
// up, since nothing on this path looks them up.
const seat0 = (s: Json) => s.players[s.turnOrder[0]];
const virtuosoBase =
  states.find((s) => seat0(s).hand.length > 0 && seat0(s).mainDeck.length > 0 && seat0(s).runeDeck.length > 0) ??
  states.find((s) => seat0(s).hand.length > 0);
if (virtuosoBase === undefined) throw new Error("no state with a hand for the Virtuoso variant");
variant(virtuosoBase, (s) => {
  const pile = ["virtuoso-spell-1", "virtuoso-spell-2", "virtuoso-spell-3"];
  seat0(s).banished.push(...pile);
  s.banishedWith = { virtuoso: pile };
});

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

// Each group of per-state cases runs on a few states, those showing what it
// reads first, so the fixture stays small: [how many states, features to prefer].
const budget: Record<string, [number, string[]]> = {
  play: [40, ["permission", "ambush", "deploy", "roost", "anywhere"]],
  entry: [24, ["entryReplacement", "forOther", "forTokens", "cantMove", "accelerate"]],
  death: [40, ["replacement", "killToApply", "altar", "legendCost", "attachedReplacement", "deathShield"]],
  covers: [10, ["replacement"]],
  damage: [10, ["damage"]],
  chain: [16, ["chain", "spellOnChain", "trash"]],
  concede: [14, ["multi", "showdown", "priority", "tasks", "addedLegends", "owners", "pending", "facedown", "chain"]],
  legal: [60, ["pending", "chain", "showdown", "permission"]],
};
const allowed: Record<string, Set<number>> = {};
for (const [group, [count, prefer]] of Object.entries(budget)) {
  const order = states.map((_, i) => i);
  // The variants made here come first: they exist for these groups.
  const score = (i: number) => (i >= chosen.size ? -1 : prefer.some((name) => features[name]!(states[i])) ? 0 : 1);
  order.sort((a, b) => score(a) - score(b) || size(states[a]) - size(states[b]) || a - b);
  allowed[group] = new Set(order.slice(0, count));
}

const cases: Json[] = [];
function run(f: string, s: number, args: Json[], call: () => Json): void {
  const input = s >= 0 ? states[s] : undefined;
  let r: Json;
  try {
    r = encode(call(), input);
  } catch (error) {
    r = { $throws: (error as Error).message };
  }
  cases.push({ f, s, a: args.map((a) => (a === undefined ? null : a)), r: JSON.parse(JSON.stringify(r ?? null)) });
}

// ---- pure functions -----------------------------------------------------------------
for (const ids of [[], ["a"], ["a", "b", "c"], ["a", "b", "a"], ["a", "b", "c", "d"], ["x", "y", "z", "w", "v"]]) {
  for (const max of [-1, 0, 1, 2, 3, 6]) run("subsets", -1, [ids, max], () => L.subsets(ids, max));
}
for (const ids of [[], ["a"], ["a", "b"], ["a", "b", "c"], ["a", "b", "c", "d"], ["a", "b", "c", "d", "e"]]) {
  run("orderings", -1, [ids], () => L.orderings(ids));
}
for (let count = 0; count <= 3; count += 1) for (let n = 0; n <= 3; n += 1) run("modeChoices", -1, [count, n], () => L.modeChoices(count, n));
for (const id of ["duel", "skirmish", "war"]) run("modeById", -1, [id], () => MO.modeById(id));
for (let n = 0; n <= 5; n += 1) run("modeFor", -1, [n], () => MO.modeFor(n));
for (const mode of MO.MODES) run("seatsFor", -1, [mode], () => MO.seatsFor(mode));
run("MODES", -1, [], () => MO.MODES);
run("BANNED_CARDS", -1, [], () => D.BANNED_CARDS);

// ---- match.ts -------------------------------------------------------------------------
const deckOf = (bfs: string[]) => ({ legend: "l", champion: "c", mainDeck: ["c"], runeDeck: [], battlefields: bfs });
const decks = { p1: deckOf(["a1", "a2", "a3"]), p2: deckOf(["b1", "b2", "b3"]) };
const base = { cards: [], turnOrder: ["p1", "p2"], seats: { p1: { deck: decks.p1 }, p2: { deck: decks.p2, battlefield: "old" } }, mode: "duel" };
const histories: Json[] = [
  [],
  [[{ p1: "a1", p2: "b1" }, "p1"]],
  [[{ p1: "a1", p2: "b1" }, null]],
  [[{ p1: "a1", p2: "b1" }, "p1"], [{ p1: "a2", p2: "b2" }, "p2"]],
  [[{ p1: "a1", p2: "b1" }, "p1"], [{ p1: "a2", p2: "b2" }, "p1"]],
  [[{ p1: "a1", p2: "b1" }, "p1"], [{ p1: "a2", p2: "b2" }, "p2"], [{ p1: "a3", p2: "b3" }, "p1"]],
  [[{ p1: "a1", p2: "b1" }, "p1"], [{ p1: "a2", p2: "b2" }, "p2"], [{ p1: "a3", p2: "b1" }, null]],
  [[{ p1: "a1", p2: "b1" }, "p1"], [{ p1: "a2", p2: "b2" }, "p2"], [{ p1: "a3", p2: "b3" }, "p1"], [{ p1: "a1", p2: "b1" }, "p2"]],
  [[{ p1: "a1", p2: "b1" }, null], [{ p1: "a1", p2: "b2" }, "p2"], [{ p1: "a2", p2: "b2" }, "p1"]],
];
for (const bestOf of [undefined, 3, 5]) {
  const started = M.startMatch(decks, bestOf);
  run("startMatch", -1, [decks, bestOf], () => M.startMatch(decks, bestOf));
  for (const history of histories) {
    let match = started;
    for (const [presented, winner] of history) {
      run("recordGame", -1, [match, presented, winner], () => M.recordGame(match, presented, winner));
      match = M.recordGame(match, presented, winner);
    }
    run("winsNeeded", -1, [match], () => M.winsNeeded(match));
    run("matchWinner", -1, [match], () => M.matchWinner(match));
    for (const p of ["p1", "p2"]) {
      run("gameWins", -1, [match, p], () => M.gameWins(match, p));
      run("removedFrom", -1, [match, p], () => M.removedFrom(match, p));
      run("hasPresentedAll", -1, [match, p], () => M.hasPresentedAll(match, p));
      run("mayReuse", -1, [match, p], () => M.mayReuse(match, p));
      run("legalBattlefields", -1, [match, p], () => M.legalBattlefields(match, p));
      for (const bf of [...match.pools[p], "zz"]) {
        run("timesPresented", -1, [match, p, bf], () => M.timesPresented(match, p, bf));
        run("checkPresent", -1, [match, p, bf], () => M.checkPresent(match, p, bf));
      }
    }
    for (const presented of [{ p1: "a3", p2: "b3" }, { p1: "a1", p2: "zz" }, { p1: "a2", p2: "b1" }]) {
      for (const start of [undefined, "p2"]) run("setupFor", -1, [match, base, presented, start], () => M.setupFor(match, base, presented, start));
    }
  }
}

// ---- deck.ts --------------------------------------------------------------------------
const cardSets: Json[] = [];
const byName = (name: string) => pool.cards.find((c: Json) => c.name === name);
const banned = byName(D.BANNED_CARDS[2]) ?? byName(D.BANNED_CARDS[0]);
const neeko = pool.cards.find((c: Json) => (c.legendChoices ?? 0) > 0);
const legends = pool.cards.filter((c: Json) => c.type === "legend");
const signatures = pool.cards.filter((c: Json) => (c.supertypes ?? []).includes("signature"));
const nonChampionUnit = pool.cards.find((c: Json) => c.type === "unit" && !(c.supertypes ?? []).includes("champion"));
const uniqueCard = pool.cards.find((c: Json) => c.keywords.includes("unique"));
const spiderling = pool.cards.find((c: Json) => c.anyNumberInDeck === true);
const setups: Json[] = [
  DK.matchup(),
  DK.matchup({ decks: [1, 2], seed: 7 }),
  DK.matchup({ decks: [2, 3, 4] }),
  DK.matchup({ decks: [0, 1, 2, 3], seed: 3 }),
  DK.matchup({ decks: [3, 0], seed: 11 }),
];
for (const setup of setups.slice(0, 2)) {
  const cards: Json = {};
  for (const card of setup.cards) cards[card.id] = card;
  for (const extra of [banned, neeko, ...legends.slice(0, 3), ...signatures.slice(0, 5), nonChampionUnit, uniqueCard, spiderling]) {
    if (extra !== undefined) cards[extra.id] = extra;
  }
  const at = cardSets.length;
  cardSets.push(cards);
  for (const seat of setup.turnOrder) {
    const deck = setup.seats[seat].deck;
    const other = setup.seats[setup.turnOrder[1 - setup.turnOrder.indexOf(seat) || 0]]?.deck ?? deck;
    const mutants: Json[] = [
      deck,
      { ...deck, mainDeck: deck.mainDeck.filter((id: string) => id !== deck.champion) },
      { ...deck, mainDeck: deck.mainDeck.slice(0, 30) },
      { ...deck, mainDeck: [...deck.mainDeck, deck.mainDeck[1], deck.mainDeck[1], deck.mainDeck[1]] },
      { ...deck, runeDeck: deck.runeDeck.slice(1) },
      { ...deck, runeDeck: [...deck.runeDeck.slice(1), deck.mainDeck[0]] },
      { ...deck, battlefields: [deck.battlefields[0], deck.battlefields[0], deck.battlefields[1]] },
      { ...deck, battlefields: deck.battlefields.slice(0, 2) },
      { ...deck, legend: deck.champion },
      { ...deck, champion: other.champion, mainDeck: [...deck.mainDeck, other.champion] },
      { ...deck, mainDeck: [...deck.mainDeck, "no-such-card"] },
      { ...deck, mainDeck: [...deck.mainDeck, banned?.id ?? "none"] },
      { ...deck, mainDeck: [...deck.mainDeck, ...signatures.slice(0, 4).map((c: Json) => c.id)] },
      { ...deck, champion: nonChampionUnit?.id, mainDeck: [...deck.mainDeck, nonChampionUnit?.id] },
      { ...deck, mainDeck: [...deck.mainDeck, uniqueCard?.id, uniqueCard?.id] },
      { ...deck, mainDeck: [...deck.mainDeck, spiderling?.id, spiderling?.id, spiderling?.id, spiderling?.id] },
      { ...deck, extraLegends: [] },
      { ...deck, extraLegends: [legends[0].id] },
      { ...deck, mainDeck: [...deck.mainDeck, neeko?.id], extraLegends: [legends[0].id, legends[1].id] },
      { ...deck, mainDeck: [...deck.mainDeck, neeko?.id], extraLegends: [legends[0].id, legends[0].id, "no-such-legend", deck.champion] },
      { ...deck, mainDeck: [...deck.mainDeck, neeko?.id], extraLegends: [deck.legend, legends[1].id, legends[2].id, legends[0].id] },
    ];
    for (const raw of mutants) {
      // A pool without one of the cards asked for leaves its id out.
      const mutant = { ...raw, mainDeck: raw.mainDeck.filter((id: Json) => id !== undefined), ...(raw.champion === undefined ? { champion: deck.champion } : {}) };
      for (const options of raw === deck || raw.mainDeck.includes(banned?.id) ? [undefined, { allowBanned: true }, { allowBanned: false }] : [undefined]) {
        run("validateDeck", -1, [mutant, at, options], () => D.validateDeck(mutant, cards, options));
      }
    }
    run("emptyPlayer", -1, [seat, deck], () => D.emptyPlayer(seat, deck));
    run("emptyPlayer", -1, [seat, { ...deck, extraLegends: [legends[0].id] }], () => D.emptyPlayer(seat, { ...deck, extraLegends: [legends[0].id] }));
  }
}
const small = pool.cards.find((c: Json) => c.type === "spell");
for (const n of [0, 1, 2, 3]) run("copies", -1, [small, n], () => D.copies(small, n));
const startSetups: Json[] = [
  setups[0],
  setups[2],
  setups[3],
  { ...setups[0], allowBanned: true },
  { ...setups[0], seats: { p1: setups[0].seats.p1 } },
  { ...setups[0], seats: { p1: setups[0].seats.p1, p2: { deck: setups[0].seats.p2.deck } } },
  { ...setups[0], mode: "skirmish" },
  { ...setups[0], seats: { ...setups[0].seats, p1: { ...setups[0].seats.p1, deck: { ...setups[0].seats.p1.deck, mainDeck: [] } } } },
];
for (const setup of startSetups) run("startGame", -1, [setup], () => D.startGame(setup));

// ---- per-state cases ----------------------------------------------------------------
const SEATS = ["p1", "p2", "p3", "p4"];
const locsOf = (s: Json): Json[] => [
  ...s.turnOrder.map((p: string) => ({ kind: "base", player: p })),
  ...s.battlefieldOrder.map((id: string) => ({ kind: "battlefield", id })),
];
const allPermissions: Json[] = [
  { kind: "whereYouHaveUnits" },
  { kind: "whereEnemyUnits" },
  { kind: "openBattlefield" },
  { kind: "enemyAlone" },
  { kind: "occupiedEnemyBattlefield" },
  { kind: "attackingBattlefield" },
  { kind: "onlyConqueredThisTurn" },
  { kind: "taggedHere", tag: "Dragon", cost: { energy: 0, power: {}, anyPower: 2 } },
];
const scopes: Json[] = [
  { target: "self" },
  { target: "otherFriendlyUnits" },
  { target: "otherFriendlyUnits", here: true },
  { target: "friendlyUnits" },
  { target: "friendlyUnits", weakerThanSource: true },
  { target: "friendlyUnits", tag: "Poro" },
  { target: "enemyUnits" },
  { target: "enemyUnits", here: true, weakerThanSource: true },
  { target: "allUnits" },
  { target: "allUnits", here: true },
  { target: "friendlyGear" },
  { target: "friendlyGear", here: true },
];
const enterContexts: Json[] = [
  {},
  { paidAdditionalCost: true },
  { paidAdditionalCost: false },
  { paidAdditionalCost: true, playedFrom: "trash" },
  { paidAdditionalCost: true, playedFrom: "hand" },
];

states.forEach((state, s) => {
  const st = () => clone(state);
  const seats: string[] = state.turnOrder;
  const permIds = Object.keys(state.permanents);
  const cardIds = Object.keys(state.cards);
  const locs = locsOf(state);
  // Cards worth asking about: in hand or champion, those with a permission,
  // replacement or relevant keyword, and a few others.
  const interesting = cardIds.filter((id) => {
    const c = state.cards[id];
    return (
      c.abilities.some((a: Json) => ["playPermission", "entryReplacement", "replacement"].includes(a.kind)) ||
      c.keywords.some((k: string) => ["ambush", "deploy", "accelerate", "reaction"].includes(k))
    );
  });
  const held = seats.flatMap((p) => [...state.players[p].hand, ...(state.players[p].champion ? [state.players[p].champion] : [])]);
  const askAbout = [...new Set([...interesting, ...held.slice(0, 6), ...permIds.slice(0, 4), ...state.battlefieldOrder])].slice(0, 14);

  const on = (group: string) => allowed[group]!.has(s);

  // play.ts
  if (on("play")) for (const p of seats) {
    run("nextUnitAnywhere", s, [p], () => P.nextUnitAnywhere(st(), p));
    for (const bf of state.battlefieldOrder) run("conqueredThisTurn", s, [p, bf], () => P.conqueredThisTurn(st(), p, bf));
    for (const id of askAbout) {
      run("validPlayLocations", s, [p, id], () => P.validPlayLocations(st(), p, id));
      run("grantedPermissions", s, [p, id], () => P.grantedPermissions(st(), p, id));
      for (const deploy of [undefined, true, false]) run("gearPlayLocations", s, [p, id, deploy], () => P.gearPlayLocations(st(), p, id, deploy));
      for (const loc of locs) {
        run("isValidPlayLocation", s, [p, id, loc], () => P.isValidPlayLocation(st(), p, id, loc));
        run("playedWithReactionTiming", s, [p, id, loc], () => P.playedWithReactionTiming(st(), p, id, loc));
        run("permissionSurcharge", s, [p, id, loc], () => P.permissionSurcharge(st(), p, id, loc));
        run("validUnpaid", s, [p, id, loc], () => P.validUnpaid(st(), p, id, loc));
      }
      for (const bf of state.battlefieldOrder) run("roostFor", s, [id, bf], () => P.roostFor(st(), id, bf));
    }
    for (const permission of allPermissions) for (const loc of locs) run("grants", s, [p, permission, loc], () => P.grants(st(), p, permission, loc));
  }
  if (on("play")) for (const id of askAbout) run("playPermissionsOf", s, [id], () => P.playPermissionsOf(st(), id));
  if (on("play")) for (const loc of locs) run("unitsAt", s, [loc], () => P.unitsAt(st(), loc));

  // replacements.ts
  if (on("entry")) for (const id of askAbout) {
    run("entryReplacementsOf", s, [id], () => R.entryReplacementsOf(st(), id));
    run("entersExhausted", s, [id], () => R.entersExhausted(st(), id));
    for (const p of seats) {
      for (const context of [...enterContexts, ...state.battlefieldOrder.map((bf: string) => ({ paidAdditionalCost: true, entryLocation: { kind: "battlefield", id: bf } }))]) {
        run("entersReady", s, [p, id, context], () => R.entersReady(st(), p, id, context));
        run("entersUnableToMove", s, [p, id, context], () => R.entersUnableToMove(st(), p, id, context));
      }
    }
  }
  if (on("entry")) for (const p of SEATS) run("tokensEnterReady", s, [p], () => R.tokensEnterReady(st(), p));
  if (on("death")) for (const id of [...permIds, "missing"]) run("deathReplacementsFor", s, [id], () => R.deathReplacementsFor(st(), id));
  if (on("covers")) for (const source of permIds.slice(0, 5)) {
    for (const dying of permIds.slice(0, 5)) {
      for (const scope of scopes) {
        run("replacementCovers", s, [scope, source, dying], () => R.replacementCovers(st(), scope, state.permanents[source], state.permanents[dying]));
      }
    }
  }
  if (on("damage")) for (const id of permIds.slice(0, 6)) {
    for (const from of ["combat", "spellOrAbility"]) {
      run("damageReplacementsFor", s, [id, from], () => R.damageReplacementsFor(st(), id, from));
      run("ambiguousDamage", s, [id, from], () => R.ambiguousDamage(st(), id, from));
      const sources = [...new Set(state.damageReplacements.map((e: Json) => e.sourceId))] as string[];
      for (const amount of [0, 1, 3, 9]) {
        for (const order of [undefined, sources, [...sources].reverse(), ["nobody"]]) {
          for (const actor of [undefined, seats[1]]) {
            run("replaceDamage", s, [id, amount, from, order, actor], () => R.replaceDamage(st(), id, amount, from, order, actor));
          }
        }
      }
    }
  }

  // chain.ts
  if (on("chain")) {
  run("chainExists", s, [], () => CH.chainExists(st()));
  run("isClosedState", s, [], () => CH.isClosedState(st()));
  run("newestItem", s, [], () => CH.newestItem(st()));
  const items: Json[] = [...state.chain];
  // Spells as they would stand on the chain, from a hand: every way out.
  for (const p of seats) {
    const card = state.players[p].hand[0];
    if (card === undefined) continue;
    items.push({ kind: "spell", cardId: card, controller: p, targets: [] });
    items.push({ kind: "spell", cardId: card, controller: p, targets: [], recycleOnLeave: true });
    items.push({ kind: "spell", cardId: card, controller: p, targets: [], banishOnLeave: true });
    items.push({ kind: "spell", cardId: card, controller: p, targets: [], banishWith: { sourceId: "virtuoso", controller: p } });
  }
  items.push({ kind: "trigger", sourceId: "gone", ability: { kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly" }, effect: { op: "draw", count: 1 } }, controller: seats[0], targets: [], sourceLocation: { kind: "base", player: seats[0] }, sourceMight: 4 });
  for (const item of items) {
    run("chainItemCardId", -1, [item], () => CH.chainItemCardId(item));
    run("chainSourceOf", -1, [item], () => C.chainSourceOf(item));
    run("sourceLocationOf", s, [item], () => CH.sourceLocationOf(st(), item));
    run("sourceMightOf", s, [item], () => CH.sourceMightOf(st(), item));
    for (const reason of ["resolved", "countered", "itsOwnExecution"]) run("leaveChain", s, [item, reason], () => CH.leaveChain(st(), item, reason));
  }
  }

  // concede.ts
  if (on("concede")) for (const p of SEATS) {
    run("concede", s, [p], () => C.concede(st(), p));
    if (seats.includes(p)) run("removePlayer", s, [p], () => C.removePlayer(st(), p));
    for (const task of state.tasks) run("belongsTo", -1, [task, p], () => C.belongsTo(task, p));
  }
  if (on("concede")) for (const id of [...cardIds.slice(0, 12), ...permIds.slice(0, 4), "missing"]) run("cardOwner", s, [id], () => C.cardOwner(st(), id));

  // legal.ts helpers that read only what is ported beside them
  if (on("legal")) run("optionalCostAuraInPlay", s, [], () => L.optionalCostAuraInPlay(st()));
  if (on("legal")) for (const p of seats) {
    run("locations", s, [p], () => L.locations(st(), p));
    run("candidates", s, [p], () => L.candidates(st(), p));
    run("legalActions", s, [p], () => L.legalActions(st(), p));
    for (const id of askAbout.slice(0, 6)) {
      for (const mode of [undefined, 0, 1]) run("filtersOf", s, [id, mode], () => L.filtersOf(st(), id, mode));
    }
  }
});
void LY;

writeFileSync(outFile, JSON.stringify({ format: "play-oracle/1", states, cardSets, cases }));
console.log(`${states.length} states, ${cardSets.length} card sets, ${cases.length} cases -> ${outFile}`);

// ---- candidates on every golden state -----------------------------------------------
// `candidates` (the list `legalActions` filters) for every seated player of
// every distinct golden state, as the harness summarises a legal list
// (`{ n, h, o }`, engine/referee/legal.ts). `candidates.json` beside this
// file; `oracle.rs` reads the states from `port/golden` (`RB_PLAY_GOLDEN`).
const referee: any = await import(pathToFileURL(resolve(engineDir, "../referee/legal.ts")).href);
const seen = new Set<string>();
const summaries: Json[] = [];
for (const file of readdirSync(goldenDir).sort()) {
  if (!file.endsWith(".jsonl")) continue;
  for (const line of readFileSync(join(goldenDir, file), "utf8").split("\n")) {
    if (!line.startsWith('{"type":"state"')) continue;
    const { h, state } = JSON.parse(line);
    if (seen.has(h)) continue;
    seen.add(h);
    for (const p of state.turnOrder) {
      try {
        summaries.push({ state: h, p, ...referee.brief(referee.actionsDetail(L.candidates(clone(state), p))) });
      } catch (error) {
        summaries.push({ state: h, p, throws: (error as Error).message });
      }
    }
  }
}
const candidatesFile = join(resolve(outFile, ".."), "candidates.json");
writeFileSync(candidatesFile, JSON.stringify({ format: "play-candidates/1", summaries }));
console.log(`${seen.size} golden states, ${summaries.length} candidate lists -> ${candidatesFile}`);
rmSync(tmp, { recursive: true, force: true });
