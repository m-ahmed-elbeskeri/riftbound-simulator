import { controllerOf, everyFacedown, isUnit, legendsOf, mightOf, opponentsOf, victoryScore } from "./engine.js";
import { expireModifiers } from "../engine/src/layers.js";
import type { GameState, PlayerId } from "./engine.js";

/**
 * A board summarised from one player's side, using only information that
 * player could know (counts of hidden zones, never their contents). Shared by
 * the evaluation function, the value-model trainer, and the Python bridge, so
 * all three agree on what a position looks like.
 */
export const FEATURE_NAMES = [
  "bias",
  "pointsMe",
  "pointsOpp",
  "toWinMe",
  "toWinOpp",
  "bfControlMe",
  "bfControlOpp",
  "unitsBfMe",
  "unitsBfOpp",
  "mightBfMe",
  "mightBfOpp",
  "unitsBaseMe",
  "unitsBaseOpp",
  "mightBaseMe",
  "mightBaseOpp",
  "readyUnitsMe",
  "readyUnitsOpp",
  "gearMe",
  "gearOpp",
  "handMe",
  "handOpp",
  "runesMe",
  "runesOpp",
  "readyRunesMe",
  "deckMe",
  "deckOpp",
  "xpMe",
  "xpOpp",
  "facedownMe",
  "facedownOpp",
  "championInZoneMe",
  "championInZoneOpp",
  "myTurn",
  "turnNumber",
  "damagedUnitsMe",
  "damagedUnitsOpp",
  // Battlefield-by-battlefield: where each side has the Might lead right now.
  "bfMightLeadMe",
  "bfMightLeadOpp",
  "bfEmpty",
  "bfMightMarginMe",
  // What can actually be done next: cards affordable with the runes on board.
  "affordableMe",
  "handUnitsMe",
  "handSpellsMe",
  "legendReadyMe",
  "legendReadyOpp",
  "maxMightMe",
  "maxMightOpp",
  "pointDiff",
  "pointsProduct",
  // Open mana and what it threatens: runes left untapped are public, and so
  // is the chance of a reaction behind them.
  "readyRunesOpp",
  "reactionsReadyMe",
  "actionsReadyMe",
  // Defence: a lone defender with a "defends alone" legend is bigger than it
  // looks, and a hold is only safe if it beats what could attack it.
  "loneHoldsMe",
  "loneHoldsOpp",
  "safeHoldsMe",
  "safeHoldsOpp",
  // Scoring: a battlefield scores once per turn, and holding enough at the
  // start of your turn wins outright.
  "scoredThisTurnMe",
  "holdWinsMe",
  "holdWinsOpp",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];
export const N_FEATURES = FEATURE_NAMES.length;

/**
 * Judge the board "at rest": as it stands once this turn's temporary effects
 * wear off. Read raw, a +2 [M] "this turn" pump on a unit sitting in base
 * looked like a stronger board, so the bots (and every playout) burned
 * combat tricks for nothing. While a showdown is live the pumps are about to
 * decide the fight, so they count then. `atRest: false` restores the old
 * reading (for A/B tests).
 */
export const FEATURE_OPTS = { atRest: true };

export function features(live: GameState, me: PlayerId): Float64Array {
  const state = FEATURE_OPTS.atRest && live.showdown === null ? expireModifiers(live, "thisTurn") : live;
  const opp = opponentsOf(state, me)[0] ?? me;
  const f = new Float64Array(N_FEATURES);
  const set = (k: FeatureName, v: number) => {
    f[FEATURE_NAMES.indexOf(k)] = v;
  };
  const P = state.players;
  const pm = P[me]!;
  const po = P[opp]!;
  const target = victoryScore(state);

  let bfMe = 0;
  let bfOpp = 0;
  for (const bf of Object.values(state.battlefields)) {
    if (bf.controller === me) bfMe += 1;
    else if (bf.controller === opp) bfOpp += 1;
  }

  const acc = {
    [me]: { ub: 0, mb: 0, ubase: 0, mbase: 0, ready: 0, gear: 0, damaged: 0 },
    [opp]: { ub: 0, mb: 0, ubase: 0, mbase: 0, ready: 0, gear: 0, damaged: 0 },
  } as Record<string, { ub: number; mb: number; ubase: number; mbase: number; ready: number; gear: number; damaged: number }>;
  for (const [id, perm] of Object.entries(state.permanents)) {
    const side = acc[controllerOf(state, perm.cardId)];
    if (side === undefined) continue;
    const type = state.cards[id]?.type;
    if (type === "gear") side.gear += 1;
    // A unit gear (Lady of Clockwork) counts as a gear and as a unit.
    if (!isUnit(state, id)) continue;
    const might = mightOf(state, id);
    if (perm.location.kind === "battlefield") {
      side.ub += 1;
      side.mb += might;
    } else {
      side.ubase += 1;
      side.mbase += might;
    }
    if (!perm.exhausted) side.ready += 1;
    if (perm.damage > 0) side.damaged += 1;
  }
  const am = acc[me]!;
  const ao = acc[opp]!;

  // Might at each battlefield, per side.
  let leadMe = 0;
  let leadOpp = 0;
  let empty = 0;
  let margin = 0;
  let maxMe = 0;
  let maxOpp = 0;
  for (const bid of state.battlefieldOrder) {
    let m = 0;
    let o = 0;
    for (const [id, perm] of Object.entries(state.permanents)) {
      if (perm.location.kind !== "battlefield" || perm.location.id !== bid) continue;
      if (!isUnit(state, id)) continue;
      const might = mightOf(state, id);
      if (controllerOf(state, perm.cardId) === me) m += might;
      else o += might;
    }
    if (m === 0 && o === 0) empty += 1;
    else if (m > o) leadMe += 1;
    else if (o > m) leadOpp += 1;
    margin += Math.max(-6, Math.min(6, m - o));
  }
  for (const [id, perm] of Object.entries(state.permanents)) {
    if (!isUnit(state, id)) continue;
    const might = mightOf(state, id);
    if (controllerOf(state, perm.cardId) === me) maxMe = Math.max(maxMe, might);
    else maxOpp = Math.max(maxOpp, might);
  }
  const runesMe = pm.runes.length;
  let affordable = 0;
  let handUnits = 0;
  let handSpells = 0;
  for (const id of pm.hand) {
    const c = state.cards[id];
    if (c === undefined) continue;
    const need = c.cost.energy + c.cost.anyPower + Object.values(c.cost.power).reduce((a, n) => a + (n ?? 0), 0);
    if (need <= runesMe) affordable += 1;
    if (c.type === "unit") handUnits += 1;
    else if (c.type === "spell") handSpells += 1;
  }

  // Every facedown card, a second one at one battlefield (Bushwhack Trap) included.
  const facedown = (p: PlayerId) => everyFacedown(state).filter((x) => x.controller === p).length;
  const readyRunes = pm.runes.filter((r) => state.runes[r]?.exhausted === false).length;

  set("bias", 1);
  set("pointsMe", pm.points / target);
  set("pointsOpp", po.points / target);
  set("toWinMe", 1 / Math.max(1, target - pm.points));
  set("toWinOpp", 1 / Math.max(1, target - po.points));
  set("bfControlMe", bfMe);
  set("bfControlOpp", bfOpp);
  set("unitsBfMe", am.ub / 4);
  set("unitsBfOpp", ao.ub / 4);
  set("mightBfMe", am.mb / 10);
  set("mightBfOpp", ao.mb / 10);
  set("unitsBaseMe", am.ubase / 4);
  set("unitsBaseOpp", ao.ubase / 4);
  set("mightBaseMe", am.mbase / 10);
  set("mightBaseOpp", ao.mbase / 10);
  set("readyUnitsMe", am.ready / 4);
  set("readyUnitsOpp", ao.ready / 4);
  set("gearMe", am.gear / 2);
  set("gearOpp", ao.gear / 2);
  set("handMe", pm.hand.length / 5);
  set("handOpp", po.hand.length / 5);
  set("runesMe", pm.runes.length / 12);
  set("runesOpp", po.runes.length / 12);
  set("readyRunesMe", readyRunes / 12);
  set("deckMe", pm.mainDeck.length / 40);
  set("deckOpp", po.mainDeck.length / 40);
  set("xpMe", Math.min(pm.xp, 10) / 10);
  set("xpOpp", Math.min(po.xp, 10) / 10);
  set("facedownMe", facedown(me));
  set("facedownOpp", facedown(opp));
  set("championInZoneMe", pm.champion !== null ? 1 : 0);
  set("championInZoneOpp", po.champion !== null ? 1 : 0);
  set("myTurn", state.turn.player === me ? 1 : 0);
  set("turnNumber", Math.min(turnNumber(state), 30) / 30);
  set("damagedUnitsMe", am.damaged / 4);
  set("damagedUnitsOpp", ao.damaged / 4);
  set("bfMightLeadMe", leadMe);
  set("bfMightLeadOpp", leadOpp);
  set("bfEmpty", empty);
  set("bfMightMarginMe", margin / 6);
  set("affordableMe", affordable / 4);
  set("handUnitsMe", handUnits / 4);
  set("handSpellsMe", handSpells / 4);
  set("legendReadyMe", pm.legendExhausted === true ? 0 : 1);
  set("legendReadyOpp", po.legendExhausted === true ? 0 : 1);
  set("maxMightMe", maxMe / 8);
  set("maxMightOpp", maxOpp / 8);
  set("pointDiff", (pm.points - po.points) / target);
  set("pointsProduct", (pm.points / target) * (1 - po.points / target));

  let reactions = 0;
  let actions = 0;
  for (const id of pm.hand) {
    const c = state.cards[id];
    if (c === undefined || c.type !== "spell") continue;
    const need = c.cost.energy + c.cost.anyPower + Object.values(c.cost.power).reduce((a, n) => a + (n ?? 0), 0);
    if (need > readyRunes) continue;
    if (c.keywords.includes("reaction")) reactions += 1;
    else if (c.keywords.includes("action")) actions += 1;
  }
  const readyRunesOpp = po.runes.filter((r) => state.runes[r]?.exhausted === false).length;
  set("readyRunesOpp", readyRunesOpp / 12);
  set("reactionsReadyMe", reactions / 2);
  set("actionsReadyMe", actions / 2);

  const holds = holdsOf(state, me, opp);
  const holdsOpp = holdsOf(state, opp, me);
  const nBf = Math.max(1, state.battlefieldOrder.length);
  set("loneHoldsMe", holds.lone / nBf);
  set("loneHoldsOpp", holdsOpp.lone / nBf);
  set("safeHoldsMe", holds.safe / nBf);
  set("safeHoldsOpp", holdsOpp.safe / nBf);
  set("scoredThisTurnMe", state.turn.player === me ? (pm.scoredThisTurn?.length ?? 0) / nBf : 0);
  // Points you'd have after scoring every battlefield you hold at your next turn start.
  set("holdWinsMe", pm.points + bfMe >= target ? 1 : 0);
  set("holdWinsOpp", po.points + bfOpp >= target ? 1 : 0);
  return f;
}

/**
 * "While a friendly unit defends alone, it gets +N [M]": N for this player's
 * legends, summed (a second one Neeko, Blending In added counts too), else 0.
 */
function loneBonus(state: GameState, p: PlayerId): number {
  let bonus = 0;
  for (const legend of legendsOf(state, p)) {
    const m = (state.cards[legend]?.text ?? "").match(/defends alone, it gets \+(\d+)/);
    if (m) bonus += Number(m[1]);
  }
  return bonus;
}

/**
 * For the battlefields `p` controls: how many are held by a single unit, and
 * how many would survive the biggest attack `q` can send there next — every
 * ready unit `q` has at base (they can all move to one battlefield), counting
 * `p`'s lone-defender bonus.
 */
function holdsOf(state: GameState, p: PlayerId, q: PlayerId): { lone: number; safe: number } {
  let threat = 0;
  const at = new Map<string, { n: number; might: number }>();
  for (const [id, perm] of Object.entries(state.permanents)) {
    if (!isUnit(state, id)) continue;
    if (controllerOf(state, perm.cardId) === q && perm.location.kind === "base" && !perm.exhausted) threat += mightOf(state, id);
    if (controllerOf(state, perm.cardId) === p && perm.location.kind === "battlefield") {
      const cur = at.get(perm.location.id) ?? { n: 0, might: 0 };
      cur.n += 1;
      cur.might += mightOf(state, id);
      at.set(perm.location.id, cur);
    }
  }
  const bonus = loneBonus(state, p);
  let lone = 0;
  let safe = 0;
  for (const [bid, bf] of Object.entries(state.battlefields)) {
    if (bf.controller !== p) continue;
    const mine = at.get(bid);
    if (mine === undefined) continue;
    if (mine.n === 1) lone += 1;
    if (mine.might + (mine.n === 1 ? bonus : 0) > threat) safe += 1;
  }
  return { lone, safe };
}

export function turnNumber(state: GameState): number {
  return state.turn.number;
}
