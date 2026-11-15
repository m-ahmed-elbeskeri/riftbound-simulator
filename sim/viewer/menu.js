// Front end: main menu → difficulty → deck select → game, plus collection,
// how-to-play and settings. The dev tools (runs, replays, bot-watching,
// training) are hidden until the logo is clicked 10 times.
// Uses globals from index.html: api, esc, art, H, renderHuman, loadRuns, setTab, closeMenus.

// The current champion networks; train.cmd copies each new best here.
const LEARNED = "value=models/current/best-value.json;policy=models/current/best-policy.json";
// Version 1 focuses on one deck: Master Yi (the "Wuju Bladesman" list), mirror match.
const FOCUS_DECK = "6";
const TIERS = [
  { id: "novice", rank: "Tier I", name: "Novice", level: 1, bot: "random", splash: "Teemo", desc: "Plays whatever it can. The place to learn the rules." },
  { id: "adept", rank: "Tier II", name: "Adept", level: 2, bot: "greedy:temp=0.08", splash: "Lux", desc: "Plays sensibly, but makes the odd loose choice." },
  { id: "veteran", rank: "Tier III", name: "Veteran", level: 3, bot: "greedy", splash: "Garen", desc: "Always takes the move that looks best right now." },
  { id: "master", rank: "Tier IV", name: "Master", level: 4, bot: `gumbel:ms=1000,sims=40@${LEARNED}`, splash: "Yasuo", desc: "Self-taught. Searches ahead with the networks it trained by playing itself." },
  { id: "grandmaster", rank: "Tier V", name: "Grandmaster", level: 5, bot: `tree:ms=2200,sims=96@${LEARNED}`, splash: "Zed", desc: "The same brain, thinking further ahead: it plays out your replies and its answers before it moves." },
  { id: "impossible", rank: "Cheats", name: "Impossible", level: 6, bot: `gumbel:cheat=1,rollout=1,ms=2200,sims=96@${LEARNED}`, splash: "Khazix", desc: "The Grandmaster brain, but it sees your hand and knows every draw, and plays both sides out with its trained judgement. It is not fair.", cheat: true },
];

// The trained play network (plan Phase B, `python -m rift.train`): one tier per checkpoint the
// server finds (`/api/networks`), played as the bot spec `net:<checkpoint>`.
/** A champion's splash by name, as Data Dragon keys them (the few that are not the name without spaces and marks). */
const DDRAGON_KEYS = { "Kai'Sa": "Kaisa", "Kha'Zix": "Khazix", LeBlanc: "Leblanc", "Renata Glasc": "Renata", "Cho'Gath": "Chogath", "Vel'Koz": "Velkoz", "Bel'Veth": "Belveth", Wukong: "MonkeyKing", "Nunu & Willump": "Nunu" };
const splashOf = (name) => `https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${DDRAGON_KEYS[name] ?? name.replace(/[^A-Za-z0-9]/g, "")}_0.jpg`;
const NET_TIER = { rank: "Network", level: 5, splash: "Viktor", desc: "The play network, trained by reinforcement learning on games against itself. No search: it answers in a moment." };

const store = {
  get(k, d) { try { const v = localStorage.getItem("rb-" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("rb-" + k, JSON.stringify(v)); } catch {} },
};

const MENU = {
  decks: null,
  pick: { tier: store.get("tier", "veteran"), mine: store.get("mine", "0"), bot: "random", champ: store.get("champ", null), opp: store.get("opp", "mirror"), set: store.get("set", "proper") },
  recorded: new Set(),
  logoClicks: 0,
  logoTimer: null,

  settings() {
    return Object.assign({ coach: false, autoPass: true, autoEnd: true, video: true, seat: "random", botSpeed: "normal", theme: "dark" }, store.get("settings", {}));
  },

  /** The fixed tiers, then a tier for each trained network the server has. */
  tiers() {
    const nets = (this.networks || []).map((n) => ({ ...NET_TIER, id: `net-${n.label}`, name: "Trained network", short: "Network", bot: n.spec, desc: `${NET_TIER.desc} Checkpoint ${n.label}.` }));
    return [...TIERS, ...nets];
  },

  async ensureNetworks() {
    if (!this.networks) this.networks = await api("/api/networks").catch(() => []);
    return this.networks;
  },

  async ensureDecks() {
    if (!this.decks) this.decks = await api("/api/decks");
    return this.decks;
  },

  root() {
    let el = document.getElementById("menu");
    if (!el) {
      el = document.createElement("div");
      el.id = "menu";
      document.body.appendChild(el);
    }
    return el;
  },

  frame(inner) {
    const s = this.settings();
    return `${s.video ? '<video class="bg" src="/assets/menu-bg.webm" autoplay muted loop playsinline></video>' : ""}<div class="veil"></div>${inner}`;
  },

  logo(small) {
    const emblem = `<svg class="emblem" viewBox="0 0 100 100" aria-hidden="true">
      <defs><linearGradient id="eg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7ecc8"/><stop offset=".5" stop-color="#c8aa6e"/><stop offset="1" stop-color="#6b4f1f"/></linearGradient>
      <radialGradient id="ec" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#cdfaf6"/><stop offset=".45" stop-color="#0ac8b9"/><stop offset="1" stop-color="#0ac8b900"/></radialGradient></defs>
      <polygon points="50,3 97,50 50,97 3,50" fill="none" stroke="url(#eg)" stroke-width="3"/>
      <polygon points="50,15 85,50 50,85 15,50" fill="#010a13" stroke="url(#eg)" stroke-width="1.5"/>
      <polygon points="50,27 73,50 50,73 27,50" fill="none" stroke="#c8aa6e" stroke-width="1" opacity=".7"/>
      <circle cx="50" cy="50" r="15" fill="url(#ec)" class="core"/>
      <path d="M50 30 L54 46 L70 50 L54 54 L50 70 L46 54 L30 50 L46 46 Z" fill="#f0e6d2" opacity=".95"/>
    </svg>`;
    if (small) return `<div class="rb-logo small" id="rblogo">${emblem}<div class="word" data-text="RIFTBOUND">RIFTBOUND</div></div>`;
    return `<div class="rb-logo big" id="rblogo">${emblem}<div class="wm"><div class="word" data-text="RIFTBOUND">RIFTBOUND</div>
      <div class="sub"><i></i><span>GAUNTLET</span><i></i></div></div></div>`;
  },

  record() { return store.get("rec", {}); },

  /** The table's colours: dark (default), light, or whatever the system uses. */
  applyTheme() {
    const t = this.settings().theme;
    const light = t === "light" || (t === "system" && window.matchMedia && matchMedia("(prefers-color-scheme: light)").matches);
    document.body.classList.toggle("theme-light", light);
  },

  show(screen = "main") {
    this.applyTheme();
    document.body.style.removeProperty("--p1");
    document.body.style.removeProperty("--p2");
    document.body.classList.add("menu-mode");
    document.body.classList.remove("game");
    if (typeof closeMenus === "function") closeMenus();
    this[screen]();
  },

  bindLogo() {
    const l = document.getElementById("rblogo");
    if (!l) return;
    l.onclick = () => {
      l.classList.remove("pulse"); void l.offsetWidth; l.classList.add("pulse");
      clearTimeout(this.logoTimer);
      this.logoClicks += 1;
      this.logoTimer = setTimeout(() => (this.logoClicks = 0), 2500);
      if (this.logoClicks >= 10) {
        this.logoClicks = 0;
        const on = !store.get("dev", false);
        store.set("dev", on);
        const t = document.createElement("div"); t.className = "devtoast"; t.textContent = on ? "Developer mode unlocked" : "Developer mode hidden";
        document.body.appendChild(t); setTimeout(() => t.remove(), 3000);
        this.main();
      }
    };
  },

  main() {
    const rec = this.record();
    const w = Object.values(rec).reduce((a, r) => a + (r.w || 0), 0);
    const l = Object.values(rec).reduce((a, r) => a + (r.l || 0), 0);
    const dev = store.get("dev", false);
    const first = !this.seenIntro;
    this.seenIntro = true;
    this.root().innerHTML = this.frame(`<canvas class="embers"></canvas><div class="rays"></div><div class="grain"></div>
    <div class="screen main">
      ${this.logo()}
      <div class="mm-list">
        <button class="mode-btn" data-go="champions">
          <span class="ico sym">⚔</span>
          <span class="txt"><b>Play</b><small>Choose your deck and the machine's, then your opponent</small></span>
          <span class="arr">›</span>
        </button>
        <button class="mode-btn locked" disabled title="Coming soon">
          <span class="ico lock">🔒</span>
          <span class="txt"><b>Bring Your Own Deck</b><small>Coming soon</small></span>
        </button>
        <button class="mode-btn" data-go="builder">
          <span class="ico sym">◆</span>
          <span class="txt"><b>Deck Builder</b><small>Build a registration, test it, or have the machine fill it in</small></span>
          <span class="arr">›</span>
        </button>
        <div class="mm-links">
          <button class="mm-link" data-go="options">Settings</button>
          ${dev ? '<button class="mm-link dev" data-go="dev">◆ Developer tools</button>' : ""}
        </div>
      </div>
      <div class="mm-foot"><div class="rec">Record vs the machine: <b>${w}</b> wins · <b>${l}</b> losses</div><div>Unofficial fan project · Riftbound © Riot Games</div></div>
    </div>
    ${first ? '<div class="intro"></div>' : ""}`);
    this.bindLogo();
    this.root().querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => this[b.dataset.go]()));
    this.startEmbers();
    this.bindParallax();
  },

  async loadMachine() {
    const el = document.getElementById("machine");
    if (!el) return;
    try {
      const m = await api("/api/machine");
      const it = m.lastIter;
      const gen = m.generation;
      el.querySelector(".gen").innerHTML = gen > 0 ? `Gen ${gen}<span>self-taught</span>` : `Gen 0<span>untrained</span>`;
      el.querySelector(".mt i").classList.toggle("live", !!m.training);
      el.querySelector(".st").innerHTML = [
        m.training ? "<b>Training right now</b>: playing itself and learning." : gen > 0 ? "Resting between training sessions." : "Hasn't beaten its predecessor yet.",
        it && it.policyAgreement != null ? `Predicts its own search <b>${Math.round(it.policyAgreement * 100)}%</b> of the time.` : "",
        it && it.arenaWinRate != null ? `Last trial: <b>${Math.round(it.arenaWinRate * 100)}%</b> vs the reigning version.` : "",
      ].filter(Boolean).join("<br>");
      const pct = it && it.arenaWinRate != null ? Math.round(it.arenaWinRate * 100) : 0;
      el.insertAdjacentHTML("beforeend", `<div class="bar"><div style="width:${pct}%"></div></div>`);
    } catch {
      el.querySelector(".st").textContent = "Offline.";
    }
  },

  bindParallax() {
    const v = this.root().querySelector("video.bg");
    if (!v) return;
    this.root().onmousemove = (e) => {
      const x = e.clientX / innerWidth - 0.5;
      const y = e.clientY / innerHeight - 0.5;
      v.style.transform = `scale(1.07) translate(${-x * 14}px, ${-y * 9}px)`;
    };
  },

  startEmbers() {
    cancelAnimationFrame(this.emberRaf || 0);
    const c = this.root().querySelector("canvas.embers");
    if (!c) return;
    const ctx = c.getContext("2d");
    const fit = () => { c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio; };
    fit();
    window.addEventListener("resize", fit);
    const N = 70;
    const make = (fresh) => ({
      x: Math.random() * c.width,
      y: fresh ? Math.random() * c.height : c.height + 20,
      r: (0.6 + Math.random() * 2.2) * devicePixelRatio,
      vy: (0.25 + Math.random() * 0.8) * devicePixelRatio,
      vx: (Math.random() - 0.5) * 0.3 * devicePixelRatio,
      phase: Math.random() * Math.PI * 2,
      hue: Math.random() < 0.7 ? [240, 190, 110] : [10, 200, 185],
      life: 0.4 + Math.random() * 0.6,
    });
    const ps = Array.from({ length: N }, () => make(true));
    const tick = (t) => {
      if (!document.body.classList.contains("menu-mode") || !c.isConnected) return;
      ctx.clearRect(0, 0, c.width, c.height);
      for (const p of ps) {
        p.y -= p.vy;
        p.x += p.vx + Math.sin(t / 1400 + p.phase) * 0.25 * devicePixelRatio;
        if (p.y < -20) Object.assign(p, make(false));
        const a = p.life * (0.35 + 0.35 * Math.sin(t / 600 + p.phase)) * Math.min(1, p.y / (c.height * 0.25));
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
        g.addColorStop(0, `rgba(${p.hue.join(",")},${Math.max(0, a)})`);
        g.addColorStop(1, `rgba(${p.hue.join(",")},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2);
        ctx.fill();
      }
      this.emberRaf = requestAnimationFrame(tick);
    };
    this.emberRaf = requestAnimationFrame(tick);
  },

  /** Deck select: your deck (a proper deck, or one of the field after the bans), the machine's deck, your seat and battlefield. */
  async champions() {
    const decks = await this.ensureDecks();
    const postban = decks.filter((d) => d.group === "postban").sort((a, b) => a.order - b.order);
    const set = this.pick.set === "postban" && postban.length ? "postban" : "proper";
    // The proper decks (sim/playtest/PLAYTEST.md), each marked by the server with its alias.
    const PROPER = [
      { alias: "yi", name: "Master Yi", title: "Wuju Bladesman", splash: "https://ddragon.leagueoflegends.com/cdn/img/champion/loading/MasterYi_0.jpg", clip: "https://d28xe8vt774jo5.cloudfront.net/champion-abilities/0011/ability_0011_Q1.webm" },
      { alias: "vex", name: "Vex", title: "The Gloomist", splash: "https://ddragon.leagueoflegends.com/cdn/img/champion/loading/Vex_0.jpg", clip: "https://d28xe8vt774jo5.cloudfront.net/champion-abilities/0711/ability_0711_Q1.webm" },
      { alias: "kennen", name: "Kennen", title: "Heart of the Tempest", splash: "https://ddragon.leagueoflegends.com/cdn/img/champion/loading/Kennen_0.jpg", clip: "https://d28xe8vt774jo5.cloudfront.net/champion-abilities/0085/ability_0085_Q1.webm" },
      { alias: "irelia", name: "Irelia", title: "Blade Dancer", splash: "https://ddragon.leagueoflegends.com/cdn/img/champion/loading/Irelia_0.jpg", clip: "https://d28xe8vt774jo5.cloudfront.net/champion-abilities/0039/ability_0039_Q1.webm" },
    ];
    // The field after the 2026-11-23 bans: each Legend's tournament list, banned cards replaced (the server's order).
    const CHAMPS = set === "proper"
      ? PROPER.map((c) => ({ ...c, ref: decks.find((d) => d.proper === c.alias)?.ref ?? null }))
      : postban.map((d, i) => {
          // The Legend card's name is its title ("The Exile"); the champion card names the character.
          const name = d.championName.split(", ")[0];
          return { alias: null, name, title: d.legendName, splash: splashOf(name), clip: null, ref: d.ref, note: `${i + 1}. ${d.note || ""}` };
        });
    const ready = CHAMPS.filter((c) => c.ref !== null);
    const sel = ready.find((c) => c.ref === this.pick.champ) || ready[0];
    this.pick.champ = sel.ref;
    if (this.pick.opp !== "mirror" && !ready.some((c) => c.ref === this.pick.opp)) this.pick.opp = "mirror";
    const deck = decks.find((d) => d.ref === sel.ref);
    const s = this.settings();
    // Battlefield: "random" is the Duel rule (R485.5); choosing one has the machine choose too.
    const bfIds = deck ? deck.spec.battlefields : [];
    if (!bfIds.includes(this.pick.bf)) this.pick.bf = "random";
    const bfOpts = [{ id: "random", name: "Random" }, ...bfIds.map((id, i) => ({ id, name: deck.battlefieldNames[i] }))];
    const groups = { unit: [], spell: [], gear: [] };
    for (const c of deck ? deck.cards : []) (groups[c.type] || (groups[c.type] = [])).push(c);
    const count = (arr) => arr.reduce((a, c) => a + c.n, 0);
    const cardList = (arr) => arr.map((c) => {
      const a = art(c.name);
      return `<div class="dl-card" data-art="${esc(a)}"><span class="thumb">${a ? `<img src="${esc(a)}" alt="">` : ""}</span><span class="n">${c.n}×</span><span class="nm">${esc(c.name)}</span><span class="cost">${c.cost}</span></div>`;
    }).join("");
    // In the post-ban list a Legend can have several decks: say which each is.
    const kindOf = (ref) => {
      const file = String(ref).split("/").pop();
      return /^found-/.test(file) ? "found build" : /^new-/.test(file) ? "new build" : /^built-/.test(file) ? "deck builder" : /-repaired\.json$/.test(file) ? "repaired list" : "tournament list";
    };
    const oppOpts = [{ ref: "mirror", name: "Same deck" }, ...ready.map((c) => ({ ref: c.ref, name: set === "postban" ? `${c.name}, ${c.title} (${kindOf(c.ref)})` : c.name }))];
    const oppPicker = oppOpts.length > 6
      ? `<select class="oppsel" data-opp-select="1">${oppOpts.map((o) => `<option value="${esc(o.ref)}" ${this.pick.opp === o.ref ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select>`
      : `<div class="seg">${oppOpts.map((o) => `<button class="${this.pick.opp === o.ref ? "on" : ""}" data-opp="${esc(o.ref)}">${esc(o.name)}</button>`).join("")}</div>`;
    const sub = set === "proper"
      ? "The four proper decks. Pick yours, then the machine's."
      : "The field after the 23 November bans: each Legend's tournament list, banned cards replaced, and the deck builder's two legal decks. The deck finder's builds come first; the rest in order of a round robin the machine played against itself.";
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div><div class="scr-title">Choose your deck</div><div class="scr-sub">${esc(sub)}</div></div>
        ${postban.length ? `<div class="seg setseg">${[["proper", "Proper decks"], ["postban", "After the bans"]].map(([k, label]) => `<button class="${set === k ? "on" : ""}" data-set="${k}">${label}</button>`).join("")}</div>` : ""}</div>
      <div class="champsel">
        <div class="champs">
          ${CHAMPS.map((c) => `<div class="champ ${c.ref === null ? "locked" : ""} ${c.ref !== null && c.ref === sel.ref ? "sel" : ""}" ${c.ref !== null ? `data-champ="${esc(c.ref)}"` : ""}>
            <img class="splash" src="${esc(c.splash)}" alt="" onerror="this.style.visibility='hidden'">${c.clip ? `<video class="anim" src="${esc(c.clip)}" muted loop playsinline preload="none"></video>` : ""}
            <div class="grad"></div><div class="body"><div class="nm">${esc(c.name)}</div><div class="tt">${c.ref === null ? "Coming soon" : esc(c.title)}</div>${c.note ? `<div class="note">${esc(c.note)}</div>` : ""}</div></div>`).join("")}
        </div>
        <div class="decklist">
          ${deck ? `<div class="dl-head"><div><div class="dl-title">${esc(sel.name)}: ${esc(sel.title)}</div>
            <div class="dl-meta">Legend <b>${esc(deck.legendName)}</b> · Champion <b>${esc(deck.championName)}</b> · ${count(deck.cards)} cards</div>
            <div class="dl-meta">Battlefields: ${esc(deck.battlefieldNames.join(" · "))}</div>
            ${sel.note ? `<div class="dl-meta">${esc(sel.note)}</div>` : ""}
            <div class="bfpick"><span>The machine plays</span>${oppPicker}</div>
            <div class="bfpick"><span>You go</span><div class="seg">${["first", "random", "second"].map((x) => `<button class="${s.seat === x ? "on" : ""}" data-seat="${x}">${x[0].toUpperCase() + x.slice(1)}</button>`).join("")}</div></div>
            <div class="bfpick"><span>Your battlefield</span><div class="seg">${bfOpts.map((b) => `<button class="${this.pick.bf === b.id ? "on" : ""}" data-bf="${esc(b.id)}" ${b.id !== "random" && art(b.name) ? `data-art="${esc(art(b.name))}"` : ""}>${esc(b.name)}</button>`).join("")}</div>
            <small>${this.pick.bf === "random" ? "Both picked at random, as a single game (Duel) has it. In a best-of-three match each player chooses: pick yours to play it that way." : "The machine chooses its own at the same time, knowing only your legend, as in a best-of-three match."}</small></div></div></div>
          <div class="dl-body">
            <div class="dl-sec"><h6>Units · ${count(groups.unit)}</h6>${cardList(groups.unit)}</div>
            <div class="dl-sec"><h6>Spells · ${count(groups.spell)}</h6>${cardList(groups.spell)}${groups.gear.length ? `<h6>Gear · ${count(groups.gear)}</h6>${cardList(groups.gear)}` : ""}</div>
          </div>` : '<p class="muted">Deck not found.</p>'}
        </div>
      </div>
      <div class="launch"><button class="hx-btn go" id="tonext"><span>Choose your opponent</span><span class="arr">›</span></button></div>
    </div>`);
    this.root().querySelector("[data-back]").onclick = () => this.main();
    this.root().querySelectorAll("[data-bf]").forEach((el) => (el.onclick = () => { this.pick.bf = el.dataset.bf; this.champions(); }));
    this.root().querySelectorAll("[data-opp]").forEach((el) => (el.onclick = () => { this.pick.opp = el.dataset.opp; store.set("opp", this.pick.opp); this.champions(); }));
    const oppSel = this.root().querySelector("[data-opp-select]");
    if (oppSel) oppSel.onchange = () => { this.pick.opp = oppSel.value; store.set("opp", this.pick.opp); this.champions(); };
    this.root().querySelectorAll("[data-set]").forEach((el) => (el.onclick = () => { this.pick.set = el.dataset.set; store.set("set", this.pick.set); this.champions(); }));
    this.root().querySelectorAll("[data-seat]").forEach((el) => (el.onclick = () => { store.set("settings", { ...this.settings(), seat: el.dataset.seat }); this.champions(); }));
    this.root().querySelectorAll("[data-champ]").forEach((el) => {
      el.onclick = () => { this.pick.champ = el.dataset.champ; store.set("champ", this.pick.champ); this.champions(); };
      const v = el.querySelector("video.anim");
      if (!v) return;
      el.onmouseenter = () => { v.preload = "auto"; v.currentTime = 0; v.play().catch(() => {}); el.classList.add("playing"); };
      el.onmouseleave = () => { el.classList.remove("playing"); setTimeout(() => { if (!el.classList.contains("playing")) v.pause(); }, 400); };
    });
    document.getElementById("tonext").onclick = () => this.play();
  },

  modes() {
    const yi = art("Master Yi, Tempered");
    const byo = art("Wuju Bladesman") || art("Rogue Assassin");
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div><div class="scr-title">Game mode</div><div class="scr-sub">How do you want to face the machine?</div></div></div>
      <div class="modes">
        <div class="mode yi" data-mode="mirror">
          <img class="splash" src="https://ddragon.leagueoflegends.com/cdn/img/champion/splash/MasterYi_0.jpg" alt="">
          <video class="anim" src="https://d28xe8vt774jo5.cloudfront.net/champion-abilities/0011/ability_0011_Q1.webm" muted loop playsinline preload="auto"></video>
          <div class="grad"></div><div class="champ-tag">Master Yi · Wuju Bladesman</div>
          <div class="body"><div class="rank">Available</div><div class="name">Mirror Match</div>
          <div class="desc">You and the machine both pilot <b>Master Yi</b>: the Wuju Bladesman list. Same cards, same odds: the better player wins.</div></div>
        </div>
        <div class="mode locked" title="Coming soon">
          ${byo ? `<img src="${esc(byo)}" alt="">` : ""}<div class="grad"></div>
          <div class="lock">🔒 Coming soon</div>
          <div class="body"><div class="rank">Locked</div><div class="name">Bring Your Own Deck</div>
          <div class="desc">Build or pick any list and take it into battle against the machine's best decks.</div></div>
        </div>
      </div>
    </div>`);
    this.root().querySelector("[data-back]").onclick = () => this.main();
    this.root().querySelector('[data-mode="mirror"]').onclick = () => this.play();
    // Hovering the champion plays his Alpha Strike (Riot's official ability clip).
    const card = this.root().querySelector(".mode.yi");
    const vid = card.querySelector("video.anim");
    card.onmouseenter = () => { vid.currentTime = 0; vid.play().catch(() => {}); card.classList.add("playing"); };
    card.onmouseleave = () => { card.classList.remove("playing"); setTimeout(() => { if (!card.classList.contains("playing")) vid.pause(); }, 400); };
  },

  async play() {
    await this.ensureNetworks();
    const rec = this.record();
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div><div class="scr-title">Choose your opponent</div><div class="scr-sub">Click a tier to start. Your record against each is shown.</div></div></div>
      <div class="tiers">${this.tiers().map((t) => {
        const r = rec[t.id] || { w: 0, l: 0 };
        const a = `https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${t.splash}_0.jpg`;
        return `<div class="tier ${t.cheat ? "cheat" : ""} ${this.pick.tier === t.id ? "sel" : ""}" data-tier="${t.id}">
          ${a ? `<img src="${esc(a)}" alt="">` : ""}<div class="grad"></div>
          <div class="body"><div class="rank">${t.rank}</div><div class="name">${t.name}</div>
          <div class="pips">${Array.from({ length: 6 }, (_, i) => `<i class="${i < t.level ? "on" : ""}"></i>`).join("")}</div>
          <div class="desc">${esc(t.desc)}</div><div class="rec">${r.w + r.l ? `You: <b>${r.w}</b>–${r.l}` : "Not yet played"}</div></div></div>`;
      }).join("")}</div>

    </div>`);
    this.root().querySelector("[data-back]").onclick = () => this.champions();
    // One click: pick the tier and go straight into the game.
    this.root().querySelectorAll("[data-tier]").forEach((el) => (el.onclick = () => {
      if (this.starting) return;
      this.starting = true;
      this.pick.tier = el.dataset.tier;
      store.set("tier", this.pick.tier);
      el.classList.add("sel", "launching");
      const isNet = this.tiers().some((t) => t.id === el.dataset.tier && String(t.bot).startsWith("net:"));
      el.querySelector(".rec").textContent = isNet ? "Loading the network (a few seconds)…" : "Shuffling up…";
      this.startFocus().finally(() => { this.starting = false; });
    }));
  },

  deckTile(d, sel, which) {
    const a = art(d.championName) || art(d.legendName);
    const evolved = d.ref.startsWith("decks/");
    return `<div class="dtile ${sel ? "sel" : ""}" data-${which}="${esc(d.ref)}" title="${esc(d.text)}">
      ${a ? `<img src="${esc(a)}" alt="">` : ""}<span class="tag ${evolved ? "evo" : ""}">${evolved ? (d.ref.includes("coached") ? "Coached" : "Evolved") : "Starter"}</span>
      <div class="cap"><b>${esc(d.legendName)}</b><span>${esc(d.championName)}</span></div></div>`;
  },

  async decksScreen() {
    const decks = await this.ensureDecks();
    const tier = this.tiers().find((t) => t.id === this.pick.tier) || TIERS[2];
    const s = this.settings();
    if (!decks.some((d) => d.ref === this.pick.mine)) this.pick.mine = decks[0].ref;
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div><div class="scr-title">Deck select</div><div class="scr-sub">Opponent: <b style="color:#f0e6d2">${tier.name}</b>: ${esc(tier.desc)}</div></div></div>
      <div class="deckcols">
        <div class="deckcol"><h4>Your deck</h4><div class="deckgrid">${decks.map((d) => this.deckTile(d, d.ref === this.pick.mine, "mine")).join("")}</div></div>
        <div class="deckcol"><h4>Opponent's deck</h4><div class="deckgrid">
          <div class="dtile random ${this.pick.bot === "random" ? "sel" : ""}" data-bot="random">${art("Kha'Zix, Mutating Horror") ? `<img src="${esc(art("Kha'Zix, Mutating Horror"))}" alt="">` : ""}<div class="q">?</div><div class="cap"><b>Random</b><span>a strong evolved list</span></div></div>
          ${decks.map((d) => this.deckTile(d, d.ref === this.pick.bot, "bot")).join("")}</div></div>
      </div>
      <div class="optrow">
        <span>You go</span><div class="seg" id="seatseg">${["first", "random", "second"].map((x) => `<button class="${s.seat === x ? "on" : ""}" data-seat="${x}">${x}</button>`).join("")}</div>
        <label><input type="checkbox" id="optcoach" ${s.coach ? "checked" : ""}> Coach hints</label>
      </div>
      <div class="launch"><div class="summary" id="launchsum"></div><button class="hx-btn go" id="battle"><span>Battle</span><span class="arr">›</span></button></div>
    </div>`);
    const sum = () => {
      const mine = decks.find((d) => d.ref === this.pick.mine);
      const bot = this.pick.bot === "random" ? "a random evolved deck" : decks.find((d) => d.ref === this.pick.bot)?.name;
      document.getElementById("launchsum").innerHTML = `<b>${esc(mine?.name || "")}</b><br>vs ${esc(tier.name)} on ${esc(bot || "")}`;
    };
    sum();
    this.root().querySelector("[data-back]").onclick = () => this.play();
    this.root().querySelectorAll("[data-mine]").forEach((el) => (el.onclick = () => { this.pick.mine = el.dataset.mine; store.set("mine", this.pick.mine); this.decksScreen(); }));
    this.root().querySelectorAll("[data-bot]").forEach((el) => (el.onclick = () => { this.pick.bot = el.dataset.bot; this.decksScreen(); }));
    this.root().querySelectorAll("[data-seat]").forEach((el) => (el.onclick = () => { store.set("settings", { ...this.settings(), seat: el.dataset.seat }); this.decksScreen(); }));
    document.getElementById("optcoach").onchange = (e) => store.set("settings", { ...this.settings(), coach: e.target.checked });
    document.getElementById("battle").onclick = () => this.start();
  },

  /** Your deck from the deck select, the machine's (the same one for a mirror), then play. */
  startFocus() {
    this.pick.mine = this.pick.champ || FOCUS_DECK;
    this.pick.bot = this.pick.opp && this.pick.opp !== "mirror" ? this.pick.opp : this.pick.mine;
    return this.start(this.pick.bf);
  },

  /** The same decks, opponent and battlefield choice again. */
  rematch() {
    return this.start(this.pick.bf || "random");
  },

  async start(battlefield = "random") {
    const decks = await this.ensureDecks();
    const tier = this.tiers().find((t) => t.id === this.pick.tier) || TIERS[2];
    const s = this.settings();
    const strong = decks.filter((d) => d.ref.startsWith("decks/evolved"));
    const botDeck = this.pick.bot === "random" ? (strong.length ? strong : decks)[Math.floor(Math.random() * (strong.length || decks.length))].ref : this.pick.bot;
    const seat = s.seat === "first" ? 0 : s.seat === "second" ? 1 : Math.random() < 0.5 ? 0 : 1;
    const btn = document.getElementById("battle"); if (btn) { btn.disabled = true; btn.textContent = "Shuffling…"; }
    try {
      const data = await api(`/api/human/new?hints=${s.coach ? 1 : 0}`, { method: "POST", body: JSON.stringify({ deck: this.pick.mine, botDeck, bot: tier.bot, seat, autoPass: s.autoPass, autoEnd: s.autoEnd, battlefield }) });
      this.last = { botDeck, seat };
      H = { id: data.id, data, sel: null, hints: s.coach, logOpen: store.get("logOpen", false), busy: false, seq: data.stepSeq, tier: tier.id, tierName: tier.short || tier.name };
      document.body.classList.remove("menu-mode");
      this.root().innerHTML = "";
      renderHuman();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = "Battle"; }
      alertBox(e.message);
    }
  },

  onGameOver(d) {
    if (!H || this.recorded.has(H.id) || !d.winner) return;
    this.recorded.add(H.id);
    const rec = this.record();
    const r = rec[H.tier] || { w: 0, l: 0 };
    if (d.winner === d.human) r.w += 1; else r.l += 1;
    rec[H.tier] = r;
    store.set("rec", rec);
  },

  async collection(sel) {
    const decks = await this.ensureDecks();
    const cur = decks.find((d) => d.ref === sel) || decks[0];
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div><div class="scr-title">Collection</div><div class="scr-sub">Every deck available: starters and the lists the machine evolved. Hover a card for its text.</div></div></div>
      <div class="coll"><div class="list">${decks.map((d) => `<div class="${d.ref === cur.ref ? "on" : ""}" data-d="${esc(d.ref)}">${esc(d.name)}</div>`).join("")}</div>
      <div class="cards"><div style="width:100%;color:#a09b8c;font-size:12.5px;margin-bottom:4px">Legend <b style="color:#f0e6d2">${esc(cur.legendName)}</b> · Champion <b style="color:#f0e6d2">${esc(cur.championName)}</b> · Battlefields: ${esc(cur.battlefieldNames.join(", "))}</div>
        ${cur.cards.map((c) => `<div class="cc" data-art="${esc(art(c.name))}">${art(c.name) ? `<img src="${esc(art(c.name))}" alt="">` : ""}${c.n}× ${esc(c.name)}</div>`).join("")}</div></div>
    </div>`);
    this.root().querySelector("[data-back]").onclick = () => this.main();
    this.root().querySelectorAll("[data-d]").forEach((el) => (el.onclick = () => this.collection(el.dataset.d)));
  },

  howto() {
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div class="scr-title">How to play</div></div>
      <div class="panel">
        <h5>Winning</h5><p>First to 8 points. Score by <b>conquering</b> a battlefield (winning it) and by <b>holding</b> battlefields at the start of your turn.</p>
        <h5>Playing cards</h5><ul>
          <li><b>Drag</b> a glowing card onto a battlefield or your base, or <b>click</b> it for its options. Runes are tapped for you automatically.</li>
          <li>A spell or ability with a target: click it, then click a glowing target on the board, then <b>Confirm</b>. Esc or right-click cancels.</li>
          <li><b>Right-click</b> any card (or long-press on a touch screen) to read it big.</li>
          <li>Click a <b>rune</b> to tap it (+1 energy) or recycle it (+1 power of its domain) yourself.</li>
          <li><b>Shift-click</b> several units, then drag one, to move them together.</li>
          <li>Your <b>face-down</b> cards glow on the battlefield when you can reveal them.</li></ul>
        <h5>The chain</h5><p>Spells and abilities stack in the centre. The last one added resolves first. When you have priority you may add a Reaction: or press <b>Pass</b> to let it resolve.</p>
        <h5>Reading the board</h5><p>Hover any card for its full text. Hover an option to see exactly which unit it targets. The log (top right) shows everything that happened.</p>
      </div></div>`);
    this.root().querySelector("[data-back]").onclick = () => this.main();
  },

  options() {
    const s = this.settings();
    const row = (k, label) => `<label><input type="checkbox" data-k="${k}" ${s[k] ? "checked" : ""}> ${label}</label>`;
    this.root().innerHTML = this.frame(`<div class="screen">
      <div class="scr-head"><button class="back-btn" data-back="1">‹</button><div class="scr-title">Settings</div></div>
      <div class="panel">
        ${row("coach", "Coach hints on by default (shows the best move and win chances)")}
        ${row("autoPass", "Auto-pass when all I can do is pass")}
        ${row("autoEnd", "Auto-end my turn when nothing is left to do")}
        ${row("video", "Animated main-menu background")}
        <h5>Bot speed</h5><p>How fast the machine's moves are replayed on the board. Space skips ahead during a game.</p>
        <div class="seg" id="speedseg">${["slow", "normal", "fast", "instant"].map((x) => `<button class="${s.botSpeed === x ? "on" : ""}" data-speed="${x}">${x[0].toUpperCase() + x.slice(1)}</button>`).join("")}</div>
        <h5>Table colours</h5>
        <div class="seg" id="themeseg">${[["dark", "Dark"], ["light", "Light"], ["system", "Match system"]].map(([x, l]) => `<button class="${s.theme === x ? "on" : ""}" data-theme="${x}">${l}</button>`).join("")}</div>
        <h5>Records</h5><p>Wins and losses are kept in this browser. <a href="#" id="resetrec" style="color:#0ac8b9">Reset records</a></p>
      </div></div>`);
    this.root().querySelector("[data-back]").onclick = () => this.main();
    this.root().querySelectorAll("[data-k]").forEach((el) => (el.onchange = () => { store.set("settings", { ...this.settings(), [el.dataset.k]: el.checked }); if (el.dataset.k === "video") this.options(); }));
    document.getElementById("resetrec").onclick = (e) => { e.preventDefault(); store.set("rec", {}); this.options(); };
    this.root().querySelectorAll("[data-speed]").forEach((el) => (el.onclick = () => { store.set("settings", { ...this.settings(), botSpeed: el.dataset.speed }); this.options(); }));
    this.root().querySelectorAll("[data-theme]").forEach((el) => (el.onclick = () => { store.set("settings", { ...this.settings(), theme: el.dataset.theme }); this.applyTheme(); this.options(); }));
  },

  builder() { location.href = "/builder"; },

  dev() {
    document.body.classList.remove("menu-mode");
    this.root().innerHTML = "";
    setTab("#tab-runs"); loadRuns();
    document.getElementById("view").innerHTML = '<p class="muted">Developer tools: runs, replays, training charts and bot-vs-bot games. Pick a run on the left.</p>';
  },
};

function alertBox(msg) {
  const t = document.createElement("div"); t.className = "devtoast"; t.style.borderColor = "#e84057"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 4000);
}

// Dev tools get a way back to the game's front end.
(() => {
  const b = document.createElement("button");
  b.className = "hx-btn devbar-back"; b.textContent = "‹ Main menu";
  b.onclick = () => MENU.show("main");
  document.body.appendChild(b);
})();

window.MENU = MENU;
// Start on the main menu unless the URL asks for the dev tools: #dev, or one
// run or one replay in them (#run/<name>, #replay/<name>/<game>, the deck builder's links).
{
  const run = location.hash.match(/^#run\/([^/]+)$/);
  const replay = location.hash.match(/^#replay\/([^/]+)\/(\d+)$/);
  if (run) { MENU.dev(); openRun(decodeURIComponent(run[1])); }
  else if (replay) { MENU.dev(); openGame(decodeURIComponent(replay[1]), Number(replay[2])); }
  else if (location.hash !== "#dev") MENU.show("main");
}

document.title = "Riftbound Gauntlet";
