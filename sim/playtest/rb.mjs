// Tiny text client for the human-vs-bot API (see sim/playtest/PLAYTEST.md). Usage:
//   node sim/playtest/rb.mjs new <botSpec> <seat> <myDeck> <botDeck> [battlefield]  |  node rb.mjs m <i|label> [<i|label> ...]  |  v  |  log [n]
// <botSpec> "net:<checkpoint.pt>" is the trained play network, "net+search:sims=256,worlds=16@<checkpoint.pt>" the same with play-time search (PLAYTEST.md section 7).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { pickMove } from "./pick.mjs";
import { facedownText, handText, unitText } from "./board.mjs";
// RB_SLOT lets several games run side by side, each with its own id file.
const BASE = `http://127.0.0.1:${process.env.RB_PORT ?? 5288}`;
// Game ids live under runs/ (gitignored), one file per slot.
const ID_DIR = new URL("../../runs/playtest/", import.meta.url);
if (!existsSync(ID_DIR)) mkdirSync(ID_DIR, { recursive: true });
const ID_FILE = new URL(process.env.RB_SLOT ? `./game-id-${process.env.RB_SLOT}.txt` : "./game-id.txt", ID_DIR);
const [cmd, a1, a2, a3, a4, a5] = process.argv.slice(2);
const rest = process.argv.slice(3);
const post = async (p, body) => (await fetch(BASE + p, { method: "POST", body: JSON.stringify(body ?? {}) })).json();
// Two players (LLM vs LLM): botSpec "human" seats a second person, who runs
//   node rb.mjs join <gameId> <p1|p2>; both use  node rb.mjs wait [seconds]  to block until it is their move.
let v;
/** Why an `m` word could not be played (see pick.mjs); printed last, and the exit code is 1. */
let failed = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A best-of-three Match with sideboards (see PLAYTEST.md, "Matches"):
//   match new <deckA> <deckB> | match join <id> <a|b> | match [wait [s]]
//   match swap <in> <out> | champion <id> | reset | ready | bf <id> | first | last
// When a game of the match starts, this slot's game id is set, so wait / m / v work as usual.
if (cmd === "match") {
  const MATCH_FILE = new URL(process.env.RB_SLOT ? `./match-id-${process.env.RB_SLOT}.txt` : "./match-id.txt", ID_DIR);
  let s;
  if (a1 === "new") {
    s = await post("/api/match/new", { deckA: a2, deckB: a3 });
    if (!s.error) {
      writeFileSync(MATCH_FILE, `${s.id} a`);
      console.log(`MATCH ${s.id}: you are side a; the other player joins with: node sim/playtest/rb.mjs match join ${s.id} b`);
    }
  } else if (a1 === "join") {
    writeFileSync(MATCH_FILE, `${a2} ${a3}`);
    s = await post(`/api/match/${a2}`, { as: a3 });
  } else {
    const [id, as] = readFileSync(MATCH_FILE, "utf8").trim().split(/\s+/);
    const actions = {
      swap: () => ({ type: "swap", in: a2, out: a3 }),
      champion: () => ({ type: "champion", id: a2 }),
      reset: () => ({ type: "reset" }),
      ready: () => ({ type: "ready" }),
      bf: () => ({ type: "battlefield", id: a2 }),
      first: () => ({ type: "order", first: true }),
      last: () => ({ type: "order", first: false }),
    };
    s = actions[a1] ? await post(`/api/match/${id}/act`, { as, action: actions[a1]() }) : await post(`/api/match/${id}`, { as });
    if (a1 === "wait") {
      // Block until the match needs something from this side (or a game is on, or it is over).
      const deadline = Date.now() + Number(a2 ?? 600) * 1000;
      while (!s.error && s.needs.startsWith("wait") && Date.now() < deadline) {
        await sleep(1500);
        s = await post(`/api/match/${id}`, { as });
      }
    }
  }
  if (s.error) { console.log("ERROR", s.error); process.exit(1); }
  if (s.live) writeFileSync(ID_FILE, `${s.live.gameId} ${s.live.seat}`);
  console.log(`=== MATCH ${s.id} | ${s.decks.me} (me) vs ${s.decks.opponent} | game ${s.game} | wins ${s.wins.me}-${s.wins.opponent} | phase ${s.phase}${s.winner ? ` | winner: ${s.winner}` : ""}`);
  for (const g of s.history) console.log(`  game ${g.game}: ${g.winner} won ${g.score} in ${g.turns} turns (${g.first} went first; battlefields me ${g.battlefields.me}, opp ${g.battlefields.opponent}; my swaps ${g.swaps.me.map(([i, o]) => `+${i} -${o}`).join(" ") || "none"}; opp swaps ${g.swaps.opponent})`);
  if (s.phase === "sideboard" || a1 === "deck") {
    console.log(`champion: ${s.champion}`);
    console.log(`main: ${s.main.join(", ")}`);
    console.log(`sideboard: ${s.sideboard.join(", ") || "(none)"}`);
    console.log(`swaps so far: ${s.swaps.map(([i, o]) => `+${i} -${o}`).join(" ") || "none"}`);
  }
  if (s.phase === "battlefield" || s.phase === "order") {
    console.log(`battlefields you may present: ${s.legalBattlefields.map((b) => `${b.id} [${b.name}: ${b.text}]`).join(" | ")}`);
    console.log(`picked: me ${s.picks.me ?? "-"}, opponent ${s.picks.opponent ?? "(hidden until both have picked)"}; turn order is chosen by: ${s.chooser}`);
  }
  if (s.live) console.log(`GAME ON: game id ${s.live.gameId}, you are ${s.live.seat} (${s.live.seat === "p1" ? "first" : "second"}). Use: node sim/playtest/rb.mjs wait 900`);
  console.log(`NEEDS: ${s.needs}`);
  process.exit(0);
}
if (cmd === "new") {
  v = await post("/api/human/new", { deck: a3 ?? "6", botDeck: a4 ?? "6", bot: a1, seat: Number(a2 ?? 0), autoPass: true, autoEnd: false, ...(a5 ? { battlefield: a5 } : {}) });
  // The id file holds the game id and the seat this slot speaks for.
  writeFileSync(ID_FILE, `${v.id} ${v.human}`);
  if (v.twoHumans) console.log(`GAME ${v.id}: you are ${v.human}; the other player joins with: node sim/playtest/rb.mjs join ${v.id} ${v.human === "p1" ? "p2" : "p1"}`);
} else if (cmd === "join") {
  writeFileSync(ID_FILE, `${a1} ${a2}`);
  v = await post(`/api/human/${a1}`, { as: a2 });
} else {
  const [id, as] = readFileSync(ID_FILE, "utf8").trim().split(/\s+/);
  v = await post(`/api/human/${id}`, { as });
  if (cmd === "wait") {
    // Block until this seat has a decision, or the game is over.
    const deadline = Date.now() + Number(a1 ?? 600) * 1000;
    while (!v.error && !v.winner && v.waitingFor !== v.human && Date.now() < deadline) {
      await sleep(1500);
      v = await post(`/api/human/${id}`, { as });
    }
    if (!v.winner && v.waitingFor !== v.human) console.log("(still waiting for the opponent)");
  }
  if (cmd === "m") {
    for (const want of rest) {
      if (v.error || v.winner) break;
      // Safety: ending the turn needs the word "end"; a number or other label never ends it.
      // "=label" picks the move whose label is exactly that: safe after the list renumbers.
      // A word that names no move stops the command: the board is printed as it
      // stands, then one ERROR line saying what was closest, and the exit code is 1.
      // The board's state goes along so "end" can say why it names no move.
      const context = { prompt: v.prompt, chain: v.board.chain, showdown: v.board.showdown, active: v.board.active, me: v.human };
      const { i, error } = pickMove(v.moves, want, context);
      if (error !== undefined) { failed = error; break; }
      console.log(`> ${v.moves[i].label}`);
      v = await post(`/api/human/${id}/move`, { i, as });
    }
  }
}
if (v.error) { console.log("ERROR", v.error); process.exit(1); }
const b = v.board;
const me = v.human;
const OPP = v.twoHumans ? "OPP" : "BOT";
// A gear reads "Name[gear ...]": one with [Deploy] is listed under its battlefield, beside the units there.
const u = unitText;
const logN = cmd === "log" ? Number(a1 ?? 40) : 10;
console.log("--- log ---");
for (const e of v.log.slice(-logN)) {
  const who = e.who === me ? "ME " : e.who === "game" ? "== " : OPP;
  const ev = e.events.map((x) => x.text).join("; ");
  if (e.text || ev) console.log(`t${e.turn} ${who} ${e.text}${ev ? "  -> " + ev : ""}`);
}
console.log(`\n=== Turn ${b.turn} ${b.phase} active=${b.active === me ? "ME" : OPP} | to win: ${b.victory} | winner: ${v.winner ?? "-"} | model win%: ${(v.winChance * 100).toFixed(0)} | seed ${v.seed}`);
for (const p of b.players) {
  const tag = p.id === me ? "ME " : OPP;
  const runes = p.runes.map((r) => (r.domain === "calm" ? "C" : r.domain === "order" ? "O" : r.domain[0]) + (r.exhausted ? "*" : "")).join("");
  console.log(`${tag} pts ${p.points} xp ${p.xp} | runes ${runes} (runeDeck ${p.runeDeck}) pool ${p.pool} | deck ${p.deck} trash ${p.trash} | legend ${p.legend}${p.legendExhausted ? " EXH" : ""}${(p.addedLegends ?? []).map((l) => ` + ${l.name}${l.exhausted ? " EXH" : ""}`).join("")} | champ-zone ${p.champion ?? "-"}`);
  console.log(`    base: ${p.base.map(u).join(", ") || "-"}`);
  if (p.id === me) console.log(`    hand: ${p.hand.map(handText).join(", ")}`);
  else console.log(`    hand: ${p.hand.length} cards${p.hand.some(Boolean) ? " known: " + p.hand.filter(Boolean).map((c) => c.name).join(",") : ""}`);
  if (cmd === "log" && p.trashCards.length) console.log(`    trash: ${p.trashCards.map((c) => c.name).join(", ")}`);
}
for (const f of b.battlefields) {
  const ctl = f.controller === null ? "none" : f.controller === me ? "ME" : "BOT";
  console.log(`BF ${f.name} (ctl ${ctl}${f.contestedBy ? ", contested by " + (f.contestedBy === me ? "ME" : "BOT") : ""}${facedownText(f, me)}):${f.units.map((x) => (x.owner === me ? "" : "bot:") + u(x)).join(", ") || "-"}`);
}
if (b.chain.length) console.log("CHAIN: " + b.chain.map((c) => `${c.controller === me ? "ME" : "BOT"}:${c.name}(${c.kind}${c.extra ? ", extra cost paid" : ""}${c.repeats ? `, repeated x${c.repeats}` : ""})${c.targets.length ? "->" + c.targets.join(",") : ""}`).join(" | ") + ` priority=${b.priority === me ? "ME" : "BOT"}`);
if (b.showdown) console.log(`SHOWDOWN at ${b.showdown.at}, attacker ${b.showdown.attacker === me ? "ME" : "BOT"}, focus ${b.showdown.focus === me ? "ME" : "BOT"}`);
if (v.prompt) console.log("PROMPT: " + v.prompt);
console.log("--- moves ---");
for (const m of v.moves) if (!/^(tap|recycle) .*Rune/.test(m.label)) console.log(`${m.i}: ${m.label}`);
if (failed !== null) { console.log(`ERROR ${failed}`); process.exit(1); }
