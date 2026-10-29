// How one permanent reads in the client's board lines (see rb.mjs). Kept apart
// from the client so it can be tested without a server.
//   a unit   "Yasuo #2[4 dmg1 EXH ganking]"   its Might first
//   a gear   "Banner of Conquest[gear deploy]"  a gear has no Might
// A gear with [Deploy] sits at a battlefield and is listed under it with the
// units there; "gear" in place of the Might keeps it from reading as a
// 0-Might unit that could hold or fight.

/** One permanent of the board view (a `UnitView` from sim/viewer/frames.ts), as text. */
export function unitText(x) {
  // A gear Lady of Clockwork has made a unit fights like one: "The Ball[5 unit gear ...]".
  const size = x.type === "gear" ? (x.unitGear ? `${x.might} unit gear` : "gear") : String(x.might);
  return `${x.name}${x.dup ? " #" + x.dup : ""}[${size}${x.damage ? ` dmg${x.damage}` : ""}${x.exhausted ? " EXH" : ""}${x.stunned ? " STUN" : ""}${x.buffed ? " +buff" : ""}${x.keywords.length ? " " + x.keywords.join("/") : ""}]`;
}

// One card in the reader's hand: its cost (energy, then Power), its Might if
// it has one, and when it can be played, read from its keywords (granted ones
// included, see `speedOf` in sim/viewer/frames.ts):
//   "Onslaught(4)[main]"                      your main phase only: no showdown, empty chain
//   "Punch First(1 2b)[action]"               your main phase, or any showdown
//   "Defy(1 1C)[reaction]"                    whenever you have priority, chain included
//   "Rengar, Trophy Hunter(5 1b m6)[main, ambush]"  also as a Reaction to a battlefield with your units
// Two players moved a unit into a fight, then found Onslaught could not be
// cast in the showdown: the speed tells them to cast it first.
/** One card of the board view's hand (sim/viewer/frames.ts), as text. */
export function handText(c) {
  const speed = c.speed === undefined ? "" : `[${c.speed}${c.ambush ? ", ambush" : ""}]`;
  return `${c.name}(${c.cost}${c.might != null ? " m" + c.might : ""})${speed}`;
}

// A battlefield's Facedown Zone in the client's "BF" line: whose it is, and
// the card if the reader may know it. A Bushwhack Trap lets a zone hold a
// second card ("facedownExtra" in the board view): then it says how many, and
// names each one the reader may know ("hidden" for the others).
//   one card    ", facedown by ME Evelynn, Entrancing"
//   two cards   ", facedown by BOT 2 cards: hidden, hidden"
/** One battlefield of the board view (sim/viewer/frames.ts), and the reader's seat. */
export function facedownText(f, me) {
  if (!f.facedown) return "";
  const whose = ", facedown by " + (f.facedown === me ? "ME" : "BOT");
  const more = f.facedownExtra ?? [];
  if (more.length === 0) return whose + (f.facedownCard ? " " + f.facedownCard.name : "");
  const cards = [f.facedownCard, ...more].map((c) => (c ? c.name : "hidden"));
  return `${whose} ${cards.length} cards: ${cards.join(", ")}`;
}
