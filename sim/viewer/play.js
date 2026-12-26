// The play page's client side, on top of index.html and table.js:
//   - the bot's reply replayed one move at a time, at a pace a person can follow
//   - motion and hit effects: cards slide where they went, damage and points pop
//   - choosing targets on the board, then a confirm / cancel strip that shows the cost
//   - the status line (whose turn, what you can do now), the turn banner, the inspect view
// It never decides a rule: every option it offers is one of the moves the server listed.
// Uses globals from index.html: H, api, esc, art, richText, renderHuman, humanMove,
// closeMenus, friendly, highlightMove, clearHighlights, cardNameOf, tipAttr, TIPS, tipHtml.

/** Seconds per replayed move are multiplied by this; 0 shows the result at once. */
const PLAY_SPEEDS = { slow: 1.6, normal: 1, fast: 0.5, instant: 0 };

const PLAY = {
  playing: false,
  skipping: false,
  wake: null,
  /** The board drawn last, to see what changed. */
  lastBoard: null,
  lastGame: null,
  /** Card positions captured just before a render. */
  snap: null,
  /** Choosing targets on the board: { name, art, cands, picked, kind, prompt, key }. */
  target: null,
  /** The log line being replayed, shown as the caption. */
  caption: null,
  /** The decision prompt the board targeting was opened for, so it opens once. */
  targetFor: null,

  settings() {
    return window.MENU ? MENU.settings() : { botSpeed: "normal" };
  },
  speedName() {
    return this.settings().botSpeed || "normal";
  },
  reducedMotion() {
    return window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  },

  // ---------- the bot's reply, replayed ----------

  sleep(ms) {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() { clearTimeout(t); PLAY.wake = null; resolve(); }
      PLAY.wake = done;
    });
  },

  skip() {
    if (!this.playing) return;
    this.skipping = true;
    if (this.wake) this.wake();
  },

  /** How long a replayed line stays up before the next, in ms at normal speed. */
  delayFor(entry, me) {
    const notable = (entry.events || []).filter((e) => e.tag === "score" || e.tag === "death" || e.tag === "combat" || e.tag === "showdown").length;
    if (entry.who === me) return entry.events && entry.events.length ? 650 + 200 * Math.min(3, notable) : 380;
    if (entry.who === "game") return entry.kind === "end" ? 500 : 1500;
    if (entry.kind === "endTurn") return 700;
    // A pass that let something resolve: what resolved is in its events.
    if (entry.kind === "pass" || entry.kind === "focus") return 750 + 300 * Math.min(3, notable);
    return 1050 + 320 * Math.min(3, notable);
  },

  /**
   * A reply from the server: replay its steps (what happened since the last one drawn),
   * then show where the game stands now.
   */
  async receive(d) {
    const steps = (d.steps || []).filter((st) => st && st.board);
    if (typeof d.stepSeq === "number") H.seq = d.stepSeq;
    const factor = PLAY_SPEEDS[this.speedName()] ?? 1;
    // Only worth replaying when something other than your own last move happened.
    const worth = steps.some((st) => st.entry.who !== d.human || (st.entry.events || []).length > 0);
    if (steps.length > 0 && factor > 0 && worth && !this.reducedMotion()) {
      this.playing = true;
      this.skipping = false;
      H.busy = true;
      for (let k = 0; k < steps.length && !this.skipping; k += 1) {
        const st = steps[k];
        const pending = steps.length - k - 1;
        H.data = {
          ...d,
          board: st.board,
          moves: [],
          waitingFor: null,
          winner: null,
          prompt: null,
          split: null,
          log: pending > 0 ? d.log.slice(0, Math.max(0, d.log.length - pending)) : d.log,
        };
        this.caption = { ...st.entry, seq: st.seq };
        renderHuman();
        await this.sleep(this.delayFor(st.entry, d.human) * factor);
      }
      this.playing = false;
      this.skipping = false;
    }
    // Keep the last line the bot played readable for a moment after the replay.
    const last = [...steps].reverse().find((st) => st.entry.who !== d.human && (st.entry.text || (st.entry.events || []).length));
    this.caption = last ? { ...last.entry, seq: last.seq, linger: true } : null;
    H.data = d;
    H.busy = false;
    renderHuman();
  },

  // ---------- motion and effects ----------

  /** Before a render: where every card with an id is, and how the board is scaled. */
  capture() {
    if (!H || !document.querySelector(".gameroot")) { this.snap = null; return; }
    const units = new Map();
    document.querySelectorAll("#view .tc[data-uid]").forEach((el) => {
      if (el.closest(".dragghost")) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0) return;
      units.set(el.dataset.uid, { r, el, w: el.offsetWidth, h: el.offsetHeight, inWrap: !!el.closest(".gamewrap") });
    });
    const wrap = document.querySelector(".gamewrap");
    const scale = wrap && wrap.offsetWidth ? wrap.getBoundingClientRect().width / wrap.offsetWidth : 1;
    this.snap = { units, scale };
  },

  /** After a render: animate what changed since the last board. */
  effects(board) {
    const snap = this.snap;
    this.snap = null;
    const game = H ? H.id : null;
    const prev = this.lastGame === game ? this.lastBoard : null;
    this.lastBoard = board;
    this.lastGame = game;
    if (!prev || !snap || prev === board) return;
    const motion = !this.reducedMotion();
    const me = H.data.human;
    const wrap = document.querySelector(".gamewrap");
    const scale = wrap && wrap.offsetWidth ? wrap.getBoundingClientRect().width / wrap.offsetWidth : 1;
    const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

    // Units, by id, before and after.
    const unitsOf = (b) => {
      const m = new Map();
      for (const p of b.players) for (const u of p.base) m.set(u.id, u);
      for (const bf of b.battlefields) for (const u of bf.units) m.set(u.id, u);
      return m;
    };
    const before = unitsOf(prev);
    const after = unitsOf(board);
    const oppHand = document.querySelector(".handlayer .hand.opp");
    const oppRect = oppHand ? oppHand.getBoundingClientRect() : null;

    const now = new Map();
    document.querySelectorAll("#view .tc[data-uid]").forEach((el) => { if (!el.closest(".dragghost")) now.set(el.dataset.uid, el); });

    if (motion) {
      for (const [uid, el] of now) {
        const old = snap.units.get(uid);
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        const s = el.closest(".gamewrap") ? scale : 1;
        let from = null;
        if (old) from = center(old.r);
        else if (after.has(uid) && !before.has(uid) && after.get(uid).owner !== me && oppRect) from = { x: oppRect.left + oppRect.width / 2, y: oppRect.top + oppRect.height };
        if (!from) continue;
        const to = center(r);
        const dx = (from.x - to.x) / s;
        const dy = (from.y - to.y) / s;
        if (Math.abs(dx) < 3 && Math.abs(dy) < 3) continue;
        el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }], { duration: 480, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
      // Cards that left: to the trash (it grew), to the chain (a spell was cast), or fade.
      const trashGrew = new Map(board.players.map((p) => [p.id, p.trash > (prev.players.find((q) => q.id === p.id) || { trash: p.trash }).trash]));
      const chainGrew = board.chain.length > prev.chain.length;
      for (const [uid, old] of snap.units) {
        if (now.has(uid)) continue;
        const wasUnit = before.get(uid);
        let dest = null;
        if (wasUnit && trashGrew.get(wasUnit.owner)) dest = document.querySelector(`[data-pilekind="trash"][data-owner="${wasUnit.owner}"]`);
        else if (!wasUnit && chainGrew) dest = document.querySelector(".chain3 .ch-item.top .tc");
        this.ghost(old, dest ? dest.getBoundingClientRect() : null, wasUnit ? "dies" : "cast", old.inWrap ? snap.scale : 1);
      }
    }

    // Damage, healing and might changes on units that stayed.
    for (const [uid, u] of after) {
      const was = before.get(uid);
      const el = now.get(uid);
      if (!was || !el) continue;
      if (u.damage > was.damage) {
        this.float(el, `-${u.damage - was.damage}`, "dmg");
        el.animate([{ filter: "brightness(1.8) sepia(1) hue-rotate(-40deg) saturate(6)" }, { filter: "none" }], { duration: 650, easing: "ease-out" });
      }
      if (u.type === "unit" && was.type === "unit" && u.might !== was.might) this.float(el, `${u.might > was.might ? "+" : ""}${u.might - was.might} Might`, u.might > was.might ? "up" : "down");
      if (u.stunned && !was.stunned) this.float(el, "Stunned", "down");
    }

    // Points.
    for (const p of board.players) {
      const was = prev.players.find((q) => q.id === p.id);
      if (!was || p.points <= was.points) continue;
      const gain = p.points - was.points;
      document.querySelectorAll(`[data-score="${p.id}"]`).forEach((el) => {
        el.classList.remove("pop"); void el.offsetWidth; el.classList.add("pop");
        this.float(el, `+${gain}`, p.id === me ? "pt-you" : "pt-bot");
      });
      this.banner(`${p.id === me ? "You score" : "Bot scores"} ${gain === 1 ? "a point" : `${gain} points`}`, p.id === me ? "you" : "bot", `${p.points} of ${board.victory}`);
    }

    // A new turn, or a showdown opening.
    if (board.active !== prev.active || board.turn !== prev.turn) {
      if (!board.winner) this.banner(board.active === me ? "Your turn" : "Bot's turn", board.active === me ? "you" : "bot", `Turn ${board.turn}`, true);
    } else if (board.showdown && !prev.showdown) {
      this.banner("Showdown", "neutral", `at ${board.showdown.at}`);
    }
  },

  /** A copy of a card that left, flying to `dest` (a rect) or fading where it was. */
  ghost(old, dest, why, s) {
    const g = old.el.cloneNode(true);
    g.classList.remove("clickable", "enter", "sel", "tgt", "tgt-ok");
    g.removeAttribute("data-uid");
    g.removeAttribute("data-tip");
    const holder = document.createElement("div");
    holder.className = `fx-ghost ${why}`;
    const c = { x: old.r.left + old.r.width / 2, y: old.r.top + old.r.height / 2 };
    holder.style.left = `${c.x}px`;
    holder.style.top = `${c.y}px`;
    holder.style.transform = `translate(-50%, -50%) scale(${s})`;
    holder.appendChild(g);
    document.body.appendChild(holder);
    const frames = dest
      ? [{ translate: "0px 0px", opacity: 1, scale: 1 }, { translate: `${dest.left + dest.width / 2 - c.x}px ${dest.top + dest.height / 2 - c.y}px`, opacity: 0.2, scale: 0.6 }]
      : [{ opacity: 1, scale: 1 }, { opacity: 0, scale: why === "dies" ? 0.8 : 1.15 }];
    const a = holder.animate(frames, { duration: dest ? 620 : 520, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" });
    a.onfinish = () => holder.remove();
    setTimeout(() => holder.remove(), 1500);
  },

  /** Text rising off an element: damage, might, points. */
  float(el, text, cls) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) return;
    const f = document.createElement("div");
    f.className = `fx-float ${cls}`;
    f.textContent = text;
    f.style.left = `${r.left + r.width / 2}px`;
    f.style.top = `${r.top + r.height * 0.35}px`;
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 1500);
  },

  /** A ribbon across the middle of the screen: a new turn, points, a showdown. */
  banner(title, cls, sub, big) {
    document.querySelectorAll(".fx-banner").forEach((b) => b.remove());
    const b = document.createElement("div");
    b.className = `fx-banner ${cls} ${big ? "big" : ""}`;
    b.innerHTML = `<div class="fb-in"><b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ""}</div>`;
    document.body.appendChild(b);
    setTimeout(() => b.remove(), big ? 1500 : 1700);
  },

  // ---------- status line ----------

  /** Whose turn, which phase, and what the person can do right now, in words. */
  status(d) {
    const b = d.board;
    const me = d.human;
    const bot = H.tierName || "Bot";
    const mine = b.active === me;
    const phase = b.phase ? b.phase[0].toUpperCase() + b.phase.slice(1) : "";
    const turnTag = mine ? "Your turn" : "Bot's turn";
    if (d.winner) return { tag: d.winner === me ? "Victory" : "Defeat", cls: d.winner === me ? "you" : "bot", text: "The game is over." };
    if (this.playing) return { tag: turnTag, cls: mine ? "you" : "bot", text: `${phase} phase. Replaying what happened: Space or Skip to jump ahead.` };
    if (H.busy) return { tag: turnTag, cls: mine ? "you" : "bot", text: `${bot} is thinking.`, wait: true };
    if (d.error) return { tag: "Stopped", cls: "bot", text: d.error };
    if (this.target) {
      const t = this.target;
      const confirming = t.next && !t.next.length;
      return { tag: confirming ? "Confirm" : t.kind === "decide" ? "Decide" : "Choose", cls: "act", text: confirming ? `${t.name}: check the choice and confirm, or go back.` : t.prompt };
    }
    if (d.split) return { tag: "Decide", cls: "act", text: `${d.split.source || "Damage"}: split the damage among enemy units.` };
    const decide = d.moves.some((m) => m.kind === "decide");
    const top = b.chain.length ? b.chain[b.chain.length - 1] : null;
    if (decide) {
      const what = top ? `${top.controller === me ? "Your" : `${bot}'s`} ${top.name}` : "A choice";
      return { tag: "Decide", cls: "act", text: d.prompt === "mulligan" ? "Choose up to two cards to redraw, or keep your hand." : `${what}: make a choice.` };
    }
    if (!d.moves.length) return { tag: turnTag, cls: mine ? "you" : "bot", text: d.waitingFor && d.waitingFor !== me ? "Waiting for the opponent." : "Waiting." };
    const plays = d.moves.some((m) => m.card && m.zone !== "rune");
    if (top) {
      if (top.controller !== me) return { tag: "Respond", cls: "act", text: `${bot}'s ${top.name} is on the chain${top.targets.length ? ` (on ${top.targets.join(", ")})` : ""}. ${plays ? "Play a Reaction, or pass to let it resolve." : "Pass to let it resolve."}` };
      return { tag: "Your chain", cls: "you", text: `Your ${top.name} is waiting to resolve. ${plays ? "Add a Reaction, or pass." : "Pass to let it resolve."}` };
    }
    if (b.showdown) {
      const focus = b.showdown.focus === me;
      return { tag: "Showdown", cls: "act", text: `Showdown at ${b.showdown.at}. ${focus ? (plays ? "Your focus: play an Action or Reaction, or pass." : "Your focus: pass to continue.") : `Waiting for ${bot}.`}` };
    }
    if (mine) return { tag: "Your turn", cls: "you", text: plays ? `${phase} phase. Play a glowing card, move units, or end your turn.` : `${phase} phase. Nothing left to play: end your turn.` };
    return { tag: "Bot's turn", cls: "bot", text: plays ? "You may play a Reaction now, or pass." : "Pass to continue." };
  },

  statusHtml(d) {
    const st = this.status(d);
    return `<div class="statusbar ${st.cls}" role="status" aria-live="polite"><span class="st-tag">${esc(st.tag)}</span><span class="st-text">${esc(st.text)}</span>${st.wait ? '<span class="st-dots"><i></i><i></i><i></i></span>' : ""}${this.playing ? '<button class="st-skip" id="playskip">Skip</button>' : ""}${d.winner && H.endHidden ? '<button class="st-skip" id="showresult">Show result</button>' : ""}</div>`;
  },

  /** The line being replayed (or just replayed), with what came of it. */
  captionHtml(d) {
    const c = this.caption;
    if (!c || (!c.text && !(c.events || []).length)) return "";
    const who = c.who === "game" ? "" : c.who === d.human ? "you" : "bot";
    const evs = (c.events || []).filter((e) => e.tag !== "info" || !c.text).slice(0, 4);
    return `<div class="fx-caption ${who} ${c.linger ? "linger" : ""}" data-seq="${c.seq}">
      ${who ? `<span class="cp-who">${who === "you" ? "You" : esc(H.tierName || "Bot")}</span>` : '<span class="cp-who game">Game</span>'}
      <div class="cp-body">${c.text ? `<div class="cp-text">${richText(c.text)}</div>` : ""}${evs.map((e) => `<div class="cp-ev ${e.tag}">${esc(e.text)}</div>`).join("")}</div></div>`;
  },

  // ---------- choosing targets on the board ----------

  /** Moves that do the same thing and differ only in target or payment share a key. */
  groupKey(m) {
    const l = m.label.replace(/\s*\{[^}]*\}\s*$/, "");
    const at = l.indexOf(" -> ");
    return at >= 0 ? l.slice(0, at) : l;
  },

  /** Group a card's moves; a group needs board targeting when it offers two or more targets. */
  groups(moves) {
    const out = new Map();
    for (const m of moves) {
      const k = this.groupKey(m);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(m);
    }
    return [...out.entries()].map(([key, ms]) => ({ key, moves: ms, targeted: ms.length > 1 && ms.every((m) => m.kind !== "move" && (m.targets || []).length > 0) && new Set(ms.map((m) => (m.targets || []).join("|"))).size > 1 }));
  },

  /** What to ask while choosing: "Choose a target for Onslaught." */
  promptFor(verb, name) {
    if (/^Cast$/i.test(verb)) return `Choose a target for ${name}.`;
    if (/^Use ability$/i.test(verb)) return `Choose a target for ${name}'s ability.`;
    return `${verb}: choose a target.`;
  },

  /** Start choosing targets for `moves` (all one action of one card). */
  startTarget({ name, moves, kind, prompt, key }) {
    closeMenus();
    this.target = { name, art: art(name), text: this.textOf(name), cands: moves, picked: [], kind: kind || "cast", prompt: prompt || `${name}: choose a target.`, key: key || null };
    this.refreshTarget();
    renderHuman();
  },

  /** A card's rules text, from wherever it is on the table or the chain. */
  textOf(name) {
    const b = H && H.data ? H.data.board : null;
    if (!b) return "";
    for (const c of b.chain) if (c.name === name) return c.text || "";
    for (const p of b.players) {
      for (const c of p.hand) if (c && c.name === name) return c.text || "";
      for (const u of p.base) if (u.name === name) return u.text || "";
      if (p.legend === name) return p.legendText || "";
      if (p.championCard && p.championCard.name === name) return p.championCard.text || "";
    }
    for (const bf of b.battlefields) for (const u of bf.units) if (u.name === name) return u.text || "";
    return "";
  },

  cancelTarget(keepFor) {
    if (!this.target) return;
    if (!keepFor) this.targetFor = null;
    this.target = null;
    document.body.classList.remove("targeting");
    document.querySelectorAll(".tgt-ok, .tgt-pick").forEach((el) => el.classList.remove("tgt-ok", "tgt-pick"));
    const bar = document.getElementById("tgtbar");
    if (bar) bar.remove();
  },

  /** Work out what may be picked next, given what has been picked. */
  refreshTarget() {
    const t = this.target;
    if (!t) return;
    const k = t.picked.length;
    t.live = t.cands.filter((m) => t.picked.every((p, i) => (m.targets || [])[i] === p));
    t.done = t.live.filter((m) => (m.targets || []).length === k);
    t.next = [...new Set(t.live.filter((m) => (m.targets || []).length > k).map((m) => m.targets[k]))];
  },

  /** A target's name for the strip: from the board, else from the move label. */
  targetName(uid) {
    const b = H.data.board;
    for (const p of b.players) {
      for (const u of p.base) if (u.id === uid) return u.dup ? `${u.name} #${u.dup}` : u.name;
      for (const c of p.hand) if (c && c.id === uid) return c.name;
    }
    for (const bf of b.battlefields) {
      if (bf.id === uid) return bf.name;
      for (const u of bf.units) if (u.id === uid) return u.dup ? `${u.name} #${u.dup}` : u.name;
    }
    return null;
  },

  /** Paint the targeting state onto the freshly rendered board, and the strip. */
  paintTarget() {
    const old = document.getElementById("tgtbar");
    if (old) old.remove();
    const t = this.target;
    document.body.classList.toggle("targeting", !!t);
    if (!t) return;
    const onBoard = new Set();
    for (const uid of t.next) {
      const els = document.querySelectorAll(`.gameroot [data-uid="${CSS.escape(uid)}"], .gameroot .bf2[data-drop="${CSS.escape(uid)}"]`);
      els.forEach((el) => el.classList.add("tgt-ok"));
      if (els.length) onBoard.add(uid);
    }
    for (const uid of t.picked) document.querySelectorAll(`.gameroot [data-uid="${CSS.escape(uid)}"], .gameroot .bf2[data-drop="${CSS.escape(uid)}"]`).forEach((el) => el.classList.add("tgt-pick"));
    const offBoard = t.next.filter((uid) => !onBoard.has(uid));
    const bar = document.createElement("div");
    bar.id = "tgtbar";
    bar.className = "tgtbar";
    const chips = (m) => {
      const pay = (m.label.match(/\{([^}]*)\}\s*$/) || [])[1] || "";
      return pay ? `<span class="tb-pay">Pay: ${esc(pay)}</span>` : "";
    };
    const says = (m) => {
      if (t.kind === "decide") {
        const n = (m.targets || []).map((u) => this.targetName(u) || "").filter(Boolean);
        return n.length ? `Choose ${n.join(", ")}` : m.label.replace(/^\w+ /, "").replace(/[[\]]/g, "") || "Choose";
      }
      return friendly(m, t.name).text;
    };
    const ask = t.next.length ? (t.picked.length ? "Choose the next target." : t.kind === "decide" ? "Choose a target on the board." : "Choose a target.") : "Confirm your choice.";
    const head = `${t.art ? `<img src="${esc(t.art)}" alt="">` : ""}<div class="tb-txt"><b>${esc(t.name)}</b><span>${esc(ask)}</span></div>`;
    const rules = t.text ? `<div class="tb-rules">${esc(t.text)}</div>` : "";
    let body = "";
    if (t.next.length) {
      body += `<div class="tb-hint">${onBoard.size ? "Click a glowing card on the board." : ""}${offBoard.length ? `${onBoard.size ? " Or choose here:" : "Choose here:"}` : ""}</div>`;
      if (offBoard.length) body += `<div class="tb-list">${offBoard.map((uid) => `<button class="tb-opt" data-tpick="${esc(uid)}">${esc(this.targetName(uid) || this.labelNameFor(uid) || uid)}</button>`).join("")}</div>`;
    }
    if (t.done.length) {
      body += `<div class="tb-list">${t.done.map((m) => `<button class="tb-go" data-tgo="${m.i}"><span>${esc(says(m))}</span>${chips(m)}</button>`).join("")}</div>`;
    }
    const extra = t.kind === "decide" ? (t.others || []).map((m) => `<button class="tb-opt" data-tgo="${m.i}">${esc(m.label.replace(/^\w+ /, "").replace(/[[\]]/g, "") || "Choose")}</button>`).join("") : "";
    bar.innerHTML = `<div class="tb-head">${head}</div>${rules}${body}${extra ? `<div class="tb-list">${extra}</div>` : ""}
      <div class="tb-foot">${t.picked.length ? '<button class="tb-back" data-tback="1">Back</button>' : ""}${t.kind === "decide" ? '<button class="tb-back" data-tlist="1">Show as a list</button>' : '<button class="tb-cancel" data-tcancel="1">Cancel</button>'}<span class="tb-keys">${t.done.length === 1 && !t.next.length ? "Enter to confirm. " : ""}${t.kind === "decide" ? "" : "Esc or right-click to cancel."}</span></div>`;
    document.body.appendChild(bar);
    bar.querySelectorAll("[data-tpick]").forEach((el) => (el.onclick = () => this.pick(el.dataset.tpick)));
    bar.querySelectorAll("[data-tgo]").forEach((el) => {
      el.onclick = () => this.confirm(Number(el.dataset.tgo));
      el.onmouseenter = () => highlightMove(H.data.moves.find((m) => m.i === Number(el.dataset.tgo)));
      el.onmouseleave = () => clearHighlights();
    });
    const back = bar.querySelector("[data-tback]");
    if (back) back.onclick = () => { t.picked.pop(); this.refreshTarget(); renderHuman(); };
    const cancel = bar.querySelector("[data-tcancel]");
    if (cancel) cancel.onclick = () => { this.cancelTarget(); renderHuman(); };
    const list = bar.querySelector("[data-tlist]");
    if (list) list.onclick = () => { H.listMode = this.targetFor; this.cancelTarget(true); renderHuman(); };
  },

  /** A target's name from the move labels ("cast X -> A, B"), for cards not on the board. */
  labelNameFor(uid) {
    const t = this.target;
    for (const m of t.live) {
      const k = (m.targets || []).indexOf(uid);
      const names = (m.label.replace(/\s*\{[^}]*\}\s*$/, "").split(" -> ")[1] || "").split(", ");
      if (k >= 0 && names[k]) return names[k];
    }
    return null;
  },

  pick(uid) {
    const t = this.target;
    if (!t || !t.next.includes(uid)) return;
    t.picked.push(uid);
    this.refreshTarget();
    renderHuman();
  },

  confirm(i) {
    this.cancelTarget();
    humanMove(i);
  },

  /** A click while choosing targets: a glowing card picks it; anything else on the board is refused. */
  onClick(e) {
    if (!this.target) return false;
    if (e.target.closest("#tgtbar, .gamebar, .pause, .logpanel, #inspect")) return false;
    const el = e.target.closest("[data-uid]");
    const bf = e.target.closest(".bf2[data-drop]");
    const uid = el && this.target.next.includes(el.dataset.uid) ? el.dataset.uid : bf && this.target.next.includes(bf.dataset.drop) ? bf.dataset.drop : null;
    if (uid) {
      e.stopPropagation();
      e.preventDefault();
      this.pick(uid);
      return true;
    }
    if (e.target.closest(".gameroot, .handlayer")) {
      e.stopPropagation();
      e.preventDefault();
      const bar = document.getElementById("tgtbar");
      if (bar) { bar.classList.remove("nudge"); void bar.offsetWidth; bar.classList.add("nudge"); }
      return true;
    }
    return false;
  },

  /**
   * A "choose a target" question (a trigger's target, Pit Rookie's buff) is asked on the
   * board when every answer is one card on it; otherwise the dialog asks it.
   */
  boardDecision(d, decisions) {
    if (d.prompt !== "chooseTargets" || d.split) return false;
    const key = `${d.board.turn}:${H.seq}:${decisions.map((m) => m.label).join("|")}`;
    if (H.listMode === key) return false;
    const targeted = decisions.filter((m) => (m.targets || []).length === 1);
    if (targeted.length < 2) return false;
    if (this.target && this.targetFor === key) return true;
    const top = d.board.chain.length ? d.board.chain[d.board.chain.length - 1] : null;
    const name = top ? top.name : "Choose";
    this.target = { name, art: art(name), text: top ? top.text || "" : "", cands: targeted, others: decisions.filter((m) => !(m.targets || []).length), picked: [], kind: "decide", prompt: `${top ? `${top.controller === d.human ? "Your" : `${H.tierName || "Bot"}'s`} ${top.name}` : "This choice"}: choose a target on the board.`, key };
    this.targetFor = key;
    this.refreshTarget();
    return true;
  },

  // ---------- inspect: a card, big ----------

  inspect(tipKey) {
    const info = TIPS.get(tipKey);
    if (!info) return;
    this.closeInspect();
    const m = document.createElement("div");
    m.id = "inspect";
    m.innerHTML = `<div class="in-box">${info.art ? `<img src="${esc(info.art)}" alt="">` : ""}<div class="in-tip">${tipHtml(info)}<button class="in-close">Close</button></div></div>`;
    m.onclick = () => this.closeInspect();
    document.body.appendChild(m);
    document.getElementById("preview").style.display = "none";
  },
  closeInspect() {
    const el = document.getElementById("inspect");
    if (el) el.remove();
  },
};

// Right-click a card to read it big; long-press does the same on a touch screen.
// While choosing targets, right-click cancels instead.
document.addEventListener("contextmenu", (e) => {
  if (!H || !document.querySelector(".gameroot")) return;
  if (PLAY.target && PLAY.target.kind !== "decide") { e.preventDefault(); PLAY.cancelTarget(); renderHuman(); return; }
  const el = e.target.closest ? e.target.closest("[data-tip]") : null;
  if (!el) return;
  e.preventDefault();
  PLAY.inspect(el.dataset.tip);
});
{
  let timer = null;
  let at = null;
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || !H) return;
    const el = e.target.closest ? e.target.closest("[data-tip]") : null;
    if (!el) return;
    at = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => { timer = null; PLAY.inspect(el.dataset.tip); }, 480);
  });
  const stop = () => { if (timer) clearTimeout(timer); timer = null; };
  document.addEventListener("pointerup", stop);
  document.addEventListener("pointercancel", stop);
  document.addEventListener("pointermove", (e) => { if (timer && at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > 10) stop(); });
}

document.addEventListener("keydown", (e) => {
  if (!H || !document.querySelector(".gameroot")) return;
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA")) return;
  if (document.getElementById("inspect")) { if (e.key === "Escape" || e.key === " ") { e.preventDefault(); PLAY.closeInspect(); } return; }
  if (PLAY.playing && (e.key === " " || e.key === "Escape")) { e.preventDefault(); PLAY.skip(); return; }
  if (PLAY.target) {
    if (e.key === "Escape" && PLAY.target.kind !== "decide") { e.preventDefault(); PLAY.cancelTarget(); renderHuman(); return; }
    if (e.key === "Enter" && PLAY.target.done.length === 1 && !PLAY.target.next.length) { e.preventDefault(); PLAY.confirm(PLAY.target.done[0].i); return; }
  }
  if (e.key === "Escape") closeMenus();
});

window.PLAY = PLAY;
