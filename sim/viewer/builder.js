// The deck builder page (plan C10a, C10b). It draws what the server says and
// holds no rule of its own: legality, what a card would break, the curve and the
// splits all come back from /api/builder/check after every edit.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pc = (x) => `${(100 * x).toFixed(1)}%`;
const pcRange = (lo, hi) => `${Math.round(100 * lo)} to ${Math.round(100 * hi)}%`;

async function api(path, body) {
  const opts = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, opts);
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error || res.statusText), { status: res.status, details: json.details || [] });
  return json;
}

// Unfinished work stays in this browser; a deck only goes to disk once it is legal.
const store = {
  get(k, d) { try { const v = localStorage.getItem("rb-builder-" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("rb-builder-" + k, JSON.stringify(v)); } catch {} },
};

const COST_LABELS = ["0", "1", "2", "3", "4", "5", "6", "7+"];
const TYPE_LABELS = { unit: "Units", spell: "Spells", gear: "Gear" };
const EFFORT_LABELS = { quick: "Quick", standard: "Standard", deep: "Deep" };
const TABS = [
  { id: "test", label: "Test it" },
  { id: "build", label: "Build for me" },
  { id: "complete", label: "Complete my deck" },
  { id: "doctor", label: "Deck doctor" },
];

const S = {
  options: null,
  pool: null,
  byId: new Map(),
  art: {},
  decks: [],
  draft: null,
  must: {},
  never: [],
  check: null,
  filters: { text: "", domains: [], types: [], costs: [], keyword: "" },
  form: Object.assign({ tab: "test", fieldKind: "proper", refs: [], pilot: "greedy", effort: "quick", keepChampion: true, keepRunes: false, keepBattlefields: false }, store.get("form", {})),
  swaps: [],
  swapChampion: "",
  jobs: [],
  openReports: new Map(),
  checkSeq: 0,
};

function blankDraft(legend) {
  return { name: "", legend, champion: "", main: {}, sideboard: {}, runes: {}, battlefields: [], extraLegends: [] };
}

function toSpec() {
  const d = S.draft;
  return {
    name: d.name || `${S.pool ? S.pool.legend.name : "New"} deck`,
    legend: d.legend,
    champion: d.champion,
    main: d.main,
    battlefields: d.battlefields.filter(Boolean),
    runes: d.runes,
    ...(Object.keys(d.sideboard).length ? { sideboard: d.sideboard } : {}),
    ...(d.extraLegends.length ? { extraLegends: d.extraLegends } : {}),
  };
}

function toast(message, details = [], bad = false) {
  const t = document.createElement("div");
  t.className = `toast2 ${bad ? "bad" : ""}`;
  t.innerHTML = `${esc(message)}${details.length ? `<ul>${details.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), bad ? 9000 : 4000);
}
const fail = (e) => toast(e.message, e.details || [], true);

// ---------- start ----------

async function start() {
  S.options = await api("/api/builder/options");
  $("#note").textContent = S.options.note;
  fetch("/api/art").then((r) => r.json()).then((a) => { S.art = a; renderPool(); renderDeck(); }).catch(() => {});
  $("#legend").innerHTML = `<option value="">Choose a Legend</option>` + S.options.legends.map((l) => `<option value="${esc(l.id)}">${esc(l.name)} (${esc(l.domains.join(", "))})</option>`).join("");
  await refreshDecks();
  const saved = store.get("draft", null);
  Object.assign(S, { must: store.get("must", {}), never: store.get("never", []) });
  if (saved && saved.legend && S.options.legends.some((l) => l.id === saved.legend)) await setLegend(saved.legend, Object.assign(blankDraft(saved.legend), saved));
  else { S.draft = blankDraft(""); renderAll(); }
  bindStatic();
  renderJobForm();
  pollJobs();
}

async function refreshDecks() {
  S.decks = await api("/api/builder/decks");
  const groups = new Map();
  for (const d of S.decks) groups.set(d.group, [...(groups.get(d.group) || []), d]);
  $("#load").innerHTML = `<option value="">Choose a deck</option>` + [...groups].map(([g, ds]) => `<optgroup label="${esc(g)}">${ds.map((d) => `<option value="${esc(d.ref)}">${esc(d.name)}</option>`).join("")}</optgroup>`).join("");
}

async function setLegend(id, draft) {
  S.pool = id ? await api(`/api/builder/pool?legend=${encodeURIComponent(id)}`) : null;
  S.byId = new Map();
  if (S.pool) for (const c of [...S.pool.main, ...S.pool.battlefields]) S.byId.set(c.id, c);
  S.draft = draft || blankDraft(id);
  if (S.pool) {
    const legal = new Set(S.pool.main.map((c) => c.id));
    S.must = Object.fromEntries(Object.entries(S.must).filter(([c]) => legal.has(c)));
    S.never = S.never.filter((c) => legal.has(c) || S.byId.has(c));
  }
  S.swaps = [];
  S.swapChampion = "";
  $("#legend").value = id;
  $("#deckname").value = S.draft.name || "";
  buildFilters();
  renderAll();
  scheduleCheck(0);
}

function edited() {
  store.set("draft", S.draft);
  store.set("must", S.must);
  store.set("never", S.never);
  renderDeck();
  renderPool();
  renderJobForm();
  scheduleCheck();
}

let checkTimer = null;
function scheduleCheck(wait = 90) {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(runCheck, wait);
}

async function runCheck() {
  if (!S.draft || !S.draft.legend) { S.check = null; renderVerdict(); return; }
  const seq = ++S.checkSeq;
  try {
    const check = await api("/api/builder/check", { spec: toSpec() });
    if (seq !== S.checkSeq) return;
    S.check = check;
    // The card that asked for extra legends left: the choice no longer exists (R103.1).
    if (check.legendSlots === 0 && S.draft.extraLegends.length > 0) { S.draft.extraLegends = []; edited(); return; }
    renderVerdict();
    renderStats();
    renderDeck();
    renderPool();
    renderJobForm();
    runSwapCheck();
  } catch (e) { fail(e); }
}

// ---------- filters and pool ----------

function buildFilters() {
  if (!S.pool) { $("#fdomain").innerHTML = ""; $("#ftype").innerHTML = ""; $("#fcost").innerHTML = ""; return; }
  const chips = (key, values, label = (v) => v) => values.map((v) => `<button class="chip ${S.filters[key].includes(v) ? "on" : ""}" aria-pressed="${S.filters[key].includes(v)}" data-f="${key}" data-v="${esc(v)}">${v in { fury: 1, calm: 1, mind: 1, body: 1, chaos: 1, order: 1 } ? `<i class="dot ${esc(v)}"></i>` : ""}${esc(label(v))}</button>`).join("");
  S.filters.domains = S.filters.domains.filter((d) => [...S.pool.legend.domains, "colorless"].includes(d));
  $("#fdomain").innerHTML = chips("domains", [...S.pool.legend.domains, "colorless"]);
  $("#ftype").innerHTML = chips("types", ["unit", "spell", "gear", "champion", "signature"]);
  $("#fcost").innerHTML = chips("costs", COST_LABELS);
  const kws = [...new Set(S.pool.main.flatMap((c) => c.keywords))].sort();
  const current = S.filters.keyword;
  $("#fkeyword").innerHTML = `<option value="">Any keyword</option>` + kws.map((k) => `<option value="${esc(k)}" ${k === current ? "selected" : ""}>${esc(k.replace(/_/g, " "))}</option>`).join("");
  $$(".chip[data-f]").forEach((b) => (b.onclick = () => {
    const key = b.dataset.f; const v = b.dataset.v; const list = S.filters[key];
    S.filters[key] = list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
    b.classList.toggle("on");
    b.setAttribute("aria-pressed", String(S.filters[key].includes(v)));
    renderPool();
  }));
}

function matches(c) {
  const f = S.filters;
  if (f.domains.length) {
    const ds = c.domains.length ? c.domains : ["colorless"];
    if (!ds.some((d) => f.domains.includes(d))) return false;
  }
  if (f.types.length) {
    const hit = f.types.some((t) => (t === "champion" ? c.champion : t === "signature" ? c.signature : c.type === t));
    if (!hit) return false;
  }
  if (f.costs.length && !f.costs.includes(COST_LABELS[Math.min(7, c.energy)])) return false;
  if (f.keyword && !c.keywords.includes(f.keyword)) return false;
  if (f.text) {
    const q = f.text.toLowerCase();
    const hay = `${c.name} ${c.text} ${c.tags.join(" ")} ${c.keywords.join(" ")}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

const art = (name) => S.art[name] || "";

function renderPool() {
  const el = $("#pool");
  if (!S.pool) { el.innerHTML = `<p class="empty">Choose a Legend to see the cards its deck may hold.</p>`; $("#poolcount").textContent = ""; return; }
  const list = S.pool.main.filter(matches);
  $("#poolcount").textContent = `${list.length} of ${S.pool.main.length}`;
  const blocked = S.check ? S.check.blocked : { main: {}, side: {} };
  const keep = el.scrollTop;
  el.innerHTML = list.map((c) => {
    const inMain = S.draft.main[c.id] || 0;
    const inSide = S.draft.sideboard[c.id] || 0;
    const bm = blocked.main[c.id];
    const bs = blocked.side[c.id];
    const never = S.never.includes(c.id);
    const must = S.must[c.id] || 0;
    const a = art(c.name);
    const sub = [c.type, c.might != null ? `might ${c.might}` : "", ...c.power, c.champion ? "champion" : "", c.signature ? "signature" : "", ...c.keywords.slice(0, 2)].filter(Boolean).join(", ");
    return `<div class="pc" data-card="${esc(c.id)}">
      <span class="cost" aria-label="cost ${c.energy}">${c.energy}</span>
      ${a ? `<img class="thumb" loading="lazy" src="${esc(a)}" alt="">` : `<span class="thumb"></span>`}
      <div style="min-width:0"><div class="nm">${c.domains.map((d) => `<i class="dot ${esc(d)}"></i>`).join("")} ${esc(c.name)}</div><div class="sub">${esc(sub)}</div></div>
      <div class="acts">
        ${inMain + inSide ? `<span class="have" title="In main deck, then sideboard">${inMain}${inSide ? `+${inSide}` : ""}</span>` : ""}
        <button class="mini" data-add="main" data-id="${esc(c.id)}" ${bm ? `disabled title="${esc(bm)}"` : `title="Add one to the main deck"`}>Main</button>
        <button class="mini" data-add="side" data-id="${esc(c.id)}" ${bs ? `disabled title="${esc(bs)}"` : `title="Add one to the sideboard"`}>Side</button>
        <button class="mini ${must ? "on" : ""}" data-must="${esc(c.id)}" title="Jobs must include this card">Must</button>
        <button class="mini never ${never ? "on" : ""}" data-never="${esc(c.id)}" title="Jobs must leave this card out">Never</button>
      </div></div>`;
  }).join("") || `<p class="empty">No cards match these filters.</p>`;
  el.scrollTop = keep;
  $$("[data-add]", el).forEach((b) => (b.onclick = () => addCard(b.dataset.id, b.dataset.add)));
  $$("[data-must]", el).forEach((b) => (b.onclick = () => toggleMust(b.dataset.must)));
  $$("[data-never]", el).forEach((b) => (b.onclick = () => toggleNever(b.dataset.never)));
}

function addCard(id, where) {
  const box = where === "side" ? S.draft.sideboard : S.draft.main;
  box[id] = (box[id] || 0) + 1;
  edited();
}

function removeCard(id, where) {
  const box = where === "side" ? S.draft.sideboard : S.draft.main;
  if (!box[id]) return;
  box[id] -= 1;
  if (box[id] === 0) delete box[id];
  if (where === "main" && (S.must[id] || 0) > (box[id] || 0)) {
    if (box[id]) S.must[id] = box[id]; else delete S.must[id];
  }
  edited();
}

function toggleMust(id) {
  if (S.must[id]) delete S.must[id];
  else { S.must[id] = Math.max(1, S.draft.main[id] || 0); S.never = S.never.filter((x) => x !== id); }
  edited();
}

function toggleNever(id) {
  if (S.never.includes(id)) S.never = S.never.filter((x) => x !== id);
  else { S.never = [...S.never, id]; delete S.must[id]; }
  edited();
}

// ---------- the registration ----------

function cardRow(id, n, where) {
  const c = S.byId.get(id);
  const name = c ? c.name : id;
  const isChampion = where === "main" && id === S.draft.champion;
  const blocked = S.check ? S.check.blocked[where === "side" ? "side" : "main"][id] : null;
  const locked = where === "main" && (S.must[id] || 0) > 0;
  return `<div class="dl" data-card="${esc(id)}">
    <span class="cost">${c ? c.energy : "?"}</span>
    <span class="nm">${esc(name)}${isChampion ? "<b>champion</b>" : ""}</span>
    <span class="ctl">
      ${where === "main" ? `<button class="mini ${locked ? "on" : ""}" data-lock="${esc(id)}" title="Keep these copies when a job fills the rest">${locked ? "Locked" : "Lock"}</button>` : ""}
      <button class="mini" data-rm="${esc(id)}" data-where="${where}" aria-label="Remove one ${esc(name)}">-</button>
      <span class="have">${n}</span>
      <button class="mini" data-more="${esc(id)}" data-where="${where}" aria-label="Add one ${esc(name)}" ${blocked ? `disabled title="${esc(blocked)}"` : ""}>+</button>
    </span></div>`;
}

function renderDeck() {
  const d = S.draft;
  if (!d) return;
  const ready = Boolean(S.pool);
  $("#deckcol").style.opacity = ready ? 1 : 0.5;
  const champs = ready ? S.pool.champions : [];
  $("#champion").innerHTML = `<option value="">Choose a champion</option>` + champs.map((id) => `<option value="${esc(id)}" ${id === d.champion ? "selected" : ""}>${esc(S.byId.get(id)?.name || id)}</option>`).join("");
  const stats = S.check ? S.check.stats : { main: 0, sideboard: 0, runes: 0 };
  $("#maincount").textContent = `${stats.main} of ${ready ? S.pool.limits.main : 40}`;
  $("#sidecount").textContent = `${stats.sideboard} of ${ready ? S.pool.limits.sideboard : 10}`;
  $("#runecount").textContent = `${stats.runes} of ${ready ? S.pool.limits.runes : 12}`;

  const groups = { unit: [], spell: [], gear: [], other: [] };
  for (const [id, n] of Object.entries(d.main)) {
    const c = S.byId.get(id);
    (groups[c ? c.type : "other"] || groups.other).push([id, n, c]);
  }
  const order = ([a, , x], [b, , y]) => (x?.energy ?? 99) - (y?.energy ?? 99) || (x?.name ?? a).localeCompare(y?.name ?? b);
  const mainHtml = Object.entries(groups).filter(([, xs]) => xs.length).map(([t, xs]) =>
    `<div class="group">${esc(TYPE_LABELS[t] || "Not in this pool")} (${xs.reduce((a, [, n]) => a + n, 0)})</div>${xs.sort(order).map(([id, n]) => cardRow(id, n, "main")).join("")}`).join("");
  $("#mainlist").innerHTML = mainHtml || `<p class="empty">Add cards from the pool, or let "Build for me" start you off.</p>`;

  const sideEntries = Object.entries(d.sideboard);
  $("#sidelist").innerHTML = sideEntries.map(([id, n]) => cardRow(id, n, "side")).join("") || `<p class="empty">Empty. Up to 10 cards for between games.</p>`;
  renderSwaps();

  const domains = ready ? S.pool.legend.domains : [];
  $("#runes").innerHTML = domains.map((dm) => `<div class="runerow"><span><i class="dot ${esc(dm)}"></i> ${esc(dm)}</span>
    <span class="ctl" style="display:flex;gap:3px;align-items:center"><button class="mini" data-rune="${esc(dm)}" data-by="-1" aria-label="One fewer ${esc(dm)} rune">-</button><span class="have">${d.runes[dm] || 0}</span><button class="mini" data-rune="${esc(dm)}" data-by="1" aria-label="One more ${esc(dm)} rune">+</button></span><span></span></div>`).join("");

  const bfs = ready ? S.pool.battlefields : [];
  $("#battlefields").innerHTML = [0, 1, 2].map((i) => `<select data-bf="${i}" aria-label="Battlefield ${i + 1}"><option value="">Choose battlefield ${i + 1}</option>${bfs.map((b) => `<option value="${esc(b.id)}" ${d.battlefields[i] === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select>`).join("");

  const slots = S.check ? S.check.legendSlots : 0;
  $("#extralegends").innerHTML = slots > 0 ? `<h3>Chosen legends <small>up to ${slots}, for Neeko</small></h3>` + Array.from({ length: slots }, (_, i) =>
    `<select data-xl="${i}" aria-label="Chosen legend ${i + 1}"><option value="">None</option>${S.pool.legends.map((l) => `<option value="${esc(l.id)}" ${d.extraLegends[i] === l.id ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select>`).join("") : "";

  $$("[data-rm]").forEach((b) => (b.onclick = () => removeCard(b.dataset.rm, b.dataset.where)));
  $$("[data-more]").forEach((b) => (b.onclick = () => addCard(b.dataset.more, b.dataset.where)));
  $$("[data-lock]").forEach((b) => (b.onclick = () => {
    const id = b.dataset.lock;
    if (S.must[id]) delete S.must[id]; else S.must[id] = d.main[id];
    edited();
  }));
  $$("[data-rune]").forEach((b) => (b.onclick = () => {
    const dm = b.dataset.rune;
    const n = (d.runes[dm] || 0) + Number(b.dataset.by);
    if (n <= 0) delete d.runes[dm]; else d.runes[dm] = n;
    edited();
  }));
  $$("[data-bf]").forEach((sel) => (sel.onchange = () => {
    const next = [d.battlefields[0] || "", d.battlefields[1] || "", d.battlefields[2] || ""];
    next[Number(sel.dataset.bf)] = sel.value;
    d.battlefields = next;
    edited();
  }));
  $$("[data-xl]").forEach((sel) => (sel.onchange = () => {
    const next = Array.from({ length: slots }, (_, i) => d.extraLegends[i] || "");
    next[Number(sel.dataset.xl)] = sel.value;
    d.extraLegends = next.filter(Boolean);
    edited();
  }));
}

/** 403.4: try an exchange between games. `sideboarded()` on the server decides. */
function renderSwaps() {
  const d = S.draft;
  const el = $("#swaps");
  const sideIds = Object.keys(d.sideboard);
  if (!sideIds.length) { el.innerHTML = ""; return; }
  const nameOf = (id) => S.byId.get(id)?.name || id;
  el.innerHTML = `<div class="swapbox"><div class="group" style="margin-top:0">Try an exchange between games</div>
    <div class="line"><select id="swapin" aria-label="Card in from the sideboard">${sideIds.map((id) => `<option value="${esc(id)}">In: ${esc(nameOf(id))}</option>`).join("")}</select>
    <select id="swapout" aria-label="Card out of the main deck">${Object.keys(d.main).map((id) => `<option value="${esc(id)}">Out: ${esc(nameOf(id))}</option>`).join("")}</select>
    <button class="mini" id="swapadd">Add</button></div>
    <div class="line"><select id="swapchamp" aria-label="Champion after the exchange"><option value="">Same champion</option>${S.pool.champions.map((id) => `<option value="${esc(id)}" ${id === S.swapChampion ? "selected" : ""}>${esc(nameOf(id))}</option>`).join("")}</select></div>
    ${S.swaps.map(([i, o], k) => `<div class="line"><span>In ${esc(nameOf(i))}, out ${esc(nameOf(o))}</span><button class="mini" data-swaprm="${k}">Remove</button></div>`).join("")}
    <div class="res" id="swapres"></div></div>`;
  $("#swapadd").onclick = () => { S.swaps.push([$("#swapin").value, $("#swapout").value]); renderSwaps(); runSwapCheck(); };
  $("#swapchamp").onchange = (e) => { S.swapChampion = e.target.value; runSwapCheck(); };
  $$("[data-swaprm]", el).forEach((b) => (b.onclick = () => { S.swaps.splice(Number(b.dataset.swaprm), 1); renderSwaps(); runSwapCheck(); }));
  showSwapResult();
}

let swapResult = null;
async function runSwapCheck() {
  if (!S.swaps.length && !S.swapChampion) { swapResult = null; showSwapResult(); return; }
  try {
    swapResult = await api("/api/builder/swaps", { spec: toSpec(), swaps: S.swaps, champion: S.swapChampion });
    showSwapResult();
  } catch (e) { fail(e); }
}
function showSwapResult() {
  const el = $("#swapres");
  if (!el) return;
  if (!swapResult) { el.textContent = ""; el.className = "res"; return; }
  el.className = `res ${swapResult.legal ? "ok" : "no"}`;
  el.innerHTML = swapResult.legal ? `Legal: ${swapResult.main} main deck cards, ${swapResult.sideboard} in the sideboard.` : `Not legal: ${swapResult.errors.map(esc).join(" ")}`;
}

function renderVerdict() {
  const v = $("#verdict");
  const box = $("#legality");
  const c = S.check;
  if (!c) { v.textContent = "No deck yet"; v.className = "verdict"; box.className = "legality"; box.textContent = "Choose a Legend to start."; $("#save").disabled = true; return; }
  v.textContent = c.legal ? "Legal" : `${c.errors.length} to fix`;
  v.className = `verdict ${c.legal ? "ok" : "no"}`;
  box.className = `legality ${c.legal ? "ok" : ""}`;
  box.innerHTML = c.legal ? "Legal: this deck can be registered." : `<ul>${c.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`;
  $("#save").disabled = !c.legal;
  $("#save").title = c.legal ? "Save to decks/custom" : "Only a legal deck can be saved. Your draft stays in this browser.";
}

// ---------- the numbers ----------

function splitBar(entries) {
  const total = entries.reduce((a, [, n]) => a + n, 0) || 1;
  return `<div class="split">${entries.filter(([, n]) => n > 0).map(([d, n]) => `<i class="${esc(d)}" style="width:${(100 * n) / total}%" title="${esc(d)}: ${n}"></i>`).join("")}</div>
    <div class="splitlabel">${entries.filter(([, n]) => n > 0).map(([d, n]) => `<span><i class="dot ${esc(d)}"></i> ${esc(d)} ${n}</span>`).join("")}</div>`;
}

function renderStats() {
  const c = S.check;
  const el = $("#stats");
  if (!c) { el.innerHTML = `<p class="empty">The curve and the splits show up here.</p>`; return; }
  const st = c.stats;
  const max = Math.max(1, ...st.curve.map((x) => x.unit + x.spell + x.gear));
  el.innerHTML = `<div class="statgrid">
      <div class="stat"><b>${st.main}</b><span>main deck</span></div>
      <div class="stat"><b>${st.averageCost.toFixed(2)}</b><span>average cost</span></div>
      <div class="stat"><b>${st.types.unit}</b><span>units</span></div>
      <div class="stat"><b>${st.types.spell + st.types.gear}</b><span>spells and gear</span></div>
    </div>
    <div class="curve" role="img" aria-label="Cards by energy cost: ${st.curve.map((x, i) => `${COST_LABELS[i]}: ${x.unit + x.spell + x.gear}`).join(", ")}">
      ${st.curve.map((x, i) => {
        const total = x.unit + x.spell + x.gear;
        const seg = (t) => (x[t] ? `<span class="seg ${t}" style="height:${(78 * x[t]) / max}px" title="Cost ${COST_LABELS[i]}: ${x[t]} ${t}"></span>` : "");
        return `<div class="bar" title="Cost ${COST_LABELS[i]}: ${x.unit} units, ${x.spell} spells, ${x.gear} gear">${seg("unit")}${seg("spell")}${seg("gear")}<span class="n">${total || ""}</span></div>`;
      }).join("")}
    </div>
    <div class="curvex">${COST_LABELS.map((l) => `<span>${l}</span>`).join("")}</div>
    <div class="legend"><span><i class="sw unit"></i>Units</span><span><i class="sw spell"></i>Spells</span><span><i class="sw gear"></i>Gear</span><span>by energy cost</span></div>
    <div class="dsplit"><div class="group" style="margin:0">Cards by domain</div>${splitBar(Object.entries(st.domains))}</div>
    <div class="dsplit"><div class="group" style="margin:0">Power the cards ask for</div>${splitBar(Object.entries(st.pips))}</div>
    <div class="dsplit"><div class="group" style="margin:0">Runes</div>${splitBar(Object.entries(S.draft.runes))}</div>`;
}

function renderAll() {
  renderPool();
  renderDeck();
  renderVerdict();
  renderStats();
}

// ---------- job forms ----------

function fieldSize() {
  const f = S.form;
  if (f.fieldKind === "proper") return 4;
  if (f.fieldKind === "meta") return S.decks.filter((d) => d.group === "Meta" && d.legal).length;
  return f.refs.length;
}

function gamesEstimate() {
  const opp = Math.max(1, fieldSize());
  const e = S.form.effort;
  const eff = S.options.efforts;
  if (S.form.tab === "test") return eff.test[e].games * opp;
  if (S.form.tab === "doctor") return eff.doctor[e].climb * (eff.doctor[e].budget + 6 * opp * eff.doctor[e].confirm);
  const s = eff.search[e];
  return s.gens * s.pop * opp * s.games + Math.min(4, s.pop) * opp * s.final;
}

function constraintChips() {
  const nameOf = (id) => S.byId.get(id)?.name || id;
  const must = Object.entries(S.must).map(([id, n]) => `<button class="conchip" data-unmust="${esc(id)}" title="Remove this requirement">${n}x ${esc(nameOf(id))}</button>`);
  const never = S.never.map((id) => `<button class="conchip never" data-unnever="${esc(id)}" title="Remove this exclusion">Never ${esc(nameOf(id))}</button>`);
  return must.length + never.length ? `<div class="conchips">${[...must, ...never].join("")}</div>` : `<p class="help">No constraints. Use Must and Never in the pool, or Lock in the main deck.</p>`;
}

function pickList() {
  const groups = new Map();
  for (const d of S.decks) groups.set(d.group, [...(groups.get(d.group) || []), d]);
  return `<div class="picklist">${[...groups].map(([g, ds]) => `<div class="grp">${esc(g)}</div>${ds.map((d) => `<label class="${d.legal ? "" : "bad"}" title="${esc(d.legendName)}${d.legal ? "" : ", not legal"}"><input type="checkbox" data-pick="${esc(d.ref)}" ${S.form.refs.includes(d.ref) ? "checked" : ""} ${d.legal ? "" : "disabled"}> ${esc(d.name)}</label>`).join("")}`).join("")}</div>`;
}

function renderJobForm() {
  if (!S.options) return;
  const f = S.form;
  const pickerOpen = $(".picklist");
  const pickerScroll = pickerOpen ? pickerOpen.scrollTop : 0;
  $("#jobtabs").innerHTML = TABS.map((t) => `<button class="tab ${t.id === f.tab ? "on" : ""}" role="tab" aria-selected="${t.id === f.tab}" data-tab="${t.id}">${esc(t.label)}</button>`).join("");
  $$("[data-tab]").forEach((b) => (b.onclick = () => { f.tab = b.dataset.tab; store.set("form", f); renderJobForm(); }));

  const legal = S.check?.legal === true;
  const hasLegend = Boolean(S.draft?.legend);
  const help = {
    test: "Plays this deck against the field and reports win rates with 95% intervals and replays. Needs a legal deck.",
    build: "Evolves a whole deck from random lists under this Legend, and adds a rough sideboard from the cards that nearly made it. Ignores the draft on the left except for your Must and Never cards.",
    complete: "Keeps the cards you locked, starts from everything else in your draft, and fills and evolves the rest.",
    doctor: "Tries one-card swaps, rune splits and battlefield changes to your legal deck, and reports what helped with intervals.",
  }[f.tab];
  const canRun = f.tab === "test" || f.tab === "doctor" ? legal : hasLegend;
  const why = !hasLegend ? "Choose a Legend first." : (f.tab === "test" || f.tab === "doctor") && !legal ? "This job needs a legal deck. See what to fix under Registration." : "";
  const pilot =S.options.pilots.find((p) => p.id === f.pilot) || S.options.pilots[0];
  $("#jobform").innerHTML = `<div class="form">
    <p class="help">${esc(help)}</p>
    <div><label>Field to beat</label><div class="radio">
      ${[["proper", "Proper decks"], ["meta", "decks/meta"], ["picked", "Picked lists"]].map(([v, l]) => `<label><input type="radio" name="fieldkind" value="${v}" ${f.fieldKind === v ? "checked" : ""}> ${l}</label>`).join("")}
    </div></div>
    ${f.fieldKind === "picked" ? pickList() : ""}
    <div><label for="pilot">Pilot, on both sides</label><select id="pilot">${S.options.pilots.map((p) => `<option value="${esc(p.id)}" ${p.id === pilot.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</select><p class="help">${esc(pilot.note)}</p></div>
    <div><label for="effort">Effort</label><select id="effort">${Object.entries(EFFORT_LABELS).map(([v, l]) => `<option value="${v}" ${f.effort === v ? "selected" : ""}>${l}</option>`).join("")}</select><p class="help">About ${gamesEstimate().toLocaleString()} games.</p></div>
    ${f.tab === "complete" ? `<div class="radio">
        <label><input type="checkbox" id="keepchamp" ${f.keepChampion ? "checked" : ""}> Keep my champion</label>
        <label><input type="checkbox" id="keeprunes" ${f.keepRunes ? "checked" : ""}> Keep my runes</label>
        <label><input type="checkbox" id="keepbfs" ${f.keepBattlefields ? "checked" : ""}> Keep my battlefields</label>
      </div>` : ""}
    ${f.tab !== "test" ? `<div><label>Must include and must exclude</label>${constraintChips()}</div>` : ""}
    <div><button class="btn primary" id="runjob" ${canRun ? "" : "disabled"}>${esc(TABS.find((t) => t.id === f.tab).label)}</button>${why ? `<p class="help" style="margin-top:4px">${esc(why)}</p>` : ""}</div>
  </div>`;
  const list = $(".picklist");
  if (list) list.scrollTop = pickerScroll;
  $$("input[name=fieldkind]").forEach((r) => (r.onchange = () => { f.fieldKind = r.value; store.set("form", f); renderJobForm(); }));
  $$("[data-pick]").forEach((c) => (c.onchange = () => {
    f.refs = c.checked ? [...f.refs, c.dataset.pick] : f.refs.filter((x) => x !== c.dataset.pick);
    store.set("form", f);
    renderJobForm();
  }));
  $("#pilot").onchange = (e) => { f.pilot = e.target.value; store.set("form", f); renderJobForm(); };
  $("#effort").onchange = (e) => { f.effort = e.target.value; store.set("form", f); renderJobForm(); };
  const bindKeep = (id, key) => { const el = document.getElementById(id); if (el) el.onchange = () => { f[key] = el.checked; store.set("form", f); }; };
  bindKeep("keepchamp", "keepChampion");
  bindKeep("keeprunes", "keepRunes");
  bindKeep("keepbfs", "keepBattlefields");
  $$("[data-unmust]").forEach((b) => (b.onclick = () => { delete S.must[b.dataset.unmust]; edited(); }));
  $$("[data-unnever]").forEach((b) => (b.onclick = () => { S.never = S.never.filter((x) => x !== b.dataset.unnever); edited(); }));
  $("#runjob").onclick = runJob;
}

async function runJob() {
  const f = S.form;
  const d = S.draft;
  const req = {
    kind: f.tab,
    field: f.fieldKind === "picked" ? { kind: "picked", refs: f.refs } : { kind: f.fieldKind },
    pilot: f.pilot,
    effort: f.effort,
  };
  if (f.tab === "build") req.legend = d.legend;
  else req.spec = toSpec();
  if (f.tab !== "test") {
    req.constraints = { include: S.must, exclude: S.never };
    if (f.tab === "complete") {
      if (f.keepChampion && d.champion) req.constraints.champion = d.champion;
      if (f.keepRunes && Object.keys(d.runes).length) req.constraints.runes = d.runes;
      if (f.keepBattlefields && d.battlefields.some(Boolean)) req.constraints.battlefields = d.battlefields.filter(Boolean);
    }
  }
  try {
    await api("/api/builder/jobs", req);
    await pollJobs();
  } catch (e) { fail(e); }
}

// ---------- job list ----------

let pollTimer = null;
async function pollJobs() {
  clearTimeout(pollTimer);
  try {
    S.jobs = await api("/api/builder/jobs");
    renderJobs();
  } catch {}
  const live = S.jobs.some((j) => j.status === "running" || j.status === "queued");
  pollTimer = setTimeout(pollJobs, live ? 1200 : 8000);
}

function eta(j) {
  if (j.status !== "running" || !j.started || !j.progress.done || !j.progress.total) return "";
  const secs = (Date.now() - new Date(j.started).getTime()) / 1000;
  const left = Math.max(0, secs * (j.progress.total / j.progress.done - 1));
  const label = left >= 90 ? `${Math.round(left / 60)} min` : `${Math.round(left)} s`;
  return `, about ${label} left`;
}

const replayHref = (run, i) => `/#replay/${encodeURIComponent(run)}/${i}`;

function matchupTable(j) {
  const r = j.result;
  if (!r.matchups) return "";
  const run = j.id;
  return `<table><tr><th>Opponent</th><th class="num">W-L</th><th class="num">Win rate</th><th class="num">95% interval</th><th>Replays</th></tr>
    ${r.matchups.map((m) => `<tr><td>${esc(m.name)}</td><td class="num">${m.wins}-${m.games - m.wins}</td><td class="num">${m.games ? pc(m.wins / m.games) : "none"}</td><td class="num">${pcRange(m.lo, m.hi)}</td>
      <td>${m.replays.map((g) => `<a class="rp ${g.won ? "w" : "l"}" target="_blank" rel="noopener" href="${replayHref(run, g.i)}" title="Replay game ${g.i}: ${g.won ? "won" : "lost"}">${g.won ? "W" : "L"}</a>`).join("")}</td></tr>`).join("")}
  </table>`;
}

function doctorResult(j) {
  const r = j.result;
  const row = (c) => `<tr><td>${esc(c.label)}</td><td class="num">${pc(c.rate)}</td><td class="num">${c.gain >= 0 ? "+" : ""}${(100 * c.gain).toFixed(1)}</td><td class="num">${pcRange(c.lo, c.hi)}</td></tr>`;
  const others = r.finalists.filter((c) => !r.changes.some((x) => x.label === c.label));
  const head = `<tr><th>Change</th><th class="num">Win rate</th><th class="num">Points</th><th class="num">95% interval</th></tr>`;
  return `${r.baseline ? `<div class="headline">${pc(r.baseline.rate)} <small>unchanged, 95% interval ${pcRange(r.baseline.lo, r.baseline.hi)}, ${r.baseline.games} games</small></div>` : ""}
    <div class="meta">Screened ${r.candidates.screened.toLocaleString()} of ${r.candidates.total.toLocaleString()} possible one-step changes.</div>
    ${r.changes.length ? `<h3>Applied</h3><table>${head}${r.changes.map(row).join("")}</table>` : `<p class="meta">No change beat the list on the confirmation run.</p>`}
    ${r.baseline && r.changes.some((c) => c.lo <= r.baseline.hi) ? `<p class="meta">These intervals overlap the unchanged list's, so a change here may be luck. Test it with more games before trusting it.</p>` : ""}
    ${others.length ? `<h3>Closest alternatives</h3><table>${head}${others.map(row).join("")}</table>` : ""}`;
}

function jobHtml(j) {
  const p = j.progress;
  const frac = p.total ? Math.min(1, p.done / p.total) : 0;
  const live = j.status === "running" || j.status === "queued";
  const r = j.result;
  let body = "";
  if (live) {
    body = `<div class="pbar" role="progressbar" aria-valuenow="${Math.round(frac * 100)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${frac * 100}%"></i></div>
      <div class="meta">${esc(p.phase)}${p.total ? `: ${p.done.toLocaleString()} of ${p.total.toLocaleString()} games${eta(j)}` : ""}</div>`;
  } else if (j.status === "done" && r) {
    const headline = r.games !== undefined ? `<div class="headline">${pc(r.wins / Math.max(1, r.games))} <small>win rate, 95% interval ${pcRange(r.lo, r.hi)}, ${r.games} games</small></div>` : "";
    body = j.kind === "doctor" ? doctorResult(j) : `${headline}${matchupTable(j)}`;
    if (r.deckRef) body += `<div class="meta">Saved to ${esc(r.deckRef)} with its report.</div>`;
    if (r.sideboardAdded?.length) body += `<div class="meta">Rough sideboard from the cards that nearly made it, untested.</div>`;
    if (r.failed) body += `<div class="meta">${r.failed} games threw an error and were not counted.</div>`;
    if (r.unfinished) body += `<div class="meta">${r.unfinished} games did not finish and were not counted.</div>`;
  } else if (j.status === "failed") {
    body = `<div class="meta" style="color:#ff9aa8">${esc(j.error || "The job failed.")}</div>`;
  } else {
    body = `<div class="meta">${esc(p.phase)}</div>`;
  }
  const report = S.openReports.get(j.id);
  const acts = [
    live ? `<button class="mini" data-stop="${esc(j.id)}">Stop</button>` : "",
    j.status === "done" && r?.spec && j.kind !== "test" ? `<button class="mini" data-take="${esc(j.id)}">Load into builder</button>` : "",
    j.status === "done" ? `<button class="mini" data-report="${esc(j.id)}">${report ? "Hide report" : "Report"}</button>` : "",
    j.status === "done" ? `<a class="mini" style="text-decoration:none" target="_blank" rel="noopener" href="/#run/${encodeURIComponent(j.id)}">Open run</a>` : "",
  ].filter(Boolean).join("");
  return `<div class="job" data-job="${esc(j.id)}">
    <div class="hd"><span class="title">${esc(j.title)}</span><span class="status ${j.status}">${esc(j.status)}</span></div>
    <div class="meta">${esc(j.fieldLabel)}, ${esc(S.options.pilots.find((x) => x.id === j.pilot)?.label || j.pilot)}, ${esc(EFFORT_LABELS[j.effort] || j.effort)}${j.skippedField?.length ? `. Left out as not legal: ${esc(j.skippedField.join(", "))}` : ""}</div>
    ${body}
    ${acts ? `<div class="acts">${acts}</div>` : ""}
    ${report ? `<div class="reportbox">${md(report)}</div>` : ""}
  </div>`;
}

function renderJobs() {
  const el = $("#joblist");
  const keep = new Map($$(".reportbox", el).map((b) => [b.closest(".job").dataset.job, b.scrollTop]));
  el.innerHTML = S.jobs.map(jobHtml).join("") || `<p class="empty">No jobs yet.</p>`;
  for (const b of $$(".reportbox", el)) b.scrollTop = keep.get(b.closest(".job").dataset.job) || 0;
  $$("[data-stop]", el).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { await api(`/api/builder/jobs/${encodeURIComponent(b.dataset.stop)}/cancel`, {}); await pollJobs(); } catch (e) { fail(e); }
  }));
  $$("[data-take]", el).forEach((b) => (b.onclick = () => {
    const job = S.jobs.find((x) => x.id === b.dataset.take);
    if (job) adopt(job.result.spec);
  }));
  $$("[data-report]", el).forEach((b) => (b.onclick = async () => {
    const id = b.dataset.report;
    if (S.openReports.has(id)) S.openReports.delete(id);
    else {
      try { S.openReports.set(id, (await api(`/api/builder/jobs/${encodeURIComponent(id)}/report`)).report || "No report."); } catch (e) { fail(e); }
    }
    renderJobs();
  }));
}

// ---------- load, import, export, save ----------

function draftFromSpec(spec) {
  return {
    name: spec.name || "",
    legend: spec.legend,
    champion: spec.champion || "",
    main: { ...(spec.main || {}) },
    sideboard: { ...(spec.sideboard || {}) },
    runes: { ...(spec.runes || {}) },
    battlefields: [...(spec.battlefields || [])],
    extraLegends: [...(spec.extraLegends || [])],
  };
}

const dirty = () => S.draft && (Object.keys(S.draft.main).length > 0 || Object.keys(S.draft.sideboard).length > 0);

async function adopt(spec) {
  if (dirty() && !confirm("Replace the deck you are working on?")) return;
  S.must = {};
  await setLegend(spec.legend, draftFromSpec(spec));
  edited();
}

function showDialog(html) {
  const d = $("#dialog");
  d.innerHTML = html;
  d.showModal();
  return d;
}

function bindStatic() {
  $("#legend").onchange = async (e) => {
    const id = e.target.value;
    if (dirty() && !confirm("Changing the Legend starts a new deck. Replace the one you are working on?")) { e.target.value = S.draft.legend; return; }
    S.must = {};
    await setLegend(id, blankDraft(id));
    edited();
  };
  $("#deckname").oninput = (e) => { S.draft.name = e.target.value; store.set("draft", S.draft); };
  $("#ftext").oninput = (e) => { S.filters.text = e.target.value; renderPool(); };
  $("#fkeyword").onchange = (e) => { S.filters.keyword = e.target.value; renderPool(); };
  $("#champion").onchange = (e) => {
    const next = e.target.value;
    const d = S.draft;
    // The champion counts inside the 40 (R103.2.a.1), so it moves with the choice.
    if (d.champion && d.main[d.champion] === 1 && d.champion !== next) delete d.main[d.champion];
    d.champion = next;
    if (next && !d.main[next]) d.main[next] = 1;
    edited();
  };
  $("#lockall").onclick = () => { S.must = { ...S.draft.main }; edited(); };
  $("#unlockall").onclick = () => { S.must = {}; edited(); };
  $("#clear").onclick = async () => {
    if (dirty() && !confirm("Clear this deck?")) return;
    S.must = {};
    await setLegend(S.draft.legend, blankDraft(S.draft.legend));
    edited();
  };
  $("#load").onchange = async (e) => {
    const ref = e.target.value;
    e.target.value = "";
    if (!ref) return;
    try { await adopt(await api(`/api/builder/deck?ref=${encodeURIComponent(ref)}`)); } catch (err) { fail(err); }
  };
  $("#import").onclick = () => {
    const d = showDialog(`<h2>Import a deck</h2><p class="empty">Paste DeckSpec JSON, or choose a file.</p>
      <input type="file" id="impfile" accept=".json,application/json" aria-label="Deck file">
      <textarea id="imptext" aria-label="Deck JSON" spellcheck="false" style="margin-top:6px"></textarea>
      <p class="res no" id="imperr" role="alert"></p>
      <div class="acts"><button class="btn" id="impcancel">Cancel</button><button class="btn primary" id="impgo">Import</button></div>`);
    $("#impcancel", d).onclick = () => d.close();
    $("#impfile", d).onchange = async (e) => { const file = e.target.files[0]; if (file) $("#imptext", d).value = await file.text(); };
    $("#impgo", d).onclick = async () => {
      try {
        await adopt(await api("/api/builder/parse", { text: $("#imptext", d).value }));
        d.close();
      } catch (e) { $("#imperr", d).textContent = e.message; }
    };
  };
  $("#export").onclick = () => {
    const text = JSON.stringify(toSpec(), null, 2);
    const d = showDialog(`<h2>Export this deck</h2><textarea id="exptext" aria-label="Deck JSON" spellcheck="false" readonly></textarea>
      <div class="acts"><button class="btn" id="expclose">Close</button><button class="btn" id="expcopy">Copy</button><button class="btn primary" id="expfile">Download</button></div>`);
    $("#exptext", d).value = text;
    $("#expclose", d).onclick = () => d.close();
    $("#expcopy", d).onclick = async () => { try { await navigator.clipboard.writeText(text); toast("Copied."); } catch { $("#exptext", d).select(); } };
    $("#expfile", d).onclick = () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      a.download = `${(toSpec().name || "deck").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    };
  };
  $("#save").onclick = () => save(false);
  // The hover card: the printed text and art, and why a greyed-out button is grey.
  document.addEventListener("mousemove", (e) => {
    const row = e.target.closest ? e.target.closest("[data-card]") : null;
    const pv = $("#cardpreview");
    if (!row) { pv.hidden = true; return; }
    const c = S.byId.get(row.dataset.card);
    if (!c) { pv.hidden = true; return; }
    if (pv.dataset.for !== c.id) {
      pv.dataset.for = c.id;
      const img = $("img", pv); const a = art(c.name);
      if (a) { img.src = a; img.style.display = "block"; } else img.style.display = "none";
      const blockedMain = S.check?.blocked.main[c.id];
      $(".tip", pv).innerHTML = `<h4>${esc(c.name)}</h4><div class="meta">${esc([c.type, `cost ${c.energy}`, ...c.power, c.might != null ? `might ${c.might}` : "", ...c.domains].filter(Boolean).join(", "))}</div>
        ${c.keywords.length ? `<div class="kw">${esc(c.keywords.join(", ").replace(/_/g, " "))}</div>` : ""}<div class="rule">${esc(c.text || "(no rules text)")}</div>${blockedMain ? `<div class="why">${esc(blockedMain)}</div>` : ""}`;
    }
    pv.hidden = false;
    const w = 500;
    pv.style.left = `${e.clientX + 20 + w > innerWidth ? Math.max(8, e.clientX - w - 20) : e.clientX + 20}px`;
    pv.style.top = `${Math.max(8, Math.min(innerHeight - 340, e.clientY - 100))}px`;
  });
}

async function save(overwrite) {
  try {
    const { ref } = await api("/api/builder/save", { spec: toSpec(), overwrite });
    toast(`Saved to ${ref}.`);
    await refreshDecks();
    renderJobForm();
  } catch (e) {
    if (e.status === 409 && confirm(`${e.message} Replace it?`)) return save(true);
    if (e.status !== 409) fail(e);
  }
}

start().catch(fail);
