// The game table renderer. Depends on helpers defined in index.html: esc, art, tipAttr.
// tableHtml(board, { bottom, clickable, selected, hideDeckOf, names, alert, endTurn }) -> HTML string.
//
// Cards show their printed art as-is. Overlays only carry what the art can't:
// might that differs from printed, damage, buffs/stuns, and keywords granted by
// an effect. Everything else is in the hover card.

const DOMAIN_ICON = {
  chaos: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/597ddb82be59e87b467c52bb10204f02c2005d06-64x64.png?accountingTag=RB",
  mind: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/17ab95a6bd052085b6803d846a287f625f347288-64x64.png?accountingTag=RB",
  body: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/7a5533034de5870808347bc4b296f0029bdd8eea-64x64.png?accountingTag=RB",
  calm: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/b9ef2f5b74841ad11f3629aa381a76ac0187d007-64x64.png?accountingTag=RB",
  fury: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/5aeb4bfd203b5d265902f65aa5afae7da1682eaa-64x64.png?accountingTag=RB",
  order: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/8bb1b193a8e1adc26ca28e1a21da8d1e2f5d2f72-64x64.png?accountingTag=RB",
};
const PHASES = ["awaken", "beginning", "channel", "draw", "main", "ending"];
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Cards already on the board last render — new ones get the "slam" entrance. */
let SEEN = new Set();
let NEXT_SEEN = new Set();
let SEEN_GAME = null;

/** Piles are browsable: every rendered pile registers its cards here by key. */
const PILES = new Map();
let pileSeq = 0;
function registerPile(title, cards) {
  const k = "pile" + pileSeq++;
  PILES.set(k, { title, cards });
  if (PILES.size > 200) PILES.delete(PILES.keys().next().value);
  return k;
}

/** One card, face up. */
function cardFace(info, o = {}) {
  const a = art(info.name);
  const tip = tipAttr({
    name: info.name, art: a, type: info.type, cost: info.cost, might: o.might ?? info.might, printed: info.printedMight ?? info.might,
    keywords: info.keywords || [], text: info.text, owner: o.owner, state: o.state || [],
  });
  let gem = "";
  if (o.might != null && info.printedMight != null && o.might !== info.printedMight) {
    gem = `<span class="gem might ${o.might > info.printedMight ? "up" : "down"}">${o.might}</span>`;
  } else if (o.might != null && info.printedMight == null) {
    gem = `<span class="gem might">${o.might}</span>`;
  }
  const chips = (o.chips || []).filter(Boolean).map((c) => `<span class="chip">${esc(c)}</span>`).join("");
  return `<div class="tc ${o.owner || ""} ${o.cls || ""}" style="--w:${o.w || 64}px" ${o.data || ""} ${tip}>
    ${a ? `<img src="${esc(a)}" alt="" draggable="false">` : `<div class="fallback ${info.token ? "token" : ""}"><span class="fb-kind">${info.token ? "Token" : esc(info.type || "")}</span><span class="fb-name">${esc(info.name)}</span>${info.printedMight != null || info.might != null ? `<span class="fb-might">${info.printedMight ?? info.might}</span>` : ""}</div>`}
    ${gem}${o.damage ? `<span class="gem dmg">${o.damage}</span>` : ""}${chips ? `<div class="chips">${chips}</div>` : ""}
  </div>`;
}

/** A card that may be exhausted (turned fully sideways), in a slot sized for its current orientation. */
function turnable(inner, exhausted, w) {
  const h = Math.round(w * 1.396);
  return `<div class="xslot ${exhausted ? "ex" : ""}" style="width:${exhausted ? h : w}px;height:${h}px">${inner}</div>`;
}

function unitCard(u, opts, w) {
  const clickable = opts.clickable && opts.clickable(u.base, "board", u.id);
  NEXT_SEEN.add(u.id);
  const fresh = !SEEN.has(u.id);
  const cls = [clickable ? "clickable" : "", opts.selected === u.base ? "sel" : "", fresh ? "enter" : ""].join(" ");
  const printed = new Set((u.printedKeywords || []).map((k) => String(k).toLowerCase()));
  const granted = (u.keywords || []).filter((k) => !printed.has(String(k).toLowerCase()));
  const chips = [u.unitGear ? "unit gear" : "", u.buffed ? "+1 buff" : "", u.stunned ? "stunned" : "", ...granted];
  const inner = cardFace(u, {
    // A unit gear (Lady of Clockwork) has a Might too (frames.ts `unitGear`).
    w, owner: u.owner, cls, might: u.type === "unit" || u.unitGear ? u.might : null, damage: u.damage, chips,
    data: `data-card="${esc(u.base)}" data-uid="${esc(u.id)}" data-zone="board" data-name="${esc(u.name)}"`,
    state: [u.exhausted ? "exhausted (tapped)" : "ready", u.damage ? `${u.damage} damage marked` : "", u.stunned ? "stunned" : "", u.buffed ? "buffed (+1 might)" : "", granted.length ? `granted: ${granted.join(", ")}` : ""],
  });
  return turnable(inner, u.exhausted, w);
}

function scoreHtml(p, victory) {
  const segs = Array.from({ length: victory }, (_, i) => `<i class="${i < p.points ? "on" : ""} ${i === victory - 1 ? "goal" : ""}"></i>`).join("");
  return `<div class="score2" data-score="${p.id}" title="${p.points} of ${victory} points to win"><div class="num"><b>${p.points}</b><span>/ ${victory}</span></div><div class="segs">${segs}</div></div>`;
}

function poolHtml(p) {
  const d = p.poolDetail || { energy: 0, power: {}, universal: 0 };
  const powers = Object.entries(d.power).filter(([, n]) => n);
  const floating = d.energy || d.universal || powers.length;
  if (!floating) return `<div class="pool2 empty" title="Nothing floating in the rune pool">Pool empty</div>`;
  const toks = [];
  if (d.energy) toks.push(`<span class="tok energy" title="${d.energy} energy floating"><i>⚡</i><b>${d.energy}</b></span>`);
  for (const [dom, n] of powers) toks.push(`<span class="tok power ${dom}" title="${n} ${dom} power floating"><img src="${DOMAIN_ICON[dom] || ""}" alt="${dom}"><b>${n}</b></span>`);
  if (d.universal) toks.push(`<span class="tok power any" title="${d.universal} power of any domain"><i>✦</i><b>${d.universal}</b></span>`);
  return `<div class="pool2" title="Floating resources: spend them or they empty at the end of the step"><span class="pl2">Pool</span>${toks.join("")}</div>`;
}

function runesHtml(p, opts = {}) {
  const ready = p.runes.filter((r) => !r.exhausted).length;
  const cards = p.runes
    .map((r) => {
      const clickable = opts.clickable && r.id && opts.clickable("rune", "rune", r.id);
      const face = cardFace({ name: `${cap(r.domain)} Rune`, type: "rune", text: `Exhaust: add 1 energy.\nRecycle: add 1 ${r.domain} power.` }, { w: 44, cls: `${r.exhausted ? "tapped" : ""} ${clickable ? "clickable" : ""}`, data: r.id ? `data-card="rune" data-zone="rune" data-uid="${esc(r.id)}"` : "", state: [r.exhausted ? "exhausted (tapped): can still be recycled for power" : "ready: click to tap for energy or recycle for power"] });
      return turnable(face, r.exhausted, 44);
    })
    .join("");
  return `<div class="runes" title="${ready} of ${p.runes.length} runes ready"><span class="rlabel"><b>${ready}</b>/${p.runes.length}<br><small>ready</small></span>${cards || '<span class="subname">no runes yet</span>'}</div>`;
}

function pilesHtml(p, hideContents) {
  const deckKey = !hideContents && p.deckRemaining ? registerPile(`${p.deckName}: cards left in deck (order unknown)`, p.deckRemaining) : null;
  const trashKey = p.trashCards && p.trashCards.length ? registerPile(`${p.deckName}: trash`, p.trashCards) : null;
  const top = p.trashCards && p.trashCards.length ? p.trashCards[p.trashCards.length - 1] : null;
  const backs = Math.min(3, Math.max(1, Math.ceil(p.deck / 14)));
  return `
    <div class="stack pile ${deckKey ? "open" : ""}" data-pilekind="deck" data-owner="${p.id}" ${deckKey ? `data-pile="${deckKey}" title="Deck: ${p.deck} cards. Click to see what's left in it"` : `title="Deck: ${p.deck} cards"`}>
      <div class="deckstack">${p.deck ? Array.from({ length: backs }, () => '<div class="back" style="--w:62px"></div>').join("") : '<div class="emptyslot" style="--w:62px"></div>'}</div>
      <span class="count">${p.deck}</span><div class="slotlabel">Deck</div></div>
    <div class="stack pile ${trashKey ? "open" : ""}" data-pilekind="trash" data-owner="${p.id}" ${trashKey ? `data-pile="${trashKey}" title="Trash: ${p.trash} cards. Click to browse it"` : 'title="Trash: empty"'}>
      ${top ? cardFace(top, { w: 62 }) : '<div class="emptyslot" style="--w:62px"></div>'}
      <span class="count">${p.trash}</span><div class="slotlabel">Trash</div></div>
    <div class="stack pile" data-pilekind="runes" data-owner="${p.id}" title="Rune deck: ${p.runeDeck ?? "?"} runes"><div class="back rune" style="--w:44px"></div><span class="count">${p.runeDeck ?? "?"}</span><div class="slotlabel">Runes</div></div>`;
}

function legendHtml(p, opts = {}) {
  const pick = (base, zone) => {
    const clickable = opts.clickable && base && opts.clickable(base, zone, null);
    return { cls: [clickable ? "clickable" : "", opts.selected === base ? "sel" : ""].join(" "), data: base ? `data-card="${esc(base)}" data-zone="${zone}"` : "" };
  };
  const lp = pick(p.legendBase, "legend");
  const leg = cardFace({ name: p.legend, type: "legend", text: p.legendText }, { w: 88, cls: lp.cls, data: lp.data, state: [p.legendExhausted ? "exhausted (tapped)" : "ready"] });
  const cp = p.championCard ? pick(p.championCard.base, "champion") : null;
  const champ = p.championCard
    ? cardFace(p.championCard, { w: 88, cls: cp.cls, data: cp.data, state: ["waiting in the Champion Zone: playable like a card in hand"] })
    : '<div class="emptyslot" style="--w:88px"></div>';
  // Legends an effect added beside the Champion Legend (Neeko, Blending In).
  const added = (p.addedLegends ?? [])
    .map((l) => {
      const ap = pick(l.base, "legend");
      const face = cardFace({ name: l.name, type: "legend", text: l.text }, { w: 88, cls: ap.cls, data: ap.data, state: [l.exhausted ? "exhausted (tapped)" : "ready"] });
      return `<div class="stack">${turnable(face, l.exhausted, 88)}<div class="slotlabel">Added legend</div></div>`;
    })
    .join("");
  return `<div class="stack">${turnable(leg, p.legendExhausted, 88)}<div class="slotlabel">Legend</div></div>${added}
    <div class="stack">${champ}<div class="slotlabel">${p.championCard ? "Champion" : "Champion played"}</div></div>`;
}

function zoneHtml(p, b, pos, opts) {
  const seat = p.id === "p1" ? "var(--p1)" : "var(--p2)";
  const units = p.base.map((u) => unitCard(u, opts, 112)).join("") || '<span class="empty">no units at base</span>';
  // Side columns carry the player's identity (left) and resources (right), so
  // the middle row is all units: no separate rail eating vertical space.
  const who = `<div class="who2"><div class="idn"><div class="pname">${esc(opts.names?.[p.id] || p.id.toUpperCase())}</div><div class="subname">${esc(p.deckName)}${p.xp ? ` · XP ${p.xp}` : ""}</div></div>${scoreHtml(p, b.victory)}</div>`;
  const res = `<div class="res2">${runesHtml(p, opts)}${poolHtml(p)}</div>`;
  return `<div class="zone z2 ${pos} ${b.active === p.id ? "active" : ""}" style="--seat:${seat}" ${pos === "bottom" ? 'data-drop="base"' : ""}>
    <div class="left"><div class="lc">${legendHtml(p, opts)}</div>${who}</div>
    <div class="center"><div class="units">${units}</div></div>
    <div class="right"><div class="piles2">${pilesHtml(p, opts.hideDeckOf === p.id)}</div>${res}</div>
  </div>`;
}

function handHtml(p, opts, opp) {
  const n = p.hand.length;
  if (!n) return `<div class="hand ${opp ? "opp" : "mine"}"><span class="subname" style="align-self:center">empty hand</span></div>`;
  const spread = opp ? 4 : Math.min(6, 30 / n);
  const cards = p.hand.map((c, i) => {
    const off = i - (n - 1) / 2;
    const rot = off * (opp ? -spread : spread);
    const lift = off * off * (opp ? -1.1 : 2.2);
    let inner;
    if (!c) inner = '<div class="back"></div>';
    else if (opp && c.seen) {
      inner = cardFace(c, { w: 52, chips: ["seen"], state: ["revealed earlier: still in their hand"] });
    } else {
      const clickable = opts.clickable && opts.clickable(c.base, "hand", c.id);
      const cls = opts.clickable ? (clickable ? "clickable" : "dim") : "";
      inner = cardFace(c, {
        w: opp ? 72 : 150, cls: `${cls} ${opts.selected === c.base ? "sel" : ""}`,
        data: `data-card="${esc(c.base)}" data-uid="${esc(c.id || "")}" data-zone="hand"`, state: opts.clickable ? [clickable ? "playable now: click for options" : "can't be played right now"] : [],
      });
    }
    return `<div class="fan" style="--fan-rest: translateY(${lift}px) rotate(${rot}deg); transform: var(--fan-rest)">${inner}</div>`;
  }).join("");
  return `<div class="hand ${opp ? "opp" : "mine"}">${cards}<span class="count-note">${n} in hand</span></div>`;
}

function fieldHtml(b, bottom, top, opts) {
  return `<div class="field" style="--nbf:${b.battlefields.length}">${b.battlefields.map((bf) => {
    const a = art(bf.name);
    const side = (pid) => bf.units.filter((u) => u.owner === pid).map((u) => unitCard(u, opts, 104)).join("");
    const showHere = b.showdown && b.showdown.at === bf.name;
    const ctl = bf.controller ? `<span class="ctl" style="color:var(--${bf.controller})">${esc(opts.names?.[bf.controller] || bf.controller)} holds</span>` : '<span class="ctl" style="color:#b9a888">unclaimed</span>';
    let fd = "";
    if (bf.facedown) {
      // A Bushwhack Trap lets the zone hold a second card (facedownExtra).
      fd = [bf.facedownCard, ...(bf.facedownExtra || [])].map((c) => {
        const can = c && opts.clickable && opts.clickable(c.base, "facedown", c.id);
        return `<div class="fd ${can ? "fdlive" : ""}">${c
          ? cardFace(c, { w: 46, owner: bf.facedown, cls: can ? "clickable" : "", chips: [can ? "reveal" : "hidden"],
              data: `data-card="${esc(c.base)}" data-zone="facedown" data-uid="${esc(c.id)}"`,
              state: [can ? "yours, face down: click or drag to reveal and play it (free, reaction speed)" : "face down: only its owner knows it"] })
          : '<div class="back" title="a face-down card" style="--w:40px"></div>'}</div>`;
      }).join("");
    }
    const tip = tipAttr({ name: bf.name, art: a, type: "battlefield", text: bf.text, state: [bf.controller ? `held by ${bf.controller}` : "unclaimed", bf.contestedBy ? `contested by ${bf.contestedBy}` : ""] });
    const banner = showHere ? `<span class="banner2">showdown · focus ${esc(opts.names?.[b.showdown.focus] || b.showdown.focus)}</span>` : bf.contestedBy ? '<span class="banner2">contested</span>' : "";
    return `<div class="bf2 ${bf.controller ? "c-" + bf.controller : ""}" data-drop="${esc(bf.id || bf.name)}" data-drop-name="${esc(bf.name)}">
      <div class="units">${side(top) || '<span class="empty"></span>'}</div>
      <div class="mid">${a ? `<img src="${esc(a)}" alt="">` : ""}<div class="shade"></div><span class="title" ${tip}>${esc(bf.name)}</span>${ctl}${fd}${banner}</div>
      <div class="units">${side(bottom) || '<span class="empty"></span>'}</div>
    </div>`;
  }).join("")}</div>`;
}

function chainHtml(b, opts = {}) {
  if (!b.chain.length) return "";
  const who = (pid) => esc(opts.names?.[pid] || pid);
  const kindLabel = (k) => (k === "spell" ? "Spell" : k === "trigger" ? "Trigger" : "Ability");
  const items = b.chain.map((c, i) => {
    const top = i === b.chain.length - 1;
    const card = cardFace({ name: c.name, type: c.kind, text: c.text }, { w: 92, owner: c.controller, state: [`${kindLabel(c.kind)} by ${c.controller}`, c.targets.length ? `targeting ${c.targets.join(", ")}` : ""] });
    return `${i > 0 ? '<div class="ch-arrow" title="responds to the item on its left"><i></i><span>responds to</span></div>' : ""}
      <div class="ch-item ${top ? "top" : ""}" style="--seat:var(--${c.controller})">
        <div class="ch-who">${who(c.controller)}</div>${card}
        <div class="ch-kind">${kindLabel(c.kind)}</div>
        ${c.targets.length ? `<div class="ch-tgt">Resolves on: ${esc(c.targets.join(", "))}</div>` : ""}
        ${top ? '<div class="ch-next">Resolves next</div>' : ""}
      </div>`;
  }).join("");
  const pr = b.priority;
  // A question waiting on a chain item (its target, a cost) comes before priority.
  const prText = opts.chainNote || (pr ? (opts.names?.[pr] === "You" ? "Your priority: add a Reaction, or pass to let it resolve" : `${who(pr)} has priority`) : "resolving");
  return `<div class="chain3"><div class="ch-head"><span class="ch-title">The Chain</span><span class="ch-sub">last in resolves first</span><span class="ch-pr" style="--seat:var(--${pr || "gold"})">${prText}</span></div><div class="ch-row">${items}</div></div>`;
}

function phaseHtml(b, opts) {
  const idx = PHASES.indexOf(b.phase);
  const who = b.active === "p1" ? "var(--p1)" : "var(--p2)";
  return `<div class="phasebar"><span class="turnno">TURN ${b.turn}</span>
    <span class="who" style="background:${who}">${esc(opts.names?.[b.active] || b.active)}</span>
    <span class="phases">${PHASES.map((ph, i) => `<span class="ph ${i === idx ? "on" : i < idx ? "done" : ""}">${ph}</span>`).join("")}</span>
    <span class="spacer"></span>${opts.alert ? `<span class="alert">${esc(opts.alert)}</span>` : ""}${b.winner ? `<span class="alert" style="color:#7dff9d">${esc(opts.names?.[b.winner] || b.winner)} wins!</span>` : ""}</div>`;
}

function tableHtml(b, opts = {}) {
  const gameKey = opts.gameKey || "";
  if (gameKey !== SEEN_GAME) { SEEN = new Set(); SEEN_GAME = gameKey; }
  NEXT_SEEN = new Set();
  const bottomId = opts.bottom || b.players[0].id;
  const bp = b.players.find((p) => p.id === bottomId);
  const tp = b.players.find((p) => p.id !== bottomId);
  const end = opts.endTurn
    ? `<button class="endturn ${opts.endTurn.suggest ? "suggest" : ""} ${opts.endTurn.enabled ? "" : "off"}" data-endturn="1" ${opts.endTurn.enabled ? "" : "disabled"}>${esc(opts.endTurn.label || "END TURN")}</button>`
    : "";
  const html = `<div class="table">
    ${phaseHtml(b, opts)}
    ${handHtml(tp, { ...opts, clickable: null }, true)}
    ${zoneHtml(tp, b, "top", { ...opts, clickable: null })}
    ${fieldHtml(b, bp.id, tp.id, opts)}
    ${zoneHtml(bp, b, "bottom", opts)}
    ${handHtml(bp, opts, false)}
    ${chainHtml(b, opts)}${end}
  </div>`;
  SEEN = NEXT_SEEN;
  return html;
}

// Pile browser: click a deck or trash pile to see its cards.
document.addEventListener("click", (e) => {
  const el = e.target.closest ? e.target.closest("[data-pile]") : null;
  if (!el) return;
  const pile = PILES.get(el.dataset.pile);
  if (!pile) return;
  const counts = new Map();
  for (const c of pile.cards) counts.set(c.name, { c, n: (counts.get(c.name)?.n || 0) + 1 });
  const grid = [...counts.values()].map(({ c, n }) => `<div>${cardFace(c, { w: 112 })}<div class="n">${n > 1 ? `${n}× ` : ""}${esc(c.name)}</div></div>`).join("");
  const m = document.createElement("div");
  m.className = "modal";
  m.innerHTML = `<div class="box"><b>${esc(pile.title)}</b> <span class="muted">(${pile.cards.length} cards · click outside or Esc to close)</span><div class="grid">${grid || '<span class="muted">empty</span>'}</div></div>`;
  m.onclick = (ev) => { if (ev.target === m) m.remove(); };
  document.body.appendChild(m);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelectorAll(".modal").forEach((m) => m.remove()); });
