import { abilitiesOf, applyAction, candidates, controllerOf, keywordsOf, NO_TARGET, PAY_MOVE_TAX, totalCostOf } from "./engine.js";
import type { Action, CardId, Cost, GameEvent, GameState, PlayerId } from "./engine.js";

/**
 * What an agent chooses between: one decision, possibly several engine actions.
 *
 * The engine models paying for a card the way the rules do — exhaust runes
 * into a pool, then play — so every rune tap is its own action. Offered raw,
 * that makes rune taps half of every move list, and a searcher spends its
 * budget tapping and untapping. Here rune abilities are never offered on their
 * own; instead a play that is unaffordable now but affordable after tapping is
 * offered as a single move carrying the taps in front of it. Every move is
 * verified by running it through `applyAction`, so the engine stays the only
 * judge of legality.
 */
export interface Move {
  /** Engine actions, in order. Rune payments first, the real action last. */
  actions: Action[];
  /** The state after all of `actions`. Computed while checking legality, kept for free. */
  next: GameState;
  events: GameEvent[];
  kind: MoveKind;
  /** The card the move is made with, where there is one (base id, seat prefix stripped). */
  card?: string;
  label: string;
}

export type MoveKind =
  | "play"
  | "spell"
  | "ability"
  | "move"
  | "hide"
  | "pass"
  | "focus"
  | "endTurn"
  | "decide";

/** Whose decision the game is waiting on. */
export function whoActs(state: GameState): PlayerId {
  if (state.pending !== null) return state.pending.player;
  if (state.chain.length > 0 && state.priority !== null) return state.priority;
  if (state.showdown !== null) return state.showdown.focus;
  return state.turn.player;
}

/** "p2-gust-3" -> "gust". Card ids are stamped with seat and copy number. */
export function baseId(id: CardId): string {
  return id.replace(/^p\d-/, "").replace(/-\d+$/, "");
}

const isRuneAbility = (state: GameState, a: Action): boolean =>
  a.type === "activateAbility" && state.runes[a.sourceId] !== undefined;

const UNAFFORDABLE = new Set(["cannotAffordCost", "cannotPayAbilityCost"]);

export function legalMoves(state: GameState, player: PlayerId): Move[] {
  if (state.winner !== null) return [];
  const direct: Move[] = [];
  const unaffordable: Action[] = [];
  const runeActs: Action[] = [];

  for (const a of boundPlayVariants(candidates(state, player))) {
    if (a.type === "concede") continue;
    if (isRuneAbility(state, a)) {
      runeActs.push(a);
      continue;
    }
    // A standard move is always of your own unit; skipping the rest before
    // asking the engine is the single largest saving here.
    if (a.type === "standardMove" && (state.permanents[a.cardId] === undefined || controllerOf(state, a.cardId) !== player)) continue;
    const res = applyAction(state, a);
    if (res.ok) direct.push(toMove(state, [a], res.state, res.events));
    else if (UNAFFORDABLE.has(res.reason)) unaffordable.push(a);
  }

  if (unaffordable.length > 0 && runeActs.length > 0) {
    direct.push(...payFor(state, player, unaffordable, runeActs));
  }
  direct.push(...groupMoves(state, direct));
  return dedupe(payAnswersFromSpareRunes(state, fundOptionalCosts(state, direct, runeActs)));
}

/**
 * An answer whose cost the engine pays straight from the runes (a trigger's
 * "you may pay [1]" comes due as it finalizes, with no step for the player to
 * tap in) has the engine exhaust ready runes in board order. Tap the same
 * number first, in the payer's order, so the Energy is waiting in the pool
 * and the runes of a Domain the hand needs stay ready: Emperor's Dais's [1]
 * used to take the only Calm rune while Fury runes were free. Kept only if
 * it pays the same answer with no more runes than the engine would use.
 */
function payAnswersFromSpareRunes(state: GameState, moves: Move[]): Move[] {
  return moves.map((m) => {
    const a = m.actions[0]!;
    if (m.kind !== "decide" || m.actions.length !== 1 || a.type !== "decide") return m;
    const payer = a.playerId;
    const ready = (s: GameState): CardId[] => (s.players[payer]?.runes ?? []).filter((id) => s.runes[id]?.exhausted === false);
    const before = ready(state);
    const auto = before.filter((id) => m.next.runes[id]?.exhausted === true);
    if (auto.length === 0) return m;
    const taps = spareFirst(state, payer, before.map((id): Action => ({ type: "activateAbility", playerId: payer, sourceId: id, abilityIndex: 0 }))).slice(0, auto.length);
    if (taps.every((t) => t.type === "activateAbility" && auto.includes(t.sourceId))) return m;
    const tapped = applyAll({ state, actions: [] }, taps);
    if (tapped === undefined || JSON.stringify(tapped.state.pending?.prompt) !== JSON.stringify(state.pending?.prompt)) return m;
    const res = applyAction(tapped.state, a);
    if (!res.ok || unpaid(res.events, a, answeredSource(state))) return m;
    // The same runes left, on the board and ready: nothing more was spent.
    const left = (s: GameState): string => `${(s.players[payer]?.runes ?? []).length}/${ready(s).length}`;
    if (left(res.state) !== left(m.next)) return m;
    return { ...toMove(state, [...tapped.actions, a], res.state, res.events), label: m.label };
  });
}

/**
 * Questions that are never about a payment: assigning or ordering combat
 * damage, ordering replacements, a mulligan, Predict, which battlefield or
 * opponent. An `abilityDeclined` among the events of one of these belongs to
 * something that happened afterwards (the combat an assignment finishes ends
 * in a conquer, and Emperor's Dais's "pay [1]" comes off the chain unpaid),
 * so the answer itself did not fizzle.
 */
const NEVER_PAID = new Set([
  "assignCombatDamage",
  "orderDamage",
  "orderReplacements",
  "mulligan",
  "predict",
  "orderPredicted",
  "chooseStagedBattlefield",
  "chooseOpponent",
]);

/**
 * The card whose ability the open question belongs to, when the question
 * names a chain item (`chainIndex`: a "you may", its targets, its mode or its
 * chosen cost); undefined for any other question.
 */
function answeredSource(state: GameState): CardId | undefined {
  const prompt = state.pending?.prompt as { chainIndex?: number } | undefined;
  const item = prompt?.chainIndex === undefined ? undefined : state.chain[prompt.chainIndex];
  if (item === undefined) return undefined;
  return item.kind === "spell" ? item.cardId : item.sourceId;
}

/**
 * The answer came to nothing for want of payment: a "you may pay" that was
 * declined, or Hard Bargain's "unless its controller pays [2]" answered with
 * the spell to pay for and countering it all the same. Only the answering
 * player's own ability counts: another player's trigger declining later in
 * the same move says nothing about this answer. When the question belongs to
 * a chain item (`source`), only that item's decline counts: Void Burrower's
 * "yes" (its cost is exhausting the Legend) read "can't pay, fizzles" when a
 * Hall of Legends trigger of the same player, unpayable with every rune
 * exhausted, came off the chain in the same move.
 */
const unpaid = (events: GameEvent[], answer: Action, source?: CardId): boolean =>
  events.some((e) => e.type === "abilityDeclined" && (answer.type !== "decide" || e.playerId === answer.playerId) && (source === undefined || e.cardId === source)) ||
  (answer.type === "decide" && (answer.targets ?? []).some((id) => events.some((e) => e.type === "spellCountered" && e.cardId === id)));
const declined = (state: GameState, m: Move): boolean => {
  const prompt = state.pending?.prompt;
  if (NEVER_PAID.has(prompt?.kind ?? "")) return false;
  // A card chosen while an effect resolves (Lightning Rush's, Sabotage's) leads to no payment unless the question
  // says it does (`mayFund`: The Harrowing, Last Rites). A decline in the same move is another ability's: Abandoned
  // Hall's "+1 [M]" for a player with no unit there read every Lightning Rush card as "can't pay, fizzles"
  // (playtest, 2026-11-16).
  if (prompt?.kind === "chooseFromRevealed" && prompt.mayFund !== true) return false;
  return unpaid(m.events, m.actions[m.actions.length - 1]!, answeredSource(state));
};

/**
 * "You may pay [1] to …" — the engine takes the "yes" and then declines it if
 * the pool can't cover the cost, so a player with ready runes but an empty
 * pool silently gets nothing. Fund the "yes" from runes the way a play is
 * funded; if nothing can fund it, drop the "yes" (it is a "no" in disguise).
 */
function fundOptionalCosts(state: GameState, moves: Move[], runeActs: Action[]): Move[] {
  const out: Move[] = [];
  for (const m of moves) {
    const a = m.actions[m.actions.length - 1]!;
    // Any answer that ends in "declined" for want of payment: the "yes" of a
    // "you may pay…", or the target pick after which the cost comes due.
    // A cost that names something to choose (Deceiver's "discard 1") is not
    // one of these while it can be paid: the answer leads to the engine's
    // `chooseCost` question instead of a decline.
    if (!(m.kind === "decide" && a.type === "decide" && a.perform !== false && declined(state, m))) {
      out.push(m);
      continue;
    }
    let paid: Move | undefined;
    // While a decision is open the engine's candidate list holds only answers,
    // so build the payer's rune taps directly (R357.1.a / R444.2.c let them be
    // used). Energy first; then Power, which the Harrowing's "you must still
    // pay its Power cost" needs and a tap never gives — recycling runes, or a
    // Seal of Discord or a Gold; then both together.
    const payer = a.playerId;
    const source = answeredSource(state);
    const runes = state.players[payer]?.runes ?? [];
    // In the payer's order: the runes of a Domain the hand needs are tapped
    // last. Each ready rune once (the candidate list may already hold them).
    const taps: Action[] = spareFirst(
      state,
      payer,
      runes
        .filter((id) => state.runes[id]?.exhausted === false)
        .map((id): Action => ({ type: "activateAbility", playerId: payer, sourceId: id, abilityIndex: 0 })),
    );
    // Exhausted runes first: recycling a ready one throws away its Energy.
    const power: Action[] = [
      ...resourcePermanents(state, payer),
      ...[...runes]
        .sort((x, y) => (state.runes[y]?.exhausted ? 1 : 0) - (state.runes[x]?.exhausted ? 1 : 0))
        .map((id): Action => ({ type: "activateAbility", playerId: payer, sourceId: id, abilityIndex: 1 })),
    ];
    for (const sequence of [taps, power, [...taps, ...power]]) {
      let step: { state: GameState; actions: Action[] } = { state, actions: [] };
      for (const tap of sequence) {
        const t = applyAction(step.state, tap);
        if (!t.ok) continue;
        // A rune use that raises a question of its own (Battle Mistress: "when
        // you recycle a rune, you may...") doesn't fund this answer: the answer
        // would land on the new question, and the rune would be gone for nothing.
        if (JSON.stringify(t.state.pending?.prompt) !== JSON.stringify(state.pending?.prompt)) continue;
        step = { state: t.state, actions: [...step.actions, tap] };
        const res = applyAction(step.state, a);
        if (res.ok && !unpaid(res.events, a, source)) {
          paid = floatEnergy(state, trimmed(state, step.actions, a) ?? toMove(state, [...step.actions, a], res.state, res.events));
          break;
        }
      }
      if (paid !== undefined) break;
    }
    // Unfundable: still a legal answer (and sometimes the only one), so keep
    // it — but say plainly that it will come to nothing, and why.
    out.push(paid ?? { ...m, label: `${m.label} (${fizzleReason(state)}, fizzles)` });
  }
  return out;
}

/**
 * Why an answer that comes to nothing does. A trigger with no cost to pay
 * fails only for want of a legal choice (R355.8: the ability does not go on
 * the chain), as Veiled Temple's "ready a friendly gear" with no gear or
 * Pickpocket with no cheap gear to kill do; those were labelled "can't pay"
 * with every rune ready.
 */
function fizzleReason(state: GameState): string {
  const prompt = state.pending?.prompt as { chainIndex?: number } | undefined;
  const item = prompt?.chainIndex === undefined ? undefined : state.chain[prompt.chainIndex];
  if (item?.kind !== "trigger") return "can't pay";
  const arms = item.ability.modes ?? [];
  const armCosts = item.mode === undefined ? arms.some((arm) => (arm.costs ?? []).length > 0) : (arms[item.mode]?.costs ?? []).length > 0;
  return (item.ability.costs ?? []).length === 0 && !armCosts ? "no legal target" : "can't pay";
}

/**
 * The same payment with every rune use it did not need taken out. Runes are
 * tried in board order, so a Chaos cost could recycle the Order runes ahead
 * of the Chaos ones first (The Harrowing playing Baron Nashor spent three
 * Order runes for nothing).
 */
function trimmed(state: GameState, uses: Action[], answer: Action): Move | undefined {
  const source = answeredSource(state);
  let keep = [...uses];
  for (let i = keep.length - 1; i >= 0; i -= 1) {
    const without = [...keep.slice(0, i), ...keep.slice(i + 1)];
    let s1: GameState | undefined = state;
    for (const act of without) {
      const r = applyAction(s1, act);
      if (!r.ok) { s1 = undefined; break; }
      s1 = r.state;
    }
    if (s1 === undefined) continue;
    const res = applyAction(s1, answer);
    if (res.ok && !unpaid(res.events, answer, source)) keep = without;
  }
  let s2: GameState = state;
  for (const act of keep) {
    const r = applyAction(s2, act);
    if (!r.ok) return undefined;
    s2 = r.state;
  }
  const res = applyAction(s2, answer);
  return res.ok ? toMove(state, [...keep, answer], res.state, res.events) : undefined;
}

/**
 * The payer's permanents with a [Reaction] ability that Adds (Seal of Discord,
 * a Gold token), as the actions that use them. The engine accepts these while
 * a payment is being funded; the candidate list does not offer them then.
 */
function resourcePermanents(state: GameState, payer: PlayerId): Action[] {
  const out: Action[] = [];
  for (const permanent of Object.values(state.permanents)) {
    if (controllerOf(state, permanent.cardId) !== payer || permanent.exhausted) continue;
    abilitiesOf(state, permanent.cardId).forEach((ability, abilityIndex) => {
      if (ability.kind !== "activated" || ability.timing !== "reaction") return;
      if (ability.effect.op !== "addEnergy" && ability.effect.op !== "addPower") return;
      out.push({ type: "activateAbility", playerId: payer, sourceId: permanent.cardId, abilityIndex });
    });
  }
  return out;
}

/**
 * Rune abilities as explicit moves — tap for energy or recycle for power —
 * for a person who wants to choose which rune pays. Bots never need these:
 * auto-pay already picks the cheapest payment.
 */
export function runeMoves(state: GameState, player: PlayerId): Move[] {
  const out: Move[] = [];
  for (const a of candidates(state, player)) {
    if (!isRuneAbility(state, a) || a.type !== "activateAbility") continue;
    const res = applyAction(state, a);
    if (!res.ok) continue;
    const kind = runeKind(state, a);
    const rune = state.runes[a.sourceId]!;
    const label = kind === "recycle"
      ? `recycle ${name(state, a.sourceId)} (+1 ${rune.domain} power)`
      : `tap ${name(state, a.sourceId)} (+1 energy)`;
    out.push({ actions: [a], next: res.state, events: res.events, kind: "ability", card: "rune", label });
  }
  return out;
}

/**
 * R144.3 — several units may make their standard move together, as one
 * action, to one destination. For every destination at least two units can
 * reach, offer all of them going at once: one at a time, the first arrival
 * opens a showdown and the rest can no longer follow.
 */
function groupMoves(state: GameState, singles: Move[]): Move[] {
  const byDest = new Map<string, Action[]>();
  for (const m of singles) {
    const a = m.actions[0]!;
    if (m.kind !== "move" || m.actions.length !== 1 || a.type !== "standardMove") continue;
    const key = JSON.stringify(a.destination);
    byDest.set(key, [...(byDest.get(key) ?? []), a]);
  }
  const out: Move[] = [];
  for (const acts of byDest.values()) {
    if (acts.length < 2) continue;
    for (const members of groupsOf(acts)) {
      const first = members[0]!;
      if (first.type !== "standardMove") continue;
      const group: Action = {
        type: "standardMove",
        playerId: first.playerId,
        cardId: first.cardId,
        destination: first.destination,
        alsoMove: members.slice(1).map((a) => (a.type === "standardMove" ? a.cardId : "")),
      };
      const res = applyAction(state, group);
      if (res.ok) out.push(toMove(state, [group], res.state, res.events));
    }
  }
  return out;
}

/**
 * Which groups of 2+ units to offer moving together. Every group while there
 * are few enough to list (up to 4 units: 11 groups); beyond that every pair,
 * every "all but one", and all of them, so the list (and the search's
 * branching) stays bounded. It used to offer only all of them, so with three
 * ready units no pair could go together.
 */
function groupsOf<T>(items: T[]): T[][] {
  const out: T[][] = [];
  if (items.length <= 4) {
    for (let mask = 1; mask < 1 << items.length; mask += 1) {
      const pick = items.filter((_, i) => (mask >> i) & 1);
      if (pick.length >= 2) out.push(pick);
    }
    return out;
  }
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) out.push([items[i]!, items[j]!]);
  }
  for (let i = 0; i < items.length; i += 1) out.push(items.filter((_, k) => k !== i));
  out.push([...items]);
  return out;
}

// ---------------------------------------------------------------------------
// Payment planning
// ---------------------------------------------------------------------------

interface Step {
  state: GameState;
  actions: Action[];
}

function runeKind(state: GameState, a: Action): "exhaust" | "recycle" | undefined {
  if (a.type !== "activateAbility") return undefined;
  const ability = abilitiesOf(state, a.sourceId)[a.abilityIndex];
  if (ability?.kind !== "activated") return undefined;
  if (ability.costs.some((c) => c.kind === "exhaustSelf")) return "exhaust";
  if (ability.costs.some((c) => c.kind === "recycleSelf")) return "recycle";
  return undefined;
}

function applyAll(from: Step, actions: Action[]): Step | undefined {
  let state = from.state;
  for (const a of actions) {
    const res = applyAction(state, a);
    if (!res.ok) return undefined;
    state = res.state;
  }
  return { state, actions: [...from.actions, ...actions] };
}

/**
 * The most variants of one play a move list offers, where variants differ only in their targets and in what a cost
 * chooses (`playVariantKey`). Bellows Breath's "up to three units at the same location", paid with a Legend whose
 * cost exhausts three units, on a board of 85 units, is 1,534 target choices times 132 cost choices, twice
 * (with and without Repeat): 202,000 variants. In a game of two random legal decks the fourth rented run's trainer
 * stood an hour inside that one step, trying each and planning a payment for each, its memory growing to 67 GB
 * (plan/STATUS.md). Past this cap the variants kept are those with the fewest targets (a declined slot,
 * `NO_TARGET`, is none), then the fewest cards a cost chooses, in the engine's order: every single target, then
 * pairs. Fewer is always legal for "up to"; a play that must have more keeps the first of its own. The engine's
 * legality is untouched: this bounds what a bot chooses from.
 */
export const PLAY_VARIANT_CAP = 256;

const realTargets = (a: Action): number =>
  ("targets" in a && Array.isArray(a.targets) ? a.targets : []).filter((t) => t !== NO_TARGET).length;
const costChosen = (a: Action): number =>
  ("costChoices" in a && Array.isArray(a.costChoices) ? a.costChoices : []).reduce((n: number, c: unknown[]) => n + c.length, 0);

/** A play less its targets and cost choices; undefined for actions that have neither. */
function playVariantKey(a: Action): string | undefined {
  if (a.type !== "playSpell" && a.type !== "activateAbility" && a.type !== "playUnitFromHand") return undefined;
  const { targets: _targets, costChoices: _choices, ...rest } = a as Action & { targets?: unknown; costChoices?: unknown };
  return JSON.stringify(rest);
}

/** `candidates` with no play past `PLAY_VARIANT_CAP` variants: see there. */
export function boundPlayVariants(actions: Action[]): Action[] {
  const groups = new Map<string, number[]>();
  actions.forEach((a, i) => {
    const key = playVariantKey(a);
    if (key === undefined) return;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [i]);
    else group.push(i);
  });
  const drop = new Set<number>();
  for (const group of groups.values()) {
    if (group.length <= PLAY_VARIANT_CAP) continue;
    const order = [...group].sort(
      (x, y) => realTargets(actions[x]!) - realTargets(actions[y]!) || costChosen(actions[x]!) - costChosen(actions[y]!) || x - y,
    );
    for (const i of order.slice(PLAY_VARIANT_CAP)) drop.add(i);
  }
  return drop.size === 0 ? actions : actions.filter((_, i) => !drop.has(i));
}

/** Group candidates that differ only in targets, so one plan serves them all. */
function payKey(a: Action): string {
  switch (a.type) {
    case "playSpell":
      return `spell|${a.cardId}|${a.payOptional}|${(a.payRepeats ?? []).join()}|${a.playFrom}|${JSON.stringify(a.costChoices)}|${a.payLegend === true}|${a.payX ?? 0}|${a.discountPower === true}`;
    case "playUnitFromHand":
      return `unit|${a.cardId}|${a.payOptional}|${JSON.stringify(a.costChoices)}|${a.declineDiscount === true}|${a.discountPower === true}`;
    case "activateAbility":
      return `ab|${a.sourceId}|${a.abilityIndex}|${a.mode}|${JSON.stringify(a.costChoices)}`;
    case "hide":
      return `hide|${a.cardId}`;
    default:
      return JSON.stringify(a);
  }
}

/**
 * Cheapest rune payment that makes each candidate legal: fewest runes
 * exhausted, and recycles (which cost the rune itself for the rest of the
 * game) only when Power is actually needed.
 */
function payFor(state: GameState, player: PlayerId, wanted: Action[], runeActs: Action[]): Move[] {
  // Every attempt below replays rune taps from `state`, and most share their
  // opening taps. The engine is deterministic, so a sequence of rune actions
  // is applied once per call and reused: same answers, a fraction of the work.
  const memo = new Map<string, Step | null>();
  const runeKey = (a: Action): string => (a.type === "activateAbility" ? `${a.sourceId}#${a.abilityIndex}` : JSON.stringify(a));
  const fromState = (actions: Action[]): Step | undefined => {
    let step: Step = { state, actions: [] };
    let key = "";
    for (const a of actions) {
      key += `|${runeKey(a)}`;
      const hit = memo.get(key);
      if (hit === null) return undefined;
      if (hit !== undefined) {
        step = hit;
        continue;
      }
      const res = applyAction(step.state, a);
      if (!res.ok) {
        memo.set(key, null);
        return undefined;
      }
      step = { state: res.state, actions: [...step.actions, a] };
      memo.set(key, step);
    }
    return step;
  };
  const exhausts = spareFirst(state, player, runeActs.filter((a) => runeKind(state, a) === "exhaust"));
  // Tapped runes first: recycling a ready one throws away its Energy, so of
  // two runes of the same Domain the exhausted one pays the Power.
  const tapped = (a: Action): number => (a.type === "activateAbility" && state.runes[a.sourceId]?.exhausted === true ? 0 : 1);
  const recycles = runeActs
    .filter((a) => runeKind(state, a) === "recycle")
    .map((a, i) => ({ a, i }))
    .sort((x, y) => tapped(x.a) - tapped(y.a) || x.i - y.i)
    .map((x) => x.a);

  // S_k: the first k ready runes exhausted.
  const prefixes: Step[] = [{ state, actions: [] }];
  // Runes already tapped are offered too but can't pay; skip them rather than
  // stopping, or one tapped rune early in the list hides every ready one after it.
  const readyExhausts: Action[] = [];
  for (const a of exhausts) {
    const next = fromState([...readyExhausts, a]);
    if (next === undefined) continue;
    prefixes.push(next);
    readyExhausts.push(a);
  }
  const full = prefixes[prefixes.length - 1]!;

  // The most anyone could have: every rune exhausted, then every rune recycled.
  let max = full;
  const maxActs = [...readyExhausts];
  for (const a of recycles) {
    const next = fromState([...maxActs, a]);
    if (next === undefined) continue;
    max = next;
    maxActs.push(a);
  }

  const domainOf = (a: Action): string =>
    a.type === "activateAbility" ? (state.runes[a.sourceId]?.domain ?? "") : "";
  // Domains with exhausted runes first: a cost any Domain can pay ([A], or
  // hiding a card) should recycle a rune that has no Energy left to give.
  const spent = (d: string): number =>
    recycles.filter((a) => domainOf(a) === d && a.type === "activateAbility" && state.runes[a.sourceId]?.exhausted === true).length;
  // Then the Domain there is most of to spare: runes on the board less the
  // Power the cards in hand still need. An any-Domain cost (an [A] Equip)
  // used to recycle the only Order rune while six Fury runes sat idle.
  const needs = powerNeeds(state, player);
  const spare = (d: string): number => {
    const have = (state.players[player]?.runes ?? []).filter((id) => state.runes[id]?.domain === d).length;
    return have - (needs.get(d) ?? 0);
  };
  const domains = [...new Set(recycles.map(domainOf))].sort((x, y) => spent(y) - spent(x) || spare(y) - spare(x));
  // Recycling more runes than a play's Power cost is never its cheapest plan, so
  // the combinations stop at the dearest Power cost among the plays: at least 3,
  // the depth this always searched (an ability's price isn't read here). A fixed
  // 3 hid every card costing 4 Power or more (Elder Dragon, Time Warp,
  // Commander Ledros), however many runes paid for it.
  let deepest = 3;
  for (const target of wanted) {
    const price = costOfPlay(state, player, target);
    if (price === undefined) continue;
    const power = Object.values(price.power).reduce((sum: number, n) => sum + (n ?? 0), 0) + price.anyPower;
    if (power > deepest) deepest = power;
  }
  const combos = recycleCombos(domains, Math.min(deepest, recycles.length));

  /**
   * Recycle one rune per domain in `combo`, preferring runes that are already
   * exhausted: tapped earlier this turn, or by this payment's first k taps.
   * Recycling a ready rune throws away the Energy it could still give.
   */
  const recycleFor = (k: number, combo: string[]): Action[] | undefined => {
    const exhausted = new Set([
      ...readyExhausts.slice(0, k).map((a) => (a.type === "activateAbility" ? a.sourceId : "")),
      ...Object.keys(state.runes).filter((id) => state.runes[id]!.exhausted),
    ]);
    const used = new Set<string>();
    const out: Action[] = [];
    for (const d of combo) {
      const options = recycles
        .filter((a) => domainOf(a) === d && a.type === "activateAbility" && !used.has(a.sourceId))
        .sort((x, y) => {
          const ex = x.type === "activateAbility" && exhausted.has(x.sourceId) ? 0 : 1;
          const ey = y.type === "activateAbility" && exhausted.has(y.sourceId) ? 0 : 1;
          return ex - ey;
        });
      const chosen = options[0];
      if (chosen === undefined || chosen.type !== "activateAbility") return undefined;
      used.add(chosen.sourceId);
      out.push(chosen);
    }
    return out;
  };

  const plans = new Map<string, { k: number; combo: string[] } | null>();
  const moves: Move[] = [];

  const idOf = (a: Action): string => (a.type === "activateAbility" ? a.sourceId : "");

  /**
   * The same k taps and recycled domains, but spending as few runes as it can:
   * recycle runes that were already tapped before this payment first, and take
   * the energy taps from the runes about to be recycled (tap, then recycle the
   * same rune: energy and power from one card). Paying Punch First's [1] +
   * [B][B] used to tap a Calm rune and recycle two other Body runes, leaving
   * one fewer ready rune than it had to.
   */
  const tight = (k: number, combo: string[], target: Action): Move | undefined => {
    const used = new Set<string>();
    const rec: Action[] = [];
    for (const d of combo) {
      const pick = recycles
        .filter((a) => domainOf(a) === d && !used.has(idOf(a)))
        .sort((x, y) => (state.runes[idOf(y)]?.exhausted ? 1 : 0) - (state.runes[idOf(x)]?.exhausted ? 1 : 0))[0];
      if (pick === undefined) return undefined;
      used.add(idOf(pick));
      rec.push(pick);
    }
    const taps = [...readyExhausts]
      .sort((x, y) => (used.has(idOf(y)) ? 1 : 0) - (used.has(idOf(x)) ? 1 : 0))
      .slice(0, k);
    if (taps.length < k) return undefined;
    const paid = fromState([...taps, ...rec]);
    if (paid === undefined) return undefined;
    const res = applyAction(paid.state, target);
    if (!res.ok) return undefined;
    return floatEnergy(state, toMove(state, [...paid.actions, target], res.state, res.events));
  };

  const attempt = (k: number, combo: string[], target: Action): Move | undefined => {
    const snug = tight(k, combo, target);
    if (snug !== undefined) return snug;
    const base = prefixes[k];
    if (base === undefined) return undefined;
    const rec = combo.length > 0 ? recycleFor(k, combo) : [];
    if (rec === undefined) return undefined;
    const paid = combo.length > 0 ? fromState([...readyExhausts.slice(0, k), ...rec]) : base;
    if (paid === undefined) return undefined;
    const res = applyAction(paid.state, target);
    if (!res.ok) return undefined;
    return floatEnergy(state, toMove(state, [...paid.actions, target], res.state, res.events));
  };

  for (const target of wanted) {
    // Unpayable even with everything spent. Checked with the runes only
    // tapped as well: a recycle can raise a question of its own (Battle
    // Mistress: "When you recycle a rune, you may ... play a Gold"), which
    // blocks the play behind it, and that used to hide every card, Energy-only
    // ones included.
    if (!applyAction(max.state, target).ok && !applyAction(full.state, target).ok) continue;
    // Targets change the price when one of them is an enemy with [Deflect]
    // (R809: extra Power per such target), so those are part of the key: one
    // plan per card used to make every option after a Deflect one overpay a
    // rune, and dropped them all when the Deflect one couldn't be paid.
    const taxed = ((target as { targets?: CardId[] }).targets ?? [])
      .filter((id) => state.permanents[id] !== undefined && controllerOf(state, id) !== player && keywordsOf(state, id).includes("deflect"))
      .sort();
    // A cost aura can also price by what is chosen (Sandswept Tomb: a spell
    // choosing a friendly unit there costs [A] less), so the card's cost for
    // these targets is part of the key too. Keyed on Deflect alone, the plan
    // for a dearer target was reused for a cheaper one and recycled a rune
    // the spell did not need.
    const price = costOfPlay(state, player, target);
    const priced = price === undefined ? "" : JSON.stringify(price);
    const key = `${payKey(target)}|deflect:${taxed.join()}|cost:${priced}`;
    const known = plans.get(key);
    if (known === null) continue;
    if (known !== undefined) {
      const m = attempt(known.k, known.combo, target);
      if (m !== undefined) {
        moves.push(m);
        continue;
      }
    }
    let found: { k: number; combo: string[] } | null = null;
    // Cheapest recycle combination at full exhaustion, then fewest exhausts with it.
    for (const combo of combos) {
      const all = attempt(prefixes.length - 1, combo, target);
      if (all === undefined) continue;
      // Fewest exhausts that still pay: more runes tapped never makes a
      // payment fail, so binary-search k instead of trying 0, 1, 2, ...
      let lo = 0;
      let hi = prefixes.length - 1;
      let best = all;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const m = attempt(mid, combo, target);
        if (m !== undefined) {
          hi = mid;
          best = m;
        } else lo = mid + 1;
      }
      moves.push(hi === prefixes.length - 1 ? all : best);
      found = { k: hi, combo };
      break;
    }
    plans.set(key, found);
  }
  return moves;
}

/**
 * The Power of each Domain this player still has a use for: the Power costs
 * of the cards in hand and of the Chosen Champion waiting in its zone, and of
 * the activated abilities on the Legend and on the permanents they control.
 */
function powerNeeds(state: GameState, player: PlayerId): Map<string, number> {
  const need = new Map<string, number>();
  const add = (power: Record<string, number | undefined> | undefined): void => {
    for (const [d, n] of Object.entries(power ?? {})) need.set(d, (need.get(d) ?? 0) + (n ?? 0));
  };
  const p = state.players[player];
  if (p === undefined) return need;
  for (const id of [...p.hand, ...(p.champion !== null ? [p.champion] : [])]) add(state.cards[id]?.cost.power);
  const sources = [
    ...(p.legend !== null ? [p.legend] : []),
    // A legend Neeko, Blending In added (R107.4.d.1, 2026-10-09).
    ...(p.addedLegends ?? []).map((l) => l.cardId),
    ...Object.values(state.permanents).filter((x) => controllerOf(state, x.cardId) === player).map((x) => x.cardId),
  ];
  for (const id of sources) {
    if (state.runes[id] !== undefined) continue;
    for (const ability of abilitiesOf(state, id)) {
      if (ability.kind !== "activated") continue;
      for (const c of ability.costs) if (c.kind === "pay") add(c.cost.power);
    }
  }
  return need;
}

/**
 * Energy can come from any rune, so tap the ones least likely to be missed.
 * Each Domain keeps back as many ready runes as the Power the player still
 * has a use for in it (`powerNeeds`); the runes beyond that are spare. Spare
 * runes are tapped first, those of the Domain whose Power is needed least
 * before the others, and the kept-back runes only after every spare one, the
 * Domain that is least short first. Ties keep board order, so the choice is
 * the same every time.
 *
 * A Power cost can be paid by recycling an exhausted rune too, so this never
 * decides what is legal: it keeps the runes of a Domain the hand wants ready.
 * Counting only how many runes a Domain had to spare used to tap Calm runes
 * for En Garde in a Calm and Body deck holding Charm and Defy, because there
 * were more Calm runes than Body ones.
 */
function spareFirst(state: GameState, player: PlayerId, exhausts: Action[]): Action[] {
  const idOf = (a: Action): string => (a.type === "activateAbility" ? a.sourceId : "");
  const domainOf = (a: Action): string => state.runes[idOf(a)]?.domain ?? "";
  const ready = (a: Action): boolean => state.runes[idOf(a)]?.exhausted === false;
  const need = powerNeeds(state, player);
  const readyCount = new Map<string, number>();
  for (const a of exhausts) if (ready(a)) readyCount.set(domainOf(a), (readyCount.get(domainOf(a)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return exhausts
    .map((a, i) => {
      const d = domainOf(a);
      const wanted = need.get(d) ?? 0;
      const spare = (readyCount.get(d) ?? 0) - wanted;
      // The first `spare` ready runes of a Domain are free to tap; the rest are kept back.
      const nth = seen.get(d) ?? 0;
      if (ready(a)) seen.set(d, nth + 1);
      return { a, i, kept: nth < spare ? 0 : 1, wanted, spare };
    })
    .sort((x, y) => x.kept - y.kept || (x.kept === 0 ? x.wanted - y.wanted : 0) || y.spare - x.spare || x.i - y.i)
    .map((x) => x.a);
}

/**
 * `totalCostOf` for a play, as the plan's key and the recycle search's depth
 * read it; undefined for anything else, or when it throws.
 */
function costOfPlay(state: GameState, player: PlayerId, target: Action): Cost | undefined {
  if (target.type !== "playSpell" && target.type !== "playUnitFromHand") return undefined;
  const chosen = (target as { targets?: CardId[] }).targets;
  try {
    return totalCostOf(state, player, target.cardId, { ...(chosen !== undefined ? { targets: chosen } : {}), ...(target.payOptional === true ? { payOptional: true } : {}), ...(target.type === "playSpell" && target.payLegend === true ? { payLegend: true } : {}), ...(target.type === "playSpell" && (target.payX ?? 0) > 0 ? { payX: target.payX } : {}), ...(target.type === "playUnitFromHand" && target.destination !== undefined ? { destination: target.destination } : {}), ...(target.type === "playUnitFromHand" && target.declineDiscount === true ? { declineDiscount: true } : {}), ...(target.discountPower === true ? { discountPower: true } : {}) });
  } catch {
    return undefined;
  }
}

/** Multisets of domains, smallest first: [], [a], [b], [a,a], [a,b], ... */
function recycleCombos(domains: string[], maxSize: number): string[][] {
  const out: string[][] = [[]];
  let layer: string[][] = [[]];
  for (let size = 1; size <= maxSize; size += 1) {
    const next: string[][] = [];
    for (const prefix of layer) {
      const start = prefix.length === 0 ? 0 : domains.indexOf(prefix[prefix.length - 1]!);
      for (let i = start; i < domains.length; i += 1) next.push([...prefix, domains[i]!]);
    }
    out.push(...next);
    layer = next;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Where a token stands in the order tokens were made: the engine's ids end in its count (`token-gold-7`). */
const madeAt = (id: CardId): number => Number(/-(\d+)$/.exec(id)?.[1] ?? Number.MAX_SAFE_INTEGER);

/**
 * The number that tells a permanent from others of its name, in labels and on
 * the board ("Yasuo #2"), or undefined when nothing shares its name.
 *
 * Cards are numbered among the permanents of that name on the board now, in
 * id order. Tokens are numbered by when they were made, among every token of
 * that name the game has made (the engine keeps a token's card after it
 * ceases to exist), so the number stays with the token: with two Golds,
 * using "Gold #1" used to rename the other "Gold", and a planned
 * "=use Gold #2#0" then named no move. A game's only Gold so far is "Gold".
 */
export function copyNumber(state: GameState, id: CardId): number | undefined {
  if (state.permanents[id] === undefined) return undefined;
  const n = state.cards[id]?.name;
  if (state.cards[id]?.isToken === true) {
    const made = Object.keys(state.cards)
      .filter((other) => state.cards[other]?.isToken === true && state.cards[other]?.name === n && state.battlefields[other] === undefined)
      .sort((x, y) => madeAt(x) - madeAt(y) || (x < y ? -1 : x > y ? 1 : 0));
    if (made.length > 1) return made.indexOf(id) + 1;
  }
  const same = Object.keys(state.permanents).filter((other) => state.cards[other]?.name === n).sort();
  return same.length > 1 ? same.indexOf(id) + 1 : undefined;
}

function name(state: GameState, id: CardId | undefined): string {
  if (id === undefined) return "?";
  const n = state.cards[id]?.name ?? id;
  // Two players can bring the same battlefield (only one deck may not hold
  // two). Then every label read "Threshold of the Gray" for both, so say whose.
  const bf = state.battlefields[id];
  if (bf !== undefined && state.battlefieldOrder.some((other) => other !== id && state.cards[other]?.name === n)) {
    return `${n} (${bf.owner ?? id.split("-")[0]})`;
  }
  // Two copies of a unit on the board (a second Yasuo) gave identical move
  // labels, so number them in a stable order.
  const copy = copyNumber(state, id);
  if (copy !== undefined) return `${n} #${copy}`;
  // Two copies of a spell on the chain (two Star-Crossed): say what each
  // one chose, so a counter names the copy it hits.
  const spells = state.chain.filter((item) => item.kind === "spell" && state.cards[item.cardId]?.name === n);
  const item = spells.find((s) => s.kind === "spell" && s.cardId === id);
  if (spells.length > 1 && item?.kind === "spell" && item.targets.length > 0) {
    return `${n} (on ${item.targets.map((t) => state.cards[t]?.name ?? t).join(", ")})`;
  }
  return n;
}

/**
 * A ready rune recycled for Power can be tapped for Energy first: the Energy
 * floats in the pool for the rest of the turn, so recycling it untapped
 * throws that Energy away. Every payment taps such a rune before recycling it.
 */
function floatEnergy(state: GameState, move: Move): Move {
  const before = move.actions.slice(0, -1);
  const target = move.actions[move.actions.length - 1]!;
  const tapped = new Set(before.flatMap((x) => (x.type === "activateAbility" && runeKind(state, x) === "exhaust" ? [x.sourceId] : [])));
  const out: Action[] = [];
  let changed = false;
  for (const x of before) {
    if (x.type === "activateAbility" && runeKind(state, x) === "recycle" && state.runes[x.sourceId]?.exhausted === false && !tapped.has(x.sourceId)) {
      out.push({ type: "activateAbility", playerId: x.playerId, sourceId: x.sourceId, abilityIndex: 0 });
      tapped.add(x.sourceId);
      changed = true;
    }
    out.push(x);
  }
  if (!changed) return move;
  let s: GameState = state;
  let events: GameEvent[] = [];
  for (const x of [...out, target]) {
    const r = applyAction(s, x);
    if (!r.ok) return move;
    s = r.state;
    events = r.events;
  }
  return toMove(state, [...out, target], s, events);
}

function where(state: GameState, loc: { kind: string; id?: string; player?: string } | undefined): string {
  if (loc === undefined) return "";
  return loc.kind === "base" ? "base" : name(state, loc.id);
}

/** How a `chooseCost` answer reads: "chooseCost (Deceiver) discard [Sprite Call]". */
const COST_VERBS: Record<string, string> = {
  discard: "discard",
  kill: "kill",
  exhaust: "exhaust",
  spendBuff: "spend the buff on",
  returnToHand: "return to hand",
  recycle: "recycle",
  banish: "banish",
};

function toMove(state: GameState, actions: Action[], next: GameState, events: GameEvent[]): Move {
  const a = actions[actions.length - 1]!;
  const taps = actions.length - 1;
  const recycled = actions.filter((x) => runeKind(state, x) === "recycle").length;
  // A rune tapped for Energy and then recycled for Power is one rune, not two:
  // say how many distinct runes the payment uses when that happens.
  const runesUsed = new Set(
    actions.slice(0, -1).flatMap((x) => (x.type === "activateAbility" && state.runes[x.sourceId] !== undefined ? [x.sourceId] : [])),
  ).size;
  const overlap = recycled > 0 && runesUsed < taps;
  const pay =
    taps > 0
      ? ` {tap ${taps - recycled}${recycled > 0 ? `, recycle ${recycled}` : ""}${overlap ? `: ${runesUsed} rune${runesUsed === 1 ? "" : "s"}` : ""}}`
      : "";
  const choices =
    "costChoices" in a && a.costChoices !== undefined && a.costChoices.some((c) => c.length > 0)
      ? ` paying [${a.costChoices.flat().map((t) => name(state, t)).join(", ")}]`
      : "";
  // R355.10.g (2026-10-09): with two legends (Neeko, Blending In), the one an
  // "exhaust your legend" cost exhausts. The same play with the other is a different move.
  const legendPaid = "exhaustLegend" in a && a.exhaustLegend !== undefined ? ` exhausting ${name(state, a.exhaustLegend)}` : "";
  const targets = (ids: CardId[] | undefined) =>
    ids !== undefined && ids.length > 0 ? ` -> ${ids.map((t) => name(state, t)).join(", ")}` : "";
  // A card played out of the trash (Fizz's recast, Forbidden Technique) or out
  // of banishment (Runeblade Anvil's "you may play that card") looked identical
  // to a copy in hand.
  const from = (playerId: PlayerId, cardId: CardId): string => {
    const seat = state.players[playerId];
    if (seat?.trash.includes(cardId)) return " from trash";
    if (seat?.banished.includes(cardId)) return " from banishment";
    return "";
  };
  // [Show Off]: what the play reveals from hand or picks on the board. The
  // same play without it is a different move, so the label has to say which.
  const shows = (playerId: PlayerId, shown: CardId | undefined): string => {
    if (shown === undefined) return "";
    const revealed = state.players[playerId]?.hand.includes(shown) === true;
    return ` showing off ${name(state, shown)}${revealed ? " (revealed from hand)" : ""}`;
  };

  switch (a.type) {
    case "playUnitFromHand":
      return {
        actions, next, events, kind: "play", card: baseId(a.cardId),
        // Orianna, Mechanical Marvel's "you may pay less" passed up (kept for a later gear).
        label: `play ${name(state, a.cardId)}${from(a.playerId, a.cardId)} at ${where(state, a.destination)}${a.payOptional ? " +extra" : ""}${a.declineDiscount === true ? " without the discount" : ""}${a.discountPower === true ? " (Power off the extra cost)" : ""}${shows(a.playerId, a.showOff)}${choices}${legendPaid}${pay}`,
      };
    case "playSpell":
      return {
        actions, next, events, kind: "spell", card: baseId(a.cardId),
        label: `cast ${name(state, a.cardId)}${from(a.playerId, a.cardId)}${targets(a.targets)}${a.modes ? ` mode ${a.modes.join("/")}` : ""}${a.payOptional ? " +extra" : ""}${a.payLegend === true ? " +legend cost" : ""}${(a.payX ?? 0) > 0 ? ` paying ${a.payX} Power` : ""}${a.discountPower === true ? " (Power off the extra cost)" : ""}${shows(a.playerId, a.showOff)}${choices}${legendPaid}${pay}`,
      };
    case "activateAbility":
      return {
        actions, next, events, kind: "ability", card: baseId(a.sourceId),
        // Say what a resource ability gives: "use Gold" was taken for Energy twice, and it adds Power.
        label: `use ${name(state, a.sourceId)}#${a.abilityIndex}${adds(state, a.sourceId, a.abilityIndex)}${targets(a.targets)}${choices}${legendPaid}${pay}`,
      };
    case "standardMove": {
      const all = [a.cardId, ...(a.alsoMove ?? [])];
      return {
        actions, next, events, kind: "move", card: baseId(a.cardId),
        label: `move ${all.map((id) => name(state, id)).join(" + ")} to ${where(state, a.destination)}`,
      };
    }
    case "hide":
      return {
        actions, next, events, kind: "hide", card: baseId(a.cardId),
        label: `hide ${name(state, a.cardId)} at ${name(state, a.battlefieldId)}${pay}`,
      };
    case "passPriority":
      return { actions, next, events, kind: "pass", label: "pass priority" };
    case "passFocus":
      return { actions, next, events, kind: "focus", label: "pass focus" };
    case "endTurn":
      return { actions, next, events, kind: "endTurn", label: "end turn" };
    case "decide": {
      const what =
        // Ki Barrier: assigning lethal and the extra that gets through its prevention.
        a.perform === true && state.pending?.prompt.kind === "assignCombatDamage"
          ? `[${(a.targets ?? []).map((t) => name(state, t)).join(", ")}] with extra`
          : a.perform !== undefined ? (a.perform ? "yes" : "no") : `[${(a.targets ?? []).map((t) => name(state, t)).join(", ")}]`;
      // Which trigger or spell the question is about, when it belongs to one on
      // the chain: two stacked optional triggers otherwise read the same.
      const prompt = state.pending?.prompt as { kind: string; chainIndex?: number; subject?: string; does?: string } | undefined;
      const item = prompt?.chainIndex === undefined ? undefined : (state.chain[prompt.chainIndex] as { cardId?: string; sourceId?: string } | undefined);
      // Two units dying at once each get an orderReplacements question: say whose.
      const about =
        item !== undefined
          ? ` (${name(state, item.cardId ?? item.sourceId ?? "")})`
          : prompt?.kind === "orderReplacements" && prompt.subject !== undefined
            ? ` (for ${name(state, prompt.subject)})`
            : "";
      // What a trigger's cost is paid with (Deceiver's "discard 1"): say what
      // happens to the card named, since it is a payment and not a target.
      const verb = prompt?.kind === "chooseCost" && prompt.does !== undefined ? ` ${COST_VERBS[prompt.does] ?? prompt.does}` : "";
      // Hard Bargain: naming the spell pays for it, naming nothing lets it be
      // countered. "[Sabotage]" against "[]" did not say which was which.
      // Bushwhack Trap gone (R107.3.b.2): the cards named go from the Facedown
      // Zone to the trash, which a bare "[name]" did not say.
      const waitingTask = state.tasks.find((task) => task.kind === "resumeEffect" && task.answer === undefined);
      // A spell's effect is a sequence ending in R420.4.a's completion: the
      // question being asked is the first step of what is left.
      let waiting = waitingTask?.kind === "resumeEffect" ? waitingTask.effect : undefined;
      while (waiting?.op === "seq" && waiting.steps[0] !== undefined) waiting = waiting.steps[0];
      if (prompt?.kind === "chooseFromRevealed" && waiting?.op === "trimFacedown") {
        return { actions, next, events, kind: "decide", label: `chooseFromRevealed trash from face down ${what}` };
      }
      // Gravity Field (R204.4.c): made to move a unit there, pay or let it stay. Say which unit and where.
      if (prompt?.kind === "chooseOne" && waiting?.op === "movePickedTo" && waiting.picked !== undefined) {
        const unit = name(state, waiting.picked);
        const there = name(state, waiting.battlefieldId);
        const paying = (a.targets ?? [])[0] === PAY_MOVE_TAX;
        return { actions, next, events, kind: "decide", label: paying ? `chooseOne pay to move ${unit} to ${there}` : `chooseOne don't pay (${unit} stays)` };
      }
      if (prompt?.kind === "payOrDecline") {
        const legal = (state.pending?.prompt as { legal?: CardId[] }).legal ?? [];
        const spell = name(state, (a.targets ?? [])[0] ?? legal[0]);
        const label = (a.targets ?? []).length > 0 ? `payOrDecline pay to keep ${spell}` : `payOrDecline don't pay (${spell} is countered)`;
        return { actions, next, events, kind: "decide", label };
      }
      // Mordekaiser, Twice Slain: an answer that kills one of your units to
      // save the dying one says so, and "none" says the death stands.
      const kills = (state.pending?.prompt as { kills?: CardId[] } | undefined)?.kills;
      const picked = (a.targets ?? [])[0];
      if (prompt?.kind === "orderReplacements" && kills !== undefined && prompt.subject !== undefined && picked !== undefined) {
        const saved = name(state, prompt.subject);
        if (kills.includes(picked)) {
          return { actions, next, events, kind: "decide", label: `orderReplacements kill ${name(state, picked)} to save ${saved}` };
        }
        if (picked === "none") return { actions, next, events, kind: "decide", label: `orderReplacements let ${saved} die` };
      }
      return { actions, next, events, kind: "decide", label: `${prompt?.kind ?? "decide"}${about}${verb} ${what}` };
    }
    default:
      return { actions, next, events, kind: "pass", label: a.type };
  }
}

/** " (adds 1 Power)" for an ability whose whole effect is a resource; empty otherwise. Runes are left alone. */
function adds(state: GameState, sourceId: CardId, index: number): string {
  if (state.runes[sourceId] !== undefined) return "";
  const ability = abilitiesOf(state, sourceId)[index] as { effect?: { op?: string; amount?: number } } | undefined;
  const effect = ability?.effect;
  if (effect?.op === "addPower") return ` (adds ${effect.amount ?? 1} Power)`;
  if (effect?.op === "addEnergy") return ` (adds ${effect.amount ?? 1} Energy)`;
  return "";
}

/**
 * Two copies of a card in hand are the same move; two copies of a unit on the
 * board are not (one may be damaged). So only the played card's id is
 * collapsed to its name, and everything it points at keeps its full id.
 */
function moveKey(m: Move): string {
  const a = m.actions[m.actions.length - 1]!;
  // Which copy of a card goes back in a mulligan is not a real choice.
  if (m.label.startsWith("mulligan ")) return m.label;
  if (a.type === "playSpell" || a.type === "playUnitFromHand" || a.type === "hide") {
    // [Show Off]: revealing one copy of a card from hand is revealing either,
    // so a card still in that hand afterwards is collapsed to its name too.
    // An object picked on the board keeps its id (two units of one name can
    // differ in Might).
    const shown = a.type === "hide" ? undefined : a.showOff;
    const revealed = shown !== undefined && m.next.players[a.playerId]?.hand.includes(shown) === true;
    return JSON.stringify({ ...a, cardId: baseId(a.cardId), ...(revealed ? { showOff: baseId(shown) } : {}) });
  }
  return JSON.stringify(a);
}

/** Two candidates can land on the same move (identical copies); keep the first. */
function dedupe(moves: Move[]): Move[] {
  const seen = new Set<string>();
  const out: Move[] = [];
  for (const m of moves) {
    const key = moveKey(m);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}
