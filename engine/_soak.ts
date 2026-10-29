import { applyAction } from "./src/actions.js";
import { startGame } from "./src/deck.js";
import { legalActions } from "./src/legal.js";
import { matchup } from "./src/decks/index.js";
import { checkInvariants } from "./tests/invariants.js";
import { chooseAction } from "./tests/random-play.js";
import type { GameState, PlayerId } from "./src/state.js";
function lcg(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; }; }
function whoActs(state: GameState): PlayerId { if (state.pending !== null) return state.pending.player; if (state.chain.length > 0 && state.priority !== null) return state.priority; if (state.showdown !== null) return state.showdown.focus; return state.turn.player; }
const counts: Record<string, number> = {};
const bump = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };
let wins = 0, games = 0;
for (const decks of [[7,7],[7,6],[6,7],[7,4]] as [number,number][]) for (let seed = 1; seed <= 25; seed++) {
  const st = startGame(matchup({ decks, seed })); if (!st.ok) throw new Error("setup");
  let state = st.state; const rand = lcg(seed); let steps = 0;
  while (state.winner === null && steps < 6000) {
    const actor = whoActs(state); let options = legalActions(state, actor);
    if (options.length === 0) options = legalActions(state, actor === "p1" ? "p2" : "p1");
    const a = chooseAction(state, options, rand); if (!a) { bump("STUCK"); break; }
    const before = state; const r = applyAction(state, a); if (!r.ok) { bump("ILLEGAL"); break; }
    state = r.state; steps++; checkInvariants(state, a, before);
    if (a.type === "activateAbility" && state.cards[a.sourceId]?.name === "Heart of the Tempest") bump("legendAssault");
    if (a.type === "activateAbility" && state.cards[a.sourceId]?.name === "Seal of Discord") bump("sealTap");
    for (const e of r.events) {
      if (e.type === "battlefieldCreated") bump("baronPit");
      if (e.type === "unitPlayed" && e.from === "trash") bump("unitFromTrash:" + state.cards[e.cardId]?.name);
      if (e.type === "spellPlayed" && e.from === "trash") bump("spellFromTrash:" + state.cards[e.cardId]?.name);
      if (e.type === "unitPlayed" && e.from === "facedown") bump("fromFacedown:" + state.cards[e.cardId]?.name);
      if (e.type === "empowered") bump("empowered:" + state.cards[e.cardId]?.name);
      if (e.type === "spellResolved") bump("resolved:" + state.cards[e.cardId]?.name);
      if (e.type === "abilityTriggered") bump("trig:" + state.cards[e.cardId]?.name);
      if (e.type === "abilityDeclined") bump("declined:" + state.cards[e.cardId]?.name);
      if (e.type === "burnedOut") bump("burnedOut");
    }
  }
  games++; if (state.winner) wins++; else bump("noWinner");
}
console.log(games, wins); console.log(Object.entries(counts).sort().map(([k,v]) => `${k}=${v}`).join("\n"));
