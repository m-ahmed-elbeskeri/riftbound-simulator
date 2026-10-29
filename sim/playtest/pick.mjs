// Which move a word on the `m` command line means (see rb.mjs). Kept apart from
// the client so it can be tested without a server.
//   "end"      the "end turn" move, and nothing else ever ends the turn
//   "=label"   the move whose label is exactly that
//   "12"       the move at that index
//   anything   the first move whose label contains it (case does not matter)
// Returns { i } or { error }, the error one line that says what was closest.

/** A label without its copy number ("Yasuo #1") and payment ("{tap 2}"), lower case. */
const plain = (label) => label.toLowerCase().replace(/ #\d+/g, "").replace(/\s*\{[^}]*\}\s*$/, "").trim();

/** Edit distance between two short strings. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** The up to three moves whose labels are nearest to `text`, as `index: "label"`. */
export function closest(moves, text) {
  const want = plain(text);
  return moves
    .map((m, i) => {
      const have = plain(m.label);
      const d = have === want ? -1 : distance(have, want) / Math.max(have.length, want.length, 1);
      return { i, label: m.label, d: have.includes(want) && want.length > 0 ? Math.min(d, 0.3) : d };
    })
    .filter((x) => x.d <= 0.6)
    .sort((x, y) => x.d - y.d || x.i - y.i)
    .slice(0, 3)
    .map((x) => `${x.i}: "${x.label}"`);
}

const near = (moves, text) => {
  if (moves.length === 0) return "there are no moves (not your decision: run wait)";
  const list = closest(moves, text);
  return list.length > 0 ? `closest: ${list.join(" | ")}` : "nothing close (run v for the list)";
};

/**
 * Why there is no "end turn" move, and what to send instead. A turn ends only
 * on its player's own turn with no question open, an empty chain and no
 * showdown; with a trigger on the chain `m end` used to stop with nothing
 * said (gate round 2). `context` is what the board view says: the open
 * question (`prompt`), the chain (oldest first), the showdown, whose turn it
 * is (`active`) and who is asking (`me`).
 */
function noEndTurn(moves, context) {
  const head = `no "end turn" move right now`;
  if (moves.length === 0) return `${head}; ${near(moves, "end turn")}`;
  const { prompt = null, chain = [], showdown = null, active, me } = context ?? {};
  if (prompt) return `${head}: a question is open (${prompt}); answer it first, then send end`;
  if (active !== undefined && me !== undefined && active !== me) return `${head}: it is the other player's turn; only they can end it`;
  if (chain.length > 0 && moves.some((m) => m.label === "pass priority")) {
    const items = [...chain].reverse().map((c) => `${c.controller === me ? "your" : "their"} ${c.name} (${c.kind})`).join(", then ");
    return `${head}: the chain holds ${items}, and the turn can end only once it is empty. Let it resolve with m "=pass priority", then send end when it is your decision again`;
  }
  if (showdown && moves.some((m) => m.label === "pass focus")) {
    return `${head}: the showdown at ${showdown.at} is still open, and the turn can end only after it. Close it with m "=pass focus", then send end when it is your decision again`;
  }
  return `${head}; ${near(moves, "end turn")}`;
}

export function pickMove(moves, want, context) {
  if (want === "end") {
    const i = moves.findIndex((m) => m.label === "end turn");
    return i >= 0 ? { i } : { error: noEndTurn(moves, context) };
  }
  let i;
  if (want.startsWith("=")) {
    const label = want.slice(1);
    i = moves.findIndex((m) => m.label === label);
    if (i < 0) return { error: `no move labelled "${label}"; ${near(moves, label)}` };
  } else if (/^\d+$/.test(want)) {
    i = Number(want);
    if (!moves[i]) return { error: moves.length === 0 ? `no move ${want}; ${near(moves, want)}` : `no move ${want}: indexes run from 0 to ${moves.length - 1}` };
  } else {
    i = moves.findIndex((m) => m.label.toLowerCase().includes(want.toLowerCase()));
    if (i < 0) return { error: `no move matching "${want}"; ${near(moves, want)}` };
  }
  // Safety: ending the turn needs the word "end"; a number or other label never ends it.
  if (moves[i].label === "end turn") return { error: `refused: "${want}" would end the turn; send "end"` };
  return { i };
}
