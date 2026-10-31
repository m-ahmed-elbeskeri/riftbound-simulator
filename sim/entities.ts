import { controllerOf, everyFacedown, isUnit, keywordsOf, mightOf, opponentsOf } from "./engine.js";
import type { CardId, GameState, PlayerId } from "./engine.js";

/**
 * The board as a set of entities, one per card that matters, from one seat's
 * side — the input to the entity network (sim/entitynet.ts, python/entity_net.py).
 *
 * The summary features (features.ts) say "a 4-might unit at a battlefield";
 * they can't say *which* card it is, so no amount of training can teach
 * "Vex stuns what I play". Here every card carries its name (embedded by the
 * network) plus what it's doing: where it is, whose it is, its might, damage
 * and status. Only what `me` could know is included: the opponent's hand is a
 * count in the summary features, and their face-down cards are "<hidden>".
 */
export const ZONES = ["hand", "base", "battlefield", "facedown", "champion", "legend", "trash", "chain", "field"] as const;
export const TYPES = ["unit", "spell", "gear", "legend", "battlefield"] as const;
export const KEYWORDS = [
  "accelerate", "action", "ambush", "assault", "backline", "deflect", "ganking", "hidden",
  "hunt", "quickDraw", "reaction", "shield", "tank", "temporary", "vision",
] as const;

export const ENTITY_FEATURES: readonly string[] = [
  "mine",
  "opp",
  ...ZONES.map((z) => `zone:${z}`),
  "slot0",
  "slot1",
  ...TYPES.map((t) => `type:${t}`),
  "might",
  "printedMight",
  "damage",
  "exhausted",
  "stunned",
  "buffed",
  "attached",
  "token",
  "empowered",
  "costEnergy",
  "costPower",
  ...KEYWORDS.map((k) => `kw:${k}`),
  "field:mine",
  "field:opp",
  "field:contested",
  "field:scoredMe",
  "field:scoredOpp",
  "field:showdown",
  "hidden",
  // Added later, so they sit at the end: networks and datasets from before
  // them are widened by name, the new inputs starting at zero.
  // How much of "might" lasts only this turn (a pump, a swap), and whether
  // anything on the card expires at end of turn: a +5 on a unit that can't
  // fight is worth nothing, and without these it looks like a bigger unit.
  "tempMight",
  "temporary",
];
export const N_ENTITY_FEATURES = ENTITY_FEATURES.length;
const IDX = new Map(ENTITY_FEATURES.map((n, i) => [n, i]));

/** Trash is public, but a long game's trash is long: the most recent this many per side. */
const TRASH_CAP = 24;

export const HIDDEN = "<hidden>";

export interface EntitySet {
  /** Card name per entity; the network maps names to embeddings via its vocabulary. */
  names: string[];
  /** Row-major, names.length × N_ENTITY_FEATURES. */
  feats: Float32Array;
}

export function entities(state: GameState, me: PlayerId): EntitySet {
  const opp = opponentsOf(state, me)[0] ?? me;
  const names: string[] = [];
  const rows: Float32Array[] = [];
  const slotOf = new Map(state.battlefieldOrder.map((id, i) => [id, i]));

  const add = (name: string, fill: (row: Float32Array) => void) => {
    const row = new Float32Array(N_ENTITY_FEATURES);
    fill(row);
    names.push(name);
    rows.push(row);
  };
  const set = (row: Float32Array, key: string, v = 1) => {
    const i = IDX.get(key);
    if (i !== undefined) row[i] = v;
  };
  const side = (row: Float32Array, owner: PlayerId) => set(row, owner === me ? "mine" : "opp");
  const printed = (row: Float32Array, id: CardId) => {
    const c = state.cards[id];
    if (c === undefined) return;
    set(row, `type:${c.type}`);
    set(row, "printedMight", (c.might ?? 0) / 10);
    set(row, "costEnergy", c.cost.energy / 10);
    const power = Object.values(c.cost.power).reduce((a, n) => a + (n ?? 0), 0) + c.cost.anyPower;
    set(row, "costPower", power / 3);
    if (c.isToken === true) set(row, "token");
  };
  const keywords = (row: Float32Array, list: readonly string[]) => {
    for (const k of list) set(row, `kw:${k}`);
  };
  const nameOf = (id: CardId) => state.cards[id]?.name ?? HIDDEN;

  // Battlefields themselves: who holds them and what's going on there.
  for (const bid of state.battlefieldOrder) {
    const bf = state.battlefields[bid];
    add(nameOf(bid), (row) => {
      set(row, "zone:field");
      set(row, `slot${slotOf.get(bid)}`);
      set(row, "type:battlefield");
      if (bf?.controller === me) set(row, "field:mine");
      if (bf?.controller === opp) set(row, "field:opp");
      if (bf?.contestedBy != null) set(row, "field:contested");
      if (state.players[me]?.scoredThisTurn.includes(bid)) set(row, "field:scoredMe");
      if (state.players[opp]?.scoredThisTurn.includes(bid)) set(row, "field:scoredOpp");
      if (state.showdown?.battlefieldId === bid) set(row, "field:showdown");
    });
  }

  // Cards with a modifier that expires (this turn or this combat), and the
  // board as it will be once those expire, built only if something needs it.
  const fleeting = new Set(state.modifiers.filter((m) => m.duration !== "permanent").map((m) => m.targetId));
  let lastingState: GameState | undefined;
  const lasting = (): GameState => (lastingState ??= { ...state, modifiers: state.modifiers.filter((m) => m.duration === "permanent") });

  // Everything on the board: units and gear, both sides.
  for (const [id, perm] of Object.entries(state.permanents)) {
    const c = state.cards[id];
    if (c === undefined || c.type === "battlefield") continue;
    add(c.name, (row) => {
      side(row, controllerOf(state, perm.cardId));
      const at = perm.location.kind === "battlefield" ? slotOf.get(perm.location.id) : undefined;
      set(row, at !== undefined ? "zone:battlefield" : "zone:base");
      if (at !== undefined) set(row, `slot${at}`);
      printed(row, id);
      // A gear Lady of Clockwork has made a unit has a Might too.
      if (isUnit(state, id)) set(row, "might", mightOf(state, id) / 10);
      if (fleeting.has(id)) {
        set(row, "temporary");
        if (isUnit(state, id)) set(row, "tempMight", (mightOf(state, id) - mightOf(lasting(), id)) / 10);
      }
      set(row, "damage", perm.damage / 10);
      if (perm.exhausted) set(row, "exhausted");
      if (perm.stunned) set(row, "stunned");
      if (perm.buffed) set(row, "buffed");
      if (perm.attachedTo !== undefined) set(row, "attached");
      if (perm.empowered) set(row, "empowered");
      keywords(row, keywordsOf(state, id));
    });
  }

  // Face-down cards: mine by name, the opponent's hidden.
  // A zone may hold a second card (Bushwhack Trap): one entity each.
  for (const { battlefieldId: bid, ...fd } of everyFacedown(state)) {
    const mine = fd.controller === me;
    add(mine ? nameOf(fd.cardId) : HIDDEN, (row) => {
      side(row, fd.controller);
      set(row, "zone:facedown");
      const at = slotOf.get(bid);
      if (at !== undefined) set(row, `slot${at}`);
      if (mine) {
        printed(row, fd.cardId);
        keywords(row, state.cards[fd.cardId]?.keywords ?? []);
      } else set(row, "hidden");
    });
  }

  for (const pid of [me, opp]) {
    const p = state.players[pid];
    if (p === undefined) continue;
    if (p.legend !== null) {
      add(nameOf(p.legend), (row) => {
        side(row, pid);
        set(row, "zone:legend");
        set(row, "type:legend");
        if (p.legendExhausted === true) set(row, "exhausted");
        if (p.legendEmpowered === true) set(row, "empowered");
      });
    }
    // R107.4.d.1 (2026-10-09): a legend Neeko, Blending In added is a legend too.
    for (const added of p.addedLegends ?? []) {
      add(nameOf(added.cardId), (row) => {
        side(row, pid);
        set(row, "zone:legend");
        set(row, "type:legend");
        if (added.exhausted) set(row, "exhausted");
        if (added.empowered) set(row, "empowered");
      });
    }
    if (p.champion !== null) {
      const champ = p.champion;
      add(nameOf(champ), (row) => {
        side(row, pid);
        set(row, "zone:champion");
        printed(row, champ);
        keywords(row, state.cards[champ]?.keywords ?? []);
      });
    }
    for (const id of p.trash.slice(-TRASH_CAP)) {
      add(nameOf(id), (row) => {
        side(row, pid);
        set(row, "zone:trash");
        printed(row, id);
      });
    }
    if (pid === me) {
      for (const id of p.hand) {
        add(nameOf(id), (row) => {
          side(row, pid);
          set(row, "zone:hand");
          printed(row, id);
          keywords(row, state.cards[id]?.keywords ?? []);
        });
      }
    }
  }

  // The chain: what's about to happen.
  for (const item of state.chain) {
    const x = item as { cardId?: CardId; sourceId?: CardId; controller: PlayerId };
    const id = x.cardId ?? x.sourceId;
    add(id !== undefined ? nameOf(id) : HIDDEN, (row) => {
      side(row, x.controller);
      set(row, "zone:chain");
      if (id !== undefined) printed(row, id);
    });
  }

  const feats = new Float32Array(rows.length * N_ENTITY_FEATURES);
  rows.forEach((row, i) => feats.set(row, i * N_ENTITY_FEATURES));
  return { names, feats };
}

/** What one candidate move acts with and on, for the policy network to look up on the board. */
export interface MoveTag {
  /** The card the move is made with ("" for passes and such). */
  source: string;
  /** Up to two target card names. */
  targets: string[];
  /** Where it goes: -1 nowhere, 0 base, 1 + battlefield slot (at most 3). */
  dest: number;
}

export function moveTag(state: GameState, action: { type: string; [k: string]: unknown }): MoveTag {
  const a = action as { type: string; cardId?: CardId; sourceId?: CardId; targets?: CardId[]; alsoMove?: CardId[]; destination?: { kind: string; id?: string }; battlefieldId?: string };
  const nameOf = (id: CardId | undefined) => (id !== undefined ? (state.cards[id]?.name ?? "") : "");
  const slot = (bid: string | undefined) => {
    const i = bid === undefined ? -1 : state.battlefieldOrder.indexOf(bid);
    // Base is 0, battlefields 1-3 (a Baron Pit makes a third); anything further shares the last slot.
    return i < 0 ? -1 : Math.min(3, 1 + i);
  };
  const source = nameOf(a.cardId ?? a.sourceId);
  const targets = [...(a.targets ?? []), ...(a.alsoMove ?? [])].map((t) => nameOf(t)).filter((n) => n !== "").slice(0, 2);
  const dest = a.destination !== undefined ? (a.destination.kind === "base" ? 0 : slot(a.destination.id)) : a.battlefieldId !== undefined ? slot(a.battlefieldId) : -1;
  return { source, targets, dest };
}
