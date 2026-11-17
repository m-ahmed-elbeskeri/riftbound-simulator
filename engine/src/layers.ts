import type { Condition } from "./conditions.js";
import type {
  Ability,
  AbilityCost,
  BoardRestriction,
  Effect,
  PassiveAbility,
} from "./abilities.js";
import { legendSeat, legendsOf, sameLocation, seatOf, cardIsType } from "./state.js";
import type {
  CardId,
  CardInstance,
  CardType,
  Cost,
  Domain,
  GameState,
  Keyword,
  Location,
  PermanentState,
  PlayerId,
  PowerCount,
} from "./state.js";

/**
 * R473–479. Layers are how game effects alter the characteristics of objects.
 * Nothing modified is ever stored: R476 describes the layers as something you
 * *re-evaluate*, not a result you remember, so this recomputes on every read.
 *
 * The three layers run in R477's order, and R476.2 requires recurring over them
 * until nothing changes — each effect applying at most once (R476.1). That loop
 * is not an optimisation detail, it is what makes R476.3's Fiora example work:
 * a buff raises Might in the arithmetic layer, which makes her Mighty, which
 * grants keywords back in the ability layer, which can add Might again.
 */
/**
 * R820.4 / R829.2 / R827.4 — [Repeat], [Flow] and [Empower] are characteristics
 * like any other keyword, but the value each carries is a `Cost` rather than a
 * number, which is why they cannot ride in `keywords` beside [Assault 2].
 *
 * A list rather than a map: R820.1.c.2 and R829.1.c.3 both let one card carry
 * several with different costs, and R827.3 makes several [Empower]s "equivalent
 * to multiple activated abilities".
 */
export interface CostKeyword {
  keyword: "repeat" | "flow" | "empower";
  /**
   * R820.1.c.2, R827.1.c.2 and R829.1.c.2 all allow non-resource costs, so
   * this is what an ability costs generally rather than a bare `Cost`. The
   * resource half is priced through R356; the rest is paid as the card is
   * played, the way any other ability cost is.
   */
  costs: AbilityCost[];
  /** Kayle, Justified — [Empower] usable until Empowered this many times. */
  upTo?: number;
}

/**
 * The resource half of a compound cost, which is the only half R356's pricing
 * pipeline can see. `payAbilityCost` handles the rest.
 */
export function resourcePartOf(costs: AbilityCost[]): Cost {
  let total: Cost = { energy: 0, power: {}, anyPower: 0 };
  for (const each of costs) {
    if (each.kind !== "pay") continue;
    const power: PowerCount = { ...total.power };
    for (const [domain, amount] of Object.entries(each.cost.power)) {
      const key = domain as keyof PowerCount;
      power[key] = (power[key] ?? 0) + amount;
    }
    total = {
      energy: total.energy + each.cost.energy,
      power,
      anyPower: total.anyPower + each.cost.anyPower,
    };
  }
  return total;
}

export interface Characteristics {
  might: number;
  /**
   * Which keywords this has, deduplicated — R8xx's "whether or not it has X is
   * a characteristic" is a yes/no question, and most keywords are redundant in
   * multiples (R816.2, R819.2, R822.2).
   */
  keywords: Keyword[];
  /**
   * How many instances of each, for the keywords where that matters: R817.2
   * ([Vision]) and R821.1.c.7 ([Weaponmaster]) both say multiple instances
   * trigger separately, which a set cannot express.
   */
  keywordCounts: Partial<Record<Keyword, number>>;
  /** R820/R827/R829 — the keywords whose value is a Cost. */
  costKeywords: CostKeyword[];
  /** R807.2 — Assault values from every source are summed, not redundant. */
  assault: number;
  /** R814.2 — likewise for Shield. */
  shield: number;
  /** R809.2 — likewise for Deflect: granted values are summed, not redundant. */
  deflect: number;
  /** R823.2 — and likewise for Hunt. */
  hunt: number;
  /** R831.2 (2026-10-09) — and for Disarm: every instance summed into one value. */
  disarm: number;
  /**
   * Ahri, Confident — the -[M] this unit is receiving right now from static
   * passives, by the player who controls each passive's source (after any
   * "to a minimum of" floor). Absent when there is none. `observeMight`
   * (mighty.ts) watches it go from nothing to something.
   */
  reducedBy?: Partial<Record<PlayerId, number>>;
  /**
   * Every "can't" currently on this object, with its qualifiers. Collected by
   * the pipeline like anything else, so a printed restriction, one granted by
   * an attachment and one gated on [Level 16] are the same question.
   *
   * `beChosen` bites only where something *chooses* (R355.5), so combat damage
   * assignment is untouched: R465.2.c assigns, it does not choose.
   */
  restrictions: Restriction[];
  /**
   * Printed-or-copied Might, before the ability and arithmetic layers. This is
   * the value a copy effect takes: RiftJudge's ruling on LeBlanc's Reflection
   * is "the Reflection copies only the unit's copyable traits (printed Might
   * and Rules Text)" — so buffs, gear, and Might bonuses do not come across.
   */
  baseMight: number;
  /** R477.1.b.1.a's copyable traits, which a copy effect replaces wholesale. */
  name: string;
  type: CardType;
  cost: Cost;
  domain: Domain | undefined;
  /**
   * R133.8 — the card's tags. Copyable: a Reflection that becomes a copy of a
   * Mech is a Mech, and anything watching for the tag sees it.
   */
  tags: string[];
  /** "Rules Text" in R477.1.b.1.a's list. */
  abilities: Ability[];
  /**
   * Vilemaw — "Enemy units here with less Might than me don't deal combat
   * damage." The same shape as R423.1.b's Stunned: the unit contributes
   * nothing to the summed Might, but keeps its own Might against lethal.
   */
  silenced: boolean;
}

/**
 * The game actions a card can forbid. Seventeen cards in the pool say some
 * form of "can't", and they are one sentence with a different verb — "I can't
 * be chosen by enemy spells and abilities", "they can't move it this turn",
 * "I can't be readied", "I can't be dealt damage unless I'm in combat". One
 * vocabulary rather than one mechanism each, because the alternative is eight
 * near-identical readers that drift apart one card at a time. That had already
 * started: `untargetableBy` was read through the layer pipeline and movement
 * was read off a flat modifier scan, so a *passive* could restrict targeting
 * and could not restrict movement.
 */
export type RestrictedAction =
  /** R355.5 — "I can't be chosen by enemy spells and abilities." */
  | "beChosen"
  /** Vex, Determined Sentry, Minotaur Reckoner, Vilemaw's Lair. */
  | "move"
  /** R415 — Maduli the Gatekeeper's "I can't be readied". */
  | "beReadied"
  /** R437 — Ambessa's "can't be dealt damage unless I'm in combat". */
  | "beDealtDamage"
  /**
   * LeBlanc, Everywhere at Once — "Your [Temporary] effects at my battlefield
   * don't trigger." The keyword stays: R816.2's redundancy, Petal Pixie's
   * count and "a unit *without* [Temporary]" all still see it. What stops is
   * the ability it stands for, which is what "effects … don't trigger" says.
   */
  | "keywordTrigger";

export interface Restriction {
  what: RestrictedAction;
  /**
   * R355.5's "by *enemy* spells and abilities" — relative to the restricted
   * object's controller. Absent forbids it to everyone, which is why "any"
   * outranks "enemy" without a precedence rule: an unqualified restriction
   * bites whoever asks.
   */
  by?: "enemy";
  /**
   * "I can't move *to base*". Absent is Vex's "they can't move it", which is
   * every destination.
   */
  to?: "base";
  /**
   * Mageseeker Warden — "*spells and abilities* can't ready enemy units and
   * gear", which leaves R315.1's Awaken step alone. Absent forbids the action
   * however it arises.
   *
   * `awaken` is the other half, Firebrand Raider's "Units don't ready
   * **during the Awaken Phase**": only R315.1's own readying is stopped, and
   * a spell or ability may still ready the unit.
   */
  source?: "effect" | "awaken";
  /**
   * Which keyword's derived ability is suppressed, for `keywordTrigger`. Only
   * the named one stops: LeBlanc silences [Temporary] and leaves [Vision] and
   * [Quick-Draw] alone.
   */
  keyword?: Keyword;
}

/** R477's layers, in the order they are applied. */
const LAYER_ORDER = ["trait", "ability", "arithmetic"] as const;
export type Layer = (typeof LAYER_ORDER)[number];

export type Modification =
  /** R477.1.a.1 — "a unit's Might becomes 4" is assignment, not arithmetic. */
  | { layer: "trait"; op: "setMight"; amount: number }
  /**
   * R477.1.b — becoming a copy. R477.1.b.1.a lists the copyable traits as
   * Name, Super Type, Type, Tags, Cost, Domain and Rules Text; Might is absent
   * from that list but is copied in practice, which RiftJudge's LeBlanc ruling
   * settles: "the Reflection copies only the unit's copyable traits (printed
   * Might and Rules Text)". Printed Might — buffs and gear stay behind.
   */
  | { layer: "trait"; op: "copyOf"; sourceId: CardId }
  /**
   * R477.1.a — Controller is a trait, so taking control is a layer effect
   * rather than a rewrite of the permanent. That is what lets Hostile
   * Takeover's "lose control of that unit at end of turn" simply expire.
   */
  | { layer: "trait"; op: "setController"; player: PlayerId }
  /**
   * Experimental Hexplate — "I am a Mech." R133.8's tags are traits like any
   * other, so gaining one is a trait-layer effect (R477.1): "your Mechs" and
   * "a friendly Mech" then reach the unit carrying it.
   */
  | { layer: "trait"; op: "addTag"; tag: string }
  /**
   * Lady of Clockwork — "It becomes a unit gear with Might equal to its
   * Energy cost until you choose another gear with me." A gear that is a
   * unit as well (R152.2: "A Gear that is a Unit"): `isUnit` answers yes for
   * it, and its base Might is `might`, the Energy cost noted as it became one
   * (R143.2.a: base Might is a trait). `by` is the Legend that chose it, so
   * the next choice that Legend makes ends this one (`endUnitGearsOf`,
   * abilities.ts). It stays a gear: R148.2.b's card type is unchanged, and
   * "gear" filters still reach it.
   */
  | { layer: "trait"; op: "becomeUnit"; might: number; by: CardId }
  /** R477.2 — granting a keyword. Assault/Shield carry a value (R807.1.b). */
  | {
      layer: "ability";
      op: "grantKeyword";
      keyword: Keyword;
      value?: number;
      /**
       * Repair Specialist — "I have [Assault] **equal to the number of gear
       * you control**". The value is `value` (default 1) for each match,
       * counted off the board the way `addMightPer` counts; none is no keyword.
       */
      per?: Extract<Modification, { op: "addMightPer" }>["count"];
    }
  /**
   * Every "can't" on an object. A restriction rather than a characteristic,
   * but it lives here so a durational one (Vex's "this turn") expires the way
   * everything else with a duration does (R317.2.c), and a passive one reaches
   * the same reader a granted one does.
   */
  | { layer: "ability"; op: "restrict"; restriction: Restriction }
  /**
   * Brynhir, Lilting Lullaby — a board restriction with a duration. It rides
   * the modifier list so R317.2.c expires it, and its `targetId` is a *player*
   * rather than a permanent: R133 makes a player a Game Object, and `PlayerId`
   * is a `CardId` structurally, so nothing about the list needed widening.
   * `restrictions.ts` reads it; the layer pipeline below skips it, because a
   * permanent is not its subject.
   */
  | {
      layer: "ability";
      op: "restrictPlayer";
      restriction: Omit<BoardRestriction, "affects">;
    }
  /**
   * Scuttle Crab — "You can look at their facedown cards this turn."
   *
   * R424.2.b is why this is not a Reveal: "a player may choose to show Private
   * information to one or more other players. This does not count as revealing
   * and does not trigger any effects that trigger when cards are revealed." So
   * it changes nothing about the game and everything about `viewOf` — which is
   * exactly where R107 lives. `targetId` is the player who may look, and like
   * `restrictPlayer` it rides the modifier list so R317.2.c ends it.
   */
  | { layer: "ability"; op: "seeFacedown" }
  /**
   * Guerilla Warfare — "You can hide cards ignoring costs this turn." The
   * third permission whose subject is a player; `hide` reads it.
   */
  | { layer: "ability"; op: "hideIgnoringCost" }
  /**
   * Fizz, Trickster — "you may play a spell from your trash with Energy cost
   * no more than [3], ignoring its Energy cost. Recycle that spell after you
   * play it."
   *
   * A permission granted to a *player*, so it rides the modifier list beside
   * the other two whose subject is one. `playZonesFor` reads it and offers the
   * play beside [Flow]'s, which opens the same door for a different reason.
   */
  | {
      layer: "ability";
      op: "playFromTrash";
      cardType?: CardType;
      /** Death from Below — "you may play **this** from your trash". */
      cardId?: CardId;
      /** Read as printed — R711 leaves a card in the trash on printed values. */
      maxEnergy?: number;
      waiveEnergy?: true;
      recycleOnLeave?: true;
      /** Lapses once its holder takes another action (Fizz; see `applyAction`). */
      immediate?: true;
      /**
       * Forbidden Technique — "you may play this from your trash **for
       * [1][C][C]**": R356.1.a replaces the card's base cost with this one.
       */
      alternateCost?: Cost;
      /** Forbidden Technique — "Then banish this": banished as it leaves the chain. */
      banishOnLeave?: true;
      /** Played as the granting trigger resolves, so at [Reaction] timing. */
      anyTiming?: true;
    }
  /** Vilemaw — "…don't deal combat damage." See `Characteristics.silenced`. */
  | { layer: "ability"; op: "silenceCombatDamage" }
  /**
   * Pride of Nazumah — "I have [Assault] equal to my [Shield]". An Assault
   * instance whose value is the unit's own summed Shield Value (R814.2), read
   * once the rest of the pipeline has settled, so a Shield granted later in
   * the same pass counts. R807.2 sums it with every other Assault; two of
   * these are worth twice the Shield. No Shield, no Assault.
   */
  | { layer: "ability"; op: "assaultEqualsShield" }
  /**
   * Gearhead — "Each Equipment attached to me gives double its base Might
   * bonus." Read where attachments are gathered (R434.1.d's Might Bonus).
   */
  | { layer: "ability"; op: "doubleEquipmentBonus" }
  /**
   * Temporal Portal — "Give the next spell you play this turn [Repeat] equal
   * to its cost." On the *player*; `costKeywordsOf` reads it for a spell in
   * their hand and playing a spell spends it.
   */
  | { layer: "ability"; op: "nextSpellRepeat" }
  /**
   * R142.4.c — Elder Dragon: "Any amount of your damage is enough to kill
   * enemy units." A marker on the source; `anyDamageIsLethal` reads it off
   * the board when a unit's Lethal Damage is asked for.
   */
  | { layer: "ability"; op: "anyDamageLethal" }
  /** Lee Sin, Ascetic — "I can have any number of buffs." See `extraBuffs`. */
  | { layer: "ability"; op: "unlimitedBuffs" }
  /**
   * Heimerdinger, Inventor — "I have all [Exhaust] abilities of all friendly
   * legends, units, and gear." Read by `abilitiesOf`, which appends the
   * activated abilities with an exhaust-me cost found on those objects; on
   * him, "exhaust me" and every other "me" mean him: a copied ability is his
   * own, with him as its source.
   */
  | { layer: "ability"; op: "copyExhaustAbilities" }
  /**
   * Stand United — "Buffs give an additional +1 [M] to friendly units this
   * turn." A modifier on the *player*, read by every buffed unit they control.
   */
  | { layer: "ability"; op: "buffBonus"; amount: number }
  /**
   * Void Burrower — "You may banish one, then play it." A permission for the
   * one banished card, used through the ordinary play action (R419.3.b: every
   * step of play as normal, costs included) and lapsing like Fizz's grant
   * once its holder does anything else.
   */
  | {
      layer: "ability";
      op: "playFromBanishment";
      cardId: CardId;
      immediate?: true;
      reduceEnergy?: number;
      /** Rek'Sai, Swarm Queen — played mid-combat, so at any timing. */
      anyTiming?: true;
      /** Wild Claw — "Then you may do this: Empower it": it enters Empowered. */
      empower?: true;
      /** Blind Fury — "then play it, **ignoring its cost**" (R356.1.b.1). */
      ignoreCost?: true;
      /** Clocktower Guardian — "You may play it, ignoring its **Energy** cost" (R356.1.b.2). */
      waiveEnergy?: true;
      /** Nocturne, Horrifying — "you may play me **for [A]**": replaces the base cost (R356.1.a). */
      alternateCost?: Cost;
    }
  /** Highlander — a one-time death replacement granted to this unit (see replacements.ts). */
  | {
      layer: "ability";
      op: "deathShield";
      instead: Effect;
      controller: PlayerId;
      /** Unlicensed Armory — "you may pay [Fury] to … instead": its price. */
      cost?: Cost;
    }
  /**
   * Nami, Headstrong — on a player: their next unit played this turn enters
   * ready and buffed. `readyOnly`: Sun Disc — "The next unit you play this
   * turn enters ready", with no buff.
   */
  | { layer: "ability"; op: "nextUnitPlayedBonus"; readyOnly?: true }
  /**
   * Firelights' Hideout — on a player: "the next unit you play this turn has
   * [Accelerate]". Read off the player by `nextUnitGrantsFor` while the unit
   * is still to be played, and spent as one enters (enter.ts, `createToken`).
   */
  | { layer: "ability"; op: "nextUnitKeyword"; keyword: Keyword }
  /**
   * On a player: what "the next unit you play this turn" will be given,
   * spent on that unit as it enters (`takeNextUnitRiders`, enter.ts), a
   * unit token included (R185.2.a). `grants`: Boy Who Shattered Time —
   * "give it 'Kill me at end of turn'", Last Caress — "When you play it,
   * [Buff] it", each an ability the unit has this turn (R124.1: gone if it
   * leaves the board). `anyBattlefield`: Last Caress — "can be played to any
   * battlefield, even from face down" (a play permission, R355.2.b, read by
   * `nextUnitAnywhere` in play.ts).
   */
  | { layer: "ability"; op: "nextUnitPlayed"; grants?: Ability[]; anyBattlefield?: true }
  /**
   * Rally the Troops — "When a friendly unit is played this turn, buff it."
   * A triggered ability a resolved spell leaves behind for its duration. Its
   * `targetId` is the player it watches for (R133), and `sourceId` the card
   * that created it, which is what the trigger is named by on the chain.
   * `triggers.ts` reads it; the layer pipeline skips it.
   *
   * `times`: Fanfare — "the next three times": it triggers at most that many
   * times, counted per modifier in `triggeredThisTurn` (R383.1).
   */
  | { layer: "ability"; op: "playerTrigger"; ability: Ability; sourceId: CardId; times?: number }
  /**
   * Symbol of the Solari — "If a combat where you are the attacker ends in a
   * tie, recall ALL units instead." A passive on the gear itself, read by the
   * combat cleanup (R466.1.a.2); the layer pipeline skips it.
   */
  | { layer: "ability"; op: "tieRecallsAll" }
  /**
   * Ravenborn Tome — on a player: "The next spell you play this turn deals 1
   * Bonus Damage." Handed to that spell as it is played (`consumeDiscount`),
   * where it becomes a `bonusDamage` modifier on the spell's own card.
   */
  | { layer: "ability"; op: "nextSpellBonusDamage"; amount: number }
  /** Confront — on a player: "Units you play this turn enter ready." */
  | { layer: "ability"; op: "unitsEnterReady" }
  /**
   * Jax, Unmatched — "Each Equipment in your hand has [Quick-Draw]" (see
   * `handKeywordsFor`). The cards it reaches are named by `tag`, or, for
   * Jarvan IV, Martial Paragon's "Your **gear with [Deploy]** have [Action]",
   * by `cardType` and a keyword they print (`withKeyword`, R711: a card in a
   * hand is read as printed). Every field given must match.
   */
  | { layer: "ability"; op: "handKeyword"; keyword: Keyword; tag?: string; cardType?: CardType; withKeyword?: Keyword }
  /**
   * Rek'Sai, Breacher — "Friendly units played from anywhere other than a
   * player's hand have [Accelerate]". A grant to cards that are not on the
   * board, read where R711's printed values are handed back (see
   * `offHandGrantsFrom`) and again as the unit enters.
   */
  | { layer: "ability"; op: "offHandKeyword"; keyword: Keyword; cardType?: CardType }
  /**
   * Void Hatchling — "If you would reveal cards from a deck, look at the top
   * card first. You may recycle it." A replacement on its controller's deck
   * reveals, read by `execute` as one is about to happen.
   */
  | { layer: "ability"; op: "peekDeckReveals" }
  /**
   * Annie, Fiery — "Your spells and abilities deal 1 Bonus Damage." (R712)
   * `gearAbilities`: Ziggs, Short-Fused — "**Abilities of friendly gear** deal
   * 1 Bonus Damage": only damage whose source is a gear its controller
   * controls (a Bomb's Deathknell, a gear's activated ability). Text an
   * Equipment gives its unit is the unit's (R718.4), so it is not counted.
   */
  | { layer: "ability"; op: "bonusDamage"; amount: number; gearAbilities?: true }
  /**
   * Mel, Newly Awakened — "If a spell or ability you control would give -[M]
   * to a unit it chooses, it gives an additional -1 [M]."
   */
  | { layer: "ability"; op: "extraMinusMight"; amount: number }
  /** Sandstone Chimera — "players only channel 1 rune at the start of their Channel Phase". */
  | { layer: "ability"; op: "channelOnlyOne" }
  /**
   * Seraphic Wyvern — "If you would channel runes, channel that many runes
   * plus 1 exhausted rune instead." An R369 replacement on its controller's
   * Channel action (R430), read off the board by `channelRunes` (channel.ts)
   * each time they channel, the Channel Phase's two included.
   */
  | { layer: "ability"; op: "channelExtraExhausted" }
  /**
   * Gangplank, Naval — "If a spell or ability that chooses me would stun me,
   * give me -[M], or return me to hand, give me +`amount` [M] instead." An
   * R369 replacement read by those three ops as they resolve (abilities.ts).
   */
  | { layer: "ability"; op: "harmBecomesPump"; amount: number }
  /** Dune Surfer — "You ignore [Tank] while assigning combat damage here." Read by `ignoresTankAt`. */
  | { layer: "ability"; op: "ignoreTankHere" }
  /** Endless Riches — "Skip your Draw Phase." (R443) Read by the turn structure. */
  | { layer: "ability"; op: "skipDrawPhase" }
  /**
   * Endless Riches — "If a card would go to your trash from anywhere other
   * than your Main Deck, banish it instead." Read by `intoTrash` (trash.ts).
   */
  | { layer: "ability"; op: "trashToBanishment" }
  /**
   * Otterpus — "If a player would score 1 point from conquering or holding
   * during their first or second turn, they draw 1 instead." A replacement on
   * R470's point, read off the board by `score` (scoring.ts); `throughTurn`
   * is how many of that player's own turns it covers.
   */
  | { layer: "ability"; op: "earlyScoreDraws"; throughTurn: number }
  /**
   * Jayce, Man of Progress — "you may play a gear with Energy cost no more
   * than [7] from hand this turn, ignoring its Energy cost." `playFromTrash`
   * for the hand: a one-card permission on a *player*, read by `playZonesFor`.
   */
  | {
      layer: "ability";
      op: "playFromHand";
      cardType?: CardType;
      maxEnergy?: number;
      waiveEnergy?: true;
      /** Ava Achiever — only a card printing this keyword (R711: it is in a hand). */
      keyword?: Keyword;
      /** R356.1.b.1 — "ignoring its cost": the whole base cost. */
      ignoreCost?: true;
      /** "…here": where a unit played this way must go. */
      destination?: Location;
      /** Played in the combat that granted it, so at [Reaction] timing. */
      anyTiming?: true;
      /** Lapses once its holder takes another action (see `applyAction`). */
      immediate?: true;
    }
  /** Purifier — "Your Equipment each give [Assault]." Read where attachments are gathered. */
  | { layer: "ability"; op: "equipmentGrants"; keyword: Keyword; value?: number }
  /** Chem-Baroness — "your Gold [Add] an additional [1]", while `when` holds. */
  | { layer: "ability"; op: "goldExtraEnergy"; amount: number; when?: Condition }
  /**
   * R824.1.b.1 / R828.1.b.1 — a Dependent Keyword's "this card gains
   * '[Text]'". [Level N] and [Empowered] are the same sentence with different
   * conditions, so both are this modification under a `PassiveCondition`
   * rather than two mechanisms.
   *
   * R477.2 puts granting rules text in the ability layer beside granting a
   * keyword, which is also why a granted ability can itself grant Might: the
   * fixpoint runs the arithmetic layer again after it.
   */
  | { layer: "ability"; op: "grantAbility"; ability: Ability }
  /**
   * Syndra, Transcendent — "your spells have [Repeat] [2][Chaos]"; Kennen —
   * "[Flow] equal to its cost this turn". Separate from `grantKeyword` because
   * the value is a Cost, and R820.1.c.2 makes each instance independent rather
   * than redundant.
   */
  | {
      layer: "ability";
      op: "grantCostKeyword";
      keyword: CostKeyword["keyword"];
      costs: AbilityCost[];
    }
  /** R477.3 — the mathematics of raising and lowering Might. */
  /**
   * `floor`: "…-8 [M], to a minimum of 1 [M]" (Leona, Zealot). A decrease
   * with a floor can't take Might below it, and never raises Might that is
   * already lower.
   */
  | { layer: "arithmetic"; op: "addMight"; amount: number; floor?: number }
  /**
   * Petal Pixie — "I have +1 Might **for each** of your units with [Temporary]
   * at my battlefield"; Sett, Kingpin — "for each buffed friendly unit at my
   * battlefield". The amount is a count of the board rather than a number, so
   * it is resolved when the modification is collected and moves the moment the
   * board does.
   */
  | {
      layer: "arithmetic";
      op: "addMightPer";
      /** Per matching object found. */
      amount: number;
      count: {
        /** Relative to the counting permanent's controller. */
        controller?: "friendly" | "enemy";
        keyword?: Keyword;
        buffed?: true;
        /** "…at my battlefield". */
        here?: true;
        /** R355.5's "another" — never count yourself. */
        excludeSelf?: true;
        /** Illaoi — "for each **token unit** you control". */
        tokenUnit?: true;
        /**
         * Spiderling — "each other unit you control here **with my name**".
         * Printed names, compared unit to unit.
         */
        sameName?: true;
        /** Draven, Showboat — "increased by your points": the controller's score, nothing counted. */
        points?: true;
        /** Dr. Mundo, Expert — "increased by the number of cards in your trash". */
        trashCards?: true;
        /** Ornn, Forge God — "for each friendly **gear**": only this card type. */
        cardType?: CardType;
        /**
         * Seraphine, Not Alone — "for each other **exhausted** unit you
         * control": R414's status as it stands, so the count moves as units
         * are exhausted and readied.
         */
        exhausted?: true;
      };
    }
  /**
   * R477.3.b's third example — "Might increased to 5" from a *passive* does not
   * snapshot, so it is recomputed against whatever the running value is. That
   * is what makes it depend on other effects in its own layer (R479).
   */
  | { layer: "arithmetic"; op: "increaseMightTo"; target: number }
  /**
   * R194.3.a — Aspirant's Climb: "Increase the points needed to win the game
   * by 1." Read off the battlefields on the board by `victoryScore`.
   */
  | { layer: "ability"; op: "victoryScoreBonus"; amount: number }
  /**
   * Heisho, Shell of the World — "Players ignore [Deflect] while paying for
   * spells and abilities choosing something here." R809's Deflect does
   * nothing but tax a choice, so ignoring it while paying is a Deflect value
   * of zero for whatever this reaches; the keyword itself stays.
   */
  | { layer: "ability"; op: "ignoreDeflect" }
  /**
   * Forge of the Fluft — "While you control this battlefield, **friendly
   * legends** have '…'." R107.4.c's Champion Legend is a Game Object but no
   * permanent, so the layer pipeline never reaches it: printed on the
   * battlefield with a `self` scope, and `abilitiesOf` reads it for the
   * Legend of the battlefield's controller.
   */
  | { layer: "ability"; op: "grantLegendAbility"; ability: Ability }
  /**
   * Vaults of Helia — "your non-token units cost [1] more to play this
   * turn". On the *player*, so it rides the modifier list until R317.2.c, and
   * `totalCostOf` reads it as R356.3's increase for the cards it matches.
   */
  | {
      layer: "ability";
      op: "playerCostIncrease";
      match: { type?: CardType; nonToken?: true };
      increase: Partial<Cost>;
    };

/**
 * R317.2.c and R466.7.c are the two expiry points the rules define.
 * `permanent` is R477.3.b's "unlimited duration" — it still snapshots, it just
 * never expires; a copy effect is the usual case.
 */
export type Duration = "thisTurn" | "thisCombat" | "permanent";

/**
 * A continuous effect with a lifetime of its own, rather than one read live off
 * a permanent. R432.1.a is why the amount is stored rather than re-derived: a
 * unit with base 3 and Shield 2 hit by "double my Might this turn" gets a fixed
 * +5, and still has it after combat ends and the Shield stops applying — 8, not
 * 6. R477.3.b calls fixing the value this way "snapshotting".
 */
export interface Modifier {
  id: string;
  targetId: CardId;
  modification: Modification;
  duration: Duration;
  /**
   * Akshan, Mischievous — "You control it **until I leave the board**." The
   * modifier applies only while this card is a permanent, and the cleanup
   * removes it once the card is gone (see `releaseUntilLeaves`).
   */
  untilLeaves?: CardId;
  /**
   * Runeblade Anvil, Akali, Brash — "**Until your next Ending Phase**, you
   * may play that card." A lifetime no `Duration` names: the modifier ends as
   * this player's next Ending Phase begins (R317), which is this turn's if it
   * is their turn and their next turn's otherwise (see turn.ts).
   */
  untilEndingPhaseOf?: PlayerId;
}

/**
 * R317.1.a — "At the end of the turn Game Effects take place." A delayed effect
 * is something a resolved effect scheduled for later, as opposed to a modifier,
 * which merely stops applying. Hostile Takeover needs both halves: its control
 * change is a modifier that expires, its recall is an action that fires.
 */
/** "nextMainPhase": Iascylla — "at the start of your next Main Phase". */
/**
 * "whenPlayerHolds": Ashe, Focused — "**When they hold**, return it to their
 * hand". Fired the next time the player at `targets[0]` holds (R315.2.b),
 * whoever controls the entry.
 */
export type DelayedTiming = "endOfTurn" | "nextMainPhase" | "whenPlayerHolds";

export interface DelayedEffect {
  /**
   * R359.3.f.3 — the location the scheduling trigger read off its condition:
   * Iascylla's "this battlefield" is the one she held, wherever she has gone.
   */
  eventLocation?: Location;
  id: string;
  at: DelayedTiming;
  controller: PlayerId;
  sourceId: CardId;
  effect: Effect;
  /** Frozen when scheduled — the choices were made back then (R355.5). */
  targets: CardId[];
}

/**
 * Who a passive ability modifies, relative to its source. `tag` narrows any of
 * them to R133.8's categories — Forecaster's "your Mechs have [Vision]".
 */
export type PassiveScope =
  | { target: "self" }
  | { target: "otherFriendlyUnits"; here?: boolean; tag?: string }
  /**
   * "*Your* Mechs" and "your Sand Soldiers" include the source when the source
   * is one of them, which is what separates this from `otherFriendlyUnits` —
   * Forecaster is itself a Mech, and does have [Vision].
   */
  /**
   * `name`: Emperor of the Sands — "Your **Sand Soldiers**", the token's name
   * (R187.3). `token`: Lillia — "Your **token** units" (R185). `weakerThanSource`:
   * Alpha Wildclaw — "Your units here **with less Might than me**".
   */
  | {
      target: "friendlyUnits";
      here?: boolean;
      tag?: string;
      name?: string;
      token?: true;
      weakerThanSource?: true;
    }
  /**
   * Vilemaw — "Enemy units here with less Might than me…". The Might
   * comparison lives in the scope rather than in a PassiveCondition because it
   * is relative to the *source*, and a condition only ever sees the subject.
   */
  | {
      target: "enemyUnits";
      here?: boolean;
      tag?: string;
      weakerThanSource?: true;
    }
  /**
   * Minotaur Reckoner — "*Units* can't move to base", with no side named, and
   * Vilemaw's Lair's "Units can't move from here to base" with `here`. The
   * only scope that reaches both players' units, which is why the restrictions
   * needed it and no anthem did.
   */
  | {
      target: "allUnits";
      here?: boolean;
      tag?: string;
      keyword?: Keyword;
      /** Packed Amphitheater — "**Champion** units here" (R133.7: the supertype). */
      champion?: true;
    }
  /**
   * Watchful Curator — "**Your gear** have [Deflect]": every gear its source's
   * controller controls, wherever it is (a base, a battlefield for one with
   * [Deploy], attached to a unit), tokens included (R185: a gear token is a
   * gear). The one scope that reaches permanents that are not units.
   */
  | { target: "friendlyGear"; here?: boolean; tag?: string };

/**
 * When a passive applies. Absent means always. `mighty` is R708 (Might 5+) and
 * is deliberately evaluated against the *current* pass, not printed Might —
 * that is the dependency R476.2's recursion exists to resolve.
 */
export type PassiveCondition =
  | { when: "attacking" }
  | { when: "defending" }
  | { when: "mighty" }
  /** R441.2 — the Empowered status, which R441.1.a makes strictly binary. */
  | { when: "empowered" }
  /**
   * R824.1.b.1 — "[Level N]": "while you have [N] or more XP". Asked of the
   * *current controller* (R824.1.c.1), so a unit changing hands can gain or
   * lose the ability without anything else happening.
   */
  | { when: "xpAtLeast"; amount: number }
  /**
   * Hand Hammer — "while I'm at a battlefield with exactly one other unit you
   * control".
   */
  | { when: "othersHereExactly"; count: number }
  /**
   * Trusty Ramhound — "While you have another unit here". Unlike Hand Hammer's
   * this asks wherever the unit stands, its base included (R198).
   */
  | { when: "othersHereAtLeast"; count: number }
  /** Sivir, Mercenary — "If you've spent at least [A][A] this turn". */
  | { when: "powerSpentAtLeast"; amount: number }
  /**
   * Prepared Neophyte — "If you've spent [4] or more to play a spell this
   * turn": the most Energy its controller paid for one spell (mind-unl's tally).
   */
  | { when: "spellEnergySpentAtLeast"; amount: number }
  /** Kayn, Unleashed — "If I have moved twice this turn". */
  | { when: "movedAtLeast"; amount: number }
  /** Yi, Meditative — "While you have 8+ runes" (on the board, R161). */
  | { when: "runesAtLeast"; amount: number }
  /**
   * Ambessa — "unless I'm *in combat*", which is either designation. Distinct
   * from `attacking` and `defending`, which R807.1.d.1 ties to one side.
   */
  | { when: "inCombat" }
  /**
   * Wuju Bladesman — "While a friendly unit **defends alone**". Defending
   * (R464.2.e's designation) with no other unit its controller controls at
   * its battlefield — Lonely Poro's reminder text: "I'm alone if there are no
   * other friendly units here".
   */
  | { when: "defendingAlone" }
  /** Wielder of Water — "while I'm attacking or defending alone". */
  | { when: "inCombatAlone" }
  /**
   * Crimson Pigeons — "while I'm attacking **with another unit**": attacking
   * (R464.2.c.3), and another unit its controller controls is attacking at
   * the same battlefield.
   */
  | { when: "attackingWithAnother" }
  /** Wizened Elder — "while I'm buffed"; Spirit's Refuge — "buffed units". */
  | { when: "buffed" }
  /** Wily Newtfish — "If you've gained XP this turn" (R730.1), its controller. */
  | { when: "gainedXPThisTurn" }
  /** Leona, Zealot — "stunned enemy units here". */
  | { when: "stunned" }
  /** Raging Soul — "If you've discarded a card this turn" (R422), its controller. */
  | { when: "discardedThisTurn" }
  /**
   * Kayle, Justified — "for each time I'm [Empowered]", "while I'm [Empowered]
   * three times". Once with no count recorded (R441.1.a's binary status).
   */
  | { when: "empoweredAtLeast"; count: number }
  /** Kennen, Keeper of Balance — "While there's a stunned enemy unit here". */
  | { when: "stunnedEnemyHere" }
  /**
   * Overloaded Traveler — "While there's a friendly gear with [Deploy] at my
   * battlefield"; Steadfast Outrider — "While there are 2 or more other
   * friendly units and/or gear at my battlefield"; Orianna, Exquisite —
   * "unless there's a friendly gear here". Counts the *other* permanents of
   * `cardTypes` that the subject's controller controls where the subject
   * stands (an Equipment attached to a unit there is a gear there, R435.4,
   * R718.5.a). `withKeyword` is read as printed: this is asked from inside
   * the layer pipeline, and nothing grants [Deploy]. `atBattlefield` is "at
   * my battlefield": never true in a base.
   */
  | {
      when: "friendlyHere";
      cardTypes: CardType[];
      atLeast: number;
      withKeyword?: Keyword;
      atBattlefield?: true;
    };

interface PendingModification {
  modification: Modification;
  condition: PassiveCondition | undefined;
  /** The negated half — see `PassiveAbility.unless`. */
  unless?: PassiveCondition;
  applied: boolean;
  /**
   * Ahri, Confident — for a static passive that lowers Might: who controls
   * its source. That player is the one "reducing" the unit's Might while the
   * passive applies (radiance-rules-update.md); see `Characteristics.reducedBy`.
   */
  by?: PlayerId;
}

/** Whose static -[M] this is, when a passive's modification lowers Might. */
function reducerOf(
  state: GameState,
  modification: Modification,
  source: PermanentState,
): { by?: PlayerId } {
  if (modification.layer !== "arithmetic") return {};
  if (modification.op !== "addMight" && modification.op !== "addMightPer") return {};
  if (modification.amount >= 0) return {};
  // A battlefield or a Legend is no permanent: its stand-in names its controller.
  return {
    by: state.permanents[source.cardId] === undefined ? source.controller : controllerOf(state, source.cardId),
  };
}

/**
 * Ahri, Confident — how much each player's static passives lower this unit's
 * Might right now. `runArithmetic`'s own order (R477.3.e: increases, then
 * "increased to", then each decrease in turn against its floor), noting what
 * every tagged decrease actually took off: a "-8, to a minimum of 1" on a
 * 1 [M] unit takes nothing, and is no reduction at all.
 */
function reductionsBy(
  base: number,
  steps: ArithmeticStep[],
  by: (PlayerId | undefined)[],
): { reducedBy?: Partial<Record<PlayerId, number>> } {
  let value = base;
  for (const step of steps) {
    if (step.op === "addMight" && step.amount > 0) value += step.amount;
  }
  for (const step of steps) {
    if (step.op === "increaseMightTo") value = Math.max(value, step.target);
  }
  const out: Partial<Record<PlayerId, number>> = {};
  steps.forEach((step, index) => {
    if (step.op !== "addMight" || step.amount >= 0) return;
    const after =
      step.floor === undefined ? value + step.amount : Math.max(Math.min(value, step.floor), value + step.amount);
    const who = by[index];
    if (who !== undefined && after < value) out[who] = (out[who] ?? 0) + (value - after);
    value = after;
  });
  return Object.keys(out).length === 0 ? {} : { reducedBy: out };
}

/**
 * The `seen` set for reading one source's rules text: everything on the board
 * except that source.
 *
 * Reading a source through the pipeline is what catches copied rules text
 * (R477.1.b). Letting *that* read recurse into every other permanent is what
 * made the pipeline exponential — memoising bounds recomputing the same
 * (card, seen) pair, but the number of distinct pairs is the number of
 * reachable subsets of the board, which is not bounded at all.
 *
 * So the read is stopped one level down: the source's own text is resolved
 * through the layers, and the sources *it* would read are resolved on printed
 * values, which is what R711 gives anything the pipeline declines to enter.
 * A copy of a copy therefore resolves; a passive granted to a card by another
 * card's passive, where that grant then changes a third card, does not.
 * Written up as a deviation.
 */
function oneLevel(
  state: GameState,
  seen: ReadonlySet<CardId>,
  except: CardId,
): ReadonlySet<CardId> {
  const bounded = new Set(seen);
  for (const cardId of Object.keys(state.permanents)) {
    if (cardId !== except) bounded.add(cardId);
  }
  return bounded;
}

/**
 * Whether a source's rules text could differ from what it printed.
 *
 * R477.1.b's copy and R477.2's granted ability are the only two things that
 * rewrite it — a copy modifier or a granted one aimed at this card, or a
 * printed passive that grants an ability to itself ([Empowered], [Level]).
 * Anything else reads the same off the card as it does through the pipeline,
 * at a fraction of the cost.
 */
function rulesTextCanDiffer(
  state: GameState,
  source: PermanentState,
  card: CardInstance,
): boolean {
  for (const modifier of state.modifiers) {
    if (modifier.targetId !== source.cardId) continue;
    const op = modifier.modification.op;
    if (op === "copyOf" || op === "grantAbility") return true;
  }
  // Shady Spectacles — a copy carried by an attachment rather than a modifier.
  for (const other of Object.values(state.permanents)) {
    if (other.linkedCopy !== undefined && other.linkedCopy.host === source.cardId && other.attachedTo === source.cardId) {
      return true;
    }
  }
  return card.abilities.some(
    (ability) =>
      ability.kind === "passive" && ability.modification.op === "grantAbility",
  );
}

/** Every passive on the board that could modify `subject`. */
const PRINTS_PASSIVE = new WeakMap<CardInstance, boolean>();

function printsPassive(card: CardInstance): boolean {
  let known = PRINTS_PASSIVE.get(card);
  if (known === undefined) {
    known = card.abilities.some((ability) => ability.kind === "passive");
    PRINTS_PASSIVE.set(card, known);
  }
  return known;
}

/** One board source of passives, with what `passivesFor` needs to know of it. */
interface PassiveSource {
  source: PermanentState;
  card: CardInstance;
  isLegend: boolean;
  unheld: boolean;
  /** Its rules text could differ from print (`rulesTextCanDiffer`). */
  rewritten: boolean;
}

/**
 * The board's passive sources, worked out once per set of pipeline inputs
 * (the same key as the characteristics memo) instead of once per subject per
 * lookup. A source with no printed passive whose text nothing has rewritten
 * can't contribute, and most cards are that, so they are left out here.
 */
const PASSIVE_INDEX = new WeakMap<Map<string, Characteristics>, PassiveSource[]>();

function passiveSources(state: GameState): PassiveSource[] {
  const key = sharedMemo(state);
  const known = PASSIVE_INDEX.get(key);
  if (known !== undefined) return known;

  // R190 — a battlefield is a Game Object with rules text, and Black Flame
  // Altar's "Units here with [Temporary] have [Shield]" is a passive like any
  // other. It is not a permanent, so it is not in `state.permanents`; a
  // battlefield's "here" is itself, which is the whole of what it needs to
  // stand in as a source.
  const battlefieldSources: PermanentState[] = state.battlefieldOrder.map(
    (battlefieldId) => ({
      cardId: battlefieldId,
      // R190.6.d — an uncontrolled battlefield has no "you", so a scope that
      // names a side finds nobody. `inScope` compares controllers, and
      // `controllerOf` falls back to p1 for anything it cannot place, which
      // would silently make an uncontrolled battlefield p1's. Naming the
      // controller explicitly is what stops that.
      controller: state.battlefields[battlefieldId]?.controller ?? "p1",
      exhausted: false,
      location: { kind: "battlefield", id: battlefieldId },
      damage: 0,
    }),
  );

  // R107.4.c — the Champion Legend is a Game Object with rules text, and
  // Wuju Bladesman's "While a friendly unit defends alone, it gets +2 [M]" is a
  // passive over the board like any anthem. It is not a permanent and R107.4.b
  // makes the Legend Zone no location, so it stands in the way a battlefield
  // does: with its player as controller, and never "here" (below).
  // R107.4.d.1 (2026-10-09) — a legend an effect added stands in the same way.
  const legendSources: PermanentState[] = state.turnOrder.flatMap((playerId) =>
    legendsOf(state, playerId).map((legend) => ({
      cardId: legend,
      controller: playerId,
      exhausted: false,
      location: { kind: "base" as const, player: playerId },
      damage: 0,
    })),
  );
  const legends = new Set(legendSources.map((source) => source.cardId));

  const out: PassiveSource[] = [];
  for (const source of [
    ...Object.values(state.permanents),
    ...battlefieldSources,
    ...legendSources,
  ]) {
    const card = state.cards[source.cardId];
    if (card === undefined) continue;
    const rewritten = rulesTextCanDiffer(state, source, card);
    if (!printsPassive(card) && !rewritten) continue;
    out.push({
      source,
      card,
      isLegend: legends.has(source.cardId),
      // R190.6.d — an uncontrolled battlefield has no "you", so its passives
      // that name a side are ignored. `allUnits` is the one scope that names
      // none, which is why Black Flame Altar works on a battlefield nobody
      // holds and an anthem over "your units" would not.
      unheld:
        state.battlefields[source.cardId] !== undefined &&
        state.battlefields[source.cardId]?.controller == null,
      rewritten,
    });
  }
  PASSIVE_INDEX.set(key, out);
  return out;
}

function passivesFor(
  state: GameState,
  subject: PermanentState,
  seen: ReadonlySet<CardId>,
): PendingModification[] {
  const found: PendingModification[] = [];

  // Shurelya's Requiem — "Your units **here** have [Ganking]": an Equipment's
  // appended text speaks for its unit (R434.1.c), so its passives over other
  // units are sourced from the unit, wherever it stands.
  for (const gear of Object.values(state.permanents)) {
    if (gear.attachedTo === undefined) continue;
    const host = state.permanents[gear.attachedTo];
    if (host === undefined) continue;
    for (const ability of state.cards[gear.cardId]?.attachment?.abilities ?? []) {
      if (ability.kind !== "passive" || ability.scope.target === "self") continue;
      if (!inScope(state, ability, host, subject, seen)) continue;
      found.push({
        modification: ability.modification,
        condition: ability.condition,
        ...(ability.unless === undefined ? {} : { unless: ability.unless }),
        applied: false,
        ...reducerOf(state, ability.modification, host),
      });
    }
  }

  for (const { source, card, isLegend, unheld, rewritten } of passiveSources(state)) {
    // The subject reads its own text as printed (below), so without a printed
    // passive it adds nothing to itself.
    if (source.cardId === subject.cardId && !printsPassive(card)) continue;

    // A source that has become a copy of something grants the *copied* rules
    // text, so its abilities have to be read through the layers too — but only
    // *that* source does. Reading every permanent's text through the pipeline
    // made this mutually recursive across the whole board, which is a walk
    // over every ordering of it: fine at four permanents, and it hung the
    // process outright at nine.
    const abilities =
      isLegend || source.cardId === subject.cardId || !rewritten
        ? card.abilities
        : characteristicsOf(state, source.cardId, oneLevel(state, seen, source.cardId))
            .abilities;

    for (const ability of abilities) {
      if (ability.kind !== "passive") continue;
      if (unheld && ability.scope.target !== "allUnits") continue;
      // R107.4.b — the Legend Zone is not a location, so a Legend has no
      // "here" for an anthem to be confined to.
      if (
        isLegend &&
        ability.scope.target !== "self" &&
        ability.scope.here === true
      ) {
        continue;
      }
      if (!inScope(state, ability, source, subject, seen)) continue;
      found.push({
        modification: ability.modification,
        condition: ability.condition,
        ...(ability.unless === undefined ? {} : { unless: ability.unless }),
        applied: false,
        // R190.6.d — an uncontrolled battlefield has no "you" to be reducing.
        ...(unheld ? {} : reducerOf(state, ability.modification, source)),
      });
    }
  }

  return found;
}

/**
 * A marker in `seen` (no card has this id): while it is there, "with less Might
 * than me" scopes are left out. Vilemaw and Alpha Wildclaw compare the subject's
 * Might as it stands, buffs included (R143.2.a.1 (2026-10-09): "Might" is
 * Effective Might, every Might-altering effect counted), and the subject's
 * Might is what this very pipeline computes. Reading the subject inside its
 * own guard (`seen` holds it) gave its printed Might instead: a 6
 * Might unit with +6 this turn counted as 6 against Vilemaw's 8 and dealt no
 * combat damage (playtest against run 4, 2026-11-16). Read with the marker
 * instead, it gets every modification but those comparisons, which change no
 * Might (one silences combat damage, the other is a restriction), and the
 * recursion ends there.
 */
const COMPARING_MIGHT = "\u0000comparing-might" as CardId;

/** `subjectId`'s Might for a "less Might than me" comparison: see `COMPARING_MIGHT`. */
function mightToCompare(state: GameState, subjectId: CardId, seen: ReadonlySet<CardId>): number {
  const read = new Set(seen);
  read.delete(subjectId);
  read.add(COMPARING_MIGHT);
  return characteristicsOf(state, subjectId, read).might;
}

function inScope(
  state: GameState,
  ability: PassiveAbility,
  source: PermanentState,
  subject: PermanentState,
  seen: ReadonlySet<CardId>,
): boolean {
  if (ability.sourceAt === "battlefield" && source.location.kind !== "battlefield") return false;
  // Rage Amplifier — "If I'm [Empowered], they have +2 [M] instead": a
  // condition on the source, which `PassiveCondition` (asked of each subject)
  // cannot say. R441.1.a — the status is binary.
  if (ability.sourceEmpowered === true && source.empowered !== true) return false;
  if (ability.scope.target === "friendlyUnits" && ability.scope.name !== undefined && state.cards[subject.cardId]?.name !== ability.scope.name) {
    return false;
  }
  // R133.8 — every unit scope may be narrowed to a tag, and `seen` keeps the
  // read safe inside the recursion the copy layer runs.
  const scope = ability.scope;
  if (
    scope.target !== "self" &&
    scope.tag !== undefined &&
    !characteristicsOf(state, subject.cardId, seen).tags.includes(scope.tag) &&
    // Experimental Hexplate's "I am a Mech" comes from an attachment, which
    // the `seen` guard above reads past (it hands back printed tags).
    !attachedTags(state, subject.cardId).includes(scope.tag)
  ) {
    return false;
  }
  // Black Flame Altar — "Units here **with [Temporary]**". Read through the
  // pipeline, so a unit given the keyword qualifies as surely as one printing
  // it; `seen` guards the recursion the copy layer can open.
  if (
    scope.target === "allUnits" &&
    scope.keyword !== undefined &&
    !characteristicsOf(state, subject.cardId, seen).keywords.includes(
      scope.keyword,
    )
  ) {
    return false;
  }

  // A battlefield or a Legend is not a permanent, so `controllerOf` cannot
  // place it and would fall back to p1; the stand-in carries its controller.
  const sourceController =
    state.permanents[source.cardId] === undefined
      ? source.controller
      : controllerOf(state, source.cardId);

  switch (ability.scope.target) {
    case "self":
      return source.cardId === subject.cardId;

    case "enemyUnits": {
      if (sourceController === controllerOf(state, subject.cardId)) {
        return false;
      }
      if (!isUnit(state, subject.cardId)) return false;
      if (
        ability.scope.here === true &&
        !sameLocation(source.location, subject.location)
      ) {
        return false;
      }
      if (ability.scope.weakerThanSource === true) {
        // Vilemaw asks about Might as it stands, not as printed: both sides
        // through the pipeline (`mightToCompare`).
        if (seen.has(COMPARING_MIGHT)) return false;
        const mine = characteristicsOf(state, source.cardId, seen).might;
        if (mightToCompare(state, subject.cardId, seen) >= mine) return false;
      }
      return true;
    }

    case "allUnits": {
      if (!isUnit(state, subject.cardId)) return false;
      // R133.7 — Champion is a supertype, printed (nothing grants it).
      if (ability.scope.champion === true && state.cards[subject.cardId]?.supertypes?.includes("champion") !== true) return false;
      if (ability.scope.here === true) {
        return sameLocation(source.location, subject.location);
      }
      return true;
    }

    case "otherFriendlyUnits":
    case "friendlyUnits": {
      // The only difference between the two: "*other* friendly units" excludes
      // the source, "your Mechs" does not.
      if (
        ability.scope.target === "otherFriendlyUnits" &&
        source.cardId === subject.cardId
      ) {
        return false;
      }
      if (sourceController !== controllerOf(state, subject.cardId)) {
        return false;
      }
      if (!isUnit(state, subject.cardId)) return false;
      if (ability.scope.target === "friendlyUnits") {
        if (ability.scope.token === true && state.cards[subject.cardId]?.isToken !== true) return false;
        if (ability.scope.weakerThanSource === true) {
          if (source.cardId === subject.cardId) return false;
          // Alpha Wildclaw — "Your units here with less Might than me", as
          // Vilemaw: Might as it stands (`mightToCompare`).
          if (seen.has(COMPARING_MIGHT)) return false;
          const mine = characteristicsOf(state, source.cardId, seen).might;
          if (mightToCompare(state, subject.cardId, seen) >= mine) return false;
        }
      }
      // "here" restricts the anthem to the source's own location.
      if (ability.scope.here === true) {
        return sameLocation(source.location, subject.location);
      }
      return true;
    }

    // Watchful Curator — "Your gear": the printed type, as the unit scopes
    // read it. An Equipment attached to a unit is still a gear its controller
    // controls (R718), so it is reached where it sits.
    case "friendlyGear": {
      if (sourceController !== controllerOf(state, subject.cardId)) return false;
      if (!cardIsType(state.cards[subject.cardId], "gear")) return false;
      if (ability.scope.here === true) {
        return sameLocation(source.location, subject.location);
      }
      return true;
    }

    default: {
      const unhandled: never = ability.scope;
      return false;
    }
  }
}

function holds(
  state: GameState,
  condition: PassiveCondition | undefined,
  subject: PermanentState,
  might: number,
): boolean {
  if (condition === undefined) return true;

  switch (condition.when) {
    // R441.1.a — "Empowered is a binary state."
    case "empowered":
      return subject.empowered === true;
    case "runesAtLeast":
      return seatOf(state, controllerOf(state, subject.cardId)).runes.length >= condition.amount;
    case "powerSpentAtLeast":
      // R477.1.a — "you" is whoever controls her now (Sivir, Mercenary).
      return (state.players[controllerOf(state, subject.cardId)]?.powerSpentThisTurn ?? 0) >= condition.amount;
    case "spellEnergySpentAtLeast":
      return (state.players[controllerOf(state, subject.cardId)]?.spellEnergyPeakThisTurn ?? 0) >= condition.amount;
    case "movedAtLeast":
      return (subject.movesThisTurn ?? 0) >= condition.amount;
    case "othersHereExactly": {
      if (subject.location.kind !== "battlefield") return false;
      const mine = controllerOf(state, subject.cardId);
      return (
        Object.values(state.permanents).filter(
          (p) =>
            p.cardId !== subject.cardId &&
            isUnit(state, p.cardId) &&
            sameLocation(p.location, subject.location) &&
            controllerOf(state, p.cardId) === mine,
        ).length === condition.count
      );
    }
    case "othersHereAtLeast": {
      const mine = controllerOf(state, subject.cardId);
      return (
        Object.values(state.permanents).filter(
          (p) =>
            p.cardId !== subject.cardId &&
            isUnit(state, p.cardId) &&
            sameLocation(p.location, subject.location) &&
            controllerOf(state, p.cardId) === mine,
        ).length >= condition.count
      );
    }
    // R824.1.c.1 — read against whoever controls it *now*.
    case "xpAtLeast":
      return (
        seatOf(state, controllerOf(state, subject.cardId)).xp >=
        condition.amount
      );
    // R807.1.d.1 / R814.1.d.1 — tied to the designation, not to being in combat.
    case "attacking":
      return subject.designation === "attacker";
    case "defending":
      return subject.designation === "defender";
    case "inCombat":
      return subject.designation !== undefined;
    case "attackingWithAnother": {
      if (subject.designation !== "attacker") return false;
      const side = controllerOf(state, subject.cardId);
      return Object.values(state.permanents).some(
        (other) =>
          other.cardId !== subject.cardId &&
          other.designation === "attacker" &&
          isUnit(state, other.cardId) &&
          sameLocation(other.location, subject.location) &&
          controllerOf(state, other.cardId) === side,
      );
    }
    case "inCombatAlone":
    case "defendingAlone": {
      if (condition.when === "defendingAlone" ? subject.designation !== "defender" : subject.designation === undefined) {
        return false;
      }
      const mine = controllerOf(state, subject.cardId);
      return !Object.values(state.permanents).some(
        (other) =>
          other.cardId !== subject.cardId &&
          isUnit(state, other.cardId) &&
          sameLocation(other.location, subject.location) &&
          controllerOf(state, other.cardId) === mine,
      );
    }
    // R708 — Mighty is Might 5 or greater, read from the current pass.
    case "mighty":
      return might >= 5;
    // R426 — a buff is a status on the permanent.
    case "buffed":
      return subject.buffed === true;
    case "gainedXPThisTurn":
      return (state.triggeredThisTurn[`xpGained:${controllerOf(state, subject.cardId)}`] ?? 0) > 0;
    case "stunned":
      return subject.stunned === true;
    // Raging Soul — "If you've discarded a card this turn" (tallied in tasks.ts).
    case "discardedThisTurn":
      return (state.triggeredThisTurn[`discarded:${controllerOf(state, subject.cardId)}`] ?? 0) > 0;
    case "empoweredAtLeast":
      return (subject.empowered === true ? (subject.empowerCount ?? 1) : 0) >= condition.count;
    case "stunnedEnemyHere": {
      if (subject.location.kind !== "battlefield") return false;
      const mine = controllerOf(state, subject.cardId);
      return Object.values(state.permanents).some(
        (p) =>
          p.stunned === true &&
          isUnit(state, p.cardId) &&
          sameLocation(p.location, subject.location) &&
          controllerOf(state, p.cardId) !== mine,
      );
    }
    case "friendlyHere": {
      if (condition.atBattlefield === true && subject.location.kind !== "battlefield") return false;
      const mine = controllerOf(state, subject.cardId);
      let found = 0;
      for (const p of Object.values(state.permanents)) {
        if (p.cardId === subject.cardId) continue;
        const card = state.cards[p.cardId];
        if (card === undefined || !condition.cardTypes.some((type) => cardIsType(card, type))) continue;
        if (!sameLocation(p.location, subject.location)) continue;
        if (controllerOf(state, p.cardId) !== mine) continue;
        if (condition.withKeyword !== undefined && !card.keywords.includes(condition.withKeyword)) continue;
        found += 1;
      }
      return found >= condition.atLeast;
    }
    default: {
      const unhandled: never = condition;
      return false;
    }
  }
}

type ArithmeticStep = Extract<Modification, { layer: "arithmetic" }>;

/**
 * How many permanents match, for the "for each" Might modifications.
 *
 * Read through the pipeline on the counted objects too — Petal Pixie counts
 * units *with [Temporary]*, and a unit given [Temporary] by Shadow's Call
 * counts as surely as one that printed it. `seen` is what keeps that safe
 * inside the copy layer's recursion.
 */
function countMatching(
  state: GameState,
  subject: PermanentState,
  count: Extract<Modification, { op: "addMightPer" }>["count"],
  seen: ReadonlySet<CardId>,
): number {
  const mine = controllerOf(state, subject.cardId);
  // Draven, Showboat — "My Might is increased by your points": the counting
  // permanent's controller's score (R194), not a board count.
  if (count.points === true) return seatOf(state, mine).points;
  // Dr. Mundo, Expert — the controller's trash, every card in it.
  if (count.trashCards === true) return seatOf(state, mine).trash.length;

  return Object.values(state.permanents).filter((permanent) => {
    if (count.excludeSelf === true && permanent.cardId === subject.cardId) {
      return false;
    }
    if (count.here === true && !sameLocation(subject.location, permanent.location)) {
      return false;
    }
    const its = controllerOf(state, permanent.cardId);
    if (count.controller === "friendly" && its !== mine) return false;
    if (count.controller === "enemy" && its === mine) return false;
    if (count.buffed === true && permanent.buffed !== true) return false;
    // "For each (other) unit": a count naming no other card type counts units,
    // a unit gear (Lady of Clockwork, R152.2) included and an enemy [Deploy]
    // gear or an Equipment standing there excluded (Ancient Warmonger's "the
    // number of enemy units here").
    if (count.cardType === undefined || count.cardType === "unit") {
      if (!isUnit(state, permanent.cardId)) return false;
    } else if (state.cards[permanent.cardId]?.type !== count.cardType) {
      return false;
    }
    if (count.exhausted === true && !permanent.exhausted) return false;
    if (count.tokenUnit === true && (state.cards[permanent.cardId]?.isToken !== true || !isUnit(state, permanent.cardId))) {
      return false;
    }
    if (count.sameName === true) {
      const theirs = state.cards[permanent.cardId];
      if (theirs?.type !== "unit") return false;
      if (theirs.name !== state.cards[subject.cardId]?.name) return false;
    }
    if (count.keyword !== undefined) {
      // The counted object's *own* characteristics, guarded against a cycle:
      // counting a unit whose Might depends on this count would not terminate.
      const theirs = seen.has(permanent.cardId)
        ? state.cards[permanent.cardId]?.keywords ?? []
        : characteristicsOf(state, permanent.cardId, seen).keywords;
      if (!theirs.includes(count.keyword)) return false;
    }
    return true;
  }).length;
}

/**
 * R477.3.e — increases are applied before decreases.
 *
 * Within the increases, fixed amounts go before `increaseMightTo`, which is
 * R478/479's dependency made concrete: "increased to 5" alongside a "+2" yields
 * a different number depending on which lands first, and R479 says the effect
 * whose evaluation is altered by the sequence is the one that depends — so it
 * applies last. General dependency detection (R478.1.a/b, effects that alter
 * whether another effect exists or how many objects it reaches) is not
 * modelled; nothing in the vocabulary can do that yet.
 */
function runArithmetic(base: number, steps: ArithmeticStep[]): number {
  const fixedIncreases = steps.filter(
    (step) => step.op === "addMight" && step.amount > 0,
  );
  const dependent = steps.filter((step) => step.op === "increaseMightTo");
  const decreases = steps.filter(
    (step) => step.op === "addMight" && step.amount < 0,
  );

  let value = base;
  for (const step of fixedIncreases) {
    if (step.op === "addMight") value += step.amount;
  }
  for (const step of dependent) {
    if (step.op === "increaseMightTo") value = Math.max(value, step.target);
  }
  for (const step of decreases) {
    if (step.op !== "addMight") continue;
    value = step.floor === undefined ? value + step.amount : Math.max(Math.min(value, step.floor), value + step.amount);
  }
  return value;
}

/**
 * Who currently controls a permanent (R477.1.a). Deliberately not the full
 * pipeline: control is read while *computing* characteristics — the layer
 * pipeline asks who controls a source to decide whether its anthem is friendly
 * — so this reads only stored trait-layer effects and cannot recur.
 *
 * A consequence is that a *passive* granting control is not supported; every
 * control-changing card in the pool works through a resolved effect instead.
 */
export function controllerOf(state: GameState, cardId: CardId): PlayerId {
  const permanent = state.permanents[cardId];
  let controller: PlayerId | undefined = permanent?.controller;

  for (const modifier of state.modifiers) {
    if (modifier.targetId !== cardId) continue;
    if (modifier.modification.op !== "setController") continue;
    // Akshan's "until I leave the board": over the moment its card is gone.
    if (modifier.untilLeaves !== undefined && state.permanents[modifier.untilLeaves] === undefined) continue;
    controller = modifier.modification.player;
  }

  return controller ?? "p1";
}

/**
 * `controllerOf` as it will be once `gone` have left the board, for a card
 * whose place has to be settled in the same step as they leave (R719.5). A gear
 * Akshan took is its old controller's the moment he dies, with the gear itself
 * still to be moved.
 */
export function controllerOnceGone(state: GameState, cardId: CardId, gone: readonly CardId[]): PlayerId {
  let controller: PlayerId | undefined = state.permanents[cardId]?.controller;

  for (const modifier of state.modifiers) {
    if (modifier.targetId !== cardId) continue;
    if (modifier.modification.op !== "setController") continue;
    if (
      modifier.untilLeaves !== undefined &&
      (state.permanents[modifier.untilLeaves] === undefined || gone.includes(modifier.untilLeaves))
    ) {
      continue;
    }
    controller = modifier.modification.player;
  }

  return controller ?? "p1";
}

/**
 * Whether some game action is forbidden for `cardId` right now.
 *
 * The single reader for every "can't" in the pool. It goes through
 * `characteristicsOf` rather than scanning `state.modifiers`, which is what
 * lets a *passive* restrict an action — Minotaur Reckoner's "Units can't move
 * to base" is a passive over every unit, and the old flat scan could not see
 * it. A durational restriction (Vex's "this turn") is a stored modifier and
 * reaches the same pipeline, so both shapes answer here.
 */
export function restricted(
  state: GameState,
  cardId: CardId,
  what: RestrictedAction,
  context: {
    /** Who is trying to do it — for "by *enemy* spells and abilities". */
    actor?: PlayerId;
    /** Where a move is going, for a restriction that names a destination. */
    to?: Location;
    /**
     * Whether a spell or ability is doing this, rather than the game itself.
     * R315.1's Awaken readies without any spell or ability, which is what
     * Mageseeker Warden's "spells and abilities can't ready enemy units"
     * leaves alone.
     */
    bySpellOrAbility?: boolean;
    /** R315.1 — the Awaken Phase's own readying is what is asking. */
    awaken?: boolean;
  } = {},
): boolean {
  return characteristicsOf(state, cardId).restrictions.some((restriction) => {
    if (restriction.what !== what) return false;
    // Firebrand Raider — "don't ready during the Awaken Phase" bites there only.
    if (restriction.source === "awaken" && context.awaken !== true) return false;
    // Unqualified restrictions bite whoever asks, including the controller.
    if (restriction.by === "enemy") {
      if (context.actor === undefined) return false;
      if (controllerOf(state, cardId) === context.actor) return false;
    }
    // A restriction naming a destination only bites on that destination. With
    // no destination in hand the question is "is it restricted at all", which
    // a narrower restriction does not answer yes to.
    if (restriction.to !== undefined) {
      if (context.to === undefined) return false;
      if (context.to.kind !== "base") return false;
    }
    if (restriction.source === "effect" && context.bySpellOrAbility !== true) {
      return false;
    }
    return true;
  });
}

/**
 * Vex, Apathetic — "They can't move it this turn." Determined Sentry — "I
 * can't move to base."
 */
export function movementRestricted(
  state: GameState,
  cardId: CardId,
  destination?: Location,
  /**
   * Jagged Cutlass — "I can't be moved by **enemy spells and abilities**":
   * the controller of the spell or ability doing the moving. Absent for a
   * Standard Move, which no spell or ability makes.
   */
  byEffectOf?: PlayerId,
): boolean {
  return restricted(state, cardId, "move", {
    ...(destination === undefined ? {} : { to: destination }),
    ...(byEffectOf === undefined ? {} : { actor: byEffectOf, bySpellOrAbility: true }),
  });
}

/**
 * Whether `chooser` may choose `cardId` at all (R355.5). Read through the
 * layers, so a printed "I can't be chosen by enemy spells and abilities", a
 * granted one, and one gated on "unless I'm in combat" are the same question.
 */
export function targetingRestricted(
  state: GameState,
  cardId: CardId,
  chooser: PlayerId,
): boolean {
  return restricted(state, cardId, "beChosen", { actor: chooser });
}

/**
 * Experimental Hexplate — tags an attached card's effect text gives its unit
 * ("I am a Mech"), read straight off the attachments. A tag scope asks about
 * its subject from inside the pipeline, where the `seen` guard returns
 * printed values; this is the part of the answer that guard hides.
 */
function attachedTags(state: GameState, cardId: CardId): string[] {
  const out: string[] = [];
  // A stored "gains the tag" modifier is the same answer by another route.
  for (const modifier of state.modifiers) {
    if (modifier.targetId === cardId && modifier.modification.op === "addTag") out.push(modifier.modification.tag);
  }
  for (const attached of Object.values(state.permanents)) {
    if (attached.attachedTo !== cardId) continue;
    for (const ability of state.cards[attached.cardId]?.attachment?.abilities ?? []) {
      if (ability.kind === "passive" && ability.scope.target === "self" && ability.modification.op === "addTag") {
        out.push(ability.modification.tag);
      }
    }
  }
  return out;
}

/** R719 — every card Attached to `cardId`, which is its Top-Most Card. */
export function attachmentsTo(
  state: GameState,
  cardId: CardId,
): PermanentState[] {
  return Object.values(state.permanents).filter(
    (permanent) => permanent.attachedTo === cardId,
  );
}

/** R317.2.c / R466.7.c — drop every modifier whose lifetime has ended. */
export function expireModifiers(
  state: GameState,
  duration: Duration,
): GameState {
  const modifiers = state.modifiers.filter(
    (modifier) => modifier.duration !== duration,
  );
  // R369's damage replacements carry the same lifetimes, so they end here too
  // — Lotus Trap's doubling and Unyielding Spirit's prevention are both
  // "this turn".
  const replacements = state.damageReplacements.filter(
    (entry) => entry.duration !== duration,
  );
  if (
    modifiers.length === state.modifiers.length &&
    replacements.length === state.damageReplacements.length
  ) {
    return state;
  }
  return { ...state, modifiers, damageReplacements: replacements };
}

/**
 * The current characteristics of a permanent, with every applicable layer
 * effect applied. For anything not on the board, R711 says printed values
 * stand — a unit in the trash is Mighty on its printed Might alone.
 */
/**
 * R819.1.b — "Cards with Quick-Draw have Reaction inherently." Derived rather
 * than printed, and applied to the printed list as well as the layered one:
 * the keyword does its work while the card is still in hand, where R711 leaves
 * nothing but printed values to read.
 */
/**
 * The cost-valued keywords a card prints. Authored as ability entries rather
 * than as a card field, because each carries a whole `Cost` and a card may
 * print several of the same one.
 */
function printedCostKeywords(card: CardInstance | undefined): CostKeyword[] {
  const out: CostKeyword[] = [];
  for (const ability of card?.abilities ?? []) {
    if (
      ability.kind === "repeat" ||
      ability.kind === "flow" ||
      ability.kind === "empower"
    ) {
      out.push({
        keyword: ability.kind,
        costs: ability.costs,
        ...(ability.kind === "empower" && ability.upTo !== undefined ? { upTo: ability.upTo } : {}),
      });
    }
  }
  return out;
}

/**
 * R477.1.b.1.b — the print a copy of `cardId` takes its printed keywords from:
 * the card itself, or, where it is a copy in its turn, the print behind that.
 */
function printOf(
  state: GameState,
  cardId: CardId,
  seen: ReadonlySet<CardId> = new Set(),
): CardInstance | undefined {
  return state.cards[copyRootOf(state, cardId, seen)];
}

/**
 * R477.1.b.1.b — "When a Game Object becomes a copy of something, its
 * copyable traits are updated to the new traits it has received", and a later
 * copy of *it* "copies all of the copyable traits of the original Reflection
 * token - which are currently those of Honest Broker which it is a copy of".
 * Copyable traits are printed traits unless a copy effect replaced them, so
 * what a copy of `cardId` receives is the print at the end of `cardId`'s own
 * copy chain. This names that card.
 *
 * A copy effect records this id, taken as the effect is applied, instead of
 * the object it was pointed at. It used to record the object, and read the
 * traits back through it each time: a Reflection made as a copy of another
 * Reflection (itself a copy of Master Yi) fell back to a bare 0 [M]
 * Reflection the moment the first one died, because R711 reads a card that
 * is off the board as printed and the middle of the chain was a token.
 */
export function copyRootOf(
  state: GameState,
  cardId: CardId,
  seen: ReadonlySet<CardId> = new Set(),
): CardId {
  // R711 — off the board a card is its own print; `seen` stops a copy cycle.
  if (state.permanents[cardId] === undefined || seen.has(cardId)) return cardId;
  const stored = state.modifiers.find(
    (modifier) => modifier.targetId === cardId && modifier.modification.op === "copyOf",
  );
  const linked = Object.values(state.permanents).find(
    (other) =>
      other.attachedTo === cardId &&
      other.linkedCopy?.host === cardId &&
      state.cards[other.cardId]?.attachment?.copiesLinkedUnit === true,
  );
  const next =
    stored !== undefined && stored.modification.op === "copyOf"
      ? stored.modification.sourceId
      : linked?.linkedCopy?.of;
  return next === undefined ? cardId : copyRootOf(state, next, new Set([...seen, cardId]));
}

/** R802 — one instance of each printed keyword to start with. */
function printedCounts(keywords: Keyword[]): Partial<Record<Keyword, number>> {
  const counts: Partial<Record<Keyword, number>> = {};
  for (const keyword of keywords) {
    counts[keyword] = (counts[keyword] ?? 0) + 1;
  }
  return counts;
}

function withDerivedKeywords(keywords: Keyword[]): Keyword[] {
  return keywords.includes("quickDraw") && !keywords.includes("reaction")
    ? [...keywords, "reaction"]
    : keywords;
}

/**
 * A per-state memo for `characteristicsOf`.
 *
 * Not an optimisation so much as a correctness bound on running time. The
 * pipeline is genuinely mutually recursive: working out what one permanent's
 * characteristics are means reading every *other* permanent's rules text
 * through the pipeline too, because a source that has become a copy grants the
 * text it copied. Each of those reads does the same. Unmemoised, that walks
 * every ordering of the board — factorial in the number of permanents, which
 * is fine at four and hangs the process at nine.
 *
 * `GameState` is immutable, so a state is a safe cache key: nothing that could
 * change an answer can change without a new state object. The `seen` set is
 * part of the key because it changes the answer — R711 hands back printed
 * values inside a copy cycle.
 *
 * A `WeakMap` means a discarded state's memo is collected with it, which
 * matters when `legalActions` builds a few hundred candidate states.
 */
const MEMO = new WeakMap<GameState, Map<string, Characteristics>>();

/**
 * The same memo, shared by every state that has the same inputs. Most engine
 * steps make a new `GameState` while leaving the parts this pipeline reads
 * untouched (a priority pass, a phase change, a rune tapped), so keying only
 * by the root threw the whole memo away several times per action; profiling
 * search put ~40% of all time here. These are exactly the fields this file
 * reads from a state; each is replaced, never mutated, when it changes.
 */
const NO_FACEDOWN_EXTRA = {};
const INPUTS: ((s: GameState) => object)[] = [
  (s) => s.permanents,
  (s) => s.modifiers,
  (s) => s.cards,
  (s) => s.players,
  (s) => s.battlefields,
  (s) => s.battlefieldOrder,
  (s) => s.turnOrder,
  // Raging Soul's "if you've discarded a card this turn" and the XP-gained
  // condition read the turn's tallies. Left out, a Might read taken between a
  // discard and its tally (mighty.ts looks there) was handed back afterwards.
  (s) => s.triggeredThisTurn,
  // Who holds a card in a Facedown Zone: Rek'Sai, Breacher's off-hand and
  // Firelights' Hideout's next-unit [Accelerate]. A card leaving one changes
  // only these (`leaveZone`, zones.ts). `facedownExtra` is absent while empty.
  (s) => s.facedown,
  (s) => s.facedownExtra ?? NO_FACEDOWN_EXTRA,
];
const SHARED = new WeakMap<object, unknown>();

function sharedMemo(state: GameState): Map<string, Characteristics> {
  let level: WeakMap<object, unknown> = SHARED;
  for (let i = 0; i < INPUTS.length - 1; i += 1) {
    const key = INPUTS[i]!(state);
    let next = level.get(key) as WeakMap<object, unknown> | undefined;
    if (next === undefined) {
      next = new WeakMap();
      level.set(key, next);
    }
    level = next;
  }
  const last = INPUTS[INPUTS.length - 1]!(state);
  let memo = level.get(last) as Map<string, Characteristics> | undefined;
  if (memo === undefined) {
    memo = new Map();
    level.set(last, memo);
  }
  return memo;
}

/**
 * The cache key for a `seen` set, computed once per set rather than once per
 * lookup. A frame builds one `nested` set and hands it to every recursive call
 * it makes, so keying by the set's identity turns what was a sort per call
 * into a sort per frame — which was the whole cost of the memo when it was
 * first added, and swamped the work it was there to avoid.
 */
const SEEN_KEYS = new WeakMap<ReadonlySet<CardId>, string>();

function seenKeyOf(seen: ReadonlySet<CardId>): string {
  if (seen.size === 0) return "";
  let key = SEEN_KEYS.get(seen);
  if (key === undefined) {
    key = [...seen].sort().join(",");
    SEEN_KEYS.set(seen, key);
  }
  return key;
}

export function characteristicsOf(
  state: GameState,
  cardId: CardId,
  seen: ReadonlySet<CardId> = new Set(),
): Characteristics {
  // The `seen` set is part of the key because it changes the answer: R711
  // hands back printed values inside a copy cycle.
  const suffix = seenKeyOf(seen);
  const key = suffix === "" ? cardId : `${cardId}|${suffix}`;

  let memo = MEMO.get(state);
  if (memo === undefined) {
    memo = sharedMemo(state);
    MEMO.set(state, memo);
  }
  const cached = memo.get(key);
  if (cached !== undefined) return cached;

  const computed = computeCharacteristics(state, cardId, seen);
  memo.set(key, computed);
  return computed;
}

function computeCharacteristics(
  state: GameState,
  cardId: CardId,
  seen: ReadonlySet<CardId>,
): Characteristics {
  const card = state.cards[cardId];
  const printedMight = card?.might ?? 0;
  const printedKeywords = card?.keywords ?? [];

  /**
   * R711 reads anything off the board on printed values, and that is right for
   * *modification* — a unit in the trash is Mighty on printed Might alone. An
   * explicit grant aimed at a card where it lies is a different thing, and
   * cards do it: Kennen, Storm of Shuriken gives "a spell in your trash [Flow]
   * equal to its cost this turn", which is worthless if the trash cannot hold
   * it. Only cost keywords, because only they are granted that way.
   */
  const storedCostKeywords: CostKeyword[] = state.modifiers
    .filter((modifier) => modifier.targetId === cardId)
    .flatMap((modifier) =>
      modifier.modification.layer === "ability" &&
      modifier.modification.op === "grantCostKeyword"
        ? [
            {
              keyword: modifier.modification.keyword,
              costs: modifier.modification.costs,
            },
          ]
        : [],
    );

  // Jax, Unmatched — "Each Equipment in your hand has [Quick-Draw]": the one
  // grant that reaches a card off the board, read where R711's printed values
  // are handed back.
  const fromHand = [...handKeywordsFor(state, cardId), ...offHandKeywordsFor(state, cardId), ...nextUnitGrantsFor(state, cardId)];
  const printed = (): Characteristics => ({
    might: printedMight,
    baseMight: printedMight,
    // `keywords` is deduplicated, as the on-board path's is: two copies of Jax
    // give one [Quick-Draw], and the count keeps both.
    keywords: withDerivedKeywords([...new Set([...printedKeywords, ...fromHand.filter((k) => !printedKeywords.includes(k))])]),
    keywordCounts: printedCounts([...printedKeywords, ...fromHand.filter((k) => !printedKeywords.includes(k))]),
    costKeywords: [...printedCostKeywords(card), ...storedCostKeywords],
    assault: 0,
    shield: 0,
    deflect: 0,
    hunt: 0,
    disarm: 0,
    restrictions: [],
    name: card?.name ?? cardId,
    type: card?.type ?? "unit",
    cost: card?.cost ?? { energy: 0, power: {}, anyPower: 0 },
    domain: card?.domain,
    tags: [...(card?.tags ?? [])],
    abilities: card?.abilities ?? [],
    silenced: false,
  });

  const subject = state.permanents[cardId];
  // R711 — anything off the board is read on printed values alone. The `seen`
  // guard stops a copy cycle (A copies B, B copies A) recurring forever.
  if (card === undefined || subject === undefined || seen.has(cardId)) {
    return printed();
  }
  const nested = new Set([...seen, cardId]);

  const pending: PendingModification[] = [
    // Jax, Unmatched (erratad) — "Your Equipment everywhere", the board included.
    // R477.1.a — "your" is the card's controller now, a gear Akshan took included.
    ...handGrantsFrom(state, controllerOf(state, cardId), cardId).map((keyword) => ({
      modification: { layer: "ability" as const, op: "grantKeyword" as const, keyword },
      condition: undefined,
      applied: false,
    })),
    ...passivesFor(state, subject, nested),
    // R434.1.c/d — every Attached card appends its Effect Text to this card's
    // Rules Text and modulates its Might by its Might Bonus.
    ...attachmentsTo(state, cardId).flatMap((attached) => {
      const gear = state.cards[attached.cardId]?.attachment;
      if (gear === undefined) return [];
      const steps: PendingModification[] = [...equipmentGrantsFrom(state, attached.cardId)];
      // Shady Spectacles — "The equipped unit becomes a copy of that unit for
      // as long as this is attached to it": R477.1.b's copy, lasting exactly
      // as long as this attachment does (and only on the unit it was for).
      if (
        gear.copiesLinkedUnit === true &&
        attached.linkedCopy !== undefined &&
        attached.linkedCopy.host === cardId
      ) {
        steps.push({
          modification: { layer: "trait", op: "copyOf", sourceId: attached.linkedCopy.of },
          condition: undefined,
          applied: false,
        });
      }
      if (gear.bonusIfAttachedThisTurn !== undefined && attached.attachedThisTurn === true) {
        steps.push({
          modification: { layer: "arithmetic", op: "addMight", amount: gear.bonusIfAttachedThisTurn },
          condition: undefined,
          applied: false,
        });
      }
      if (gear.mightBonus !== undefined && gear.mightBonus !== 0) {
        // Gearhead — "Each Equipment attached to me gives double its base
        // Might bonus": the printed bonus, counted twice.
        const doubled =
          (state.cards[attached.cardId]?.tags ?? []).includes("Equipment") &&
          card.abilities.some(
            (ability) => ability.kind === "passive" && ability.modification.op === "doubleEquipmentBonus",
          );
        steps.push({
          modification: {
            layer: "arithmetic",
            op: "addMight",
            amount: doubled ? gear.mightBonus * 2 : gear.mightBonus,
          },
          condition: undefined,
          applied: false,
        });
      }
      for (const keyword of gear.keywords ?? []) {
        steps.push({
          modification: { layer: "ability", op: "grantKeyword", keyword },
          condition: undefined,
          applied: false,
        });
      }
      // R434.1.c — the appended text's own passives about "me" are the
      // unit's now (Soul Sword: "[Level 3] I have an additional +1 [M]").
      // Svellsongur's appended text is the unit's own, so its passives
      // about "me" apply a second time.
      const ownText = gear.copiesHostText === true ? (card.abilities ?? []) : [];
      for (const ability of [...(gear.abilities ?? []), ...ownText]) {
        if (ability.kind !== "passive" || ability.scope.target !== "self") continue;
        steps.push({
          modification: ability.modification,
          condition: ability.condition,
          ...(ability.unless === undefined ? {} : { unless: ability.unless }),
          applied: false,
        });
      }
      return steps;
    }),
    // Stored modifiers carry an already-snapshotted amount (R477.3.b), so they
    // have no condition to re-evaluate — only a lifetime.
    ...state.modifiers
      .filter((modifier) => modifier.targetId === cardId)
      .map((modifier) => ({
        modification: modifier.modification,
        condition: undefined,
        applied: false,
      })),
  ];

  let baseMight = printedMight;
  let keywords = [...printedKeywords];
  let keywordCounts = printedCounts(printedKeywords);
  let costKeywords = printedCostKeywords(card);
  // The print whose keywords this card currently stands on: its own, until a
  // copy effect swaps another's in (`copyOf`).
  let printNow: CardInstance = card;
  let granted: Ability[] = [];
  let copyable = {
    name: card.name,
    type: card.type,
    cost: card.cost,
    domain: card.domain,
    tags: [...(card.tags ?? [])],
    abilities: card.abilities,
  };
  // Printed Assault/Shield seed the totals that granted copies add to (R807.2).
  let assault = printedKeywords.includes("assault") ? (card.assault ?? 1) : 0;
  let shield = printedKeywords.includes("shield") ? (card.shield ?? 1) : 0;
  // R809.1.b.3 — "If X is omitted, it is presumed to be 1."
  let deflect = printedKeywords.includes("deflect") ? (card.deflect ?? 1) : 0;
  // Heisho, Shell of the World — Deflect ignored while paying, here.
  let deflectIgnored = false;
  // R823.1.c.2 — "If X is omitted, it is presumed to be 1."
  let hunt = printedKeywords.includes("hunt") ? (card.hunt ?? 1) : 0;
  // R831.1.c.3 (2026-10-09) — "If X is omitted, it is presumed to be 1."
  let disarm = printedKeywords.includes("disarm") ? (card.disarm ?? 1) : 0;
  const restrictions: Restriction[] = [];
  const arithmetic: ArithmeticStep[] = [];
  // Ahri, Confident — who controls the static passive behind each arithmetic
  // step, kept beside `arithmetic` (same positions); undefined for the rest.
  const arithmeticBy: (PlayerId | undefined)[] = [];
  let silenced = false;
  // Pride of Nazumah — instances of "[Assault] equal to my [Shield]".
  let assaultFromShield = 0;
  const assaultNow = (): number => assault + assaultFromShield * shield;

  // R703 — "Each Buff individually contributes +1 Might to a Unit." A counter
  // rather than a modifier, so it is read off the permanent like a designation.
  // Lee Sin's extra buffs count too, and Stand United's player-wide bonus
  // raises what each one is worth to its controller's units this turn.
  const buffCount = (subject.buffed === true ? 1 : 0) + (subject.extraBuffs ?? 0);
  const buffOwner = buffCount > 0 ? controllerOf(state, subject.cardId) : undefined;
  const perBuff =
    1 +
    (buffOwner === undefined
      ? 0
      : state.modifiers.reduce(
          (sum, m) => (m.targetId === buffOwner && m.modification.op === "buffBonus" ? sum + m.modification.amount : sum),
          0,
        ));
  const buffBonus = buffCount * perBuff;

  const designationBonus = (): number => {
    if (subject.designation === "attacker") return assaultNow();
    if (subject.designation === "defender") return shield;
    return 0;
  };
  const currentMight = (): number =>
    runArithmetic(baseMight + designationBonus() + buffBonus, arithmetic);

  // R476 — recur over the layers until a full pass changes nothing. The bound
  // is a safety net: each effect applies at most once (R476.1), so the loop
  // cannot run longer than the number of effects plus one settling pass.
  for (let pass = 0; pass <= pending.length; pass += 1) {
    let changed = false;

    for (const layer of LAYER_ORDER) {
      for (const entry of pending) {
        if (entry.applied) continue;
        if (entry.modification.layer !== layer) continue;
        if (!holds(state, entry.condition, subject, currentMight())) continue;
        // "unless X" is the exception half, so the modification applies only
        // while X does *not* hold.
        if (
          entry.unless !== undefined &&
          holds(state, entry.unless, subject, currentMight())
        ) {
          continue;
        }

        switch (entry.modification.op) {
          case "setMight":
            baseMight = entry.modification.amount;
            break;
          // Lady of Clockwork — a unit gear's base Might (R143.2.a).
          case "becomeUnit":
            baseMight = entry.modification.might;
            break;

          /**
           * R477.1.b.1.b — a copy takes the source's *current* copyable traits,
           * so copying a Reflection that is already a copy of Honest Broker
           * yields a third Honest Broker. Those traits are fixed as the copy
           * is made: the effect recorded the card whose print they are.
           */
          case "copyOf": {
            // "By default, those are the printed traits": the recorded card
            // is the end of the copy chain (`copyRootOf`), so its print is
            // what was received. Naming it in `seen` reads it as printed
            // (R711's path) whether or not it is still on the board, so the
            // copy neither loses its traits when that card leaves nor picks
            // up what is granted to it later.
            const source = characteristicsOf(
              state,
              entry.modification.sourceId,
              new Set([...nested, entry.modification.sourceId]),
            );
            copyable = {
              name: source.name,
              type: source.type,
              cost: source.cost,
              domain: source.domain,
              tags: source.tags,
              abilities: source.abilities,
            };
            // Printed-or-copied Might, not the source's current Might: a copy
            // enters clean, without the original's buffs or gear bonuses.
            baseMight = source.baseMight;
            // R477.1.b.1.a — Rules Text is copyable, and printed keywords are
            // Rules Text: the copy trades the keywords of the print it stood
            // on for the source's print's (a [Tank] copied is a [Tank]).
            // Keywords granted to either unit are not printed and stay put.
            const print = printOf(state, entry.modification.sourceId);
            if (print !== undefined) {
              for (const [from, sign] of [[printNow, -1], [print, 1]] as const) {
                for (const keyword of from.keywords) {
                  const count = (keywordCounts[keyword] ?? 0) + sign;
                  const counts = { ...keywordCounts };
                  if (count > 0) counts[keyword] = count;
                  else delete counts[keyword];
                  keywordCounts = counts;
                  if (count <= 0) keywords = keywords.filter((k) => k !== keyword);
                  else if (!keywords.includes(keyword)) keywords = [...keywords, keyword];
                }
                if (from.keywords.includes("assault")) assault += sign * (from.assault ?? 1);
                if (from.keywords.includes("shield")) shield += sign * (from.shield ?? 1);
                if (from.keywords.includes("deflect")) deflect += sign * (from.deflect ?? 1);
                if (from.keywords.includes("hunt")) hunt += sign * (from.hunt ?? 1);
                if (from.keywords.includes("disarm")) disarm += sign * (from.disarm ?? 1);
              }
              costKeywords = [
                ...printedCostKeywords(print),
                ...costKeywords.slice(printedCostKeywords(printNow).length),
              ];
              printNow = print;
            }
            // Rules text came across, so any passives in it now apply too.
            for (const ability of source.abilities) {
              if (ability.kind !== "passive") continue;
              if (ability.scope.target !== "self") continue;
              pending.push({
                modification: ability.modification,
                condition: ability.condition,
                ...(ability.unless === undefined
                  ? {}
                  : { unless: ability.unless }),
        ...(ability.unless === undefined ? {} : { unless: ability.unless }),
                applied: false,
              });
            }
            break;
          }
          case "silenceCombatDamage":
            silenced = true;
            break;
          case "assaultEqualsShield":
            assaultFromShield += 1;
            break;
          // Experimental Hexplate — "I am a Mech": one more tag, kept beside
          // whatever the copy layer left (R477.1).
          case "addTag":
            if (!copyable.tags.includes(entry.modification.tag)) {
              copyable = { ...copyable, tags: [...copyable.tags, entry.modification.tag] };
            }
            break;
          // Read where attachments are gathered, and on a player; nothing here.
          case "doubleEquipmentBonus":
          case "nextSpellRepeat":
            break;

          // Collected rather than merged. Two restrictions on one object are
          // both true at once, and a narrower one never loosens a wider one:
          // "can't be chosen by enemies" beside "can't be chosen" is still
          // "can't be chosen", which falls out of asking whether *any* of them
          // bites rather than out of a precedence rule.
          case "restrict":
            restrictions.push(entry.modification.restriction);
            break;
          // Both have a *player* as their subject, not this permanent — see
          // the modifications.
          case "restrictPlayer":
          case "seeFacedown":
          case "playFromTrash":
          case "hideIgnoringCost":
          case "unlimitedBuffs":
          case "buffBonus":
          case "equipmentGrants":
          case "goldExtraEnergy":
          case "playFromBanishment":
          case "deathShield":
          case "nextUnitPlayedBonus":
          case "nextUnitKeyword":
          case "nextUnitPlayed":
          case "playerTrigger":
          case "nextSpellBonusDamage":
          case "unitsEnterReady":
          case "handKeyword":
          case "offHandKeyword":
          case "peekDeckReveals":
          case "channelOnlyOne":
          case "channelExtraExhausted":
          case "harmBecomesPump":
          case "ignoreTankHere":
          case "skipDrawPhase":
          case "trashToBanishment":
          case "earlyScoreDraws":
          case "playFromHand":
          case "bonusDamage":
          case "victoryScoreBonus":
          case "grantLegendAbility":
          case "playerCostIncrease":
          case "extraMinusMight":
          case "copyExhaustAbilities":
          case "anyDamageLethal":
          case "tieRecallsAll":
            break;
          case "ignoreDeflect":
            deflectIgnored = true;
            break;
          // R828.1.c — "As long as the Game Object has the Empowered status,
          // the Dependent Ability will be active." Appended rather than
          // replacing: R828.1.b.1's "this card *gains*" is additive, and the
          // card keeps everything it printed.
          case "grantAbility": {
            const gained = entry.modification.ability;
            granted = [...granted, gained];
            // A granted passive that modifies *this* permanent has to join the
            // pending list by hand. `passivesFor` ran before the grant existed,
            // and it could not have seen a self-scoped one in any case: R711's
            // `seen` guard hands back printed values for the very permanent
            // being derived. R476.2's loop then runs it like any other.
            if (
              gained.kind === "passive" &&
              inScope(state, gained, subject, subject, nested)
            ) {
              pending.push({
                modification: gained.modification,
                condition: gained.condition,
                ...(gained.unless === undefined
                  ? {}
                  : { unless: gained.unless }),
                applied: false,
              });
            }
            break;
          }

          case "grantCostKeyword":
            costKeywords = [
              ...costKeywords,
              {
                keyword: entry.modification.keyword,
                costs: entry.modification.costs,
              },
            ];
            break;

          case "grantKeyword": {
            const { keyword, per } = entry.modification;
            const times = per === undefined ? 1 : countMatching(state, subject, per, nested);
            // Repair Specialist with no gear has no [Assault] at all.
            if (times === 0) break;
            const value = per === undefined ? entry.modification.value : (entry.modification.value ?? 1) * times;
            if (!keywords.includes(keyword)) keywords = [...keywords, keyword];
            // R817.2 / R821.1.c.7 — a *second* instance is not redundant for
            // every keyword, so the tally is kept whether or not the set grew.
            keywordCounts = {
              ...keywordCounts,
              [keyword]: (keywordCounts[keyword] ?? 0) + 1,
            };
            if (keyword === "assault") assault += value ?? 1;
            if (keyword === "shield") shield += value ?? 1;
            if (keyword === "deflect") deflect += value ?? 1;
            if (keyword === "hunt") hunt += value ?? 1;
            // R831.2 (2026-10-09) — granted Disarm Values are summed.
            if (keyword === "disarm") disarm += value ?? 1;
            break;
          }
          case "addMight":
          case "increaseMightTo":
            arithmetic.push(entry.modification);
            arithmeticBy.push(entry.by);
            break;
          // "…+1 Might **for each** …". The count is resolved here, where the
          // board and the counting permanent are both in hand, and becomes an
          // ordinary `addMight`. R476.2's fixpoint re-runs the whole
          // collection, so the number moves the moment the board does.
          case "addMightPer": {
            const found = countMatching(
              state,
              subject,
              entry.modification.count,
              nested,
            );
            arithmetic.push({
              layer: "arithmetic",
              op: "addMight",
              amount: entry.modification.amount * found,
            });
            arithmeticBy.push(entry.by);
            break;
          }
        }

        entry.applied = true;
        changed = true;
      }
    }

    if (!changed) break;
  }

  // R718.3 — an Attached card's Effect Text is appended to the Top-Most Card's
  // Rules Text; R718.2 makes its own printed text Inactive while it is there.
  const appended = attachmentsTo(state, cardId).flatMap((attached) => {
    const gear = state.cards[attached.cardId]?.attachment;
    // Svellsongur — the unit's own text, copied to the Equipment's effect
    // text and so appended back onto the unit a second time.
    return [...(gear?.abilities ?? []), ...(gear?.copiesHostText === true ? copyable.abilities : [])];
  });

  return {
    might: currentMight(),
    baseMight,
    // Derived after the fixpoint, so a *granted* Quick-Draw brings its
    // Reaction with it.
    // Pride of Nazumah — a unit with Shield then has [Assault] too (R807.3).
    keywords: withDerivedKeywords(
      assaultFromShield > 0 && shield > 0 && !keywords.includes("assault") ? [...keywords, "assault"] : keywords,
    ),
    keywordCounts,
    costKeywords,
    assault: assaultNow(),
    shield,
    deflect: deflectIgnored ? 0 : deflect,
    hunt,
    disarm,
    ...(arithmeticBy.some((by) => by !== undefined)
      ? reductionsBy(baseMight + designationBonus() + buffBonus, arithmetic, arithmeticBy)
      : {}),
    restrictions,
    silenced,
    ...copyable,
    abilities:
      // R718.2 — an Attached card's own Rules Text is Inactive while it is
      // attached, so it contributes nothing, granted or otherwise.
      subject.attachedTo !== undefined
        ? []
        : [...copyable.abilities, ...appended, ...granted],
  };
}

/** Vilemaw — whether this unit contributes its Might to combat damage. */
export function dealsCombatDamage(state: GameState, cardId: CardId): boolean {
  // R423.1.b — a Stunned unit contributes nothing either; both answers meet
  // here so `combatSides` has one question to ask.
  if (state.permanents[cardId]?.stunned === true) return false;
  return !characteristicsOf(state, cardId).silenced;
}

/** A unit's Might right now, after every layer effect (R710). */
export function mightOf(state: GameState, cardId: CardId): number {
  return characteristicsOf(state, cardId).might;
}

/**
 * R816.1.b — Temporary is "functionally short for" this triggered ability, so
 * the keyword is expanded into one rather than special-cased at every reader.
 * R816.2 makes multiple instances redundant, which one expansion gives us.
 */
const TEMPORARY: Ability = {
  kind: "triggered",
  trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
  effect: { op: "killSelf" },
};

/**
 * R830.1.b (2026-10-09) — the Triggered Ability half of [Deploy]: "When an
 * opponent holds here, kill this." A hold is R315.2.b's, reported as a
 * `battlefieldScored` at the battlefield this stands on; `by: "opponent"`
 * turns the usual "when **you** hold here" round. R830.2 makes several
 * instances redundant, which one expansion gives us.
 */
const DEPLOY: Ability = {
  kind: "triggered",
  trigger: { on: "battlefieldScored", subject: "here", method: "hold", by: "opponent" },
  effect: { op: "killSelf" },
};

/**
 * R817.1.b — "When this is played, Predict 1." R817.1.c makes the trigger the
 * permanent entering the Board, which is what `unitPlayed` reports for gear as
 * well as units.
 */
/**
 * R819.1.d's second half — "When you play this, attach it to a Unit you
 * control." The first half, [Reaction], is a keyword rather than an ability
 * and is derived in `characteristicsOf`.
 */
const QUICK_DRAW: Ability = {
  kind: "triggered",
  trigger: { on: "unitPlayed", subject: "self" },
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: { op: "attachSelf", targetIndex: 0 },
};

/**
 * R821.1.c — "When you play me, you may choose a Card you control with the
 * Equipment tag … Pay the cost of its Equip ability, reduced by [A], to attach
 * it to this unit."
 *
 * `optional` is the "you may" (R383.3.a), asked before targets. The [A] is
 * R821.1.c's flat reduction, floored at zero by R821.1.c.3 for an Equip cost
 * that has no [A] in it.
 */
const WEAPONMASTER: Ability = {
  kind: "triggered",
  trigger: { on: "unitPlayed", subject: "self" },
  optional: true,
  // R150 — "Gear can have the Equipment tag", and R821.1.c chooses by it.
  targeting: {
    filters: [{ type: "gear", controller: "friendly", tag: "Equipment" }],
  },
  effect: {
    op: "equipChosen",
    targetIndex: 0,
    reduce: { energy: 0, power: {}, anyPower: 1 },
  },
};

const VISION: Ability = {
  kind: "triggered",
  trigger: { on: "unitPlayed", subject: "self" },
  effect: { op: "predict", count: 1 },
};

/**
 * A permanent's rules text as it currently stands: copied text rather than
 * printed where a copy applies, plus the abilities that keywords stand for.
 */
export function abilitiesOf(state: GameState, cardId: CardId): Ability[] {
  const now = characteristicsOf(state, cardId);
  const derived: Ability[] = [];

  // R827.1.c.1 — "[Empower] [Cost]" is short for "[Cost]: Empower this. Play
  // only if not Empowered." R827.3 makes several instances "equivalent to
  // multiple activated abilities", so each expands on its own.
  for (const each of now.costKeywords) {
    if (each.keyword !== "empower") continue;
    // Kayle, Justified — "I can be [Empowered] up to three times" replaces
    // R441.1.b's gate with a count.
    if (each.upTo !== undefined) {
      derived.push({
        kind: "activated",
        timing: "default",
        costs: each.costs,
        // Vendetta FAQ (2026-08-14) and the Radiance rules update: it can still
        // be activated at the limit, and then nothing happens.
        effect: { op: "empowerSelf", upTo: each.upTo },
      });
      continue;
    }
    derived.push({
      kind: "activated",
      timing: "default",
      costs: each.costs,
      effect: { op: "empowerSelf" },
      // R441.1.b — "an Empowered Game Object can not be Empowered", which is
      // a legality gate on playing the ability rather than a no-op on
      // resolution.
      when: { kind: "notEmpowered" },
    });
  }
  // LeBlanc, Everywhere at Once — "Your [Temporary] effects at my battlefield
  // don't trigger." Asked here rather than in the trigger collector because it
  // is the *ability* that is absent, not the event that is ignored: nothing
  // downstream should see a Temporary trigger it then has to skip.
  const silenced = (keyword: Keyword): boolean =>
    now.restrictions.some(
      (restriction) =>
        restriction.what === "keywordTrigger" && restriction.keyword === keyword,
    );

  if (now.keywords.includes("temporary") && !silenced("temporary")) {
    derived.push(TEMPORARY);
  }
  // R830.1.b (2026-10-09) — [Deploy]'s "When an opponent holds here, kill
  // this." R718.2: an Attached card's rules text is Inactive, so one that is
  // attached to something watches nothing.
  if (now.keywords.includes("deploy") && state.permanents[cardId]?.attachedTo === undefined) {
    derived.push(DEPLOY);
  }
  // R817.2 — "Multiple instances of Vision trigger separately", unlike
  // R819.2's Quick-Draw and R816.2's Temporary, which are redundant. The tally
  // is what tells the three apart.
  for (let i = 0; i < (now.keywordCounts.vision ?? 0); i += 1) {
    derived.push(VISION);
  }
  // R819.2 — "Multiple instances of Quick-Draw do not trigger separately", so
  // asking whether the keyword is present is the whole of it.
  if (now.keywords.includes("quickDraw")) derived.push(QUICK_DRAW);
  // R821.1.c.7 — "Multiple instances of Weaponmaster trigger separately, and
  // can choose different targets."
  for (let i = 0; i < (now.keywordCounts.weaponmaster ?? 0); i += 1) {
    derived.push(WEAPONMASTER);
  }
  // R823.1.c.1 — "When I Conquer or Hold, my controller gains X XP." R823.1.b
  // makes it both a Conquer and a Hold effect, which is what omitting `method`
  // says. The value is read here rather than baked into a constant, because
  // R823.2 sums granted Hunt Values onto the printed one.
  if (now.hunt > 0) {
    derived.push({
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here" },
      effect: { op: "gainXP", amount: now.hunt },
    });
  }
  // R831.1.d (2026-10-09) — "When I attack, give an enemy unit here -X [M]
  // this turn." R831.1.d.1: however many instances the unit has, it triggers
  // once, with the total Disarm Value (R831.2 sums them). The enemy unit is
  // chosen as the trigger finalizes (R355.5); with none to choose the trigger
  // never reaches the chain (R355.8). No floor of its own: Might under 0 is
  // read as 0 wherever it is referenced (R143.2.c).
  if (now.disarm > 0) {
    derived.push({
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: { op: "modifyMight", amount: -now.disarm, duration: "thisTurn", targetIndex: 0 },
    });
  }
  // Heimerdinger, Inventor — the [Exhaust] abilities of every friendly legend,
  // unit and gear, appended after his own. Gathered without this step, so two
  // of him never chase each other's copies round.
  if (copiesExhaustAbilities(now.abilities)) {
    derived.push(...exhaustAbilitiesAround(state, cardId));
  }
  derived.push(...legendGrantsFor(state, cardId));
  return derived.length === 0 ? now.abilities : [...now.abilities, ...derived];
}

/**
 * Forge of the Fluft — "While you control this battlefield, friendly legends
 * have '…'." A Legend is no permanent (R107.4.c), so this is swept here rather
 * than layered: each battlefield its player controls, for a `friendlyLegend`
 * grant. R190.6.d — an uncontrolled battlefield has no "you" to be friendly to.
 */
function legendGrantsFor(state: GameState, cardId: CardId): Ability[] {
  // Any legend in a Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
  const owner = legendSeat(state, cardId);
  if (owner === undefined) return [];
  const out: Ability[] = [];
  for (const battlefieldId of state.battlefieldOrder) {
    if (state.battlefields[battlefieldId]?.controller !== owner) continue;
    for (const ability of state.cards[battlefieldId]?.abilities ?? []) {
      if (ability.kind !== "passive") continue;
      if (ability.modification.op === "grantLegendAbility") out.push(ability.modification.ability);
    }
  }
  // Heartening Soul — "Friendly legends have '…'", printed on a unit: the same
  // grant from a permanent its player controls, for as long as it is on the
  // board. Read through the layers, so a copy of it grants what it copied
  // (R477.1.b) and an Attached card's Inactive text grants nothing (R718.2).
  // `passiveSources` is the memoised list of everything that prints a passive
  // or has had its text rewritten, so this is no walk over the whole board.
  for (const { source: permanent, card: printed, rewritten } of passiveSources(state)) {
    if (state.permanents[permanent.cardId] === undefined) continue;
    if (controllerOf(state, permanent.cardId) !== owner) continue;
    const abilities = rewritten
      ? characteristicsOf(state, permanent.cardId).abilities
      : permanent.attachedTo !== undefined
        ? []
        : printed.abilities;
    for (const ability of abilities) {
      if (ability.kind !== "passive") continue;
      if (ability.modification.op === "grantLegendAbility") out.push(ability.modification.ability);
    }
  }
  return out;
}

function copiesExhaustAbilities(abilities: readonly Ability[]): boolean {
  return abilities.some(
    (ability) => ability.kind === "passive" && ability.modification.op === "copyExhaustAbilities",
  );
}

/** What Heimerdinger copies: other friendly objects' activated abilities that cost "exhaust me". */
function exhaustAbilitiesAround(state: GameState, cardId: CardId): Ability[] {
  const mine = controllerOf(state, cardId);
  // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
  const legends = legendsOf(state, mine);
  const sources = [
    ...legends,
    ...Object.values(state.permanents)
      .filter((permanent) => permanent.cardId !== cardId && controllerOf(state, permanent.cardId) === mine)
      .filter((permanent) => {
        const type = state.cards[permanent.cardId]?.type;
        return type === "unit" || type === "gear";
      })
      .map((permanent) => permanent.cardId),
  ];
  return sources.flatMap((sourceId) => {
    const theirs = legends.includes(sourceId) ? (state.cards[sourceId]?.abilities ?? []) : characteristicsOf(state, sourceId).abilities;
    return theirs.filter(
      (ability) =>
        ability.kind === "activated" && ability.costs.some((cost) => cost.kind === "exhaustSelf"),
    );
  });
}

/** A card's tags right now — printed, or the ones it is currently copying. */
export function tagsOf(state: GameState, cardId: CardId): string[] {
  return characteristicsOf(state, cardId).tags;
}

/** A unit's keywords right now, printed plus granted (R477.2). */
export function keywordsOf(state: GameState, cardId: CardId): Keyword[] {
  return characteristicsOf(state, cardId).keywords;
}

/**
 * Purifier — "Your Equipment each give [Assault]": each Equipment attached to a
 * unit adds one instance of the keyword (R817.2) while its controller's Legend
 * says so.
 */
function equipmentGrantsFrom(state: GameState, gearId: CardId): PendingModification[] {
  if (!(state.cards[gearId]?.tags ?? []).includes("Equipment")) return [];
  if (state.permanents[gearId] === undefined) return [];
  // R718.5.e/f — the gear's own controller, whoever controls the unit wearing it.
  const owner = controllerOf(state, gearId);
  const steps: PendingModification[] = [];
  // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
  for (const ability of legendsOf(state, owner).flatMap((legendId) => state.cards[legendId]?.abilities ?? [])) {
    if (ability.kind !== "passive" || ability.modification.op !== "equipmentGrants") continue;
    const { keyword, value } = ability.modification;
    steps.push({
      modification: { layer: "ability", op: "grantKeyword", keyword, ...(value === undefined ? {} : { value }) },
      condition: undefined,
      applied: false,
    });
  }
  return steps;
}

/**
 * Jax, Unmatched — keywords granted to a card in its holder's hand by their
 * permanents. Off the board R711 reads printed values, so this is the only
 * way in, and it reaches nothing that is not in a hand.
 */
function handKeywordsFor(state: GameState, cardId: CardId): Keyword[] {
  const holder = Object.values(state.players).find((p) => p?.hand.includes(cardId));
  if (holder === undefined) return [];
  return handGrantsFrom(state, holder.id, cardId);
}

/**
 * Rek'Sai, Breacher — keywords `playerId`'s permanents grant a card of theirs
 * that is played from anywhere other than a hand. The caller says it is.
 */
export function offHandGrantsFrom(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  /** For a token not yet made (R185.2.a: it is played like a card of its type). */
  typeOf?: CardInstance["type"],
): Keyword[] {
  const type = typeOf ?? state.cards[cardId]?.type;
  const out: Keyword[] = [];
  for (const permanent of Object.values(state.permanents)) {
    for (const ability of state.cards[permanent.cardId]?.abilities ?? []) {
      if (ability.kind !== "passive" || ability.modification.op !== "offHandKeyword") continue;
      // R477.1.a — "friendly" is whoever controls Rek'Sai now.
      if (controllerOf(state, permanent.cardId) !== playerId) continue;
      if (ability.modification.cardType !== undefined && ability.modification.cardType !== type) continue;
      out.push(ability.modification.keyword);
    }
  }
  return out;
}

/**
 * Firelights' Hideout — "the next unit you play this turn has [Accelerate]":
 * what a player's waiting grant gives each unit they could play next, from
 * whichever zone (hand, Champion Zone, trash, banishment, Main Deck, Facedown
 * Zone). R711 hands back printed values off the board, so this is where the
 * grant reaches the card being paid for.
 */
function nextUnitGrantsFor(state: GameState, cardId: CardId): Keyword[] {
  if (state.permanents[cardId] !== undefined || state.cards[cardId]?.type !== "unit") return [];
  if (!state.modifiers.some((m) => m.modification.op === "nextUnitKeyword")) return [];
  let holder: PlayerId | undefined;
  for (const id of state.turnOrder) {
    const seat = state.players[id];
    if (seat === undefined) continue;
    if (
      seat.hand.includes(cardId) ||
      seat.champion === cardId ||
      seat.trash.includes(cardId) ||
      seat.banished.includes(cardId) ||
      seat.mainDeck.includes(cardId)
    ) {
      holder = id;
    }
  }
  if (holder === undefined) {
    // Every card of a zone, one hidden beside the first included (Bushwhack
    // Trap, `facedownExtra`, R107.3.b.1, 2026-10-09).
    holder = [...Object.values(state.facedown ?? {}), ...Object.values(state.facedownExtra ?? {}).flat()].find(
      (entry) => entry.cardId === cardId,
    )?.controller;
  }
  return holder === undefined ? [] : nextUnitKeywords(state, holder);
}

/** The keywords `playerId`'s next unit played this turn will have (Firelights' Hideout). */
export function nextUnitKeywords(state: GameState, playerId: PlayerId): Keyword[] {
  return state.modifiers.flatMap((m) =>
    m.targetId === playerId && m.modification.op === "nextUnitKeyword" ? [m.modification.keyword] : [],
  );
}

/**
 * A card that is neither on the board nor in a hand — in a Champion Zone, a
 * trash, a Main Deck, banishment or a Facedown Zone — is one that can only be
 * played from somewhere other than a hand. Its holder's grants reach it.
 */
function offHandKeywordsFor(state: GameState, cardId: CardId): Keyword[] {
  if (state.permanents[cardId] !== undefined) return [];
  let holder: PlayerId | undefined;
  for (const id of state.turnOrder) {
    const seat = state.players[id];
    if (seat === undefined) continue;
    if (seat.hand.includes(cardId)) return [];
    if (seat.champion === cardId || seat.trash.includes(cardId) || seat.banished.includes(cardId) || seat.mainDeck.includes(cardId)) {
      holder = id;
    }
  }
  if (holder === undefined) {
    // Every card of a zone: a Bushwhack Trap lets one hold a second
    // (`facedownExtra`, R107.3.b.1, 2026-10-09).
    holder = [...Object.values(state.facedown ?? {}), ...Object.values(state.facedownExtra ?? {}).flat()].find(
      (entry) => entry.cardId === cardId,
    )?.controller;
  }
  return holder === undefined ? [] : offHandGrantsFrom(state, holder, cardId);
}

/** What `playerId`'s permanents grant `cardId` while it is in their hand. */
export function handGrantsFrom(state: GameState, playerId: PlayerId, cardId: CardId): Keyword[] {
  const card = state.cards[cardId];
  const tags = card?.tags ?? [];
  const out: Keyword[] = [];
  for (const permanent of Object.values(state.permanents)) {
    for (const ability of state.cards[permanent.cardId]?.abilities ?? []) {
      if (ability.kind !== "passive" || ability.modification.op !== "handKeyword") continue;
      // R477.1.a — "your" is whoever controls Jax or Jarvan now.
      if (controllerOf(state, permanent.cardId) !== playerId) continue;
      const { tag, cardType, withKeyword, keyword } = ability.modification;
      // A grant that names nothing reaches nothing, rather than everything.
      if (tag === undefined && cardType === undefined && withKeyword === undefined) continue;
      if (tag !== undefined && !tags.includes(tag)) continue;
      if (cardType !== undefined && card?.type !== cardType) continue;
      // Jarvan IV, Martial Paragon — "gear **with [Deploy]**": printed (R711).
      if (withKeyword !== undefined && !(card?.keywords ?? []).includes(withKeyword)) continue;
      out.push(keyword);
    }
  }
  return out;
}

/**
 * Whether a permanent is a Unit right now. The one place the Radiance
 * mechanics ask it: R830.1.b.3's "If this is not a unit, it is not recalled",
 * R323.6's recall of "non-Unit Gear", whether a gear at a battlefield moves as
 * a unit does (2026-10-09). A card has one `CardType` today, so this is the
 * printed type; an effect that makes a gear a unit as well (Lady of Clockwork)
 * teaches this function and those readers follow.
 */
/**
 * Heisho, Shell of the World — "Players ignore [Deflect] while paying for spells
 * and abilities choosing something here": true when any of `targets` stands at
 * such a battlefield (Vendetta FAQ, 2026-08-14).
 */
export function deflectIgnoredFor(state: GameState, targets: readonly CardId[]): boolean {
  return targets.some((id) => {
    const at = state.permanents[id]?.location;
    return (
      at?.kind === "battlefield" &&
      (state.cards[at.id]?.abilities ?? []).some((ability) => ability.kind === "passive" && ability.modification.op === "ignoreDeflect")
    );
  });
}

export function isUnit(state: GameState, cardId: CardId): boolean {
  const card = state.cards[cardId];
  if (card === undefined) return false;
  if (card.type === "unit") return true;
  // Lady of Clockwork — a gear on the board that has become a unit gear
  // (`becomeUnit`). Off the board it is its printed self again (R711, R124.1).
  if (card.type !== "gear" || state.permanents[cardId] === undefined) return false;
  return unitGearsOf(state).has(cardId);
}

/**
 * The gear that are units right now, worked out once per modifier list: the
 * question is asked for every permanent wherever "is this a unit" is (combat,
 * control, filters, scopes), and the list is replaced, never mutated.
 */
const UNIT_GEARS = new WeakMap<object, ReadonlySet<CardId>>();
function unitGearsOf(state: GameState): ReadonlySet<CardId> {
  let known = UNIT_GEARS.get(state.modifiers);
  if (known === undefined) {
    known = new Set(state.modifiers.filter((m) => m.modification.op === "becomeUnit").map((m) => m.targetId));
    UNIT_GEARS.set(state.modifiers, known);
  }
  return known;
}
