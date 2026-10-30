/**
 * The oracle's answers for the ops-2 part of the Rust port
 * (`abilities_ops_2.rs`): `fixture.json` beside this file, read by `oracle.rs`
 * (a test module of `abilities_ops_2.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--out <fixture.json>]
 *
 * The engine (not ui/demo/server) is copied to a temporary directory, and the
 * copy's `executeEffect` is wrapped so every call is reported to a recorder
 * (nested calls too: `execute` reaches it by name). Nothing in `engine/` is
 * changed. Every action of every golden scenario is replayed on that copy, so
 * the calls recorded are the ones the engine really makes, on real boards.
 *
 * Calls to the ops of `abilities.ts` lines 5711-7816 are bucketed by what they
 * did (the effect's options, the events and the prompt, the answer, the state
 * fields changed) and the smallest boards per bucket are kept. A state is a
 * diff against the golden state its scenario started from (`bases`): the
 * top-level fields that changed, and for the records (`cards`, `permanents`,
 * ...) the key order and the entries that changed (`{"$rec": {keys, set}}`). A
 * state in a result is a diff against the call's input state, the same way.
 * Card definitions are written once (`pool`); a state's `cards` holds indexes.
 *
 * Hand-made calls follow (sig `handmade|...`), on the smallest golden state
 * with the board they need: the two ops no scenario reaches, and the branches
 * the replay may miss (a missing target, a wrong answer, a count past the end).
 * The oracle still answers for them, though the boards are not played
 * positions. `gaps` holds calls Rust cannot get right until a generated type
 * is fixed (`oracle.rs`, an ignored test; port/PORT-LOG.md, ops-2).
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const outFile = resolve(opt("out", join(import.meta.dirname, "fixture.json")));
const cardsFile = resolve(opt("cards", "port/cards.json"));
const KEEP = Number(opt("keep", "2"));

type Json = any;

const OPS = new Set(
  "returnBanishedToHand playEquipmentToSource takeEquipmentToSource recycleToPlayTagged peekThenReveal playFromHand takeFreeHandPlay placeFreeHandPlay returnThenPlayWeaker revealTopsLowestDraws trimFacedown playTrashTarget gainXP addEnergyToEach swapMight swapLocations mutualDamage readyRunes drawPerBattlefield restrictPlayer seeFacedown restrictMovement scaleDamage preventDamage heal exhaust discountNextCard lookAtTop recycleFromHand takeRecycled reveal discard takeDiscarded burn predict takePredicted orderPredicted recycleFromOpponentHand takeRevealed attachSelf equipChosen disempower forEachPlayer forEachPlayerRest raiseVictoryScore detach channel burnOutPoint scorePoint empowerSelf empower banishThenPlay recycleRevealed returnFromTrash takeFromTrash playFromTrash takeTrashPlay placeTrashPlay".split(
    " ",
  ),
);

// ---- the engine, instrumented ---------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-ops2-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
{
  const path = join(tmp, "abilities.ts");
  const text = readFileSync(path, "utf8");
  const re = /^function executeEffect\(/m;
  if (!re.test(text)) throw new Error("abilities.ts: no function executeEffect");
  writeFileSync(
    path,
    text.replace(re, "function __orig_executeEffect(") +
      `\nexport function executeEffect(...a: any[]): any { return (globalThis as any).__rbRec(a, () => (__orig_executeEffect as any)(...a)); }\n`,
  );
}

// ---- recording ------------------------------------------------------------------------
let base: Json = undefined; // the state the current golden scenario started from
interface Kept {
  op: string;
  size: number;
  base: Json;
  args: Json[];
  result: Json;
  threw?: string;
}
const buckets = new Map<string, Kept[]>();
const calls: Record<string, number> = {};

const isState = (v: Json) => v !== null && typeof v === "object" && "turnOrder" in v && "permanents" in v && "chain" in v;
const sizeOf = (state: Json) => Object.keys(state.cards).length + 2 * Object.keys(state.permanents).length + state.chain.length;

/** What a call did, roughly: one signature per thing worth seeing again. */
function features(state: Json, effect: Json, context: Json, r: Json, threw?: string): string[] {
  const op = effect.op;
  if (threw !== undefined) return [`${op}|threw:${threw}`];
  const opts = Object.keys(effect)
    .filter((k) => k !== "op" && effect[k] !== undefined)
    .sort()
    .map((k) => (typeof effect[k] === "string" || typeof effect[k] === "boolean" ? `${k}=${effect[k]}` : k))
    .join(",");
  const events = [...new Set(r.events.map((e: Json) => e.type))].sort().join(",");
  const prompt = r.pause?.decision.prompt.kind ?? "-";
  const answer = context.answer === undefined ? "absent" : context.answer.length === 0 ? "empty" : context.answer.includes("none") ? "none" : "given";
  const fields = r.state === state ? "same" : Object.keys(r.state).filter((k) => r.state[k] !== state[k]).sort().join(",");
  const mayFund = r.pause?.decision.prompt.mayFund === true ? "fund" : "";
  return [`${op}|opts:${opts}`, `${op}|did:${events}|${prompt}${mayFund}`, `${op}|answer:${answer}|fields:${fields}`];
}

function keep(sig: string, kept: Kept): void {
  const list = buckets.get(sig) ?? [];
  if (list.length < KEEP || list.some((k) => k.size > kept.size)) {
    list.push(kept);
    list.sort((x, y) => x.size - y.size);
    if (list.length > KEEP) list.pop();
    buckets.set(sig, list);
  }
}

(globalThis as any).__rbRec = (a: Json[], run: () => Json): Json => {
  let result: Json;
  let threw: string | undefined;
  try {
    result = run();
  } catch (error) {
    threw = (error as Error).message;
  }
  const op = a[1].op;
  if (OPS.has(op)) {
    calls[op] = (calls[op] ?? 0) + 1;
    if (base !== undefined) {
      const kept: Kept = { op, size: sizeOf(a[0]) + sizeOf(base), base, args: a, result, ...(threw !== undefined ? { threw } : {}) };
      for (const sig of features(a[0], a[1], a[2], result, threw)) keep(sig, kept);
    }
  }
  if (threw !== undefined) throw new Error(threw);
  return result;
};

const actions: Json = await import(pathToFileURL(join(tmp, "actions.ts")).href);
const abilities: Json = await import(pathToFileURL(join(tmp, "abilities.ts")).href);

// ---- replaying the golden scenarios ---------------------------------------------------
/** Cards of a player that are in no zone the hand-made calls care about: their deck, hand and trash. */
const spare = (state: Json, seat: Json): string[] => [...seat.mainDeck, ...seat.hand, ...seat.trash].filter((id: string) => state.cards[id] !== undefined);
/** A state the hand-made calls can use: two opposing units, two battlefields, and enough cards to deal out. */
function isRich(state: Json): boolean {
  const [p, q] = state.turnOrder;
  if (q === undefined || state.battlefieldOrder.length < 2) return false;
  const type = (id: string) => state.cards[id]?.type;
  const units = Object.values(state.permanents).filter((u: Json) => type(u.cardId) === "unit") as Json[];
  return (
    units.some((u) => u.controller === p) &&
    units.some((u) => u.controller === q) &&
    spare(state, state.players[p]).length >= 8 &&
    spare(state, state.players[p]).filter((id) => type(id) === "unit").length >= 2 &&
    spare(state, state.players[q]).length >= 3
  );
}
let replayed = 0;
let rich: Json = undefined;
let someGear: Json = undefined;
let someLegend: Json = undefined;
for (const file of readdirSync(goldenDir).sort()) {
  if (!file.endsWith(".jsonl")) continue;
  const states = new Map<string, string>();
  for (const text of readFileSync(join(goldenDir, file), "utf8").split("\n")) {
    if (text === "") continue;
    if (text.startsWith('{"type":"state"')) {
      const line = JSON.parse(text);
      states.set(line.h, JSON.stringify(line.state));
      continue;
    }
    const test = JSON.parse(text);
    for (const scenario of test.scenarios) {
      const json = states.get(scenario.initial);
      if (json === undefined || scenario.recorderError !== undefined) continue;
      let state = JSON.parse(json);
      base = state;
      if (isRich(state) && (rich === undefined || sizeOf(state) < sizeOf(rich))) rich = state;
      for (const card of Object.values(state.cards) as Json[]) {
        if (someGear === undefined && card.type === "gear") someGear = card;
        if (someLegend === undefined && card.type === "legend") someLegend = card;
      }
      for (const step of scenario.steps) {
        if (step.action === undefined) continue;
        try {
          const res = actions.applyAction(state, step.action);
          if (res.ok) state = res.state;
        } catch {
          // recorded as a throw in the scenario; the state stands
        }
      }
      base = undefined;
      replayed += 1;
    }
  }
}
const goldenCalls: Record<string, number> = { ...calls };

// ---- hand-made calls ------------------------------------------------------------------
if (rich === undefined) throw new Error("no golden state has the board the hand-made calls need");

const handMade: Kept[] = [];
const gaps: Kept[] = [];
{
  // Deal the spare cards out: a unit and three more in hand, a unit in the trash, the rest in the deck.
  const [p, q] = rich.turnOrder as string[];
  const type = (id: string) => rich.cards[id]?.type;
  const mine = spare(rich, rich.players[p]);
  const firstUnit = mine.find((id) => type(id) === "unit")!;
  const trashUnit = mine.find((id) => type(id) === "unit" && id !== firstUnit)!;
  const others = mine.filter((id) => id !== firstUnit && id !== trashUnit);
  const hisCards = spare(rich, rich.players[q]);
  const legendId = rich.players[p].legend ?? someLegend.id;
  const state: Json = {
    ...rich,
    cards: { ...rich.cards, ...(rich.players[p].legend ? {} : { [someLegend.id]: someLegend }), [someGear.id]: someGear },
    players: {
      ...rich.players,
      [p]: { ...rich.players[p], legend: legendId, hand: [firstUnit, ...others.slice(0, 2)], trash: [trashUnit], mainDeck: others.slice(2) },
      [q]: { ...rich.players[q], hand: hisCards.slice(0, 2), trash: [], mainDeck: hisCards.slice(2) },
    },
  };
  const seat = state.players[p];
  const theirs = state.players[q];
  const units = Object.values(state.permanents).filter((u: Json) => type(u.cardId) === "unit") as Json[];
  const u0 = units.find((u) => u.controller === p).cardId;
  const u1 = units.find((u) => u.controller === q).cardId;
  const hu = seat.hand.find((id: string) => type(id) === "unit");
  const h0 = seat.hand[0];
  const tu = seat.trash.find((id: string) => type(id) === "unit");
  const d0 = seat.mainDeck[0];
  const d1 = seat.mainDeck[1];
  const [bf0, bf1] = state.battlefieldOrder as string[];
  const legend = seat.legend;
  const gearId = someGear.id;
  /** `state` with the turn player's seat or a permanent changed. */
  const withSeat = (id: string, change: Json) => ({ ...state, players: { ...state.players, [id]: { ...state.players[id], ...change } } });
  const withPermanent = (id: string, change: Json) => ({ ...state, permanents: { ...state.permanents, [id]: { ...state.permanents[id], ...change } } });
  const atBattlefield = withPermanent(u1, { location: { kind: "battlefield", id: bf0 } });
  const emptyZones = withSeat(p, { mainDeck: [], trash: [] });
  const noDeck = withSeat(p, { mainDeck: [] });
  const banishedCard = withSeat(p, { banished: [h0], hand: seat.hand.slice(1) });
  const damaged = withPermanent(u0, { damage: 2, damagedBy: [q], damagedThisTurn: true });
  const exhausted = withPermanent(u0, { exhausted: true });
  const empowered = withPermanent(u0, { empowered: true });
  const empoweredTwice = withPermanent(u0, { empowered: true, empowerCount: 2 });
  const noHand = withSeat(p, { hand: [] });
  const revealedTop = { ...state, revealed: [d1, d0, "not-in-deck"] };
  const scored = { ...state, victoryScoreBonus: 2 };
  const mixedTrash = withSeat(p, { trash: [tu, gearId] });
  const heldBoth = { ...state, battlefields: { ...state.battlefields, [bf0]: { ...state.battlefields[bf0], controller: p }, [bf1]: { ...state.battlefields[bf1], controller: p } } };
  // More than two permanents, so a removal that reorders the record shows (`swap_remove` for `shift_remove`).
  const [x1, x2] = seat.mainDeck.slice(-2);
  const crowd = { ...state, permanents: { ...state.permanents, [x1]: { ...state.permanents[u0], cardId: x1 }, [x2]: { ...state.permanents[u1], cardId: x2 } } };
  const crowdToken = { ...crowd, cards: { ...crowd.cards, [u0]: { ...crowd.cards[u0], isToken: true } } };
  // Gear already attached with a copy noted: attaching elsewhere drops the note.
  const gearAt = (id: string, change: Json = {}) => ({ cardId: id, controller: p, exhausted: false, location: { kind: "base", player: p }, damage: 0, ...change });
  const linkedGear = { ...state, permanents: { ...state.permanents, [gearId]: gearAt(gearId, { attachedTo: u1, linkedCopy: { host: u1, of: u1 } }) } };
  const looseGear = { ...state, permanents: { ...state.permanents, [gearId]: gearAt(gearId) } };
  // Shady Spectacles asks for its copy as it attaches. Plenty in the pool, so the question is the only pause.
  const spectacles = (JSON.parse(readFileSync(cardsFile, "utf8")).cards as Json[]).find((card) => card.id === "shady-spectacles");
  const specId = spectacles.id;
  const rich0 = { ...state, cards: { ...state.cards, [specId]: spectacles }, players: { ...state.players, [p]: { ...seat, runePool: { buckets: [{ energy: 9, power: {}, universalPower: 9 }] } } } };
  const specOnBoard = { ...rich0, permanents: { ...rich0.permanents, [specId]: gearAt(specId) } };
  const specInHand = { ...rich0, players: { ...rich0.players, [p]: { ...rich0.players[p], hand: [...rich0.players[p].hand, specId] } } };
  const ctx = (targets: string[] = [], rest: Json = {}) => ({ controller: p, sourceId: u0, targets, ...rest });
  const N = "none";
  const calls: [Json, Json, Json?][] = [
    [{ op: "returnBanishedToHand", targetIndex: 0 }, ctx()],
    [{ op: "returnBanishedToHand", targetIndex: 0 }, ctx([u0])],
    [{ op: "returnBanishedToHand", targetIndex: 0 }, ctx([h0]), banishedCard],
    [{ op: "playEquipmentToSource", maxEnergy: 99 }, ctx([], { sourceId: "not-here" })],
    [{ op: "playEquipmentToSource", maxEnergy: 99 }, ctx()],
    [{ op: "takeEquipmentToSource", legal: [h0] }, ctx()],
    [{ op: "takeEquipmentToSource", legal: [h0] }, ctx([], { answer: [d0] })],
    [{ op: "takeEquipmentToSource", legal: [d0] }, ctx([], { answer: [d0] })],
    [{ op: "recycleToPlayTagged", targetIndex: 0, tag: "Mech" }, ctx()],
    [{ op: "recycleToPlayTagged", targetIndex: 0, tag: "Mech" }, ctx([u0])],
    [{ op: "recycleToPlayTagged", targetIndex: 0, tag: (state.cards[tu].tags ?? ["Mech"])[0] ?? "Mech" }, ctx([u1])],
    [{ op: "peekThenReveal", player: p, top: d0, then: { op: "reveal", from: "mainDeck", count: 1 } }, ctx([], { answer: [d0] })],
    [{ op: "peekThenReveal", player: p, top: d0, then: { op: "reveal", from: "mainDeck", count: 1 } }, ctx([], { answer: [N] })],
    [{ op: "peekThenReveal", player: p, top: d1, then: { op: "reveal", from: "hand" } }, ctx([], { answer: [d1] })],
    [{ op: "playFromHand" }, ctx()],
    [{ op: "playFromHand", optional: true, ignore: "energy" }, ctx()],
    [{ op: "playFromHand", ignore: "all", belowMight: 2, anywhere: true }, ctx()],
    [{ op: "playFromHand", belowMight: -5 }, ctx()],
    [{ op: "playFromHand" }, ctx(), noHand],
    [{ op: "takeFreeHandPlay", legal: [hu] }, ctx()],
    [{ op: "takeFreeHandPlay", legal: [hu] }, ctx([], { answer: [N] })],
    [{ op: "takeFreeHandPlay", legal: [d0] }, ctx([], { answer: [d0] })],
    [{ op: "takeFreeHandPlay", legal: [hu], ignore: "all" }, ctx([], { answer: [hu] })],
    [{ op: "takeFreeHandPlay", legal: [hu], ignore: "all", anywhere: true }, ctx([], { answer: [hu] })],
    [{ op: "takeFreeHandPlay", legal: [hu], ignore: "all", anywhere: true }, ctx([], { answer: [hu] }), heldBoth],
    [{ op: "placeFreeHandPlay", cardId: hu, legal: [p, bf0], ignore: "all" }, ctx()],
    [{ op: "placeFreeHandPlay", cardId: hu, legal: [p, bf0], ignore: "all" }, ctx([], { answer: [bf1] })],
    [{ op: "placeFreeHandPlay", cardId: d0, legal: [p, bf0], ignore: "all" }, ctx([], { answer: [p] })],
    [{ op: "placeFreeHandPlay", cardId: hu, legal: ["x"], ignore: "all" }, ctx([], { answer: ["x"] })],
    [{ op: "placeFreeHandPlay", cardId: hu, legal: [p, bf0], ignore: "all" }, ctx([], { answer: [p] })],
    [{ op: "placeFreeHandPlay", cardId: hu, legal: [p, bf0], ignore: "all" }, ctx([], { answer: [bf0] })],
    [{ op: "placeFreeHandPlay", cardId: hu, legal: [p, bf0] }, ctx([], { answer: [p] })],
    [{ op: "returnThenPlayWeaker", targetIndex: 0 }, ctx()],
    [{ op: "returnThenPlayWeaker", targetIndex: 0 }, ctx([u0])],
    [{ op: "revealTopsLowestDraws" }, ctx()],
    [{ op: "revealTopsLowestDraws" }, ctx([], { controller: q })],
    [{ op: "revealTopsLowestDraws" }, ctx(), noDeck],
    [{ op: "trimFacedown", battlefieldId: bf0, count: 1 }, ctx()],
    [{ op: "playTrashTarget", targetIndex: 0 }, ctx()],
    [{ op: "playTrashTarget", targetIndex: 0 }, ctx([h0])],
    [{ op: "playTrashTarget", targetIndex: 0, ignore: "all" }, ctx([tu])],
    [{ op: "gainXP", amount: 2 }, ctx()],
    [{ op: "gainXP", amount: 0 }, ctx()],
    [{ op: "gainXP", amount: -1 }, ctx()],
    [{ op: "gainXP", amount: 2, perFriendlyUnit: true }, ctx()],
    [{ op: "addEnergyToEach", amount: 1 }, ctx()],
    [{ op: "swapMight", duration: "thisTurn", targetIndex: 0, otherIndex: 1 }, ctx()],
    [{ op: "swapMight", duration: "thisTurn", targetIndex: 0, otherIndex: 1 }, ctx([u0, u0])],
    [{ op: "swapMight", duration: "thisTurn", targetIndex: 0, otherIndex: 1 }, ctx([u0, u1])],
    [{ op: "swapMight", duration: "permanent", targetIndex: 1, otherIndex: 0 }, ctx([u0, u1])],
    [{ op: "swapMight", duration: "thisTurn", targetIndex: 0, otherIndex: 1 }, ctx([u0, "not-here"])],
    [{ op: "swapLocations", targetIndex: 0 }, ctx()],
    [{ op: "swapLocations", targetIndex: 0 }, ctx([u1])],
    [{ op: "swapLocations", targetIndex: 0 }, ctx([u1]), atBattlefield],
    [{ op: "swapLocations", targetIndex: 0, otherIndex: 1 }, ctx([u0, u1]), atBattlefield],
    [{ op: "swapLocations", targetIndex: 0, otherIndex: 1 }, ctx(["not-here", u1])],
    [{ op: "swapLocations", targetIndex: 0 }, ctx(["not-here"])],
    [{ op: "mutualDamage", targetIndex: 0, otherIndex: 1 }, ctx([u0, u1])],
    [{ op: "mutualDamage", targetIndex: 0, otherIndex: 1 }, ctx([u0, u0])],
    [{ op: "mutualDamage", targetIndex: 0, otherIndex: 1 }, ctx()],
    [{ op: "mutualDamage", targetIndex: 0, otherIndex: 1, withSource: true }, ctx([u1])],
    [{ op: "mutualDamage", targetIndex: 0, otherIndex: 1, withSource: true }, ctx([u0])],
    [{ op: "readyRunes", count: 0 }, ctx()],
    [{ op: "readyRunes", count: 2 }, ctx()],
    [{ op: "readyRunes", count: -1 }, ctx()],
    [{ op: "drawPerBattlefield" }, ctx()],
    [{ op: "drawPerBattlefield", excludeSource: true }, ctx([], { sourceId: bf0 }), heldBoth],
    [{ op: "drawPerBattlefield" }, ctx(), heldBoth],
    [{ op: "restrictPlayer", restriction: { what: "play" }, duration: "thisTurn", targetIndex: 0 }, ctx([q])],
    [{ op: "restrictPlayer", restriction: { what: "play" }, duration: "thisTurn", targetIndex: 0 }, ctx([u0])],
    [{ op: "restrictPlayer", restriction: { what: "score" }, duration: "permanent", targetIndex: 0 }, ctx()],
    [{ op: "restrictPlayer", restriction: { what: "play" }, duration: "thisTurn", targetIndex: 0, spellController: true }, ctx([h0])],
    [{ op: "seeFacedown", duration: "thisTurn" }, ctx()],
    [{ op: "seeFacedown", duration: "thisTurn", targetIndex: 0 }, ctx([q])],
    [{ op: "seeFacedown", duration: "thisTurn", targetIndex: 0 }, ctx([u0])],
    [{ op: "restrictMovement", duration: "thisTurn", targetIndex: 0 }, ctx()],
    [{ op: "restrictMovement", duration: "thisCombat", targetIndex: 0 }, ctx([u0])],
    [{ op: "restrictMovement", duration: "thisTurn", targetIndex: 0 }, ctx(["not-here"])],
    [{ op: "scaleDamage", targetIndex: 0, factor: 2, duration: "thisTurn" }, ctx([u0])],
    [{ op: "scaleDamage", targetIndex: 0, factor: 2, duration: "thisTurn" }, ctx()],
    [{ op: "preventDamage", amount: 2, from: "any", duration: "thisTurn" }, ctx()],
    [{ op: "preventDamage", amount: "all", from: "spellOrAbility", duration: "thisCombat", targetIndex: 0, once: true }, ctx([u0])],
    [{ op: "preventDamage", amount: 1, from: "any", duration: "thisTurn", targetIndex: 0 }, ctx()],
    [{ op: "heal", targetIndex: 0 }, ctx()],
    [{ op: "heal", targetIndex: 0 }, ctx([u0]), withPermanent(u0, { damage: 0 })],
    [{ op: "heal", targetIndex: 0 }, ctx([u0]), damaged],
    [{ op: "exhaust", targetIndex: 0 }, ctx()],
    [{ op: "exhaust", targetIndex: 0 }, ctx([u0]), withPermanent(u0, { exhausted: false })],
    [{ op: "exhaust", targetIndex: 0 }, ctx([u0]), exhausted],
    [{ op: "discountNextCard", reduce: { energy: 1, power: {}, anyPower: 0 } }, ctx()],
    [{ op: "discountNextCard", reduce: { energy: 0, power: {}, anyPower: 1 }, cardType: "unit" }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1 }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, optional: true, rest: "trash" }, ctx()],
    [{ op: "lookAtTop", count: 1, keep: 1 }, ctx()],
    [{ op: "lookAtTop", count: 1, keep: 1, optional: true }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 3 }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, onlyType: "unit" }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, onlyType: "gear", orType: "spell" }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, minEnergy: 3 }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, minEnergy: 99 }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, maxEnergy: 1 }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1, maxPower: 0 }, ctx()],
    [{ op: "lookAtTop", count: 0, keep: 1 }, ctx()],
    [{ op: "lookAtTop", count: -1, keep: 1 }, ctx()],
    [{ op: "lookAtTop", count: 3, keep: 1 }, ctx(), noDeck],
    [{ op: "recycleFromHand", count: 1 }, ctx()],
    [{ op: "recycleFromHand", count: 99 }, ctx()],
    [{ op: "recycleFromHand", count: 0 }, ctx()],
    [{ op: "recycleFromHand", count: 1 }, ctx(), noHand],
    [{ op: "takeRecycled", from: [h0] }, ctx([], { answer: [h0, d0] })],
    [{ op: "takeRecycled", from: [h0] }, ctx()],
    [{ op: "reveal", from: "hand" }, ctx()],
    [{ op: "reveal", from: "hand", count: 1, targetIndex: 0 }, ctx([q])],
    [{ op: "reveal", from: "mainDeck", count: 2 }, ctx()],
    [{ op: "reveal", from: "mainDeck", count: 0 }, ctx()],
    [{ op: "reveal", from: "mainDeck" }, ctx(), withSeat(p, { mainDeck: [d0, d1] })],
    [{ op: "reveal", from: "hand", targetIndex: 0 }, ctx([u0])],
    [{ op: "reveal", from: "hand", targetIndex: 3 }, ctx([q])],
    [{ op: "discard", count: 1 }, ctx()],
    [{ op: "discard", count: 99 }, ctx()],
    [{ op: "discard", count: 1, targetIndex: 0 }, ctx([q])],
    [{ op: "discard", count: 1, targetIndex: 0 }, ctx([u0])],
    [{ op: "discard", count: 1 }, ctx(), noHand],
    [{ op: "takeDiscarded", player: q, from: [theirs.hand[0]] }, ctx([], { answer: [theirs.hand[0], h0] })],
    [{ op: "takeDiscarded", player: p, from: [h0] }, ctx()],
    [{ op: "burn", count: 2 }, ctx()],
    [{ op: "burn", count: 2, targetIndex: 0 }, ctx([q])],
    [{ op: "burn", count: 2, targetIndex: 0 }, ctx([u0])],
    [{ op: "burn", count: 2 }, ctx(), noDeck],
    [{ op: "burn", count: 2 }, ctx(), emptyZones],
    [{ op: "burn", count: 99 }, ctx(), withSeat(p, { mainDeck: [d0], trash: [] })],
    [{ op: "predict", count: 1 }, ctx()],
    [{ op: "predict", count: 3 }, ctx()],
    [{ op: "predict", count: 0 }, ctx()],
    [{ op: "predict", count: 2 }, ctx(), noDeck],
    [{ op: "takePredicted", revealed: [d0, d1] }, ctx()],
    [{ op: "takePredicted", revealed: [d0, d1] }, ctx([], { answer: [d0] })],
    [{ op: "takePredicted", revealed: [d0, d1] }, ctx([], { answer: [d0, d1] })],
    [{ op: "takePredicted", revealed: [d0, d1] }, ctx([], { answer: [N] })],
    [{ op: "orderPredicted", cards: [d0, d1] }, ctx([], { answer: [d1, d0] })],
    [{ op: "orderPredicted", cards: [d0, d1] }, ctx([], { answer: [d1] })],
    [{ op: "orderPredicted", cards: [d0, d1] }, ctx([], { answer: [d1, h0] })],
    [{ op: "orderPredicted", cards: [d0, d1] }, ctx()],
    [{ op: "recycleFromOpponentHand" }, ctx()],
    [{ op: "recycleFromOpponentHand", exclude: "unit" }, ctx()],
    [{ op: "recycleFromOpponentHand", domain: "fury" }, ctx()],
    [{ op: "recycleFromOpponentHand", playerIndex: 0 }, ctx([q])],
    [{ op: "recycleFromOpponentHand", playerIndex: 0 }, ctx([u0])],
    [{ op: "recycleFromOpponentHand" }, ctx(), withSeat(q, { hand: [] })],
    [{ op: "recycleFromOpponentHand" }, ctx(), withSeat(q, { hand: [theirs.hand[0]] })],
    [{ op: "takeRevealed", from: "mainDeck", revealed: [d0, d1] }, ctx([], { answer: [d1] })],
    [{ op: "takeRevealed", from: "mainDeck", revealed: [d0, d1] }, ctx([], { answer: [N] })],
    [{ op: "takeRevealed", from: "mainDeck", revealed: [d0, d1], rest: "trash" }, ctx([], { answer: [d1] })],
    [{ op: "takeRevealed", from: "mainDeck", revealed: [d0, d1], rest: "trash" }, ctx([], { answer: [N] })],
    [{ op: "takeRevealed", from: "mainDeck", revealed: [d0], thenIfTagged: { tags: state.cards[d0].tags ?? ["no-such-tag"], effect: { op: "gainXP", amount: 1 } } }, ctx([], { answer: [d0] })],
    [{ op: "takeRevealed", from: "mainDeck", revealed: [d0], thenIfTagged: { tags: ["no-such-tag"], effect: { op: "gainXP", amount: 1 } } }, ctx([], { answer: [d0] })],
    [{ op: "takeRevealed", from: "opponentHand", revealed: [theirs.hand[0]], player: q }, ctx([], { answer: [theirs.hand[0]] })],
    [{ op: "takeRevealed", from: "opponentHand", revealed: [theirs.hand[0]] }, ctx([], { answer: [theirs.hand[0]] })],
    [{ op: "takeRevealed", from: "opponentHand", revealed: [] }, ctx()],
    [{ op: "attachSelf", targetIndex: 0 }, ctx()],
    [{ op: "attachSelf", targetIndex: 0 }, ctx(["not-here"])],
    [{ op: "attachSelf", targetIndex: 0 }, ctx([u1])],
    [{ op: "equipChosen", targetIndex: 0, reduce: { energy: 0, power: {}, anyPower: 1 } }, ctx()],
    [{ op: "equipChosen", targetIndex: 0, reduce: { energy: 0, power: {}, anyPower: 1 } }, ctx([u1])],
    [{ op: "equipChosen", targetIndex: 0, reduce: { energy: 0, power: {}, anyPower: 1 } }, ctx(["not-here"])],
    [{ op: "disempower" }, ctx()],
    [{ op: "disempower" }, ctx(), empowered],
    [{ op: "disempower" }, ctx(), empoweredTwice],
    [{ op: "disempower", targetIndex: 0 }, ctx()],
    [{ op: "disempower", targetIndex: 0 }, ctx([legend])],
    [{ op: "disempower", targetIndex: 0 }, ctx([legend]), withSeat(p, { legendEmpowered: true })],
    [{ op: "forEachPlayer", who: "each", each: { op: "gainXP", amount: 1 } }, ctx()],
    [{ op: "forEachPlayer", who: "each", startNext: true, each: { op: "gainXP", amount: 1 } }, ctx()],
    [{ op: "forEachPlayer", who: "eachOpponent", each: { op: "gainXP", amount: 1 } }, ctx([u0])],
    [{ op: "forEachPlayer", who: "eachOpponent", startNext: true, each: { op: "gainXP", amount: 1 } }, ctx()],
    [{ op: "forEachPlayerRest", each: { op: "gainXP", amount: 1 }, players: [q, p], baseTargets: 0 }, ctx()],
    [{ op: "forEachPlayerRest", each: { op: "gainXP", amount: 1 }, players: [], baseTargets: 0 }, ctx()],
    [{ op: "raiseVictoryScore", by: 1 }, ctx()],
    [{ op: "raiseVictoryScore", by: 3 }, ctx(), scored],
    [{ op: "raiseVictoryScore", by: 0 }, ctx()],
    [{ op: "detach", targetIndex: 0 }, ctx()],
    [{ op: "detach", targetIndex: 0 }, ctx([u0])],
    [{ op: "detach", targetIndex: 0 }, ctx([u0]), withPermanent(u0, { attachedTo: u1 })],
    [{ op: "channel", count: 1 }, ctx()],
    [{ op: "channel", count: 1, exhausted: true }, ctx()],
    [{ op: "channel", count: 1, player: q }, ctx()],
    [{ op: "channel", count: 1, targetIndex: 0 }, ctx([q])],
    [{ op: "channel", count: 1, targetIndex: 0 }, ctx()],
    [{ op: "channel", count: 1, targetIndex: 0 }, ctx([u0])],
    [{ op: "channel", count: 1, ownerOfTarget: 0 }, ctx([theirs.hand[0]])],
    [{ op: "channel", count: 1, ownerOfTarget: 0 }, ctx([u1])],
    [{ op: "channel", count: 1, ownerOfTarget: 0, player: q }, ctx(["not-here"])],
    [{ op: "channel", count: 99, ifShort: { op: "gainXP", amount: 1 } }, ctx()],
    [{ op: "channel", count: 99 }, ctx()],
    [{ op: "channel", count: 0, ifShort: { op: "gainXP", amount: 1 } }, ctx()],
    [{ op: "burnOutPoint" }, ctx()],
    [{ op: "burnOutPoint" }, ctx([], { answer: [q] })],
    [{ op: "burnOutPoint" }, ctx([], { answer: ["p4"] })],
    [{ op: "scorePoint", amount: 2 }, ctx()],
    [{ op: "scorePoint", amount: 1, targetIndex: 0 }, ctx([q])],
    [{ op: "scorePoint", amount: 1, targetIndex: 0 }, ctx([u0])],
    [{ op: "empowerSelf" }, ctx()],
    [{ op: "empowerSelf" }, ctx(), empowered],
    [{ op: "empowerSelf", upTo: 3 }, ctx()],
    [{ op: "empowerSelf", upTo: 3 }, ctx(), empowered],
    [{ op: "empowerSelf", upTo: 3 }, ctx(), empoweredTwice],
    [{ op: "empowerSelf", upTo: 2 }, ctx(), empoweredTwice],
    [{ op: "empowerSelf" }, ctx([], { sourceId: "not-here" })],
    [{ op: "empowerSelf" }, ctx([], { sourceId: legend })],
    [{ op: "empowerSelf" }, ctx([], { sourceId: legend }), withSeat(p, { legendEmpowered: true })],
    [{ op: "empower", targetIndex: 0 }, ctx()],
    [{ op: "empower", targetIndex: 0 }, ctx([u1])],
    [{ op: "empower", targetIndex: 0 }, ctx([u0]), empowered],
    [{ op: "empower", targetIndex: 0 }, ctx([legend])],
    [{ op: "empower", targetIndex: 0 }, ctx([legend]), withSeat(p, { legendEmpowered: true })],
    [{ op: "banishThenPlay", targetIndex: 0 }, ctx()],
    [{ op: "banishThenPlay", targetIndex: 0, destinationIndex: 1 }, ctx([u0])],
    [{ op: "banishThenPlay", targetIndex: 0, destinationIndex: 1 }, ctx([u0, "not-here"])],
    [{ op: "banishThenPlay", targetIndex: 0, destinationIndex: 1 }, ctx([u0, bf0])],
    [{ op: "banishThenPlay", targetIndex: 0, toBase: true }, ctx([u0])],
    [{ op: "banishThenPlay", targetIndex: 0 }, ctx([u1]), atBattlefield],
    [{ op: "recycleRevealed" }, ctx()],
    [{ op: "recycleRevealed" }, ctx(), revealedTop],
    [{ op: "returnFromTrash", count: 1 }, ctx()],
    [{ op: "returnFromTrash", count: 0 }, ctx()],
    [{ op: "returnFromTrash", count: 99 }, ctx()],
    [{ op: "returnFromTrash", count: 1, upTo: true }, ctx()],
    [{ op: "returnFromTrash", count: 1, cardType: "unit", anyTrash: true }, ctx()],
    [{ op: "returnFromTrash", count: 1, keyword: "hidden" }, ctx()],
    [{ op: "returnFromTrash", count: 1, tags: ["no-such-tag"] }, ctx()],
    [{ op: "takeFromTrash", count: 1 }, ctx([], { answer: [tu] })],
    [{ op: "takeFromTrash", count: 2 }, ctx([], { answer: [tu] })],
    [{ op: "takeFromTrash", count: 2, upTo: true }, ctx([], { answer: [N] })],
    [{ op: "takeFromTrash", count: 2 }, ctx()],
    [{ op: "playFromTrash" }, ctx()],
    [{ op: "playFromTrash", ignore: "all" }, ctx()],
    [{ op: "playFromTrash", ignore: "all", upTo: true, count: 3 }, ctx()],
    [{ op: "playFromTrash", ignore: "energy", maxEnergy: 0, toBase: true }, ctx()],
    [{ op: "playFromTrash", maxPower: 0, orType: "gear" }, ctx()],
    [{ op: "playFromTrash" }, ctx(), withSeat(p, { trash: [] })],
    [{ op: "takeTrashPlay", legal: [tu] }, ctx()],
    [{ op: "takeTrashPlay", legal: [tu] }, ctx([], { answer: [N] })],
    [{ op: "takeTrashPlay", legal: [h0] }, ctx([], { answer: [h0] })],
    [{ op: "takeTrashPlay", legal: [tu], ignore: "all", toBase: true, reduceEnergy: 1 }, ctx([], { answer: [tu] })],
    [{ op: "takeTrashPlay", legal: [tu], ignore: "all" }, ctx([], { answer: [tu] })],
    [{ op: "takeTrashPlay", legal: [tu], ignore: "all" }, ctx([], { answer: [tu] }), heldBoth],
    [{ op: "takeTrashPlay", legal: [tu], ignore: "all", then: { op: "gainXP", amount: 1 } }, ctx([], { answer: [tu] })],
    [{ op: "placeTrashPlay", cardId: tu, legal: [p, bf0], ignore: "all" }, ctx()],
    [{ op: "placeTrashPlay", cardId: tu, legal: [p, bf0], ignore: "all" }, ctx([], { answer: [bf1] })],
    [{ op: "placeTrashPlay", cardId: h0, legal: [p, bf0], ignore: "all" }, ctx([], { answer: [p] })],
    [{ op: "placeTrashPlay", cardId: tu, legal: ["x"], ignore: "all" }, ctx([], { answer: ["x"] })],
    [{ op: "placeTrashPlay", cardId: tu, legal: [p, bf0], ignore: "all", reduceEnergy: 1 }, ctx([], { answer: [p] })],
    [{ op: "recycleToPlayTagged", targetIndex: 0, tag: "Mech" }, ctx([u0]), crowd],
    [{ op: "recycleToPlayTagged", targetIndex: 0, tag: "Mech" }, ctx([u0]), crowdToken],
    [{ op: "banishThenPlay", targetIndex: 0, toBase: true }, ctx([u0]), crowd],
    [{ op: "banishThenPlay", targetIndex: 0, toBase: true }, ctx([u0]), crowdToken],
    [{ op: "attachSelf", targetIndex: 0 }, ctx([u0], { sourceId: gearId }), linkedGear],
    [{ op: "attachSelf", targetIndex: 0 }, ctx([u1], { sourceId: gearId }), linkedGear],
    [{ op: "attachSelf", targetIndex: 0 }, ctx([u0], { sourceId: gearId }), looseGear],
    [{ op: "detach", targetIndex: 0 }, ctx([gearId]), linkedGear],
    [{ op: "attachSelf", targetIndex: 0 }, ctx([u0], { sourceId: specId, answer: ["stale"] }), specOnBoard],
    [{ op: "equipChosen", targetIndex: 0, reduce: { energy: 0, power: {}, anyPower: 1 } }, ctx([specId], { answer: ["stale"] }), specOnBoard],
    [{ op: "takeEquipmentToSource", legal: [specId] }, ctx([], { answer: [specId] }), specInHand],
  ];
  const call = (list: Kept[], effect: Json, context: Json, at: Json = state) => {
    const kept: Kept = { op: effect.op, size: 0, base: state, args: [at, effect, context], result: undefined };
    try {
      kept.result = abilities.executeEffect(at, effect, context);
    } catch (error) {
      kept.threw = (error as Error).message;
    }
    list.push(kept);
  };
  for (const [effect, context, at] of calls) call(handMade, effect, context, at);

  // The generated `takeFromTrash` has no `orCardType` (port/PORT-LOG.md, ops-2).
  const guardian = { count: 1, cardType: "unit", orCardType: "gear" };
  call(gaps, { op: "returnFromTrash", ...guardian }, ctx(), mixedTrash);
  call(gaps, { op: "takeFromTrash", ...guardian }, ctx([], { answer: [gearId] }), mixedTrash);
}

// ---- encoding -------------------------------------------------------------------------
const pool: Json[] = [];
const poolIndex = new Map<string, number>();
const packCard = (card: Json): number => {
  const text = JSON.stringify(card);
  if (!poolIndex.has(text)) {
    poolIndex.set(text, pool.length);
    pool.push(JSON.parse(text));
  }
  return poolIndex.get(text)!;
};
const RECORDS = ["cards", "permanents", "players", "battlefields", "runes", "facedown", "triggeredThisTurn"];
function diff(from: Json, to: Json): Json {
  const changedFields: Json = {};
  const removed: string[] = [];
  for (const key of Object.keys(to)) {
    if (to[key] === undefined) continue;
    if (from[key] !== undefined && JSON.stringify(from[key]) === JSON.stringify(to[key])) continue;
    const a = from[key];
    const b = to[key];
    if (RECORDS.includes(key) && a !== null && typeof a === "object" && b !== null && typeof b === "object") {
      const set: Json = {};
      for (const k of Object.keys(b)) {
        if (a[k] === undefined || JSON.stringify(a[k]) !== JSON.stringify(b[k])) set[k] = key === "cards" ? packCard(b[k]) : b[k];
      }
      changedFields[key] = { $rec: { keys: Object.keys(b), set } };
    } else {
      changedFields[key] = b;
    }
  }
  for (const key of Object.keys(from)) if (from[key] !== undefined && to[key] === undefined) removed.push(key);
  return { $diff: { changed: changedFields, removed } };
}
const clean = (v: Json): Json => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

const bases: Json[] = [];
const baseIndex = new Map<Json, number>();
const baseOf = (state: Json): number => {
  if (!baseIndex.has(state)) {
    baseIndex.set(state, bases.length);
    const cards: Json = {};
    for (const [id, card] of Object.entries(state.cards)) cards[id] = packCard(card);
    bases.push(clean({ ...state, cards }));
  }
  return baseIndex.get(state)!;
};

const cases: Json[] = [];
const written = new Set<Kept>();
const encodeCase = (sig: string, kept: Kept): Json => {
  const r = kept.threw !== undefined ? { $throws: kept.threw } : clean({ ...kept.result, state: diff(kept.args[0], kept.result.state) });
  return { op: kept.op, sig, b: baseOf(kept.base), s: diff(kept.base, kept.args[0]), e: clean(kept.args[1]), c: clean(kept.args[2]), r };
};
const write = (sig: string, kept: Kept) => {
  if (written.has(kept)) return;
  written.add(kept);
  cases.push(encodeCase(sig, kept));
};
for (const [sig, list] of [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
  for (const kept of list) write(sig, kept);
}
handMade.forEach((kept, n) => write(`handmade|${n}|${JSON.stringify(kept.args[1])}`, kept));
const gapCases = gaps.map((kept, n) => encodeCase(`gap|${n}|${JSON.stringify(kept.args[1])}`, kept));

const unreached = [...OPS].filter((op) => goldenCalls[op] === undefined);
writeFileSync(outFile, JSON.stringify({ format: "ops2-oracle/1", pool, bases, cases, gaps: gapCases, goldenCalls, unreached }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const by: Record<string, number> = {};
for (const c of cases) by[c.op] = (by[c.op] ?? 0) + 1;
console.log(`${replayed} scenarios replayed, ${bases.length} bases, ${pool.length} cards, ${cases.length} cases -> ${outFile}`);
console.log("kept", by);
console.log("golden calls", goldenCalls);
console.log("no golden scenario reaches", unreached);
