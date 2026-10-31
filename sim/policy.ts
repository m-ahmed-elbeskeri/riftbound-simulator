import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { settle } from "./agents/settle.js";
import { controllerOf } from "./engine.js";
import type { GameState, PlayerId } from "./engine.js";
import { FEATURE_NAMES, N_FEATURES, features } from "./features.js";
import type { Move, MoveKind } from "./moves.js";
import { mlpLogit, softmax, widenInputs } from "./nn.js";
import { entityPolicyLogitsOf, loadEntityNet } from "./entitynet.js";
import type { EntityNet } from "./entitynet.js";
import type { Mlp } from "./nn.js";
import type { ValueModel } from "./value.js";
import { value } from "./value.js";

/**
 * The policy: a network that scores each legal move from a description of
 * what that move leads to. Trained by expert iteration to predict which move
 * the search ends up preferring, it then tells the search where to look — and
 * on its own is a strong, fast pilot.
 */
export interface PolicyModel {
  version: number;
  mlp: Mlp;
  features: string[];
  /** When present, the entity policy network scores moves instead of `mlp`. */
  entity?: EntityNet;
}

const KINDS: MoveKind[] = ["play", "spell", "ability", "move", "hide", "pass", "focus", "endTurn", "decide"];
export const ROW_SIZE = N_FEATURES * 2 + KINDS.length + 3;

/**
 * One move as numbers: the position after it (once the chain and showdown
 * settle, from the mover's side), how that differs from now, what kind of move
 * it is, and what it costs in runes.
 */
export function moveRow(now: Float64Array, move: Move, me: PlayerId): number[] {
  const after = features(settle(move.next), me);
  const row = new Array<number>(ROW_SIZE).fill(0);
  for (let i = 0; i < N_FEATURES; i += 1) {
    row[i] = after[i]!;
    row[N_FEATURES + i] = after[i]! - now[i]!;
  }
  const k = KINDS.indexOf(move.kind);
  if (k >= 0) row[2 * N_FEATURES + k] = 1;
  const taps = move.actions.length - 1;
  row[2 * N_FEATURES + KINDS.length] = taps / 6;
  row[2 * N_FEATURES + KINDS.length + 1] = move.next.winner === me ? 1 : 0;
  row[2 * N_FEATURES + KINDS.length + 2] = move.next.winner !== null && move.next.winner !== me ? 1 : 0;
  return row;
}

export function moveRows(state: GameState, me: PlayerId, moves: Move[]): number[][] {
  const now = features(state, me);
  return moves.map((m) => moveRow(now, m, me));
}

/** A name for every column of a move row, given the board features it was built from. */
export function rowNames(featureNames: readonly string[]): string[] {
  return [
    ...featureNames.map((n) => `after:${n}`),
    ...featureNames.map((n) => `delta:${n}`),
    ...KINDS.map((k) => `kind:${k}`),
    "taps",
    "winsNow",
    "losesNow",
  ];
}

/**
 * Own goals: a spell or ability that does an enemy a favour (pumps it, readies
 * it, gives it a keyword) or does one of your own units harm (stuns, damages,
 * kills it). The value network can't see why these are bad: a "+5 this turn"
 * on a unit that never fights changes nothing it measures, so search picks
 * them as freely as passing, and players who saw it (Discipline on their
 * unit, Back Off on the bot's own Vex) won by exploiting it. They keep a
 * small prior rather than being removed, so a line the search finds good
 * (Star-Crossed on your own unit, a swap) is still reachable.
 */
export const OWN_GOAL_PRIOR = 0.1;

type EffectNode = { op?: string; amount?: number; double?: boolean; targetIndex?: number; steps?: EffectNode[]; then?: EffectNode; else?: EffectNode; effect?: EffectNode };

/** Targets an effect helps (+1) or harms (-1), by target index. */
function targetSigns(effect: EffectNode | undefined, out: Map<number, number>): void {
  if (effect === undefined || typeof effect !== "object") return;
  const i = effect.targetIndex;
  const mark = (sign: number) => {
    if (i !== undefined) out.set(i, sign);
  };
  switch (effect.op) {
    case "modifyMight":
      mark(effect.double === true || (effect.amount ?? 0) > 0 ? 1 : -1);
      break;
    case "grantKeywordFor":
    case "buff":
    case "ready":
    case "heal":
      mark(1);
      break;
    case "dealDamage":
    case "kill":
    case "stun":
    case "exhaust":
    case "banish":
      mark(-1);
      break;
  }
  for (const step of effect.steps ?? []) targetSigns(step, out);
  targetSigns(effect.then, out);
  targetSigns(effect.else, out);
}

/** Whether a move's last action helps an enemy or harms a friendly unit (see OWN_GOAL_PRIOR). */
export function isOwnGoal(state: GameState, me: PlayerId, move: Move): boolean {
  const a = move.actions[move.actions.length - 1] as unknown as { type: string; cardId?: string; sourceId?: string; abilityIndex?: number; targets?: string[]; modes?: number[]; mode?: number };
  if (a === undefined || a.targets === undefined || a.targets.length === 0) return false;
  // A trigger asking for its target (First Mate's "ready another unit"): the
  // answer names one unit for one target slot of the trigger on the chain.
  const prompt = state.pending?.prompt as { kind?: string; chainIndex?: number; index?: number } | undefined;
  if (a.type === "decide" && prompt?.kind === "chooseTargets" && prompt.chainIndex !== undefined) {
    const item = state.chain[prompt.chainIndex] as { ability?: { effect?: unknown } } | undefined;
    const signs = new Map<number, number>();
    targetSigns(item?.ability?.effect as EffectNode, signs);
    const sign = signs.get(prompt.index ?? 0);
    const perm = state.permanents[a.targets[0]!];
    if (sign === undefined || perm === undefined) return false;
    const friendly = controllerOf(state, perm.cardId) === me;
    return (sign > 0 && !friendly) || (sign < 0 && friendly);
  }
  let ability: { effect?: unknown; modes?: { effect?: unknown }[] } | undefined;
  let mode: number | undefined;
  if (a.type === "playSpell" && a.cardId !== undefined) {
    ability = state.cards[a.cardId]?.abilities?.[0] as typeof ability;
    mode = a.modes?.[0];
  } else if (a.type === "activateAbility" && a.sourceId !== undefined) {
    ability = state.cards[a.sourceId]?.abilities?.[a.abilityIndex ?? 0] as typeof ability;
    mode = a.mode;
  } else {
    return false;
  }
  const effect = (mode !== undefined ? ability?.modes?.[mode]?.effect : undefined) ?? ability?.effect;
  const signs = new Map<number, number>();
  targetSigns(effect as EffectNode, signs);
  for (const [i, sign] of signs) {
    const target = a.targets[i];
    const perm = target === undefined ? undefined : state.permanents[target];
    if (perm === undefined) continue;
    const friendly = controllerOf(state, perm.cardId) === me;
    if ((sign > 0 && !friendly) || (sign < 0 && friendly)) return true;
  }
  return isDeadBuff(state, me, effect as EffectNode & { duration?: string }, a.targets);
}

/**
 * A buff that lasts only this turn, on a friendly unit that can't fight this
 * turn: Heart of the Tempest's Assault on a unit just played to base, Punch
 * First on an exhausted unit with no combat where it stands. Only effects
 * that are nothing but the buff count; Discipline also draws a card, which
 * can be worth casting for on its own.
 */
function isDeadBuff(state: GameState, me: PlayerId, effect: (EffectNode & { duration?: string }) | undefined, targets: string[]): boolean {
  if (effect === undefined || effect.targetIndex === undefined) return false;
  const pump = effect.op === "modifyMight" && (effect.double === true || (effect.amount ?? 0) > 0);
  if (!pump && effect.op !== "grantKeywordFor") return false;
  if (effect.duration === undefined || effect.duration === "permanent") return false;
  const target = targets[effect.targetIndex];
  const perm = target === undefined ? undefined : state.permanents[target];
  if (perm === undefined || controllerOf(state, perm.cardId) !== me) return false;
  // R807 — Assault adds Might only while attacking: on a defender, or a unit
  // that can't attack this turn, it does nothing even with a fight on (Heart
  // of the Tempest on a defending Kennen).
  if ((effect as { keyword?: string }).keyword === "assault") {
    const attacking = (perm as { designation?: string }).designation === "attacker";
    const canAttack = state.turn.player === me && !perm.exhausted && perm.stunned !== true;
    return !attacking && !canAttack;
  }
  // A fight is on, or about to be, where it stands.
  if (perm.location.kind === "battlefield") {
    const at = perm.location.id;
    if (state.showdown?.battlefieldId === at || state.battlefields[at]?.contestedBy != null) return false;
  }
  // On my own turn a ready unit can still move into a fight, so a buff before
  // moving in (out of Gust's reach, say) is live.
  if (state.turn.player === me && !perm.exhausted && perm.stunned !== true) return false;
  // A response to an enemy spell or ability: En Garde on a unit being Gusted
  // takes it past "3 Might or less", and the Gust fizzles on resolution.
  if (state.chain.some((item) => (item as { controller?: PlayerId }).controller !== me)) return false;
  // A card in hand can still turn the Might into something: Rampage deals it
  // as damage, Switcheroo swaps it. Buff, then Rampage, is a real line.
  if ((state.players[me]?.hand ?? []).some((id) => usesMight(state.cards[id]))) return false;
  return true;
}

const MIGHT_READERS = /"op":"(mutualDamage|swapMight)"/;
const usesMightCache = new WeakMap<object, boolean>();
/** Whether a card has an effect that reads a unit's Might (see `isDeadBuff`). */
function usesMight(card: { abilities?: unknown } | undefined): boolean {
  if (card === undefined) return false;
  let known = usesMightCache.get(card);
  if (known === undefined) {
    known = MIGHT_READERS.test(JSON.stringify(card.abilities ?? []));
    usesMightCache.set(card, known);
  }
  return known;
}

const cache = new Map<string, PolicyModel | null>();

export function loadPolicy(path: string): PolicyModel | null {
  if (cache.has(path)) return cache.get(path)!;
  let model = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as PolicyModel & { kind?: string }) : null;
  if (model !== null && model.kind === "entity-policy") {
    const net = loadEntityNet(path);
    const entityModel = net === null ? null : ({ version: 1, mlp: undefined as unknown as Mlp, features: [...FEATURE_NAMES], entity: net } as PolicyModel);
    cache.set(path, entityModel);
    return entityModel;
  }
  // A policy trained on an older feature list is widened to read today's
  // rows: its known columns keep their weights, new ones start at zero.
  if (model !== null && model.features.join() !== FEATURE_NAMES.join()) {
    const known = new Set<string>(FEATURE_NAMES);
    model = model.features.every((n) => known.has(n))
      ? { ...model, mlp: widenInputs(model.mlp, rowNames(model.features), rowNames(FEATURE_NAMES)), features: [...FEATURE_NAMES] }
      : null;
  }
  cache.set(path, model);
  return model;
}

export function clearPolicyCache(): void {
  cache.clear();
}

export function savePolicy(model: PolicyModel, path: string): void {
  writeFileSync(path, JSON.stringify(model));
  cache.delete(path);
}

/**
 * Prior over the moves: the policy's softmax if there is one, otherwise a
 * softmax of the value model's view of each move (what greedy would think).
 */
export function priors(
  state: GameState,
  me: PlayerId,
  moves: Move[],
  policy: PolicyModel | null,
  valueModel: ValueModel,
  ownGoal = OWN_GOAL_PRIOR,
): { p: number[]; rows: number[][] } {
  const rows = moveRows(state, me, moves);
  const damp = (p: number[]): number[] => {
    if (ownGoal >= 1) return p;
    // Flagged moves keep a fraction of their share, and what they give up goes
    // to the rest. Renormalising instead undid the cut whenever nearly every
    // option was flagged: five Heart of the Tempest targets (an enemy, and own
    // units that couldn't attack) at about 20% each and "end turn" at 2% came
    // back as 16% apiece, and the search buffed the opponent's Master Yi.
    const flagged = moves.map((m) => isOwnGoal(state, me, m));
    const kept = p.reduce((a, x, i) => a + (flagged[i] ? 0 : x), 0);
    if (kept <= 0) return p;
    const given = p.reduce((a, x, i) => a + (flagged[i] ? x * (1 - ownGoal) : 0), 0);
    return p.map((x, i) => (flagged[i] ? x * ownGoal : x * (1 + given / kept)));
  };
  if (policy?.entity !== undefined) {
    const last = moves.map((m) => m.actions[m.actions.length - 1] as unknown as { type: string; [k: string]: unknown });
    return { p: damp(softmax(entityPolicyLogitsOf(policy.entity, state, me, rows, last))), rows };
  }
  if (policy !== null) return { p: damp(softmax(rows.map((r) => mlpLogit(policy.mlp, r)))), rows };
  const vs = moves.map((m) => value(valueModel, settle(m.next), me));
  return { p: softmax(vs.map((v) => v / 0.05)), rows };
}
