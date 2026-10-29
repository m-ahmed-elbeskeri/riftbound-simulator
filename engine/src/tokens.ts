import { activated, addPower, exhaustSelf } from "./builders.js";
import { FREE } from "./cost.js";
import type { Ability } from "./abilities.js";
import type { CardInstance, Keyword } from "./state.js";

/**
 * R179–187. Tokens are game objects created by spells and abilities during
 * play. They are not cards (R185) and cannot become cards or vice versa
 * (R185.1.a/b), but a token unit is a unit in every other respect (R185.2.d).
 *
 * R187 names each standard token's characteristics outright, so this is a
 * transcription rather than an interpretation.
 */
export interface TokenDefinition {
  name: string;
  type: CardInstance["type"];
  might?: number;
  keywords: Keyword[];
  /** R185.2.c — "Tokens may have one or more tags", and R187 names each one's. */
  tags: string[];
  abilities: Ability[];
}

export type TokenKind =
  | "recruit"
  | "sprite"
  | "sandSoldier"
  | "mech"
  | "gold"
  | "reflection"
  | "bird"
  | "tentacle"
  | "shadowClone"
  | "bomb";

export const TOKEN_DEFINITIONS: Record<TokenKind, TokenDefinition> = {
  // R187.1 — "a domainless unit token with 1 Might and the Recruit tag."
  recruit: {
    name: "Recruit",
    type: "unit",
    might: 1,
    keywords: [],
    tags: ["Recruit"],
    abilities: [],
  },
  // R187.2
  sprite: {
    name: "Sprite",
    type: "unit",
    might: 3,
    keywords: ["temporary"],
    tags: ["Fae"],
    abilities: [],
  },
  // R187.3 — the Shurima tag is what "your Sand Soldiers" reaches for.
  sandSoldier: {
    name: "Sand Soldier",
    type: "unit",
    might: 2,
    keywords: [],
    tags: ["Shurima"],
    abilities: [],
  },
  // R187.4 — and the Mech tag is what Forecaster's "your Mechs" reaches for.
  mech: {
    name: "Mech",
    type: "unit",
    might: 3,
    keywords: [],
    tags: ["Mech"],
    abilities: [],
  },
  // R187.5 — "[Reaction][>] Kill this, [E]: [Add] [A]." Both halves are the
  // cost: the kill is R412's (so it dies, and R186.1 then has it cease to
  // exist), and the exhaust means a Gold played exhausted cannot pay until it
  // is readied. R357.2 lets costs be paid in any order, and the exhaust goes
  // first because there is nothing left to exhaust once it is dead. The [A] is
  // R163.2.b's Universal Power — a token has no domain of its own to add
  // (R185.3.b).
  gold: {
    name: "Gold",
    type: "gear",
    keywords: [],
    tags: [],
    abilities: [
      activated([exhaustSelf, { kind: "killSelf" }], addPower("any", 1), "reaction"),
    ],
  },
  // R187.6
  reflection: {
    name: "Reflection",
    type: "unit",
    might: 0,
    keywords: [],
    tags: [],
    abilities: [],
  },
  // R187.7
  bird: {
    name: "Bird",
    type: "unit",
    might: 1,
    keywords: ["deflect"],
    tags: ["Bird"],
    abilities: [],
  },
  // R187.10
  tentacle: {
    name: "Tentacle",
    type: "unit",
    might: 1,
    keywords: [],
    tags: ["Bilgewater"],
    abilities: [],
  },
  // R187.11 — "a domainless unit token with 0 Might and 'When I attack, you
  // may banish a unit from your trash. If you do, give me [Assault 4] this
  // turn.'"
  shadowClone: {
    name: "Shadow Clone",
    type: "unit",
    might: 0,
    keywords: [],
    tags: [],
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "designated", subject: "self", designation: "attacker" },
        effect: {
          op: "banishFromTrashThen",
          cardType: "unit",
          then: { op: "grantKeywordFor", keyword: "assault", duration: "thisTurn", targetIndex: 0, value: 4 },
        },
      },
    ],
  },
  // R187.12 (2026-10-09) — "A Bomb gear token is a domainless gear token with
  // '[Deploy]' and '[Deathknell][>] Deal 2 to an enemy unit here and kill all
  // other Bombs you control here.'" The cards that make one say "deal 2 to an
  // enemy there" in their reminder text; the rule's "an enemy **unit** here"
  // is what is built. "Here" is where the Bomb stood as it died (R323.4), so
  // the unit is chosen `atEventLocation`: the Bomb itself is off the board by
  // the time its Deathknell asks. R355.8: with no enemy unit there to choose,
  // the ability is not put on the chain at all, and the other Bombs stay.
  bomb: {
    name: "Bomb",
    type: "gear",
    keywords: ["deploy"],
    tags: [],
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "permanentKilled", subject: "self" },
        targeting: { filters: [{ type: "unit", controller: "enemy", atEventLocation: true }] },
        effect: {
          op: "seq",
          steps: [
            { op: "dealDamage", amount: 2, targetIndex: 0 },
            { op: "killOthersNamedHere", name: "Bomb" },
          ],
        },
      },
    ],
  },
};

/**
 * R185.3.a.1 — tokens have no cost, but their cost is treated as 0 for all
 * purposes, which is exactly what FREE is. A copy effect can append a real
 * cost later (R185.3.a.2).
 */
export function tokenCard(kind: TokenKind, id: string): CardInstance {
  const definition = TOKEN_DEFINITIONS[kind];
  return {
    id,
    name: definition.name,
    type: definition.type,
    cost: FREE,
    keywords: [...definition.keywords],
    tags: [...definition.tags],
    abilities: [...definition.abilities],
    isToken: true,
    ...(definition.might !== undefined ? { might: definition.might } : {}),
  };
}

/**
 * R187.9 — "The Baron Pit battlefield token is a domainless battlefield token
 * with 'Units can move here from anywhere.'" Not a `TokenKind`: those are
 * permanents `createToken` puts at a location, and a battlefield *is* a
 * location. Baron Nashor's entry replacement is the only thing that makes one.
 */
export function baronPitCard(id: string): CardInstance {
  return {
    id,
    name: "Baron Pit",
    type: "battlefield",
    cost: FREE,
    keywords: [],
    tags: [],
    abilities: [{ kind: "movePermission", permission: "hereFromAnywhere" }],
    isToken: true,
    text: "Units can move here from anywhere.",
  };
}

/**
 * R187.8 — "A Brush battlefield token is a domainless battlefield token with
 * 'Bird, Cat, Dog, Poro, and Ivern units here have +1 [M]' and 'When you score
 * here, you may replace this with the battlefield it replaced.'" Green Father
 * is what makes one; like the Baron Pit it is a card, not a `TokenKind`.
 */
export function brushCard(id: string): CardInstance {
  const tagged = (tag: string): Ability => ({
    kind: "passive",
    scope: { target: "allUnits", here: true, tag },
    modification: { layer: "arithmetic", op: "addMight", amount: 1 },
  });
  return {
    id,
    name: "Brush",
    type: "battlefield",
    cost: FREE,
    keywords: [],
    tags: [],
    abilities: [
      ...["Bird", "Cat", "Dog", "Poro", "Ivern"].map(tagged),
      {
        kind: "triggered",
        trigger: { on: "battlefieldScored", subject: "here" },
        optional: true,
        effect: { op: "restoreBattlefield" },
      },
    ],
    isToken: true,
    text: "Bird, Cat, Dog, Poro, and Ivern units here have +1 [M]. When you score here, you may replace this with the battlefield it replaced.",
  };
}
