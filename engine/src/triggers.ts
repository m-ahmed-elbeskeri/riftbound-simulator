import type { Ability, AbilityCost, Effect } from "./abilities.js";
import type { ChainItem } from "./chain.js";
import type { Targeting } from "./decisions.js";
import { abilitiesOf, characteristicsOf, controllerOf, isUnit, mightOf, tagsOf } from "./layers.js";
import { holds } from "./conditions.js";
import type { Condition } from "./conditions.js";
import { hiddenPlayEffectBattlefield } from "./hidden.js";
import type { Mode } from "./abilities.js";
import type { GameEvent } from "./events.js";
import type { ScoreMethod } from "./scoring.js";
import type { Phase } from "./turn.js";
import type {
  CardId,
  CardType,
  Designation,
  GameState,
  Keyword,
  Location,
  PlayerId,
  PlaySource,
} from "./state.js";
import { sameLocation, cardIsType } from "./state.js";
import { isSeated, legendsIn } from "./state.js";

/**
 * Who a trigger is watching, relative to its own source. Riftbound's card text
 * makes this distinction with pronouns — "when you play me" is `self`, "when
 * you play a unit" is `friendly`, "when an opponent plays a unit" is `enemy` —
 * so the subject is a field rather than a different condition per phrasing.
 *
 * `friendly` includes the source itself. No card so far says "another", and
 * R383 gives no general rule excluding the source, so narrowing waits for a
 * card that actually asks for it.
 */
export type TriggerSubject = "self" | "friendly" | "enemy" | "any";

/**
 * R383 — a triggered ability is a Condition plus an Effect. The condition is
 * an event paired with a subject, not a bare keyword: "when I enter" and "when
 * another unit enters" share an event and differ only in who they watch.
 *
 * Note "as" is deliberately absent. R369.1 makes "as X happens" a replacement
 * effect, which modifies the event rather than firing after it — a different
 * mechanism, not a spelling of this one.
 */
export type TriggerCondition =
  /**
   * `here` and `nonToken` are Star Spring's — "the first time a player plays a
   * non-token unit **here** each turn". They narrow which plays count, not who
   * is watching, so they sit beside the subject rather than replacing it.
   */
  | {
      on: "unitPlayed";
      subject: TriggerSubject;
      here?: true;
      nonToken?: true;
      /**
       * Ravenbloom Prefect — "When an opponent plays **a gear**". `unitPlayed`
       * reports gear entering the board as well as units (R383.4.a.4), so the
       * card type is what tells the two apart.
       */
      cardType?: CardType;
      /** Relentless Storm — "when you play a [Mighty] unit" (R708, Might 5+ as it enters). */
      mighty?: true;
      /**
       * Titanic Shrine — "When you play a unit **with Might greater than each
       * other unit on the board**": the played unit's Might as it enters
       * (R710), strictly above that of every other unit on the board, either
       * player's. Alone on the board it has no unit to be compared with.
       */
      mightiest?: true;
      /** Lillia, Protector of Dreams — "When you play a **token** unit" (R185). */
      token?: true;
      /** Curator of the Sands — "a unit [or] gear … with Energy cost [7] or more" (printed). */
      minEnergy?: number;
      /** Reluctant Leader — "When you play **another** unit": never the source itself. */
      other?: true;
      /** Gentle Gemdragon — "When you play me or another **Dragon**" (R133.8, read through the layers). */
      tag?: string;
      /**
       * Exemplar of Demacia — "When you play a gear **with [Deploy]**": the
       * played object has this keyword (R830.3, 2026-10-09: having it is a
       * characteristic other effects may check). Where it was played is the
       * trigger's `eventLocation` ("move a friendly unit to **that**
       * battlefield"), noted as it entered.
       */
      withKeyword?: Keyword;
    }
  /** `minEnergy`: Lady of Luminosity — "a spell that costs [5] or more" (printed Energy). */
  | {
      on: "spellPlayed";
      subject: TriggerSubject;
      minEnergy?: number;
      /**
       * Forgotten Library — "when you play a spell, if you **spent** [4] or
       * more": the Energy actually paid for it (R356's total), noted on the
       * event as it is played, rather than its printed cost.
       */
      minEnergySpent?: number;
    }
  /**
   * Astral Heron — "when you play your **first card** each turn". A card is
   * either, so this watches both events rather than making the card carry two
   * abilities that would each get their own once-per-turn allowance.
   */
  | {
      on: "cardPlayed";
      subject: TriggerSubject;
      /**
       * Ember Monk — "when you play a card **from [Hidden]**". R811.1.b's
       * play out of a Facedown Zone, read off where the played card now is:
       * a permanent notes it, and a spell's chain item carries it.
       */
      fromFacedown?: true;
      /**
       * Heart of the Tempest — "When you play a card **from anywhere other
       * than your hand**". R419.1.a makes the hand and the Champion Zone the
       * two default zones, so a champion played from its zone counts; so does
       * the Facedown Zone (R811.1.b), the trash ([Flow], R829) and any
       * effect that plays a card as it resolves (R419.3).
       */
      notFromHand?: true;
      /**
       * Yordle Explorer — "a card with Power cost [A][A] or more": the printed
       * Power pips of any domain, [A] included (R711 reads a card being played
       * on its printed cost).
       */
      minPower?: number;
      /**
       * Sanctum Conservator, Forbidden Technique — "When you play a card with
       * Energy cost [7] or more": the printed Energy cost (R711 reads a card
       * being played on its printed cost), whatever was actually paid.
       */
      minEnergy?: number;
    }
  /**
   * R414 — "When I become exhausted" (Strigian Oracle, a gear's Resplendent
   * Rostrum): `subject: "self"`. "When another friendly unit becomes
   * exhausted" (Riven, Deserter): `subject: "friendly"`, `other`, `cardType:
   * "unit"`, one trigger for each such unit. "When you exhaust three or more
   * friendly units at the same time" (Seraphine, Inspiring): `byYou` and
   * `atLeast: 3`, one trigger for an `exhausted` event naming that many.
   * Entering exhausted is not becoming exhausted (R359.2.c), and neither is
   * being exhausted while already exhausted (R414.1.b): the event is raised
   * for neither.
   */
  | {
      on: "exhausted";
      /** `self`: this object. Otherwise whose the exhausted object is. */
      subject: TriggerSubject;
      /** "another": never the source itself. */
      other?: true;
      /** Only objects of this type count ("unit"). Unread for `self`. */
      cardType?: CardType;
      /** "three or more … at the same time": that many in one event. */
      atLeast?: number;
      /** "when **you** exhaust": the exhausting player is this trigger's controller. */
      byYou?: true;
    }
  /**
   * Ahri, Confident — "When you reduce the Might of an enemy unit here by 1
   * or more". A spell or ability this trigger's controller controls gave the
   * unit a non-zero -[M] (the [Disarm] trigger included), or a static passive
   * of an object they control began to (radiance-rules-update.md). `subject`
   * is whose unit it is; `here` holds it to the source's battlefield. One
   * trigger for each unit reduced.
   */
  | { on: "mightReduced"; subject: TriggerSubject; here?: true }
  /**
   * R701–705 — Fae Dragon's "When you spend a buff". The spender is the
   * event's player; the subject is the unit whose buff it was.
   */
  | { on: "buffSpent"; subject: TriggerSubject }
  /**
   * R464.2 — Threshold of the Gray's "When combat starts here". Combat opening
   * is its own moment, distinct from the designations it hands out.
   */
  | { on: "combatStarted"; subject: "here" }
  /**
   * R344 — a Showdown opening, which is *earlier* than the combat it may
   * become: R459's combat starts only once the focus has gone round and the
   * showdown closes. Diana, Lunari says "when a showdown begins here" and
   * Threshold of the Gray says "when combat starts here", and the two are
   * different moments on the same battlefield — a card played in response to
   * the showdown resolves before the combat exists.
   */
  | { on: "showdownOpened"; subject: "here" }
  /**
   * `stunned`: Solari Shrine — "when you kill a **stunned** enemy unit",
   * read off the unit as it died (R323.4).
   */
  | {
      on: "permanentKilled";
      subject: TriggerSubject;
      /**
       * Immortal Phoenix — "When **you** kill a unit **with a spell**": a
       * spell this trigger's controller controlled dealt the killing damage
       * or killed it outright (`unitKilled.bySpellOf`).
       */
      bySpell?: true;
      stunned?: true;
      /** Vicious Snapjaws — "When **another** friendly unit dies". */
      other?: true;
      /** Draven, Audacious — "When I die **in combat**". */
      inCombat?: true;
      /**
       * Nasus, Guardian of Knowledge — "when an enemy unit **here** dies":
       * where it stood as it died (R323.4 notes it on the event), against
       * where the source stands now.
       */
      here?: true;
      /** Nasus — "an enemy **unit**": gear dying does not count. */
      cardType?: CardType;
      /** Vanguard Helm — "When a **buffed** friendly unit dies" (noted as it died, R323.4). */
      buffed?: true;
      /** Viktor, Leader — "another **non-Recruit** unit": printed tags (R133.8). */
      notTag?: string;
      /**
       * Wraith of Echoes — "**the first time** a friendly unit dies each turn":
       * no unit of that controller had died earlier this turn, whether or not
       * the source was there to see it (noted on the event as it died).
       */
      firstThisTurn?: true;
      /**
       * Battlefield Armorer — "When a friendly gear **at a battlefield**
       * dies": it stood at a battlefield, any of them, as it died (R323.4
       * notes where on the event). With `cardType: "gear"`.
       */
      atBattlefield?: true;
      /**
       * Black Rose Sanctum — "a **non-token** unit they control dies here"
       * (R185.1: a property of the card, whose definition outlives it).
       */
      nonToken?: true;
    }
  /**
   * Runeblade Anvil — "when this **leaves the board**": the source went from
   * the board to any other zone, by dying (`unitKilled`) or by anything else
   * (`leftBoard`: returned to a hand, banished, put into a deck). R124: it is
   * a new object once gone, so the ability is read as it stood on the board,
   * and its "here" is where it stood.
   */
  | { on: "leftBoard"; subject: "self" }
  /**
   * Eclipse Herald, Radiant Dawn — "when **you** stun an enemy unit": the
   * stun's controller is the trigger's, and `subject` is about the unit.
   */
  | { on: "stunned"; subject: TriggerSubject }
  /** Aphelios, Exalted — "When **you** attach an Equipment **to me**". */
  | { on: "attachedTo"; subject: "self" }
  /** Simian Ancestor — "When **you** buff me": the buffer is the event's player. */
  | { on: "buffed"; subject: TriggerSubject }
  /**
   * Jinx, Rebel — "When you discard one or more cards" (one trigger per
   * discard, however many cards). Scrapheap — "when this is … discarded".
   */
  | { on: "cardDiscarded"; subject: TriggerSubject }
  /**
   * Nocturne, Horrifying — "As you look at or reveal me from the top of your
   * deck". Watched from the Main Deck (see `fromDeck`): a look (`cardsSeen`)
   * or a reveal (`cardRevealed`) naming him.
   */
  | { on: "cardsSeen"; subject: "self" }
  /**
   * Frigid Jewel — "When you draw your **second** card each turn". `nth` is
   * read off the player's tally of cards drawn this turn, which the event
   * scan keeps before triggers are harvested.
   *
   * `othersInHand`: Zero Point Inflection — "When you draw 1 or more cards
   * **with 9 or more other cards in your hand**": once for the draws of one
   * resolution, if the hand holds that many cards besides the ones it drew.
   */
  | { on: "cardDrawn"; subject: "friendly"; nth?: number; othersInHand?: number }
  /** Battle Mistress — "When you recycle a rune". */
  | { on: "runeRecycled"; subject: TriggerSubject }
  /**
   * Karma, Channeler — "When you recycle one or more cards" (R416). Runes are
   * not cards (their recycle is `runeRecycled`). The harvest fires an ability
   * once per batch of events, which is "one or more".
   */
  | { on: "cardRecycled"; subject: TriggerSubject }
  /**
   * Undertitan — "**As** I'm revealed from your deck, [Add] [2]." R369.1 makes
   * "as" a replacement rather than a trigger, so this never reaches the chain:
   * `revealedFromDeck` in abilities.ts runs the effect the moment the card is
   * revealed from its owner's Main Deck, and the harvest never matches it.
   */
  | { on: "revealedFromDeck"; subject: "self" }
  /** Master of Shadows — "When you banish a card you own" (the owner is the event's player). */
  | { on: "banished"; subject: TriggerSubject }
  /** Grand Duelist — "When one of your units becomes [Mighty]" (R709). */
  | { on: "becameMighty"; subject: TriggerSubject }
  /**
   * Noxian Guillotine — "Kill it **the next time it takes damage** this
   * turn". R142 marks damage on a unit; an amount of 0 (all of it
   * prevented, R437.2.a) is no damage taken.
   */
  | { on: "damaged"; subject: TriggerSubject }
  /**
   * Renekton, Brute — "When my Might becomes 10 or more". R709's "becomes"
   * with a different number: the moment Might crosses `atLeast` from below.
   */
  | { on: "mightReached"; subject: "self"; atLeast: number }
  /**
   * Blade Dancer — "When you choose a friendly unit": the chooser is the
   * trigger's controller and the chosen unit is theirs.
   */
  | {
      on: "unitChosen";
      subject: "friendly" | "self";
      /** Jae Medarda — "When you choose me **with a spell**". */
      bySpell?: true;
      /**
       * The Dreaming Tree — "When **a player** chooses a friendly unit here":
       * any chooser, the unit friendly to *them*. Paired with
       * `controllerIsEventPlayer`, so "they draw 1" is the chooser.
       */
      anyPlayer?: true;
      /** The Dreaming Tree — "…a friendly unit **here**": at the source battlefield. */
      here?: true;
    }
  /**
   * Ripper's Bay — "When a unit here is returned to a player's hand". The
   * event notes where the unit stood (R359.3.f.3), since it has left by the
   * time anything asks; the event's player is the hand's owner (R56).
   */
  | { on: "returnedToHand"; subject: TriggerSubject; here?: true }
  /** Irelia, Fervent — "When you … ready me". */
  /**
   * `friendly`: Pirate's Haven — "When **you** ready a friendly unit". The
   * readier is the event's player, and R415.3.a makes the Awaken Phase's
   * readying one done by the turn player, so it counts too.
   */
  | { on: "readied"; subject: "self" | "friendly" }
  /**
   * Katarina, Reckless — "When you hide a card". R421's Hide action, which
   * R811.1.c.2 keeps off the chain: the `cardHidden` event is the moment.
   */
  | {
      on: "cardHidden";
      subject: TriggerSubject;
      /**
       * Bandle Scouts' Academy — "When you hide a card **here**": the card
       * went into this battlefield's Facedown Zone (or, for a source standing
       * on a battlefield, that one's).
       */
      here?: true;
    }
  /**
   * Affectionate Poro, Mournful Witness — "When a combat that I was in ends":
   * the combat at the battlefield it still stands on as the combat resolves.
   */
  | { on: "combatEnded"; subject: "self" }
  /**
   * Curator of the Sands — "an activated ability with Energy cost [7] or
   * more": its base cost (R206.1, whose own example is this card), read as it
   * resolves (R377.2.a). A discount that took less to pay does not matter.
   */
  | { on: "abilityPaid"; subject: TriggerSubject; minEnergy: number }
  /**
   * Prize of Progress — "When **you** use an activated ability **of a gear**".
   * `subject` is about whose source it was; `sourceType` narrows the source.
   * R377.2.a — fulfilled as the ability resolves, so a countered one never is.
   */
  | { on: "abilityActivated"; subject: TriggerSubject; sourceType?: CardType }
  /**
   * R827.2.a — becoming Empowered "is an event other Game Effects and
   * Triggered Abilities can reference". R828.1.d singles this one out: an
   * Empowered ability that is itself a "when I become Empowered" trigger is
   * active in time to fire on the very event that switched it on.
   */
  /** `notSelf`: Matriarch of War, Soul's Reflection — "when you empower something **else**". */
  | { on: "empowered"; subject: TriggerSubject; notSelf?: true }
  /**
   * R471.2 — Score abilities trigger "at the Battlefield that Scored", so
   * `here` covers both the battlefield card itself and a unit standing on it.
   * A Legend scores nothing "here" (R107.4.b: the Legend Zone is not a
   * location), which is what `controller` is for — Gloomist's "when you hold".
   */
  | {
      on: "battlefieldScored";
      subject: "here" | "controller";
      method?: ScoreMethod;
      /**
       * Yone, Blademaster (erratad) — "When I conquer **a battlefield that
       * was uncontrolled**": no controller as it was taken, whoever stood
       * there (`battlefieldScored.uncontrolled`).
       */
      uncontrolled?: true;
      /**
       * R830.1.b (2026-10-09) — [Deploy]'s "When **an opponent** holds here":
       * the scorer is any player other than this ability's controller. Absent
       * is the usual "when **you** conquer/hold".
       */
      by?: "opponent";
    }
  /**
   * R816.1.c — "the controller of the permanent's Beginning Phase starting".
   * `any` is Frozen Fortress's "At the start of **each player's** Beginning
   * Phase"; `firstTurn` is Obelisk of Power's "each player's **first**
   * Beginning Phase" — the phase of that player's first turn (R485.6's turn
   * queue gives every seat its first turn before anyone's second).
   */
  | { on: "phaseBegan"; phase: Phase; subject: "controller" | "any"; firstTurn?: true }
  /**
   * R464.2.c.3/R464.2.e — "when I attack" / "when I defend", watching the
   * moment a designation is gained. Omitting `designation` covers Kha'Zix's
   * "when I attack or defend".
   */
  /**
   * R464.2.c — a unit "attacks" or "defends" when designated. `friendly`/
   * `enemy` watch other units (Mask of Foresight, Nine-Tailed Fox); `alone`
   * is "attacks or defends alone" (no other friendly unit there), and
   * `atControlled` is "attacks a battlefield **you** control".
   */
  | {
      on: "designated";
      subject: "self" | "friendly" | "enemy";
      designation?: Designation;
      alone?: true;
      atControlled?: true;
      /**
       * Fortified Position — "When you defend **here**": the designated unit
       * stands at the source battlefield. One trigger for the batch, however
       * many units are designated together (the harvest fires once per batch).
       */
      here?: true;
    }
  /**
   * R466.3 — "when I win a combat". R466.3.c passes the controller's result
   * down to their units, so this is "my controller won, and I am still here".
   */
  /**
   * "self": the source fought at the battlefield (R465). "controller":
   * Glorious Executioner, Voidreaver — "when **you** win a combat", anywhere.
   */
  | { on: "combatWon"; subject: "self" | "controller" }
  /** R420 — "when I move to a battlefield" (Irresistible Faefolk). */
  | {
      on: "unitMoved";
      subject: TriggerSubject;
      /** Stealthy Pursuer — "When a friendly unit moves **from my location**". */
      fromSourceLocation?: true;
      /** Blast Cone — "When **you** move an enemy unit": moved by this trigger's controller. */
      byYou?: true;
      /** Harpoon Squad — "When I move **from a battlefield**". */
      fromBattlefield?: true;
      /** Volibear, Imposing — "to a battlefield **other than mine**". */
      notToSource?: true;
      to?: "battlefield";
      /**
       * Back-Alley Bar — "when a unit moves **from here**". The battlefield
       * watching its own space as an *origin* rather than a destination, which
       * is the mirror of `here` on the conditions that watch arrivals.
       */
      from?: "here";
    };

export interface TriggeredAbility {
  kind: "triggered";
  trigger: TriggerCondition;
  /** Super Mega Death Rocket! — this ability works while its card is in the trash. */
  fromTrash?: true;
  /** Nocturne, Horrifying — this ability works while its card is in the Main Deck. */
  fromDeck?: true;
  /**
   * Imperial Decree — "When **any** unit takes damage this turn, kill it."
   * Each matching event triggers it separately (R383), where most abilities
   * fire once for a batch; combat damage to three units is three kills.
   */
  eachEvent?: true;
  /**
   * R383.2.a.1 — "any additional conditional statement immediately after the
   * Condition must be true in order for the Condition to be fulfilled. Such a
   * conditional statement is part of the Trigger Condition and not the Effect."
   *
   * So "when X, if Y, do Z" is this, and "when X, do Z if Y" is a `conditional`
   * inside the effect. Position in the printed text is what separates them, and
   * the difference is observable: this is checked once, when the trigger would
   * fire, and never again — the Sona example says that if she is removed in
   * reaction to the ability, "it will still resolve".
   */
  requires?: Condition;
  /** Ignored when `modes` is present — the chosen mode supplies it instead. */
  effect: Effect;
  /**
   * Minah Swiftfoot — "when I move to a battlefield, choose one — …". Chosen
   * as the trigger finalizes, before its targets, because which targets it
   * even wants depends on the mode.
   */
  modes?: Mode[];
  /** Aphelios — "choose one that hasn't been chosen this turn". */
  distinctModes?: true;
  /**
   * Riven, Broken Blade — "choose one **that hasn't been chosen this turn**",
   * held to the letter (an activated ability's `modesOncePerTurn` is the same
   * sentence): an arm this source took earlier in the turn is not offered
   * again, and neither is one that could not be put on the chain, with no
   * valid target for it (R355.8) or a cost that can't be paid (R383.3.b.1).
   * With no arm left there is no choice to make (R355.3) and the ability
   * comes off the chain. Tallied like `distinctModes`, which instead offers
   * every arm again once all are taken (mechanic-survey.md, Aphelios).
   */
  modesOncePerTurn?: true;
  /**
   * R383.3.a — "you may" as the *first* clause of the effect makes performing
   * the ability itself optional, decided at finalization. A "you may" later in
   * the text is decided on resolution instead and is not this flag.
   */
  optional?: boolean;
  /** R355.5 — declared here, chosen by the controller as the trigger finalizes. */
  targeting?: Targeting;
  /**
   * Vex, Apathetic — "When an opponent plays a unit …, [Stun] **it**." The
   * object is named by the trigger's own condition, so there is nothing to
   * choose: it is not a target, and R355.5's choice step never happens.
   */
  targetsSubject?: true;
  /**
   * Ember Monk — "When you play a card from [Hidden], give **me** +2 [M]."
   * The object is the ability's own source, which the condition does not
   * name, so there is again nothing to choose.
   */
  targetsSource?: true;
  /**
   * Dockside Lock-Up — "When you hold here, kill this to play **the banished
   * card**". The card is the one its other ability banished with it
   * (`PermanentState.banishedWith`, R395's linked abilities), so again there
   * is nothing to choose. R383.2.c.3.b — what the ability needs about its
   * source is noted as it triggers: its "kill this" cost (R383.3.b) takes the
   * source off the board before it resolves.
   */
  targetsBanishedWith?: true;
  /**
   * R383.3.b — "If a Triggered Ability contains a cost within instructions at
   * the beginning of the effect or immediately following the 'you may'…, that
   * cost is treated as the base cost of the Triggered Ability." R383.3.b.1:
   * it "must be paid in order to finalize the Triggered Ability to the Chain",
   * so an unpayable one takes the trigger back off.
   */
  costs?: AbilityCost[];
  /**
   * R383.3.e — "once each turn". R383.3.e.1: once performed that many times it
   * does not trigger at all, rather than triggering and doing nothing.
   */
  oncePerTurn?: true;
  /**
   * Abandoned Hall — "When a player plays a spell, **they** may give a unit
   * **they** control here +1 [M]." The ability's controller is the player who
   * caused the event, not the battlefield's controller, and every "you" in the
   * effect follows it.
   */
  controllerIsEventPlayer?: true;
  /**
   * R190.6.b / R190.6.c — a battlefield's ability that needs no controller:
   * one with no "you" in it (The Arena's Greatest, the rules' own example), or
   * one that names the player who makes its choices (Valley of Idols' "they").
   * It triggers while the battlefield is uncontrolled too, with the Turn
   * Player (or the named player) as its controller. Absent, R190.6.d keeps an
   * uncontrolled battlefield's ability silent.
   */
  uncontrolled?: true;
}

/**
 * Whether an event about `eventCardId`, caused by `eventPlayer`, is the one
 * this subject watches. `self` is about identity; the other two are about
 * whose card it was, which is how the card text reads.
 */
function subjectMatches(
  subject: TriggerSubject,
  eventCardId: CardId,
  eventPlayer: PlayerId,
  sourceId: CardId,
  controller: PlayerId,
): boolean {
  switch (subject) {
    case "self":
      return eventCardId === sourceId;
    case "friendly":
      return eventPlayer === controller;
    case "enemy":
      return eventPlayer !== controller;
    // Abandoned Hall and Star Spring watch *a player*, either one.
    case "any":
      return true;
    default: {
      const unhandled: never = subject;
      return false;
    }
  }
}

/** Where a source stands right now, or undefined if it is not on the board. */
function locationOf(state: GameState, sourceId: CardId): Location | undefined {
  return state.permanents[sourceId]?.location;
}

/**
 * "Here" for a permanent: at the source's battlefield, where the source is the
 * battlefield itself or something standing on one.
 */
function standsHere(state: GameState, cardId: CardId, sourceId: CardId): boolean {
  const where = state.permanents[cardId]?.location;
  if (where?.kind !== "battlefield") return false;
  return where.id === sourceId || atBattlefield(state, sourceId, where.id);
}

function atBattlefield(
  state: GameState,
  sourceId: CardId,
  battlefieldId: CardId,
): boolean {
  const location = locationOf(state, sourceId);
  return location?.kind === "battlefield" && location.id === battlefieldId;
}

/**
 * The battlefield an event happened at, when it names one. This is what an
 * ability's "there" resolves to — Deceiver's "when you conquer or hold … play
 * a Reflection token there". Distinct from the source's own location, which is
 * what "here" resolves to and which a Legend does not have (R107.4.b).
 */
function locationNamedBy(event: GameEvent): Location | undefined {
  if ("battlefieldId" in event) {
    return { kind: "battlefield", id: event.battlefieldId };
  }
  // R323.4 — a death notes where it stood, so "there" still means something
  // for an ability watching one.
  if (event.type === "unitKilled") return event.location;
  // Where a permanent was played to, for "here" read after a cleanup may
  // already have moved it — Edge of Night, recalled by R149.3 before its own
  // play trigger can choose.
  if (event.type === "unitPlayed" && event.location?.kind === "battlefield") {
    return event.location;
  }
  // R359.3.f.3 — "information a trigger reads off its condition is noted when
  // the condition is fulfilled". Irresistible Faefolk's "when I move to a
  // battlefield, you may move an enemy unit to *that* battlefield" names the
  // move's destination, and it means that battlefield whatever becomes of the
  // Faefolk afterwards — bounced to hand by Gust before the trigger resolved,
  // it used to mean nothing at all.
  if (event.type === "unitMoved" && event.to.kind === "battlefield") {
    return event.to;
  }
  return undefined;
}

function matches(
  state: GameState,
  condition: TriggerCondition,
  event: GameEvent,
  sourceId: CardId,
  controller: PlayerId,
  /** Every event scanned with this one (Zero Point Inflection's "other cards"). */
  batch: readonly GameEvent[] = [event],
): boolean {
  switch (condition.on) {
    case "unitPlayed": {
      // A token an effect plays is reported here too (R185.2.a, R350.2), so
      // "when you play a unit" sees unit tokens unless the card says
      // "non-token", and Lillia's "a token unit" sees only them.
      if (event.type !== "unitPlayed") return false;
      // A Reflection does not get the copied card's play effects (R383.4.a:
      // those whose condition includes their own permanent being played).
      if (event.noPlayEffects === true && event.cardId === sourceId) return false;
      // R185.1 — "token" is intrinsic, so this is a property of the card.
      if (condition.nonToken === true && state.cards[event.cardId]?.isToken) {
        return false;
      }
      // "here" is about where the *played* unit landed, not where its
      // controller is: the battlefield is watching its own space.
      if (condition.here === true && !atBattlefield(state, event.cardId, sourceId)) {
        return false;
      }
      if (
        condition.cardType !== undefined &&
        state.cards[event.cardId]?.type !== condition.cardType
      ) {
        return false;
      }
      if (condition.mighty === true && !(state.permanents[event.cardId] !== undefined && mightOf(state, event.cardId) >= 5)) {
        return false;
      }
      // Titanic Shrine — "greater than each other unit on the board": a tie
      // with any of them is not greater.
      if (condition.mightiest === true) {
        if (state.permanents[event.cardId] === undefined || !isUnit(state, event.cardId)) return false;
        const played = mightOf(state, event.cardId);
        const outdone = Object.values(state.permanents).some(
          (other) =>
            other.cardId !== event.cardId &&
            isUnit(state, other.cardId) &&
            mightOf(state, other.cardId) >= played,
        );
        if (outdone) return false;
      }
      if (condition.minEnergy !== undefined && (state.cards[event.cardId]?.cost.energy ?? 0) < condition.minEnergy) {
        return false;
      }
      if (condition.token === true && state.cards[event.cardId]?.isToken !== true) return false;
      if (condition.other === true && event.cardId === sourceId) return false;
      if (
        condition.tag !== undefined &&
        !(state.permanents[event.cardId] !== undefined
          ? tagsOf(state, event.cardId)
          : (state.cards[event.cardId]?.tags ?? [])
        ).includes(condition.tag)
      ) {
        return false;
      }
      // Exemplar of Demacia — "a gear with [Deploy]": through the layers
      // while it is on the board, as printed if it has already left (R711).
      if (
        condition.withKeyword !== undefined &&
        !(state.permanents[event.cardId] !== undefined
          ? characteristicsOf(state, event.cardId).keywords
          : (state.cards[event.cardId]?.keywords ?? [])
        ).includes(condition.withKeyword)
      ) {
        return false;
      }
      return subjectMatches(
        condition.subject,
        event.cardId,
        event.playerId,
        sourceId,
        controller,
      );
    }
    // Runeblade Anvil — a death is a way of leaving the board too.
    case "leftBoard":
      return (event.type === "leftBoard" || event.type === "unitKilled") && event.cardId === sourceId;
    case "attachedTo":
      return event.type === "attached" && event.to === sourceId && event.playerId === controller;
    case "buffSpent":
      // "When **you** spend a buff": the spender is this trigger's controller.
      return event.type === "buffSpent" && event.playerId === controller &&
        (condition.subject !== "self" || event.cardId === sourceId);
    case "buffed":
      return (
        event.type === "buffed" &&
        event.playerId === controller &&
        (condition.subject !== "self" || event.cardId === sourceId) &&
        (condition.subject === "self" || subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)) &&
        // Mistfall — "When you buff **a friendly unit**": the unit is yours too.
        (condition.subject !== "friendly" ||
          (state.permanents[event.cardId] !== undefined && controllerOf(state, event.cardId) === controller))
      );
    case "cardsSeen":
      // Nocturne, Horrifying (erratad) — "As you look at **or reveal** me":
      // a reveal from his owner's Main Deck counts too. The event's player is
      // whoever's zone it was (R425.3), so an opponent revealing the top of
      // Nocturne's deck for him ("each opponent reveals") is him revealing it.
      // One trigger for the batch, however many of the two events name him.
      return (
        (event.type === "cardsSeen" && event.playerId === controller && event.cardIds.includes(sourceId)) ||
        (event.type === "cardRevealed" && event.playerId === controller && event.cardId === sourceId)
      );
    // Applied as the card is revealed (see the condition), never harvested.
    case "revealedFromDeck":
      return false;
    case "cardRecycled":
      return event.type === "cardRecycled" && subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller);
    case "damaged":
      return (
        event.type === "damageDealt" &&
        event.amount > 0 &&
        subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)
      );
    // Jinx, Rebel, Scrapheap, Flame Chompers and the rest: the event named
    // by the condition itself.
    case "cardDiscarded":
    case "runeRecycled":
    case "banished":
    case "becameMighty":
      return (
        event.type === condition.on &&
        subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)
      );
    case "mightReached":
      return event.type === "mightReached" && event.cardId === sourceId && event.atLeast === condition.atLeast;
    case "readied":
      if (condition.subject === "friendly") {
        return (
          event.type === "objectReadied" &&
          event.playerId === controller &&
          state.permanents[event.cardId] !== undefined &&
          isUnit(state, event.cardId) &&
          controllerOf(state, event.cardId) === controller
        );
      }
      return event.type === "objectReadied" && event.cardId === sourceId && event.playerId === controller;
    case "cardHidden":
      // The hider is the event's player; "you" is the trigger's controller.
      return (
        event.type === "cardHidden" &&
        (condition.here !== true || event.battlefieldId === sourceId || atBattlefield(state, sourceId, event.battlefieldId)) &&
        subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)
      );
    case "exhausted": {
      if (event.type !== "exhausted") return false;
      if (condition.byYou === true && event.playerId !== controller) return false;
      const counted = event.cardIds.filter((cardId) => {
        if (condition.subject === "self") return cardId === sourceId;
        if (condition.other === true && cardId === sourceId) return false;
        if (state.permanents[cardId] === undefined) return false;
        // A unit gear (Lady of Clockwork) is a unit as well as a gear.
        if (
          condition.cardType !== undefined &&
          state.cards[cardId]?.type !== condition.cardType &&
          !(condition.cardType === "unit" && isUnit(state, cardId))
        ) {
          return false;
        }
        // Whose object it is, read off whoever controls it now.
        return subjectMatches(condition.subject, cardId, controllerOf(state, cardId), sourceId, controller);
      });
      return counted.length >= (condition.atLeast ?? 1);
    }
    case "mightReduced":
      // "You reduce": the reducer is the trigger's controller. The unit's
      // side is the subject, read off whoever controls it now.
      return (
        event.type === "mightReduced" &&
        event.playerId === controller &&
        state.permanents[event.cardId] !== undefined &&
        subjectMatches(condition.subject, event.cardId, controllerOf(state, event.cardId), sourceId, controller) &&
        (condition.here !== true || standsHere(state, event.cardId, sourceId))
      );
    case "cardDrawn": {
      if (event.type !== "cardDrawn" || event.playerId !== controller) return false;
      // The tally is in draw order, so the nth entry is the nth card drawn.
      if (condition.nth !== undefined && state.players[controller]?.drawnThisTurn?.[condition.nth - 1] !== event.cardId) {
        return false;
      }
      // Zero Point Inflection — "with 9 or more **other** cards in your hand":
      // the hand as it is once these draws are done, less what they drew
      // (R414.1: each card drawn is added to the hand).
      if (condition.othersInHand !== undefined) {
        const drawn = new Set(
          batch.flatMap((each) => (each.type === "cardDrawn" && each.playerId === controller ? [each.cardId] : [])),
        );
        const others = (state.players[controller]?.hand ?? []).filter((cardId) => !drawn.has(cardId)).length;
        if (others < condition.othersInHand) return false;
      }
      return true;
    }
    case "combatEnded":
      return event.type === "combatResolved" && atBattlefield(state, sourceId, event.battlefieldId);
    case "unitChosen":
      if (condition.bySpell === true && (event.type !== "unitChosen" || state.cards[event.sourceId]?.type !== "spell")) {
        return false;
      }
      if (condition.subject === "self") {
        return event.type === "unitChosen" && event.cardId === sourceId && event.playerId === controller;
      }
      // The Dreaming Tree — any chooser, a unit friendly to them, here.
      if (condition.anyPlayer === true || condition.here === true) {
        return (
          event.type === "unitChosen" &&
          (condition.anyPlayer === true || event.playerId === controller) &&
          state.permanents[event.cardId] !== undefined &&
          controllerOf(state, event.cardId) === event.playerId &&
          isUnit(state, event.cardId) &&
          (condition.here !== true || standsHere(state, event.cardId, sourceId))
        );
      }
      return (
        event.type === "unitChosen" &&
        event.playerId === controller &&
        state.permanents[event.cardId] !== undefined &&
        controllerOf(state, event.cardId) === controller &&
        isUnit(state, event.cardId)
      );
    case "abilityActivated":
      return (
        event.type === "abilityResolved" &&
        (condition.sourceType === undefined || cardIsType(state.cards[event.cardId], condition.sourceType)) &&
        subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)
      );
    case "abilityPaid":
      // R377.2.a — "play" is fulfilled as the ability resolves, and only an
      // activated ability reports that, so a card's own play cost is never
      // read as one (Curator of the Sands asked twice for Nasus when it was).
      return (
        event.type === "abilityResolved" &&
        event.energyCost >= condition.minEnergy &&
        subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)
      );
    case "empowered":
      return (
        event.type === "empowered" &&
        (condition.notSelf !== true || event.cardId !== sourceId) &&
        subjectMatches(
          condition.subject,
          event.cardId,
          event.playerId,
          sourceId,
          controller,
        )
      );

    case "cardPlayed":
      return (
        (event.type === "unitPlayed" || event.type === "spellCompleted") &&
        // R185: "Tokens are not cards", so a played token is no card played.
        !(event.type === "unitPlayed" && event.token === true) &&
        (condition.fromFacedown !== true ||
          event.from === "facedown" ||
          playedFromFacedown(state, event.cardId)) &&
        (condition.notFromHand !== true ||
          playedFromZone(state, event) !== "hand") &&
        (condition.minPower === undefined ||
          printedPowerPips(state, event.cardId) >= condition.minPower) &&
        (condition.minEnergy === undefined ||
          (state.cards[event.cardId]?.cost.energy ?? 0) >= condition.minEnergy) &&
        subjectMatches(
          condition.subject,
          event.cardId,
          event.playerId,
          sourceId,
          controller,
        )
      );
    case "spellPlayed":
      return (
        event.type === "spellCompleted" &&
        (condition.minEnergy === undefined ||
          (state.cards[event.cardId]?.cost.energy ?? 0) >= condition.minEnergy) &&
        (condition.minEnergySpent === undefined || (event.spentEnergy ?? 0) >= condition.minEnergySpent) &&
        subjectMatches(
          condition.subject,
          event.cardId,
          event.playerId,
          sourceId,
          controller,
        )
      );
    case "permanentKilled":
      return (
        event.type === "unitKilled" &&
        (condition.bySpell !== true || event.bySpellOf === controller) &&
        (condition.stunned !== true || event.stunned === true) &&
        (condition.other !== true || event.cardId !== sourceId) &&
        (condition.inCombat !== true || event.inCombat === true) &&
        (condition.cardType === undefined ||
          cardIsType(state.cards[event.cardId], condition.cardType) ||
          // Lady of Clockwork — a unit gear died as a unit too.
          (condition.cardType === "unit" && event.unitGear === true)) &&
        (condition.buffed !== true || event.buffed === true) &&
        (condition.firstThisTurn !== true || event.firstThisTurn === true) &&
        (condition.atBattlefield !== true || event.location.kind === "battlefield") &&
        (condition.notTag === undefined || !(state.cards[event.cardId]?.tags ?? []).includes(condition.notTag)) &&
        (condition.nonToken !== true || state.cards[event.cardId]?.isToken !== true) &&
        (condition.here !== true ||
          (state.permanents[sourceId] !== undefined &&
            sameLocation(state.permanents[sourceId]!.location, event.location)) ||
          // Black Rose Sanctum — a battlefield's "here" is itself.
          (state.battlefields[sourceId] !== undefined &&
            event.location.kind === "battlefield" &&
            event.location.id === sourceId)) &&
        subjectMatches(
          condition.subject,
          event.cardId,
          event.playerId,
          sourceId,
          controller,
        )
      );
    case "battlefieldScored":
      // Reckoner's Arena — "activate the conquer effects of units here": the
      // named units' conquer abilities fire as if they had conquered there,
      // and nothing else that watches a conquest does.
      if (event.type === "conquerEffectsActivated") {
        // Nothing "an opponent" did: these are the unit's own conquer effects.
        if (condition.by === "opponent") return false;
        // Unleashed FAQ (2026-04-29), Yone, Blademaster — the rest of the
        // condition is still checked, and a battlefield you hold was not
        // uncontrolled.
        if (condition.uncontrolled === true) return false;
        return (
          // Skyfall of Areion — its unit's hold effects are conquer effects too.
          (condition.method !== "hold" ||
            Object.values(state.permanents).some(
              (gear) => gear.attachedTo === sourceId && state.cards[gear.cardId]?.attachment?.holdIsConquer === true,
            )) &&
          event.cardIds.includes(sourceId) &&
          controllerOf(state, sourceId) === controller
        );
      }
      if (
        event.type !== "battlefieldScored" ||
        // "When you hold here", or [Deploy]'s "when an opponent holds here".
        (condition.by === "opponent" ? event.playerId === controller : event.playerId !== controller) ||
        (condition.method !== undefined &&
          condition.method !== event.method &&
          // Skyfall of Areion — its unit's hold effects are also conquer
          // effects, and vice versa.
          !Object.values(state.permanents).some(
            (gear) => gear.attachedTo === sourceId && state.cards[gear.cardId]?.attachment?.holdIsConquer === true,
          )) ||
        (condition.uncontrolled === true && event.uncontrolled !== true)
      ) {
        return false;
      }
      // R471.2 — the battlefield that scored, or anything standing on it.
      return (
        condition.subject === "controller" ||
        event.battlefieldId === sourceId ||
        atBattlefield(state, sourceId, event.battlefieldId)
      );
    case "phaseBegan":
      return (
        event.type === "phaseBegan" &&
        event.phase === condition.phase &&
        (condition.subject === "any" || event.playerId === controller) &&
        // Each seat's first turn comes before anyone's second (R485.6).
        (condition.firstTurn !== true || state.turn.number <= state.turnOrder.length)
      );
    case "returnedToHand":
      return (
        event.type === "returnedToHand" &&
        (condition.here !== true ||
          (event.from?.kind === "battlefield" &&
            (event.from.id === sourceId || atBattlefield(state, sourceId, event.from.id)))) &&
        subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)
      );
    case "designated": {
      if (event.type !== "designated") return false;
      if (condition.designation !== undefined && condition.designation !== event.designation) return false;
      if (!subjectMatches(condition.subject, event.cardId, event.playerId, sourceId, controller)) return false;
      const where = state.permanents[event.cardId]?.location;
      if (condition.here === true) {
        if (where?.kind !== "battlefield") return false;
        if (where.id !== sourceId && !atBattlefield(state, sourceId, where.id)) return false;
      }
      if (condition.atControlled === true) {
        if (where?.kind !== "battlefield" || state.battlefields[where.id]?.controller !== controller) return false;
      }
      if (condition.alone === true) {
        if (where === undefined) return false;
        const company = Object.values(state.permanents).some(
          (other) =>
            other.cardId !== event.cardId &&
            isUnit(state, other.cardId) &&
            sameLocation(other.location, where) &&
            controllerOf(state, other.cardId) === event.playerId,
        );
        if (company) return false;
      }
      return true;
    }
    case "stunned":
      // "You stun": the stun's controller is the trigger's. The unit's side
      // is the subject, read off whoever controls it now.
      return (
        event.type === "stunned" &&
        event.playerId === controller &&
        state.permanents[event.cardId] !== undefined &&
        subjectMatches(condition.subject, event.cardId, controllerOf(state, event.cardId), sourceId, controller)
      );
    case "combatStarted":
      // "Here" is the battlefield itself when the source *is* one, and the
      // battlefield it stands at when the source is a unit — the same reading
      // `battlefieldScored` and `combatWon` already take. Matching only the
      // first meant a unit could never carry this trigger at all: Diana,
      // Lunari's ability had no path to the chain, and nothing said so,
      // because the pool's other user of it is a battlefield.
      return (
        event.type === "combatOpened" &&
        (event.battlefieldId === sourceId ||
          atBattlefield(state, sourceId, event.battlefieldId))
      );

    case "showdownOpened":
      return (
        event.type === "showdownOpened" &&
        (event.battlefieldId === sourceId ||
          atBattlefield(state, sourceId, event.battlefieldId))
      );

    case "combatWon":
      return (
        event.type === "combatResolved" &&
        event.winner === controller &&
        (condition.subject === "controller" || atBattlefield(state, sourceId, event.battlefieldId))
      );
    case "unitMoved":
      return (
        event.type === "unitMoved" &&
        // R830.1.b.2 (2026-10-09) — a non-unit gear moved by an effect is no
        // unit moving: only "when you … move **this**" (The Ball) sees it.
        (event.gear !== true || condition.subject === "self") &&
        (condition.byYou !== true || event.by === controller) &&
        (condition.fromBattlefield !== true || event.from.kind === "battlefield") &&
        (condition.fromSourceLocation !== true ||
          (event.cardId !== sourceId &&
            state.permanents[sourceId] !== undefined &&
            sameLocation(event.from, state.permanents[sourceId]!.location))) &&
        (condition.notToSource !== true ||
          state.permanents[sourceId] === undefined ||
          !sameLocation(event.to, state.permanents[sourceId]!.location)) &&
        (condition.to === undefined || event.to.kind === condition.to) &&
        // "from here" is about where the move *started*, so it is read off the
        // event rather than off where the unit stands now.
        (condition.from !== "here" ||
          (event.from.kind === "battlefield" && event.from.id === sourceId)) &&
        subjectMatches(
          condition.subject,
          event.cardId,
          event.playerId,
          sourceId,
          controller,
        )
      );
    default: {
      const unhandled: never = condition;
      return false;
    }
  }
}

/** Yordle Explorer — a card's printed Power pips, every domain and [A] together. */
function printedPowerPips(state: GameState, cardId: CardId): number {
  const cost = state.cards[cardId]?.cost;
  if (cost === undefined) return 0;
  return cost.anyPower + Object.values(cost.power).reduce((sum, n) => sum + (n ?? 0), 0);
}

/**
 * Whether a card that has just been played came out of a Facedown Zone. A
 * permanent records it as it enters; a spell is still on the chain when its
 * play is harvested, and its chain item carries it (R811.3).
 */
function playedFromFacedown(state: GameState, cardId: CardId): boolean {
  const permanent = state.permanents[cardId];
  if (permanent !== undefined) return permanent.playedFrom === "facedown";
  return state.chain.some(
    (item) =>
      item.kind === "spell" &&
      item.cardId === cardId &&
      item.playedFrom === "facedown",
  );
}

/**
 * The zone a just-played card came from. The event notes it as the card is
 * played (R359.3.f.3); a permanent or a chain item is asked only for an event
 * that predates the note. A card with no record at all was played from
 * somewhere no `PlaySource` names — Thrill of the Hunt's banishment — which is
 * certainly not the hand.
 */
function playedFromZone(
  state: GameState,
  event: Extract<GameEvent, { type: "unitPlayed" | "spellCompleted" }>,
): PlaySource | undefined {
  if (event.from !== undefined) return event.from;
  const permanent = state.permanents[event.cardId];
  if (permanent !== undefined) return permanent.playedFrom;
  for (const item of state.chain) {
    if (item.kind === "spell" && item.cardId === event.cardId) {
      return item.playedFrom;
    }
  }
  return undefined;
}

/** What an event is *about*, for a trigger whose effect says "it". */
function subjectOf(event: GameEvent): (CardId | undefined)[] {
  // Riven, Deserter's "another friendly unit becomes exhausted": the event
  // names several, and the harvest hands this one of them at a time.
  if (event.type === "exhausted") return event.cardIds;
  return "cardId" in event ? [event.cardId] : [];
}

interface TriggerSource {
  sourceId: CardId;
  controller: PlayerId;
  /** Only for a source that has already left the board — see R323.4. */
  location?: Location;
  might?: number;
  /** Whether it died with no other friendly unit beside it. */
  alone?: boolean;
  /** Noted before the kill, so a copy's rules text is still readable. */
  abilities?: Ability[];
  /**
   * An uncontrolled battlefield (R190.6.b): only its abilities marked
   * `uncontrolled` watch anything, with the Turn Player standing in.
   */
  unheld?: true;
  /** A source that has left the board alive: only its triggers on this watch. */
  only?: TriggerCondition["on"];
  /**
   * A source that has died: only its own death is watched (R428.1.a.1.b,
   * R383.2.c.3). Anything else in the same scan is not, even another unit dying
   * beside it: R383.2.c.2's Viktor, Leader "does not trigger" then.
   */
  killed?: true;
  /**
   * Fanfare — "the next three times": a granted trigger that stops after
   * `most` triggers, counted in `triggeredThisTurn` under `key`.
   */
  uses?: { key: string; most: number };
}

/**
 * Everything that could be watching. Permanents, battlefields and each player's
 * Champion Legend are the live sources; a killed permanent is included via the
 * event itself, because R428.1.a.1.b puts a death trigger on the chain even
 * though its source has already left the board.
 */
function triggerSources(state: GameState, events: GameEvent[]): TriggerSource[] {
  const sources: TriggerSource[] = Object.values(state.permanents).map(
    (permanent) => ({
      sourceId: permanent.cardId,
      controller: controllerOf(state, permanent.cardId),
    }),
  );

  // R107.4.c — the Champion Legend in the Legend Zone is a Game Object, and it
  // never leaves (R107.4.d), so its abilities are always watching. It is not a
  // permanent, so its controller is the player whose zone it sits in rather
  // than anything `controllerOf` could tell us.
  // R107.4.d.1 (2026-10-09) — a legend added to the Legend Zone (Neeko,
  // Blending In) watches as the Champion Legend does, while it is there.
  for (const player of Object.values(state.players)) {
    for (const legendId of legendsIn(player)) {
      sources.push({ sourceId: legendId, controller: player.id });
    }
  }

  for (const battlefieldId of state.battlefieldOrder) {
    const controller = state.battlefields[battlefieldId]?.controller;
    // R190.6.d — with no controller, "you" refers to nobody and the ability's
    // instructions are ignored, so an uncontrolled battlefield watches nothing.
    if (controller != null) {
      sources.push({ sourceId: battlefieldId, controller });
    } else {
      // R190.6.b — unless the ability needs no "you" or names its own player;
      // then the Turn Player stands in as its controller.
      sources.push({ sourceId: battlefieldId, controller: state.turn.player, unheld: true });
    }
  }

  for (const event of events) {
    if (event.type === "unitKilled") {
      sources.push({
        sourceId: event.cardId,
        controller: event.playerId,
        location: event.location,
        might: event.might,
        ...(event.alone !== undefined ? { alone: event.alone } : {}),
        abilities: event.abilities,
        killed: true,
      });
    }
    // Runeblade Anvil — "when this leaves the board", for a way out that is
    // not a death: the rules text it had on the board (R124: it is a new
    // object now), of which only that trigger still watches anything.
    if (event.type === "leftBoard") {
      sources.push({
        sourceId: event.cardId,
        controller: event.playerId,
        location: event.location,
        abilities: event.abilities,
        only: "leftBoard",
      });
    }
    // Scrapheap — "when this is discarded": a card in the trash can watch
    // its own discard, and only that (R383.2.c.1).
    if (event.type === "cardDiscarded") {
      const own = (state.cards[event.cardId]?.abilities ?? []).filter(
        (ability) => ability.kind === "triggered" && ability.trigger.on === "cardDiscarded" && ability.trigger.subject === "self",
      );
      if (own.length > 0) sources.push({ sourceId: event.cardId, controller: event.playerId, abilities: own });
    }
  }

  // Abilities that work from a zone other than the board: Super Mega Death
  // Rocket! from the trash, Nocturne, Horrifying from the Main Deck. Only the
  // abilities marked for that zone are read there.
  for (const playerId of state.turnOrder) {
    const seat = state.players[playerId];
    if (seat === undefined) continue;
    for (const [zone, cards] of [["trash", seat.trash], ["deck", seat.mainDeck]] as const) {
      for (const cardId of cards) {
        const own = (state.cards[cardId]?.abilities ?? []).filter(
          (ability) =>
            ability.kind === "triggered" && (zone === "trash" ? ability.fromTrash === true : ability.fromDeck === true),
        );
        if (own.length > 0) sources.push({ sourceId: cardId, controller: playerId, abilities: own });
      }
    }
  }

  // Rally the Troops — "When a friendly unit is played this turn, buff it."
  // A trigger a resolved spell left on its player for a while: watched for as
  // long as the modifier lasts (R317.2.c ends it), named by the card that made
  // it, and controlled by the player it was given to.
  for (const modifier of state.modifiers) {
    if (modifier.modification.op !== "playerTrigger") continue;
    if (!isSeated(state, modifier.targetId)) continue;
    sources.push({
      sourceId: modifier.modification.sourceId,
      controller: modifier.targetId,
      abilities: [modifier.modification.ability],
      // R383.1 — "the next three times": counted per grant, by its id.
      ...(modifier.modification.times !== undefined
        ? { uses: { key: `uses:${modifier.id}`, most: modifier.modification.times } }
        : {}),
    });
  }

  return sources;
}

/**
 * Scans `events` for anything that fires a triggered ability, returning the
 * resulting chain items in the order they should be added.
 *
 * R383.3.d.1 — when several trigger at once, the turn player adds theirs first,
 * then the other player. Order within one player's own set is that player's
 * choice; board order is used, which is one of the legal orderings.
 */
export interface TriggerHarvest {
  items: ChainItem[];
  /** R383.3.e.1 — updated counts for anything that triggers "each turn". */
  triggeredThisTurn: GameState["triggeredThisTurn"];
}

/** How many "hold effects here trigger an additional time" `player` has at `battlefieldId`. */
function holdEchoes(
  state: GameState,
  player: PlayerId,
  battlefieldId: CardId,
  /** Red Brambleback — "Your conquer effects for conquering here …". */
  on: "holdHere" | "conquerHere" = "holdHere",
): number {
  let echoes = 0;
  for (const permanent of Object.values(state.permanents)) {
    if (permanent.location.kind !== "battlefield" || permanent.location.id !== battlefieldId) continue;
    if (controllerOf(state, permanent.cardId) !== player) continue;
    for (const ability of abilitiesOf(state, permanent.cardId)) {
      if (ability.kind === "triggerEcho" && ability.on === on) echoes += 1;
    }
  }
  return echoes;
}

/**
 * Vendetta FAQ (2026-08-14), R370.1.b.1 — Svellsongur's and Shady Spectacles'
 * copy comes after the attach event it replaces it with, so text copied by this
 * attach is too late to see it: Aphelios does not trigger twice for his own
 * Svellsongur, and a unit that has just become his copy does not trigger at all.
 * Earlier Svellsongurs' copies are there already, so only the last copy of the
 * ability is passed over.
 */
function copiedByThisAttach(
  state: GameState,
  event: GameEvent,
  ability: TriggeredAbility,
  abilities: readonly Ability[],
  index: number,
): boolean {
  if (event.type !== "attached" || ability.trigger.on !== "attachedTo") return false;
  const gear = state.cards[event.cardId]?.attachment;
  if (gear?.copiesLinkedUnit === true && state.permanents[event.cardId]?.linkedCopy?.host === event.to) return true;
  if (gear?.copiesHostText !== true) return false;
  return abilities.lastIndexOf(ability) === index;
}

/**
 * Where `inciting` falls among `events`. An `exhausted` event read one object
 * at a time is a copy (`harvestTriggers`), so it is found by what it names.
 */
function eventOrder(events: GameEvent[], inciting: GameEvent): number {
  const exact = events.indexOf(inciting);
  if (exact >= 0 || inciting.type !== "exhausted") return exact;
  return events.findIndex((event) => event.type === "exhausted" && event.cardIds.includes(inciting.cardIds[0]!));
}

export function collectTriggers(state: GameState, events: GameEvent[]): ChainItem[] {
  return harvestTriggers(state, events).items;
}

export function harvestTriggers(
  state: GameState,
  events: GameEvent[],
): TriggerHarvest {
  const found: { controller: PlayerId; item: ChainItem; at: number }[] = [];
  // Copied only when a count changes: the layers' memo is keyed on this
  // object (layers.ts INPUTS), so a harvest that fires nothing keeps it.
  let counts = state.triggeredThisTurn;

  for (const {
    sourceId,
    controller,
    location,
    might,
    alone,
    abilities,
    unheld,
    only,
    killed,
    uses,
  } of triggerSources(state, events)) {
    // A killed source uses the rules text noted before it left the board;
    // anything still there is read live through the layers.
    const harvestOne = (ability: TriggeredAbility, index: number, inciting: GameEvent): void => {

      // Abandoned Hall's "when a player plays a spell, **they** may…" — the
      // ability belongs to whoever acted, and every "you" in it follows.
      // A death's player is its controller as it died (Black Rose Sanctum's
      // "a unit they control dies ... they play"), which the event names
      // only when that is not its owner.
      const actor =
        ability.controllerIsEventPlayer === true && "playerId" in inciting
          ? inciting.type === "unitKilled"
            ? (inciting.controller ?? inciting.playerId)
            : inciting.playerId
          : controller;

      // R383.3.e.1 — already performed its allowance this turn, so it "does
      // not trigger" rather than triggering and doing nothing. An ability
      // that belongs to whichever player acted (The Dreaming Tree's "the
      // first time each turn … they draw") keeps an allowance per player.
      const tally =
        ability.controllerIsEventPlayer === true ? `${sourceId}#${index}:${actor}` : `${sourceId}#${index}`;
      if (ability.oncePerTurn === true && (counts[tally] ?? 0) >= 1) return;
      // Fanfare — "the next three times": spent, it no longer triggers.
      if (uses !== undefined && (counts[uses.key] ?? 0) >= uses.most) return;

      // R383.2.a.1 — the gate is part of the Condition, so a false one means
      // the ability never triggered at all rather than resolving to nothing.
      if (
        ability.requires !== undefined &&
        !holds(state, ability.requires, {
          controller: actor,
          sourceId,
          // Targets are chosen at finalization (R355.5), so a gate can only ask
          // about the source and the board.
          targets: [],
          ...(location !== undefined ? { sourceLocation: location } : {}),
          // Lonely Poro's gate: alone as it died, not as the board is now.
          ...(alone !== undefined ? { sourceAlone: alone } : {}),
          // Unsung Hero's "if I was [Mighty]": its Might as it died.
          ...(might !== undefined ? { sourceMight: might } : {}),
          // Piltover Enforcer's "if you assigned … excess damage" there.
          ...(locationNamedBy(inciting) !== undefined ? { eventLocation: locationNamedBy(inciting)! } : {}),
        })
      ) {
        return;
      }

      if (ability.oncePerTurn === true) counts = { ...counts, [tally]: (counts[tally] ?? 0) + 1 };
      if (uses !== undefined) counts = { ...counts, [uses.key]: (counts[uses.key] ?? 0) + 1 };

      // "There" — the battlefield the inciting event names, for the abilities
      // whose effect points at it rather than at their own source.
      const eventLocation = locationNamedBy(inciting);
      // R359.3.f.3 — information a trigger reads off its condition is noted
      // when the condition is fulfilled, not when the ability resolves. Where
      // a unit moved *from* is gone by then.
      const moveEndpoints =
        inciting.type === "unitMoved" ? [inciting.from, inciting.to] : undefined;
      // R811.1.d.3 — a play effect of a permanent played from facedown chooses
      // at the battlefield it was played to, as the play named it.
      const hiddenAt = hiddenPlayEffectBattlefield(ability, inciting);

      found.push({
        controller: actor,
        at: eventOrder(events, inciting),
        item: {
          kind: "trigger",
          sourceId,
          ability,
          controller: actor,
          targets:
            ability.targetsSubject === true
              ? subjectOf(inciting).filter((id) => id !== undefined)
              : ability.targetsSource === true
                ? [sourceId]
                : ability.targetsBanishedWith === true
                  ? [...(state.permanents[sourceId]?.banishedWith ?? [])]
                  : [],
          ...(location !== undefined ? { sourceLocation: location } : {}),
          ...(eventLocation !== undefined ? { eventLocation } : {}),
          ...(moveEndpoints !== undefined ? { moveEndpoints } : {}),
          ...(subjectOf(inciting).length > 0
            ? { eventSubjects: subjectOf(inciting).filter((id): id is CardId => id !== undefined) }
            : {}),
          ...(might !== undefined ? { sourceMight: might } : {}),
          ...(alone !== undefined ? { sourceAlone: alone } : {}),
          // R832.1.d (2026-10-09) — what its source showed off as it was
          // played, for "if you showed off" and what that text reads.
          ...(state.permanents[sourceId]?.shownOff !== undefined
            ? { shownOff: state.permanents[sourceId]!.shownOff! }
            : {}),
          ...(hiddenAt !== undefined ? { hiddenAt } : {}),
        },
      });

      // Blue Sentinel — "Your hold effects for holding here trigger an
      // additional time": the same item again, once per such ability there.
      // [Deploy]'s "when an opponent holds here" is no hold effect of its
      // controller's, who did not hold: it is never echoed.
      const theirHold = ability.trigger.on === "battlefieldScored" && ability.trigger.by === "opponent";
      if (inciting.type === "battlefieldScored" && inciting.method === "hold" && !theirHold) {
        const echoes = holdEchoes(state, actor, inciting.battlefieldId);
        const last = found[found.length - 1]!;
        for (let n = 0; n < echoes; n += 1) found.push({ ...last, item: { ...last.item } });
      }
      // Red Brambleback — "Your conquer effects for conquering here trigger an
      // additional time" (R383.3): the conquer form of the same echo.
      if (inciting.type === "battlefieldScored" && inciting.method === "conquer") {
        const echoes = holdEchoes(state, actor, inciting.battlefieldId, "conquerHere");
        const last = found[found.length - 1]!;
        for (let n = 0; n < echoes; n += 1) found.push({ ...last, item: { ...last.item } });
      }
      // Karthus, Eternal — "Your [Deathknell] effects trigger an additional
      // time". R808.1.c makes a Deathknell "when I die", so any trigger on its
      // own source's death counts. R808.1.d.2 adds that trigger "before the
      // card ... is moved to the trash", so the count is the one noted on the
      // kill, off the board as it stood before any unit of that kill left it:
      // a Karthus dying in the same combat or to the same instruction still
      // doubles the Deathknells dying beside him (R370.4 gives a replacement
      // effect leaving with its events the same reach). One killed by an
      // earlier action is gone and adds nothing.
      if (
        inciting.type === "unitKilled" &&
        inciting.cardId === sourceId &&
        ability.trigger.on === "permanentKilled" &&
        ability.trigger.subject === "self"
      ) {
        const echoes = inciting.deathknellEchoes ?? 0;
        const last = found[found.length - 1]!;
        for (let n = 0; n < echoes; n += 1) found.push({ ...last, item: { ...last.item } });
      }
    };
    (abilities ?? abilitiesOf(state, sourceId)).forEach((ability, index) => {
      if (ability.kind !== "triggered") return;
      if (unheld === true && ability.uncontrolled !== true) return;
      if (only !== undefined && ability.trigger.on !== only) return;
      // "When another friendly unit becomes exhausted" is asked of each unit
      // an `exhausted` event names, so the event is read one object at a
      // time; "three or more at the same time" (`atLeast`) reads it whole.
      const { trigger } = ability;
      const perObject = trigger.on === "exhausted" && trigger.atLeast === undefined;
      const scanned = perObject
        ? events.flatMap((event): GameEvent[] =>
            event.type === "exhausted" && event.cardIds.length > 1
              ? event.cardIds.map((cardId) => ({ ...event, cardIds: [cardId] }))
              : [event],
          )
        : events;
      const matching = scanned.filter(
        (event) =>
          (killed !== true || (event.type === "unitKilled" && event.cardId === sourceId)) &&
          matches(state, ability.trigger, event, sourceId, controller, events) &&
          !copiedByThisAttach(state, event, ability, abilities ?? abilitiesOf(state, sourceId), index),
      );
      // Imperial Decree — "When any unit takes damage": one trigger for each
      // matching event rather than one for the batch (`eachEvent`).
      // Each play is its own event (R350.1), so "when you play a unit"
      // triggers once per unit played: an effect that plays two tokens
      // (R185.2.a) is two plays, where a card is only ever one. Each unit
      // becoming exhausted, and each unit whose Might is reduced, is likewise
      // its own occurrence of the condition. "When you play a card" and "when
      // you play a spell" too: Chronobreak plays several units back in one
      // resolution, and each is a card played.
      const perEvent =
        ability.eachEvent === true ||
        trigger.on === "unitPlayed" ||
        trigger.on === "cardPlayed" ||
        trigger.on === "spellPlayed" ||
        perObject ||
        trigger.on === "mightReduced";
      for (const inciting of perEvent ? matching : matching.slice(0, 1)) harvestOne(ability, index, inciting);
    });
  }

  // Radiance FAQ (2026-10-26), item 9 (R203) — triggers go on the chain in the
  // order of the events that fired them: a Standard Move's exhaust triggers,
  // from its cost, before its move triggers. Stable, so triggers of one event
  // stay in source order.
  const ordered = [...found].sort((a, b) => a.at - b.at);
  const turnPlayer = state.turn.player;
  return {
    items: [
      ...ordered.filter((f) => f.controller === turnPlayer).map((f) => f.item),
      ...ordered.filter((f) => f.controller !== turnPlayer).map((f) => f.item),
    ],
    triggeredThisTurn: counts,
  };
}
