/**
 * The oracle for `tests/costs.rs`: runs the TypeScript cost, payment and
 * targeting functions (engine/src/cost.ts, costing.ts, pay-now.ts,
 * decisions.ts) and writes what they answered, so the Rust port can be
 * checked function by function before `applyAction` reaches it.
 *
 * Three kinds of case:
 * - pure ones (`spend`, `totals`, `addCosts`, `lessCost`, ...) on seeded
 *   random pools and costs, with Power keys deliberately out of DOMAINS order
 *   and zero entries kept (port/DETERMINISM.md section 1);
 * - golden states (port/golden, from the engine tests);
 * - augmented states: golden boards with pool cards (port/cards.json) that
 *   price plays added to them — cost auras, cost modifiers, keyword and
 *   timing auras, Legends with spell costs — plus player modifiers, waiting
 *   discounts, tallies, runes and rune pools, all drawn from a fixed seed.
 * Every state is embedded once in the output, so the test needs nothing else.
 *
 * From the repository root (the golden files are generated, not in git):
 *
 *   npx tsx riftbound-rs/crates/rb-engine/tests/costs-oracle.ts port/golden riftbound-rs/crates/rb-engine/tests/costs-oracle.jsonl
 *
 * writes the small sample kept in git; add `full` as a third argument for the
 * full set (about 100 MB, for `RB_COSTS_ORACLE`). Deterministic: the same
 * golden files and card pool give the same output.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addCosts,
  addEnergy,
  addPower,
  addUniversalPower,
  allows,
  canPay,
  spend,
  totals,
} from "../../../../engine/src/cost.js";
import {
  additionalCostsOf,
  choicePoolFor,
  choosingCostsOf,
  chosenCostReduction,
  consumeDiscount,
  discountAbilityCost,
  flowCostsOf,
  gearAbilityTally,
  legendSpellCost,
  lessCost,
  nonResourceCostsOf,
  optionalDiscountReaches,
  paysAnyAmountOfPower,
  repeatCostsOf,
  timingGrantsFor,
  totalCostOf,
} from "../../../../engine/src/costing.js";
import { legalTargets, locationNamedBy } from "../../../../engine/src/decisions.js";
import { payNow } from "../../../../engine/src/pay-now.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const [goldenDir, outPath, mode] = process.argv.slice(2);
if (goldenDir === undefined || outPath === undefined) {
  console.error("usage: costs-oracle.ts <golden dir> <out.jsonl> [full]");
  process.exit(2);
}
const FULL = mode === "full";
// `filterStride`: each state asks every n-th filter, a different slice per
// state; `printedCap`: how many of the state's printed filters it asks.
const SCALE = FULL
  ? { spend: 3000, costs: 800, adds: 300, goldenCap: Infinity, otherStride: 7, sources: 4, augmented: 500, filterStride: 1, printedCap: Infinity, ownerOnly: false, optionStride: 1, payments: 5 }
  : { spend: 250, costs: 80, adds: 25, goldenCap: 16, otherStride: 0, sources: 2, augmented: 12, filterStride: 10, printedCap: 3, ownerOnly: true, optionStride: 2, payments: 3 };

const here = dirname(fileURLToPath(import.meta.url));
const POOL: Any = JSON.parse(readFileSync(join(here, "../../../../port/cards.json"), "utf8"));

const DOMAINS = ["fury", "calm", "mind", "body", "chaos", "order"] as const;
const lines: string[] = [];

// mulberry32: a small seeded generator, so the random cases never change.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r = rng(20261030);
const int = (n: number): number => Math.floor(r() * n);
const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
const chance = (p: number): boolean => r() < p;

/** What a call answered: its value (undefined written as null), or what it threw. */
function run(f: () => unknown): { out: unknown } | { throws: string } {
  try {
    const out = f();
    return { out: out === undefined ? null : out };
  } catch (err) {
    return { throws: (err as Error).message };
  }
}

function emit(state: number | null, fn: string, args: unknown[], f: () => unknown): void {
  lines.push(JSON.stringify({ type: "case", state, fn, args, ...run(f) }));
}

function quiet<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Pure cases.

function randomPower(max = 4): Record<string, number> {
  const power: Record<string, number> = {};
  const n = int(4);
  for (let i = 0; i < n; i += 1) power[pick(DOMAINS)] = int(max); // zeros kept, order random
  return power;
}
function randomCost(): Any {
  return { energy: int(6), power: randomPower(), anyPower: int(3) };
}
const RESTRICTIONS: Any[] = [
  null,
  null,
  null,
  { kind: "onlyDuringShowdown" },
  { kind: "onlyCardType", cardType: "spell" },
  { kind: "onlyCardType", cardType: "gear", orItsAbilities: true },
  { kind: "onlyCardType", cardType: "unit", orCardType: "gear" },
  { kind: "onlyCardType", cardType: "unit", orItsAbilities: true },
];
function randomBucket(rich: boolean): Any {
  const k = rich ? 3 : 1;
  return { restriction: pick(RESTRICTIONS), energy: int(5 * k), power: randomPower(4 * k), universalPower: int(3 * k) };
}
function randomPool(rich = chance(0.5)): Any {
  const buckets: Any[] = [];
  const n = int(4) + (rich ? 1 : 0);
  for (let i = 0; i < n; i += 1) buckets.push(randomBucket(rich));
  return { buckets };
}
const PURPOSES: Any[] = [
  { kind: "playCard", cardType: "unit", inShowdown: false },
  { kind: "playCard", cardType: "spell", inShowdown: true },
  { kind: "playCard", cardType: "gear" },
  { kind: "activateAbility", sourceType: "gear", inShowdown: false },
  { kind: "activateAbility", sourceType: "unit", inShowdown: true },
  { kind: "activateAbility", inShowdown: false },
  { kind: "hide", inShowdown: true },
  { kind: "hide" },
];

for (const restriction of RESTRICTIONS.slice(2)) {
  for (const purpose of PURPOSES) emit(null, "allows", [restriction, purpose], () => allows(restriction, purpose));
}
for (let i = 0; i < SCALE.spend; i += 1) {
  const pool = randomPool();
  const cost = randomCost();
  const purpose = pick(PURPOSES);
  emit(null, "spend", [pool, cost, purpose], () => spend(pool, cost, purpose));
  if (i % 5 === 0) emit(null, "canPay", [pool, cost, purpose], () => canPay(pool, cost, purpose));
  if (i % 3 === 0) emit(null, "totals", [pool], () => totals(pool));
}
for (let i = 0; i < SCALE.costs; i += 1) {
  const a = randomCost();
  const b = randomCost();
  if (i % 4 === 0) b.anyPower += 3; // leftover [A] reductions reach Domain Power
  emit(null, "addCosts", [a, b], () => addCosts(a, b));
  emit(null, "lessCost", [a, b], () => lessCost(a, b));
}
for (let i = 0; i < SCALE.adds; i += 1) {
  const pool = randomPool();
  const restriction = pick(RESTRICTIONS);
  const amount = int(4);
  const domain = pick(DOMAINS);
  emit(null, "addEnergy", [pool, amount, restriction], () => addEnergy(pool, amount, restriction));
  emit(null, "addPower", [pool, domain, amount, restriction], () => addPower(pool, domain, amount, restriction));
  emit(null, "addUniversalPower", [pool, amount, restriction], () => addUniversalPower(pool, amount, restriction));
}
for (const p of ["p1", "p2", "p3", "p4"]) emit(null, "gearAbilityTally", [p], () => gearAbilityTally(p as Any));

// ---------------------------------------------------------------------------
// State cases.

/** Every target filter printed anywhere in the state's card data. */
function filtersIn(value: unknown, into: Map<string, Any>): void {
  if (Array.isArray(value)) {
    for (const each of value) filtersIn(each, into);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (key === "filters" && Array.isArray(inner)) {
      for (const filter of inner) if (filter !== null && typeof filter === "object") into.set(JSON.stringify(filter), filter);
    }
    if ((key === "from" || key === "killToApply") && inner !== null && typeof inner === "object" && "type" in (inner as object)) {
      into.set(JSON.stringify(inner), inner);
    }
    filtersIn(inner, into);
  }
}

/** Filters written to reach every branch of `legalSubjects` and `relativeToEarlier`. */
const SYNTHETIC_FILTERS: Any[] = [
  { type: "unit" },
  { type: "unit", controller: "enemy" },
  { type: "unit", controller: "friendly", location: "battlefield" },
  { type: "gear", controller: "friendly" },
  { type: "unit", orType: "gear", location: "base" },
  { type: "gear", attached: true },
  { type: "gear", attached: false, maxEnergy: 2 },
  { type: "unit", equipped: true },
  { type: "unit", ready: true },
  { type: "unit", exhausted: true, orLegend: true, orRune: true },
  { type: "unit", controller: "friendly", orLegend: true, empowered: false },
  { type: "unit", buffed: true },
  { type: "unit", maxMight: 3 },
  { type: "unit", minMight: 5 },
  { type: "unit", excludeSource: true, atSource: true },
  { type: "unit", awayFromSource: true, controller: "enemy" },
  { type: "unit", atEventLocation: true },
  { type: "unit", atMoveEndpoint: true },
  { type: "unit", excludeEventSubject: true, optional: true },
  { type: "unit", designation: "either" },
  { type: "unit", designation: "attacker" },
  { type: "unit", movedThisTurn: true },
  { type: "unit", weakerThanSource: true },
  { type: "gear", maxEnergySourceMight: true },
  { type: "unit", withoutKeyword: "temporary" },
  { type: "unit", withKeyword: "tank" },
  { type: "unit", orChampionZone: true },
  { type: "unit", menacedByDomain: "fury" },
  { type: "unit", domain: "chaos", orType: "gear", controller: "enemy" },
  { type: "unit", tag: "Poro", named: "nothing by this name" },
  { type: "unit", anyTag: ["Bird", "Cat", "Dog", "Poro"], notTag: "Dragon" },
  { type: "battlefield" },
  { type: "battlefield", open: true },
  { type: "battlefield", open: true, unoccupied: true },
  { type: "battlefield", controller: "friendly" },
  { type: "battlefield", occupiedEnemy: true },
  { type: "battlefield", withYourUnits: true },
  { type: "player" },
  { type: "player", controller: "enemy" },
  { type: "player", controller: "friendly" },
  { type: "location" },
  { type: "location", anyBase: true },
  { type: "legend" },
  { type: "legend", controller: "enemy", ready: true },
  { type: "spellOnChain" },
  { type: "spellOnChain", orAbility: true, controller: "enemy" },
  { type: "spellOnChain", maxEnergy: 4, maxPower: 1 },
  { type: "spellOnChain", minPower: 2 },
  { type: "spellOnChain", orAbility: true, choosesFriendly: ["unit", "gear"] },
  { type: "trashUnit" },
  { type: "trashUnit", maxEnergy: 3, maxPower: 1 },
  // Relative to earlier choices (`relativeToEarlier`).
  { type: "unit", sameLocationAs: 0 },
  { type: "unit", sameControllerAs: 0, distinct: true },
  { type: "gear", attachedToChosen: 0 },
  { type: "unit", lessMightThan: 0 },
  { type: "unit", notChosen: 1, notAt: 0 },
  { type: "location", toOrFromBaseOf: 0 },
  { type: "location", notLocationOf: 0, anyBase: true },
  { type: "spellOnChain", orAbility: true, choosesOnlyFriendlyAt: 0 },
];
const RELATIVE_KEYS = [
  "sameLocationAs",
  "sameControllerAs",
  "attachedToChosen",
  "lessMightThan",
  "notChosen",
  "distinct",
  "notAt",
  "toOrFromBaseOf",
  "notLocationOf",
  "choosesOnlyFriendlyAt",
];

interface Golden {
  file: string;
  h: string;
  state: Any;
}
const goldens: Golden[] = [];
const seen = new Set<string>();
for (const file of readdirSync(goldenDir).filter((f) => f.endsWith(".jsonl")).sort()) {
  for (const line of readFileSync(join(goldenDir, file), "utf8").split("\n")) {
    if (!line.startsWith('{"type":"state"')) continue;
    const v = JSON.parse(line);
    if (seen.has(v.h)) continue;
    seen.add(v.h);
    goldens.push({ file, h: v.h, state: v.state });
  }
}

// Which golden states: the ones whose text mentions something these functions
// read (every one in full, an even spread of them in the sample), and in full
// every seventh of the rest.
const RELEVANT =
  /costAura|costModifier|additionalCost|keywordAura|timingAura|optionalCostDiscount|nextSpellBonusDamage|playerCostIncrease|nextSpellRepeat|"repeat"|"flow"|accelerate|"deflect":[1-9]|pendingDiscounts":\[\{|"chain":\[\{|orRune|orLegend|"exhausted":true/;
const MAX_STATE_CHARS = FULL ? 9000 : 6000;
const small = goldens.filter((g) => JSON.stringify(g.state).length <= MAX_STATE_CHARS);
const relevant = small.filter((g) => RELEVANT.test(JSON.stringify(g.state)));
const chosen: Golden[] = FULL
  ? small.filter((g, i) => RELEVANT.test(JSON.stringify(g.state)) || i % SCALE.otherStride === 0)
  : relevant.filter((_, i) => i % Math.ceil(relevant.length / SCALE.goldenCap) === 0);

let stateIndex = 0;
function addState(file: string, h: string, state: Any): number {
  const id = stateIndex++;
  lines.push(JSON.stringify({ type: "state", id, file, h, state }));
  return id;
}
for (const golden of chosen) stateCases(addState(golden.file, golden.h, golden.state), golden.state, []);

// Augmented states.
const AURA_KINDS = new Set(["costAura", "keywordAura", "timingAura", "optionalCostDiscount"]);
const auraSources = POOL.cards.filter((c: Any) =>
  c.abilities.some((a: Any) => AURA_KINDS.has(a.kind) || (a.kind === "additionalCost" && a.forSpells === true)),
);
const PRICED_KINDS = new Set(["costModifier", "additionalCost", "repeat", "flow"]);
const priced = POOL.cards.filter(
  (c: Any) =>
    ["unit", "spell", "gear"].includes(c.type) &&
    (c.abilities.some((a: Any) => PRICED_KINDS.has(a.kind)) || c.keywords.includes("accelerate")),
);
const playable = POOL.cards.filter((c: Any) => ["unit", "spell", "gear"].includes(c.type));
const units = POOL.cards.filter((c: Any) => c.type === "unit");
const deflecting = units.filter((c: Any) => (c.deflect ?? 0) > 0);
const bases = goldens.filter((g) => g.state.turnOrder.length >= 2 && JSON.stringify(g.state).length <= 5000);

for (let k = 0; k < SCALE.augmented; k += 1) {
  const base = bases[Math.floor((k * bases.length) / SCALE.augmented)]!;
  const s: Any = structuredClone(base.state);
  const players: string[] = s.turnOrder;
  const tag = `aug${k}`;
  const at = (p: string): Any => pick([{ kind: "base", player: p }, ...s.battlefieldOrder.map((id: string) => ({ kind: "battlefield", id }))]);
  const permanent = (card: Any, id: string, p: string): void => {
    s.cards[id] = { ...card, id };
    s.permanents[id] = { cardId: id, controller: p, exhausted: chance(0.3), location: at(p), damage: 0 };
  };

  // Sources of cost auras, keyword and timing auras, Legend spell costs.
  const sources: string[] = [];
  const n = 1 + int(3);
  for (let i = 0; i < n; i += 1) {
    const card = pick(auraSources);
    const id = `${tag}-src${i}`;
    const p = pick(players);
    sources.push(id);
    if (card.type === "battlefield") {
      s.cards[id] = { ...card, id };
      s.battlefields[id] = { cardId: id, controller: chance(0.25) ? null : p, contestedBy: null };
      s.battlefieldOrder.push(id);
    } else if (card.type === "legend") {
      s.cards[id] = { ...card, id };
      s.players[p].legend = id;
      if (chance(0.3)) s.players[p].legendExhausted = true;
    } else {
      permanent(card, id, p);
    }
    // Once-each-turn auras, sometimes already spent.
    card.abilities.forEach((a: Any, index: number) => {
      if (a.kind === "costAura" && a.oncePerTurn === true && chance(0.4)) s.triggeredThisTurn[`${id}#${index}`] = 1;
    });
  }
  // Units on the board: Deflect targets, Might, exhausted units, gear counts.
  for (let i = 0; i < 3; i += 1) {
    const card = i === 0 && chance(0.6) ? pick(deflecting) : pick(chance(0.7) ? units : playable.filter((c: Any) => c.type === "gear"));
    permanent(card, `${tag}-u${i}`, pick(players));
  }
  // Cards in hand to price.
  const hands: [string, string][] = [];
  for (const p of players) {
    for (let i = 0; i < (FULL ? 4 : 3); i += 1) {
      const card = chance(0.7) ? pick(priced) : pick(playable);
      const id = `${tag}-${p}-h${i}`;
      s.cards[id] = { ...card, id };
      s.players[p].hand.push(id);
      hands.push([p, id]);
    }
  }
  // Player modifiers, waiting discounts and the tallies costs read.
  for (const p of players) {
    if (chance(0.35)) s.modifiers.push({ id: `${tag}-bonus-${p}`, targetId: p, modification: { layer: "ability", op: "nextSpellBonusDamage", amount: 1 + int(2) }, duration: "thisTurn" });
    if (chance(0.25)) s.modifiers.push({ id: `${tag}-repeat-${p}`, targetId: p, modification: { layer: "ability", op: "nextSpellRepeat" }, duration: "thisTurn" });
    if (chance(0.25)) {
      s.modifiers.push({
        id: `${tag}-more-${p}`,
        targetId: p,
        modification: { layer: "ability", op: "playerCostIncrease", match: pick([{ type: "unit", nonToken: true }, {}, { type: "spell" }]), increase: pick([{ energy: 1 }, { anyPower: 1 }, { power: { chaos: 1 } }]) },
        duration: "thisTurn",
      });
    }
    if (chance(0.4)) {
      const discount: Any = { player: p, reduce: { energy: int(3), power: chance(0.3) ? { calm: 1 } : {}, anyPower: int(3) } };
      if (chance(0.5)) discount.cardType = pick(["spell", "unit", "gear"]);
      s.pendingDiscounts.push(discount);
    }
    if (chance(0.3)) s.triggeredThisTurn[`holdPoints:${p}`] = 1 + int(2);
    if (chance(0.3)) s.triggeredThisTurn[`gearAbility:${p}`] = 1;
    for (const b of s.battlefieldOrder) {
      if (chance(0.2)) s.triggeredThisTurn[`conquered:${p}:${b}`] = 1;
      if (chance(0.2)) s.triggeredThisTurn[`playedAt:${b}:${p}`] = 1;
    }
    if (chance(0.5)) s.playedThisTurn[p] = Object.keys(s.permanents).filter(() => chance(0.3));
    // Runes, some exhausted, for paying straight from the board.
    const runeCount = int(8);
    for (let i = 0; i < runeCount; i += 1) {
      const domain = pick(DOMAINS);
      const id = `${tag}-${p}-r${i}`;
      s.cards[id] = { ...POOL.runes[domain], id };
      s.runes[id] = { cardId: id, domain, exhausted: chance(0.4) };
      s.players[p].runes.push(id);
    }
    if (chance(0.5)) s.players[p].runePool = randomPool();
  }
  if (chance(0.5)) s.turn.player = pick(players);

  const id = addState(base.file, `${base.h}+${tag}`, s);
  stateCases(id, s, hands, sources);
}

function stateCases(id: number, state: Any, hands: [string, string][], sources: string[] = []): void {
  const players: string[] = state.turnOrder;
  const permanents: string[] = Object.keys(state.permanents);
  const battlefields: string[] = state.battlefieldOrder;
  const first = permanents[0];

  for (const p of players) {
    const seat = state.players[p];
    if (seat === undefined) continue;
    const cards: string[] = [...new Set<string>([...seat.hand, ...(seat.champion ? [seat.champion] : []), ...seat.trash.slice(0, 2)])].filter(
      (c) => state.cards[c] !== undefined,
    );
    // Golden states: each player's own cards. Augmented ones: the cards added, by either player.
    const priceAs: [string, string][] =
      hands.length > 0
        ? hands.filter(([owner]) => !SCALE.ownerOnly || owner === p).map(([, c]) => [p, c] as [string, string])
        : cards.slice(0, 6).map((c) => [p, c] as [string, string]);
    for (const [who, c] of priceAs) cardCases(id, state, who, c, permanents, battlefields);

    // payNow: the pool first, then the runes (exhausting, then recycling).
    const payments = [
      { energy: 1, power: { order: 0, calm: 1 }, anyPower: 1 },
      { energy: 2, power: { chaos: 1, fury: 1 }, anyPower: 0 },
      { energy: 1, power: {}, anyPower: 0 },
      { energy: 0, power: { fury: 1 }, anyPower: 0 },
      { energy: 2, power: {}, anyPower: 2 },
    ];
    for (const cost of payments.slice(0, SCALE.payments)) {
      emit(id, "payNow", [p, first ?? "src", cost], () => projectPayNow(payNow(state, p as Any, first ?? "src", cost as Any), p));
    }
    emit(id, "consumeDiscount", [p, null, null], () => projectState(consumeDiscount(state, p as Any)));

    // Ability costs priced by a battlefield (Piltovan Forge, Risen Altar).
    const pricing = battlefields.some((b) =>
      (state.cards[b]?.abilities ?? []).some((a: Any) => a.kind === "costAura" && a.match?.abilityOf !== undefined),
    );
    if (pricing || id % 10 === 0) {
      for (const source of permanents.slice(0, 8)) {
        for (const isEmpower of [false, true]) {
          for (const cost of [
            { energy: 2, power: { body: 1 }, anyPower: 1 },
            { energy: 0, power: { mind: 1 }, anyPower: 1 },
          ]) {
            emit(id, "discountAbilityCost", [p, source, isEmpower, cost], () => discountAbilityCost(state, p as Any, source, isEmpower, cost as Any));
          }
        }
      }
    }

    // Target filters: the ones the state's cards print, and the synthetic ones.
    const printed = new Map<string, Any>();
    filtersIn(Object.values(state.cards).map((card: Any) => card.abilities), printed);
    const filters = [
      ...[...printed.values()].slice(0, SCALE.printedCap),
      ...SYNTHETIC_FILTERS.filter((_, i) => i % SCALE.filterStride === (id + players.indexOf(p)) % SCALE.filterStride),
    ];
    const from: (string | null)[] = [null, ...permanents.slice(0, 2), ...battlefields.slice(0, 1), ...sources].slice(0, SCALE.sources + sources.length);
    const chosenSets: string[][] = [
      [],
      permanents.slice(0, 3),
      [...battlefields.slice(0, 1), ...permanents.slice(0, 2)],
      [p, ...permanents.slice(0, 1)],
    ];
    const eventLocation = battlefields[0] === undefined ? { kind: "base", player: p } : { kind: "battlefield", id: battlefields[0] };
    const moveEndpoints = [{ kind: "base", player: p }, eventLocation];
    for (const filter of filters) {
      for (const source of from) {
        emit(id, "legalTargets", [p, filter, source, null, null, null, null], () => legalTargets(state, p as Any, filter, source ?? undefined));
      }
      if (Object.keys(filter).some((k) => RELATIVE_KEYS.includes(k))) {
        for (const chosen of chosenSets) {
          emit(id, "legalTargets", [p, filter, first ?? null, null, null, null, chosen], () =>
            legalTargets(state, p as Any, filter, first, undefined, undefined, undefined, chosen),
          );
        }
      }
      if (filter.atEventLocation || filter.atMoveEndpoint || filter.excludeEventSubject) {
        const subjects = permanents.slice(0, 1);
        emit(id, "legalTargets", [p, filter, first ?? null, eventLocation, moveEndpoints, subjects, null], () =>
          legalTargets(state, p as Any, filter, first, eventLocation as Any, moveEndpoints as Any, subjects),
        );
      }
    }

    for (const target of [...battlefields, ...players, ...permanents.slice(0, 2), "nowhere"]) {
      emit(id, "locationNamedBy", [target, p], () => locationNamedBy(state, target, p as Any));
    }
  }
}

function cardCases(id: number, state: Any, p: string, c: string, permanents: string[], battlefields: string[]): void {
  const call = (fn: string, args: unknown[], f: () => unknown): void => emit(id, fn, args, f);
  const type = state.cards[c].type;
  call("additionalCostsOf", [c], () => additionalCostsOf(state, c));
  call("legendSpellCost", [p, c], () => legendSpellCost(state, p as Any, c));
  call("paysAnyAmountOfPower", [c], () => paysAnyAmountOfPower(state, c));
  call("repeatCostsOf", [c, p], () => repeatCostsOf(state, c, p as Any));
  call("repeatCostsOf", [c, null], () => repeatCostsOf(state, c));
  call("flowCostsOf", [c, p], () => flowCostsOf(state, c, p as Any));
  call("timingGrantsFor", [p, c], () => timingGrantsFor(state, p as Any, c));
  call("optionalDiscountReaches", [p, c, null], () => optionalDiscountReaches(state, p as Any, c));
  for (const b of battlefields) {
    const destination = { kind: "battlefield", id: b };
    call("optionalDiscountReaches", [p, c, destination], () => optionalDiscountReaches(state, p as Any, c, destination as Any));
  }

  const repeats = quiet(() => repeatCostsOf(state, c, p as Any).length, 0);
  const optionSets: Any[] = [{}, { payOptional: true }];
  if (repeats > 0) optionSets.push({ payRepeats: [0] }, { payRepeats: [0, 0, repeats - 1], payOptional: true });
  optionSets.push({ payLegend: true }, { payOptional: true, payLegend: true });
  for (const options of optionSets) {
    call("nonResourceCostsOf", [p, c, options], () => nonResourceCostsOf(state, p as Any, c, options));
    call("choosingCostsOf", [p, c, options], () => choosingCostsOf(state, p as Any, c, options));
    // The chosen costs' pools, and what naming the first few of each earns.
    const choosing: Any[] = quiet(() => choosingCostsOf(state, p as Any, c, options), []);
    const costChoices: string[][] = [];
    for (const cost of choosing) {
      call("choicePoolFor", [p, cost, c], () => choicePoolFor(state, p as Any, cost, c));
      const pool: string[] = quiet(() => choicePoolFor(state, p as Any, cost, c), []);
      costChoices.push(pool.slice(0, typeof cost.count === "number" ? cost.count : 2));
    }
    if (choosing.length > 0) {
      call("chosenCostReduction", [p, c, options, costChoices], () => chosenCostReduction(state, p as Any, c, options, costChoices));
    }
  }

  // totalCostOf under the options a play can carry.
  const enemy = permanents.filter((each) => state.permanents[each]?.controller !== p).slice(0, 2);
  const costOptions: Any[] = [
    {},
    { payOptional: true },
    { payOptional: true, declineDiscount: true },
    { ignoreBaseCost: true, payOptional: true },
    { waiveEnergy: true },
    { reduceEnergy: 5 },
    { alternateCost: { energy: 1, power: { mind: 1 }, anyPower: 0 } },
    { payX: 2 },
    { payLegend: true },
    { playedFrom: "trash" },
    { playedFrom: "hand" },
    { targets: [...enemy, ...permanents.slice(0, 1)] },
    { targets: [...permanents, ...battlefields], payOptional: true },
    { chosenDiscount: { energy: 1, power: { body: 1 }, anyPower: 1 } },
  ];
  if (repeats > 0) costOptions.push({ payRepeats: [0, 0] }, { payRepeats: [repeats - 1, 0], payOptional: true });
  if (type === "unit" || type === "gear") {
    for (const b of battlefields) {
      costOptions.push({ destination: { kind: "battlefield", id: b } });
      costOptions.push({ destination: { kind: "battlefield", id: b }, effectPlay: true });
    }
    costOptions.push({ destination: { kind: "base", player: p } });
  }
  for (const [i, options] of costOptions.entries()) {
    if (i % SCALE.optionStride !== c.length % SCALE.optionStride) continue;
    call("totalCostOf", [p, c, options], () => totalCostOf(state, p as Any, c, options));
  }
  call("consumeDiscount", [p, c, null], () => projectState(consumeDiscount(state, p as Any, c)));
  if (FULL || c.length % 2 === 0) {
    call("consumeDiscount", [p, c, true], () => projectState(consumeDiscount(state, p as Any, c, true)));
  }
}

/** The parts of a state these functions change, records as ordered `[key, value]` pairs. */
function projectState(state: Any): Any {
  return {
    pendingDiscounts: state.pendingDiscounts,
    modifiers: state.modifiers,
    triggeredThisTurn: Object.entries(state.triggeredThisTurn),
  };
}
/** What `payNow` changes: the payer's runes, rune deck and pool, and the rune records. */
function projectPayNow(result: Any, p: string): Any {
  if (result === undefined) return null;
  const seat = result.state.players[p];
  return {
    seatRunes: seat.runes,
    runeDeck: seat.runeDeck,
    runePool: seat.runePool,
    runes: Object.entries(result.state.runes),
    events: result.events,
  };
}

writeFileSync(outPath, lines.join("\n") + "\n");
const cases = lines.filter((l) => l.startsWith('{"type":"case"')).length;
console.log(`${stateIndex} states, ${cases} cases, ${(lines.join("\n").length / 1e6).toFixed(2)} MB -> ${outPath}`);
