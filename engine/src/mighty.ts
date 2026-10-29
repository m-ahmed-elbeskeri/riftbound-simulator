import type { GameEvent, Progress } from "./events.js";
import { abilitiesOf, characteristicsOf, controllerOf, isUnit, mightOf } from "./layers.js";
import type { CardId, GameState, PlayerId } from "./state.js";

/** R708 — "A Unit 'is Mighty' as long as its Might is 5 or greater." */
const MIGHTY = 5;

/**
 * R709 — "A Unit 'becomes Mighty' at the moment its Might changes from being
 * less than 5 to being 5 or greater." R370.1.a calls that moment an event
 * "that results from ... a Game Object changing state", and R710 has a unit on
 * the board "evaluated according to [its] current Might". So the crossing
 * belongs to the derived number, whatever moved it: a Might modifier, a buff,
 * an Equipment arriving or leaving, [Empowered] text switching on (R828.1.b.1),
 * an aura's source arriving, [Assault] while attacking, a "this turn" bonus
 * lapsing and being given again.
 *
 * None of those can be trusted to report it themselves (most of them are
 * passives nobody "applies"), so the crossing is found by looking: the state
 * remembers the Might each unit on the board was last seen with
 * (`mightSeen`), and `observeMight` compares that with the Might the layers
 * give now. It is the only place `becameMighty` and `mightReached` are made,
 * which is what keeps one crossing to one event however many effects took
 * part in it. A unit that is still Mighty raises nothing, and one that dropped
 * under 5 and came back raises it again, because the drop was seen too.
 *
 * A unit seen for the first time is compared with its printed Might: R711
 * evaluates it by that number until it is on the board. A printed 5 that
 * arrives was Mighty already and does not become it; a printed 4 that arrives
 * under a +1 does (mechanic-survey.md).
 *
 * The record is plain data rebuilt from the board each time, so it is
 * deterministic and serializes with the rest of the state.
 */
export function observeMight(state: GameState): Progress {
  const seen = state.mightSeen;
  // A state nobody has looked at yet (a test fixture, a game saved before the
  // record existed) is noted as it stands and reports nothing: there is no
  // earlier Might to have crossed from.
  if (seen === undefined) return { state: withMightSeen(state), events: [] };

  const next: Record<CardId, number> = {};
  const events: GameEvent[] = [];
  let changed = false;
  let units = 0;
  // Ahri, Confident — the same looking, for static -[M]: "a 3 [M] unit being
  // stunned and receiving a -2 [M] effect from Leona, Zealot's passive
  // ability" is its controller reducing that unit's Might, though nothing
  // resolved to do it (radiance-rules-update.md). What each player's passives
  // take off each unit is remembered (`reductionsSeen`), and going from
  // nothing to something is the reduction. A passive that was already taking
  // something and now takes more is "not a new Might reduction effect", and
  // reports nothing.
  const reducedBefore = state.reductionsSeen;
  const reducedNow: NonNullable<GameState["reductionsSeen"]> = {};
  for (const permanent of Object.values(state.permanents)) {
    const cardId = permanent.cardId;
    const card = state.cards[cardId];
    if (card === undefined || !isUnit(state, cardId)) continue;
    units += 1;
    const now = mightOf(state, cardId);
    next[cardId] = now;
    const reduced = characteristicsOf(state, cardId).reducedBy;
    if (reduced !== undefined) {
      reducedNow[cardId] = reduced;
      for (const [player, amount] of Object.entries(reduced)) {
        if (amount === undefined || amount <= 0) continue;
        if ((reducedBefore?.[cardId]?.[player as PlayerId] ?? 0) > 0) continue;
        events.push({ type: "mightReduced", playerId: player as PlayerId, cardId, amount, passive: true });
      }
    }
    const noted = seen[cardId];
    // A gear that has just become a unit is first seen at its base Might,
    // as a card arriving is at its printed one: becoming a 5 [M] unit gear is
    // not becoming Mighty (mechanic-survey.md).
    const was = noted ?? (card.type === "unit" ? (card.might ?? 0) : characteristicsOf(state, cardId).baseMight);
    if (noted !== now) changed = true;
    if (was === now) continue;

    if (was < MIGHTY && now >= MIGHTY) {
      events.push({ type: "becameMighty", playerId: controllerOf(state, cardId), cardId });
    }
    // Renekton, Brute — "When my Might becomes 10 or more". The same crossing
    // at another number, reported only for a unit that watches for it.
    const reached = new Set<number>();
    for (const ability of abilitiesOf(state, cardId)) {
      if (ability.kind !== "triggered" || ability.trigger.on !== "mightReached") continue;
      const atLeast = ability.trigger.atLeast;
      if (was < atLeast && now >= atLeast && !reached.has(atLeast)) {
        reached.add(atLeast);
        events.push({ type: "mightReached", playerId: controllerOf(state, cardId), cardId, atLeast });
      }
    }
  }
  // A unit that left the board is forgotten: if it returns it is a new
  // arrival, read against its printed Might again.
  const mightsSame = !changed && units === Object.keys(seen).length;
  const reducedSame =
    Object.keys(reducedNow).length === 0
      ? reducedBefore === undefined
      : JSON.stringify(reducedNow) === JSON.stringify(reducedBefore ?? {});
  if (mightsSame && reducedSame) return { state, events };
  const { reductionsSeen: _before, ...rest } = state;
  return {
    state: {
      ...rest,
      mightSeen: mightsSame ? seen : next,
      ...(Object.keys(reducedNow).length === 0 ? {} : { reductionsSeen: reducedNow }),
    },
    events,
  };
}

/** What each player's static passives take off each unit's Might right now. */
function currentReductions(state: GameState): NonNullable<GameState["reductionsSeen"]> {
  const out: NonNullable<GameState["reductionsSeen"]> = {};
  for (const permanent of Object.values(state.permanents)) {
    if (!isUnit(state, permanent.cardId)) continue;
    const reduced = characteristicsOf(state, permanent.cardId).reducedBy;
    if (reduced !== undefined) out[permanent.cardId] = reduced;
  }
  return out;
}

/** The Might of every unit on the board, as the layers give it now (R710). */
function currentMights(state: GameState): Record<CardId, number> {
  const mights: Record<CardId, number> = {};
  for (const permanent of Object.values(state.permanents)) {
    if (!isUnit(state, permanent.cardId)) continue;
    mights[permanent.cardId] = mightOf(state, permanent.cardId);
  }
  return mights;
}

/**
 * Notes the board as it stands before an action, for a state that has no
 * record yet. Without it the first look would come after the action, and a
 * crossing the action itself caused would have nothing to be measured from.
 */
export function withMightSeen(state: GameState): GameState {
  if (state.mightSeen !== undefined) return state;
  // The static reductions already standing are noted with it, for the same
  // reason: only one that begins afterwards is a reduction someone made.
  const reductions = currentReductions(state);
  return {
    ...state,
    mightSeen: currentMights(state),
    ...(Object.keys(reductions).length === 0 ? {} : { reductionsSeen: reductions }),
  };
}
