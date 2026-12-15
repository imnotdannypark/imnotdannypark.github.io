import { createApi } from "./api.js";
import { currentLang, defaultCurrency, formatPrice, guessLang, list, loadLocale, t } from "./i18n.js";
import * as taste from "./taste.js";

const api = createApi();
const $ = (id) => document.getElementById(id);
const STEPS = ["meal", "place", "filter", "ingredients", "results", "mood", "verdict"];
const RADII = [500, 1500, 3000, 5000];
const MOODS = ["angry", "stressed", "tired", "sad", "lonely", "bored", "proud", "hangover", "lazy", "excited"];

function stored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 이번 방문에만 적용 */ }
}

let content;
let prefs = { diet: "none", allergies: [], ...stored("prefs", {}) };
const state = {
  meal: null, place: null, excluded: new Set(), ingredients: [],
  location: null, radius: stored("radius", 1500), demo: false,
  session: null, remaining: 0, busy: false, run: 0,
  items: [], resultNote: [], failed: null, // 결과 화면을 언어가 바뀌어도 다시 그릴 수 있게 원본을 들고 있는다
  mood: null, ceiling: 5, currency: stored("currency", null),
  moodQueue: [], moodIndex: 0, placeResult: null, placeError: null,
};

// 외부 데이터는 항상 textContent로만 넣는다.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== ""));
  return node;
}
function chip(label, pressed, onclick) {
  const b = el("button", { type: "button", onclick }, label);
  if (pressed !== null) b.setAttribute("aria-pressed", pressed);
  return b;
}
// 다시 그려도 키보드 초점이 같은 버튼에 남게 한다.
function fill(box, nodes) {
  const at = [...box.children].indexOf(document.activeElement);
  box.replaceChildren(...nodes);
  if (at >= 0) box.children[Math.min(at, box.children.length - 1)]?.focus();
}
const ing = (k) => content.ingredients[k] ?? k;
const errorText = (err) => t(`err.${err.code || "generic"}`);
const ladder = () => content.price_ladders[state.currency];
const price = (level) => formatPrice(ladder()[level], state.currency);
const profile = () => ({ lang: currentLang(), diet: prefs.diet, allergies: prefs.allergies, excluded: [...state.excluded] });

/* ---------- 이동 ---------- */
function go(step) { if (location.hash === `#${step}`) render(); else location.hash = step; }

function allowed(step) {
  if (!STEPS.includes(step) || step === "meal" || !state.meal) return "meal";
  if (step !== "place" && !state.place) return "place";
  if (state.place === "mood") return step === "verdict" && state.moodQueue.length ? "verdict" : step === "place" ? "place" : "mood";
  if (step === "mood" || step === "verdict") return "filter";
  if (step === "ingredients" && state.place !== "home") return "filter";
  if (step === "results" && !state.session && !state.busy && !state.failed) return "filter";
  return step;
}

function render() {
  const step = allowed(location.hash.slice(1));
  if (location.hash !== `#${step}`) history.replaceState(null, "", `#${step}`);
  if (step === "meal") delete document.documentElement.dataset.meal;
  else document.documentElement.dataset.meal = state.meal;
  const changed = $(`step-${step}`).hidden;
  for (const s of STEPS) $(`step-${s}`).hidden = s !== step;
  renderSlip(step);
  if (step === "filter") { $("filter-loc").append($("location")); renderFilter(); }
  if (step === "ingredients") renderIngredients();
  if (step === "results") renderResults();
  if (step === "mood") renderMood();
  if (step === "verdict") { $("verdict-loc").append($("location")); renderVerdict(); }
  if (step === "filter" || step === "verdict") renderLocation();
  else $("location").hidden = true; // 위치 폼은 식당 조건과 기분 판결 화면에서만
  if (changed) scrollTo(0, 0);
}

function renderSlip(step) {
  const links = [];
  const add = (target, text) => links.push(el("a", { href: `#${target}` }, text));
  if (step !== "meal") {
    add("meal", t(`meal.${state.meal}`));
    if (state.place && step !== "place") add("place", t(`place.${state.place}`));
    if (["ingredients", "results"].includes(step)) add("filter", state.excluded.size ? t("slip.excluded", { n: state.excluded.size }) : t("slip.none"));
    if (step === "results" && state.place === "home") add("ingredients", list(state.ingredients.map(ing)));
    if (step === "verdict") add("mood", state.mood ? t(`mood.${state.mood}.label`) : t("slip.mood"));
  }
  $("slip").replaceChildren(...links);
}

/* ---------- 언어 ---------- */
async function setLang(lang) {
  const [, data] = await Promise.all([loadLocale(lang), api.content(lang)]);
  content = data;
  $("lang").value = lang;
  store("lang", lang);
  if (!stored("currency", null)) state.currency = defaultCurrency(lang);
  $("currency").value = state.currency;
  document.querySelector(`button[data-meal=${suggestedMeal}] small`).textContent = t("meal.now");
  render();
}
$("lang").onchange = (e) => setLang(e.target.value).catch(() => { $("lang").value = currentLang(); });

/* ---------- 식단 설정 ---------- */
let staleResults = false; // 결과를 보는 중에 식단을 바꾸면 다시 추천받게 한다
function renderPrefs() {
  fill($("diets"), Object.entries(content.diets).map(([id, label]) => chip(label, prefs.diet === id, () => { prefs.diet = id; prefsChanged(); })));
  fill($("allergens"), Object.entries(content.allergens).map(([id, label]) => chip(label, prefs.allergies.includes(id), () => {
    prefs.allergies = prefs.allergies.includes(id) ? prefs.allergies.filter((x) => x !== id) : [...prefs.allergies, id];
    prefsChanged();
  })));
  $("taste-count").textContent = t("prefs.taste_count", { n: taste.picks() });
}
function prefsChanged() {
  store("prefs", prefs);
  staleResults = ["#results", "#verdict"].includes(location.hash);
  if (!$("step-filter").hidden) renderFilter();
  renderPrefs();
}
$("open-prefs").onclick = () => { staleResults = false; renderPrefs(); $("prefs").showModal(); };
$("clear-taste").onclick = () => { taste.clear(); renderPrefs(); };
$("prefs").addEventListener("close", () => {
  if (!staleResults) { if (!$("step-mood").hidden) renderMood(); return; }
  staleResults = false;
  state.run++;
  Object.assign(state, { busy: false, session: null, failed: null, moodQueue: [], placeResult: null });
  go(state.place === "mood" ? "mood" : "filter");
});

/* ---------- 제외할 음식 ---------- */
function renderFilter() {
  const allergy = list(prefs.allergies.map((a) => content.allergens[a]));
  $("diet-line").replaceChildren(
    t("filter.diet_line", { diet: content.diets[prefs.diet], allergies: allergy || t("filter.none") }), " ",
    el("button", { type: "button", className: "quiet", onclick: $("open-prefs").onclick }, t("filter.change")));
  const cuisines = Object.entries(content.cuisines).filter(([id]) => id !== "other");
  fill($("cuisines"), cuisines.map(([id, label]) => chip(label, state.excluded.has(id), () => {
    if (!state.excluded.delete(id)) state.excluded.add(id);
    renderFilter();
  })));
  const left = cuisines.length - state.excluded.size;
  $("cuisine-count").textContent = state.excluded.size ? t("filter.count", { n: state.excluded.size, left }) : t("filter.hint");
  const home = state.place === "home";
  $("location").hidden = home;
  $("filter-next").textContent = t(home ? "filter.next_home" : "filter.next");
  $("filter-next").disabled = left === 0 || (!home && !state.location);
}
$("filter-next").onclick = () => { if (state.place === "home") go("ingredients"); else { state.demo = false; recommend(); } };

/* ---------- 위치 (식당 찾기와 기분 추천에서 같이 쓴다) ---------- */
function renderLocation() {
  $("location").hidden = state.place === "home";
  fill($("radius"), RADII.map((m) => chip(m < 1000 ? `${m}m` : `${m / 1000}km`, state.radius === m, () => {
    state.radius = m;
    store("radius", m);
    renderLocation();
  })));
  if (state.location) {
    const place = state.location.label ?? t("loc.here");
    $("location-status").textContent = t("loc.status", { place });
  }
  $("find-places").disabled = !state.location;
}
function setLocation(loc) {
  state.location = loc;
  if (!$("step-filter").hidden) renderFilter();
  renderLocation();
}
$("gps").onclick = () => {
  const status = $("location-status");
  if (!navigator.geolocation) { status.textContent = t("loc.no_geo"); return; }
  status.textContent = t("loc.locating");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => setLocation({ lat: coords.latitude, lng: coords.longitude, label: null }),
    () => { status.textContent = t("loc.geo_failed"); },
    { timeout: 10000, maximumAge: 300000 });
};
$("location").onsubmit = async (e) => {
  e.preventDefault();
  const query = $("address").value.trim();
  if (query.length < 2) { $("location-status").textContent = t("loc.short"); return; }
  $("location-status").textContent = t("loc.searching");
  try { setLocation(await api.geocode(query, currentLang())); } catch (err) { $("location-status").textContent = errorText(err); }
};

/* ---------- 재료 ---------- */
function resolveIngredient(text) {
  const key = text.toLowerCase().replace(/\s+/g, "");
  return content.aliases[key] ?? content.aliases[key.replace(/e?s$/, "")] ?? text.trim();
}
function toggleIngredient(name) {
  const at = state.ingredients.indexOf(name);
  if (at >= 0) state.ingredients.splice(at, 1);
  else if (state.ingredients.length < 5) state.ingredients.push(name);
  renderIngredients();
}
function renderIngredients() {
  const n = state.ingredients.length;
  fill($("picked"), state.ingredients.map((i) => {
    const b = chip(`${ing(i)} ×`, null, () => toggleIngredient(i));
    b.setAttribute("aria-label", t("ing.remove", { name: ing(i) }));
    return b;
  }));
  fill($("suggested"), content.suggested_ingredients.map((i) => {
    const on = state.ingredients.includes(i);
    const b = chip(ing(i), on, () => toggleIngredient(i));
    b.disabled = !on && n >= 5;
    return b;
  }));
  $("ingredient-status").textContent = n < 3 ? t("ing.more", { n: 3 - n }) : n < 5 ? t("ing.some", { n, left: 5 - n }) : t("ing.full");
  $("cook").disabled = n < 3;
}
$("ingredient-form").onsubmit = (e) => {
  e.preventDefault();
  for (const raw of $("ingredient").value.split(/[,、，]/).map((s) => s.trim()).filter(Boolean)) {
    const name = resolveIngredient(raw);
    if (!state.ingredients.includes(name) && state.ingredients.length < 5) state.ingredients.push(name);
  }
  $("ingredient").value = "";
  renderIngredients();
};
$("cook").onclick = () => recommend();

/* ---------- 식당·집밥 추천 ---------- */
async function recommend() {
  const run = ++state.run; // 늦게 도착한 이전 응답은 버린다
  Object.assign(state, { busy: true, session: null, failed: null, items: [], resultNote: [] });
  go("results");
  const body = { ...profile(), meal: state.meal, taste: taste.profile() };
  if (state.place === "home") body.ingredients = state.ingredients;
  else Object.assign(body, {
    lat: state.location?.lat, lng: state.location?.lng, radius_m: state.demo ? 1500 : state.radius,
    local_hour: new Date().getHours(), demo: state.demo,
  });
  try {
    const data = await api.recommend(state.place, body);
    if (run !== state.run) return;
    Object.assign(state, { session: data.session_id, remaining: data.remaining, items: data.items, source: data.source, unknown: data.unknown_ingredients || [] });
  } catch (err) {
    if (run !== state.run) return;
    state.failed = err;
  } finally {
    if (run === state.run) { state.busy = false; render(); $("results-title").focus({ preventScroll: true }); }
  }
}

function renderResults() {
  const home = state.place === "home";
  const notes = [];
  if (state.busy) {
    $("results-title").textContent = t("res.loading");
    notes.push(t(home ? "res.loading_home" : "res.loading_rest"));
  } else if (state.failed) {
    $("results-title").textContent = t("res.failed");
    notes.push(errorText(state.failed));
  } else if (state.items.length) {
    $("results-title").textContent = t(home ? "res.home" : "res.restaurant");
    if (state.source === "demo") notes.push(t("res.demo"));
    if (state.source === "osm") notes.push(t("res.osm"));
    if (prefs.allergies.length) notes.push(t(home ? "res.allergy_home" : "res.allergy_rest"));
  } else {
    $("results-title").textContent = t(home ? "res.none_home" : "res.none_rest");
    notes.push(t(home ? "res.try_home" : "res.try_rest"));
  }
  if (!state.busy && state.unknown?.length) notes.push(t("res.unknown", { list: list(state.unknown) }));
  $("results-note").textContent = notes.join(" ");
  $("results").replaceChildren(...(state.busy || state.failed ? [] : state.items.map((i) => card(i))));
  const nodes = [];
  if (!state.busy) {
    if (state.remaining > 0 && !state.failed) nodes.push(el("button", { type: "button", className: "primary", onclick: more }, t("res.more", { n: Math.min(2, state.remaining) })));
    else if (state.items.length) nodes.push(el("p", { className: "hint" }, t("res.done")));
    if (state.failed) nodes.push(el("button", { type: "button", className: "primary", onclick: () => recommend() }, t("res.retry")));
    if ((state.failed || !state.items.length) && !home) nodes.push(el("button", { type: "button", onclick: () => { state.demo = true; recommend(); } }, t("res.sample")));
    nodes.push(el("button", { type: "button", onclick: () => go("filter") }, t("res.change")));
  }
  $("results-actions").replaceChildren(...nodes);
}

async function more(e) {
  e.currentTarget.disabled = true;
  const run = state.run;
  // 보고도 고르지 않은 것은 '넘김'으로 기록한다
  for (const i of state.items) if (!i.passed && !taste.isPicked(i.id)) { taste.record("pass", i.id, i.cuisine); i.passed = true; }
  try {
    const data = await api.more(state.session);
    if (run !== state.run) return;
    const before = state.items.length;
    state.remaining = data.remaining;
    state.items.push(...data.items);
    renderResults();
    const first = $("results").children[before];
    for (const c of [...$("results").children].slice(before)) c.classList.add("new");
    first?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
  } catch (err) {
    if (run !== state.run) return;
    state.failed = err;
    renderResults();
  }
}

const distance = (m) => (m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`);

function warningText(w, item) {
  const diet = content.diets[prefs.diet];
  if (w.code === "allergen_risk") return t("warn.allergen_risk", { list: list(w.allergens.map((a) => content.allergens[a])) });
  if (w.code === "menu_unsure") return t("warn.menu_unsure", { cuisine: content.cuisines[item.cuisine], dish: content.dishes[state.moodQueue[state.moodIndex]?.id]?.name ?? "" });
  return t(`warn.${w.code}`, { diet });
}

function pickButton(item, mood = null) {
  const box = el("div", { className: "pick" });
  const draw = () => {
    const on = taste.isPicked(item.id);
    box.replaceChildren(on
      ? el("p", { className: "why" }, t("card.picked"), " ", el("button", { type: "button", className: "quiet", onclick: () => { taste.unpick(item.id); draw(); } }, t("card.unpick")))
      : el("button", { type: "button", onclick: () => { taste.record("pick", item.id, item.cuisine, mood); draw(); } }, t("card.pick")));
  };
  draw();
  return box;
}

function card(item, { badge = null, pick = true } = {}) {
  const recipe = item.kind === "recipe" ? content.recipes[item.id] : null;
  const node = el("article", {});
  if (badge) node.append(el("p", { className: `badge ${badge}` }, t(`badge.${badge}`)));
  node.append(el("h2", {}, recipe ? recipe.name : item.name));
  const facts = recipe
    ? [content.cuisines[item.cuisine], t("card.minutes", { n: item.minutes })]
    : [content.cuisines[item.cuisine], distance(item.distance_m), item.rating && t("card.rating", { r: item.rating, n: item.rating_count }), item.price, item.open_now && t("card.open")];
  node.append(el("p", {}, list(facts.filter(Boolean))));
  if (item.reasons.length) node.append(el("p", { className: "why" }, item.reasons.map((r) => t(`reason.${r}`, { diet: content.diets[prefs.diet] })).join(" · ")));
  for (const w of item.warnings) node.append(el("p", { className: "warn" }, warningText(w, item)));
  if (item.note) node.append(el("p", {}, item.note));
  if (recipe) {
    node.append(el("p", {}, t("card.have", { list: list(item.matched.map(ing)) })));
    if (item.missing.length) node.append(el("p", {}, t("card.need", { list: list(item.missing.map(ing)) })));
    node.append(el("details", {}, el("summary", {}, t("card.how")),
      el("p", {}, t("card.pantry", { list: list(item.pantry.map(ing)) })), el("ol", {}, ...recipe.steps.map((s) => el("li", {}, s)))));
  } else {
    if (item.address) node.append(el("p", {}, item.address));
    if (item.hours) node.append(el("p", {}, t("card.hours", { h: item.hours })));
    const q = encodeURIComponent(item.name);
    const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener noreferrer sponsored" }, text);
    const links = [];
    if (item.maps_url) links.push(link(item.maps_url, t("card.map")));
    if (/^https?:\/\//.test(item.website || "")) links.push(link(item.website, t("card.website")));
    if (badge !== "ad") {
      links.push(link(`https://www.ubereats.com/search?q=${q}`, t("card.ubereats")), link(`https://www.grubhub.com/search?queryText=${q}`, t("card.grubhub")));
    }
    node.append(el("div", { className: "links" }, ...links));
  }
  if (pick) node.append(pickButton(item));
  return node;
}

/* ---------- 기분 추천 ---------- */
function moodSentence() {
  const over = state.ceiling >= 8;
  const amount = price(Math.min(state.ceiling, 7));
  if (!state.mood) return over ? t("mood.taste_over") : t("mood.taste_sentence", { price: amount });
  return t(`mood.${state.mood}.${over ? "over" : "sentence"}`, { price: amount });
}

function renderMood() {
  fill($("moods"), MOODS.map((m) => chip(t(`mood.${m}.label`), state.mood === m, () => { state.mood = m; renderMood(); })));
  $("ceiling").value = state.ceiling;
  $("ceiling").setAttribute("aria-valuetext", formatPrice(ladder()[Math.min(state.ceiling, 7)], state.currency));
  $("currency").value = state.currency;
  $("sentence").textContent = state.mood ? moodSentence() : "";
  $("sentence").hidden = !state.mood;
  $("mood-go").disabled = !state.mood;
  const n = taste.picks();
  const unlocked = n >= taste.UNLOCK;
  $("mood-taste").textContent = t("mood.taste_btn");
  $("mood-taste").disabled = !unlocked;
  $("taste-status").textContent = unlocked ? t("mood.taste_on", { n }) : t("mood.taste_locked", { n: taste.UNLOCK - n });
}
$("ceiling").oninput = (e) => { state.ceiling = +e.target.value; renderMood(); };
$("currency").onchange = (e) => { state.currency = e.target.value; store("currency", state.currency); renderMood(); };
$("mood-go").onclick = () => askMood();
$("mood-taste").onclick = () => { state.mood = null; askMood(); };

async function askMood() {
  const run = ++state.run;
  $("mood-go").disabled = $("mood-taste").disabled = true;
  try {
    const data = await api.mood({ ...profile(), mood: state.mood, ceiling: state.ceiling, taste: taste.profile(state.mood) });
    if (run !== state.run) return;
    Object.assign(state, { moodQueue: data.items, moodIndex: 0, placeResult: null, placeError: null, sentence: moodSentence() });
    go("verdict");
  } catch (err) {
    if (run !== state.run) return;
    $("taste-status").textContent = errorText(err);
  } finally {
    if (run === state.run && !$("step-mood").hidden) renderMood();
  }
}

function renderVerdict() {
  const item = state.moodQueue[state.moodIndex];
  $("verdict-quote").textContent = state.mood ? moodSentence() : (state.ceiling >= 8 ? t("mood.taste_over") : t("mood.taste_sentence", { price: price(Math.min(state.ceiling, 7)) }));
  $("verdict-where").hidden = !item || !content.features?.mood_places; // 서버 설정 MOOD_PLACES가 꺼져 있으면 메뉴까지만
  if (!item) {
    $("verdict-title").textContent = t(state.moodQueue.length ? "verdict.out" : "verdict.none");
    $("verdict-line").textContent = $("verdict-why").textContent = "";
    $("verdict-actions").replaceChildren(el("button", { type: "button", className: "primary", onclick: () => go("mood") }, t("res.change")));
    return;
  }
  const dish = content.dishes[item.id];
  $("verdict-title").textContent = t("verdict.title", { price: price(dish.level), dish: dish.name });
  if (state.mood) {
    $("verdict-line").textContent = t(`mood.${state.mood}.${state.ceiling <= 4 ? "light" : "heavy"}`);
    $("verdict-why").replaceChildren(el("span", { className: `evidence ${content.moods[state.mood]}` }, t(`evidence.${content.moods[state.mood]}`)), " ", t(`mood.${state.mood}.why`), " ", t("verdict.approx"));
  } else {
    $("verdict-line").textContent = t("mood.taste_on", { n: taste.picks() });
    $("verdict-why").textContent = t("verdict.approx");
  }
  const key = `dish:${item.id}`;
  $("verdict-actions").replaceChildren(
    pickButton({ id: key, cuisine: item.cuisine }, state.mood),
    el("button", { type: "button", onclick: () => {
      if (!taste.isPicked(key)) taste.record("pass", key, item.cuisine, state.mood);
      Object.assign(state, { moodIndex: state.moodIndex + 1, placeResult: null, placeError: null });
      renderVerdict();
      $("verdict-title").focus({ preventScroll: true });
    } }, t("verdict.reject")));
  renderPlaces();
}

async function findPlaces() {
  const item = state.moodQueue[state.moodIndex];
  if (!item || !state.location) return;
  const run = ++state.run;
  Object.assign(state, { placeResult: null, placeError: null, placesBusy: true });
  renderPlaces();
  try {
    const data = await api.moodPlaces({
      ...profile(), taste: taste.profile(state.mood), dish: item.id,
      lat: state.location.lat, lng: state.location.lng, radius_m: state.radius, local_hour: new Date().getHours(),
    });
    if (run === state.run) state.placeResult = data;
  } catch (err) {
    if (run === state.run) state.placeError = err;
  } finally {
    if (run === state.run) { state.placesBusy = false; renderPlaces(); }
  }
}
$("find-places").onclick = findPlaces;

function renderPlaces() {
  const r = state.placeResult;
  const dish = content.dishes[state.moodQueue[state.moodIndex]?.id];
  const notes = [];
  if (state.placesBusy) notes.push(t("verdict.searching"));
  if (state.placeError) notes.push(errorText(state.placeError));
  const nodes = [];
  if (r) {
    if (r.source === "osm" && r.places.length) notes.push(t("res.osm"));
    if (prefs.allergies.length && (r.places.length || r.certified.length)) notes.push(t("res.allergy_rest"));
    nodes.push(...r.places.map((p) => card(p, { badge: p.badge, pick: false })));
    nodes.push(...r.certified.map((p) => card(p, { badge: "certified", pick: false })));
    if (!r.places.length && !r.certified.length) {
      nodes.push(el("p", {}, t("verdict.no_places"), " ",
        el("a", { href: r.search_url, target: "_blank", rel: "noopener noreferrer" }, t("verdict.search_map", { dish: dish?.name ?? "" }))));
    }
    if (r.ad) nodes.push(el("aside", { className: "ad" }, card(r.ad, { badge: "ad", pick: false }), el("p", { className: "hint" }, t("verdict.ad_note"))));
  }
  $("places-note").textContent = notes.join(" ");
  $("places").replaceChildren(...nodes);
}

/* ---------- 시작 ---------- */
for (const b of document.querySelectorAll("button[data-meal]")) b.onclick = () => { state.meal = b.dataset.meal; go("place"); };
for (const b of document.querySelectorAll("button[data-place]")) b.onclick = () => {
  Object.assign(state, { place: b.dataset.place, session: null, failed: null, moodQueue: [], placeResult: null });
  go(state.place === "mood" ? "mood" : "filter");
};
const hour = new Date().getHours();
const suggestedMeal = hour >= 5 && hour < 15 ? "lunch" : "dinner";

try {
  await setLang(stored("lang", null) || guessLang());
  addEventListener("hashchange", render);
} catch {
  document.querySelector("main").replaceChildren(el("section", { className: "page" }, el("h1", {}, "오늘 뭐 먹지 · What to eat"), el("p", {}, "서버에 연결하지 못했어요. Couldn't reach the server.")));
  $("open-prefs").hidden = true;
}
