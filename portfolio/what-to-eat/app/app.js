import { createApi } from "./local-api.js";

const api = createApi();
const $ = (id) => document.getElementById(id);
const STEPS = ["meal", "place", "filter", "ingredients", "results"];
const RADII = [[500, "500m"], [1500, "1.5km"], [3000, "3km"], [5000, "5km"]];

const state = {
  meal: null, place: null, excluded: new Set(), ingredients: [],
  location: null, radius: 1500, demo: false,
  session: null, remaining: 0, busy: false, run: 0,
};
let config;
let prefs = { diet: "none", allergies: [] };
try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem("prefs")) }; } catch { /* 저장소를 못 써도 동작한다 */ }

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
const labelOf = (list, id) => list.find((o) => o.id === id)?.label;

/* ---------- 이동 ---------- */
function go(step) { if (location.hash === `#${step}`) render(); else location.hash = step; }

function allowed(step) {
  if (!STEPS.includes(step) || step === "meal") return "meal";
  if (!state.meal) return "meal";
  if (step !== "place" && !state.place) return "place";
  if (step === "ingredients" && state.place !== "home") return "filter";
  if (step === "results" && !state.session && !state.busy) return "filter";
  return step;
}

function render() {
  const step = allowed(location.hash.slice(1));
  if (location.hash !== `#${step}`) history.replaceState(null, "", `#${step}`);
  if (step === "meal") delete document.documentElement.dataset.meal;
  else document.documentElement.dataset.meal = state.meal;
  for (const s of STEPS) $(`step-${s}`).hidden = s !== step;
  renderSlip(step);
  if (step === "filter") renderFilter();
  if (step === "ingredients") renderIngredients();
  scrollTo(0, 0);
}

function renderSlip(step) {
  const links = [];
  const add = (target, text) => links.push(el("a", { href: `#${target}` }, text));
  if (step !== "meal") {
    add("meal", state.meal === "lunch" ? "점심" : "저녁");
    if (state.place && step !== "place") add("place", state.place === "home" ? "집" : "식당");
    if (step === "ingredients" || step === "results") add("filter", state.excluded.size ? `${state.excluded.size}종류 제외` : "제외 없음");
    if (step === "results" && state.place === "home") add("ingredients", state.ingredients.join(", "));
  }
  $("slip").replaceChildren(...links);
}

/* ---------- 식단 설정 ---------- */
function renderPrefs() {
  fill($("diets"), config.diets.map((d) => chip(d.label, prefs.diet === d.id, () => { prefs.diet = d.id; prefsChanged(); })));
  fill($("allergens"), config.allergens.map((a) => chip(a.label, prefs.allergies.includes(a.id), () => {
    prefs.allergies = prefs.allergies.includes(a.id) ? prefs.allergies.filter((x) => x !== a.id) : [...prefs.allergies, a.id];
    prefsChanged();
  })));
}
let staleResults = false; // 결과를 보는 중에 식단을 바꾸면 다시 추천받게 한다
function prefsChanged() {
  try { localStorage.setItem("prefs", JSON.stringify(prefs)); } catch { /* 이번 방문에만 적용 */ }
  staleResults = location.hash === "#results";
  if (!$("step-filter").hidden) renderFilter();
  renderPrefs();
}
$("open-prefs").onclick = () => { staleResults = false; renderPrefs(); $("prefs").showModal(); };
$("prefs").addEventListener("close", () => {
  if (!staleResults) return;
  staleResults = false;
  state.run++;
  state.busy = false;
  state.session = null;
  go("filter");
});

/* ---------- 제외할 음식 + 위치 ---------- */
function renderFilter() {
  const allergy = prefs.allergies.map((a) => labelOf(config.allergens, a)).join(", ");
  $("diet-line").replaceChildren(
    `식단: ${labelOf(config.diets, prefs.diet)}, 알러지: ${allergy || "없음"} `,
    el("button", { type: "button", className: "quiet", onclick: $("open-prefs").onclick }, "바꾸기"));
  const cuisines = config.cuisines.filter((c) => c.id !== "other");
  fill($("cuisines"), cuisines.map((c) => chip(c.label, state.excluded.has(c.id), () => {
    if (!state.excluded.delete(c.id)) state.excluded.add(c.id);
    renderFilter();
  })));
  const left = cuisines.length - state.excluded.size;
  $("cuisine-count").textContent = state.excluded.size ? `${state.excluded.size}종류를 빼고 ${left}종류에서 찾아요.` : "누르면 추천에서 빠져요.";
  const home = state.place === "home";
  $("location").hidden = home;
  fill($("radius"), RADII.map(([m, label]) => chip(label, state.radius === m, () => { state.radius = m; renderFilter(); })));
  $("filter-next").textContent = home ? "재료 고르기" : "추천받기";
  $("filter-next").disabled = left === 0 || (!home && !state.location);
  if (state.location) $("location-status").textContent = `${state.location.label} 주변에서 찾아요.`;
}
function setLocation(loc) { state.location = loc; if (!$("step-filter").hidden) renderFilter(); }

$("gps").onclick = () => {
  const status = $("location-status");
  if (!navigator.geolocation) { status.textContent = "이 브라우저는 위치를 알려 주지 않아요. 주소를 입력하세요."; return; }
  status.textContent = "위치를 확인하고 있어요…";
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => setLocation({ lat: coords.latitude, lng: coords.longitude, label: "현재 위치" }),
    () => { status.textContent = "현재 위치를 가져오지 못했어요. 주소나 동네를 입력하세요."; },
    { timeout: 10000, maximumAge: 300000 });
};
$("location").onsubmit = async (e) => {
  e.preventDefault();
  const query = $("address").value.trim();
  if (query.length < 2) { $("location-status").textContent = "주소나 동네를 두 글자 이상 입력하세요."; return; }
  $("location-status").textContent = "찾고 있어요…";
  try { setLocation(await api.geocode(query)); } catch (err) { $("location-status").textContent = err.message; }
};
$("filter-next").onclick = () => { if (state.place === "home") go("ingredients"); else { state.demo = false; recommend(); } };

/* ---------- 재료 ---------- */
function toggleIngredient(name) {
  const at = state.ingredients.indexOf(name);
  if (at >= 0) state.ingredients.splice(at, 1);
  else if (state.ingredients.length < 5) state.ingredients.push(name);
  renderIngredients();
}
function renderIngredients() {
  const n = state.ingredients.length;
  fill($("picked"), state.ingredients.map((i) => {
    const b = chip(`${i} ×`, null, () => toggleIngredient(i));
    b.setAttribute("aria-label", `${i} 빼기`);
    return b;
  }));
  fill($("suggested"), config.suggested_ingredients.map((i) => {
    const on = state.ingredients.includes(i);
    const b = chip(i, on, () => toggleIngredient(i));
    b.disabled = !on && n >= 5;
    return b;
  }));
  $("ingredient-status").textContent = n < 3 ? `${3 - n}개 더 골라 주세요.` : n < 5 ? `${n}개 골랐어요. ${5 - n}개 더 넣을 수 있어요.` : "5개를 다 골랐어요.";
  $("cook").disabled = n < 3;
}
$("ingredient-form").onsubmit = (e) => {
  e.preventDefault();
  const input = $("ingredient");
  for (const name of input.value.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!state.ingredients.includes(name) && state.ingredients.length < 5) state.ingredients.push(name);
  }
  input.value = "";
  renderIngredients();
};
$("cook").onclick = () => recommend();

/* ---------- 추천 ---------- */
async function recommend() {
  const run = ++state.run; // 늦게 도착한 이전 응답은 버린다
  state.busy = true;
  state.session = null;
  $("results-title").textContent = "고르는 중이에요";
  $("results-note").textContent = state.place === "home" ? "재료에 맞는 메뉴를 찾고 있어요." : "주변 식당을 불러와 순서를 정하고 있어요.";
  $("results").replaceChildren();
  $("results-actions").replaceChildren();
  go("results");
  const body = { meal: state.meal, diet: prefs.diet, allergies: prefs.allergies, excluded: [...state.excluded] };
  if (state.place === "home") body.ingredients = state.ingredients;
  else Object.assign(body, {
    lat: state.location?.lat, lng: state.location?.lng, radius_m: state.demo ? 1500 : state.radius,
    local_hour: new Date().getHours(), demo: state.demo,
  });
  try {
    const data = await api.recommend(state.place, body);
    if (run !== state.run) return;
    state.session = data.session_id;
    state.remaining = data.remaining;
    showFirst(data);
  } catch (err) {
    if (run !== state.run) return;
    state.session = "error";
    $("results-title").textContent = "추천을 가져오지 못했어요";
    $("results-note").textContent = err.message;
    actions(true);
  } finally {
    if (run === state.run) state.busy = false;
  }
}

function showFirst(data) {
  const notes = [];
  if (data.items.length) {
    $("results-title").textContent = state.place === "home" ? "집에서 이건 어때요?" : "이 중에 어때요?";
    if (data.source === "demo") notes.push("화면 확인용 샘플이에요. 실제 식당이 아니에요.");
    if (data.source === "osm") notes.push("© OpenStreetMap 기여자의 데이터예요. 평점과 영업 여부는 지도에서 확인하세요.");
    if (prefs.allergies.length && state.place !== "home") notes.push("알러지는 음식 종류로만 추정해요. 주문 전에 식당에 꼭 확인하세요.");
    if (prefs.allergies.length && state.place === "home") notes.push("알러지는 일반적인 재료 기준이에요. 쓰는 제품의 성분표를 확인하세요.");
  } else {
    $("results-title").textContent = "조건에 맞는 곳이 없어요";
    if (state.place === "home") {
      $("results-title").textContent = "맞는 메뉴가 없어요";
      notes.push("재료를 바꾸거나 제외한 종류를 줄여 보세요.");
    } else notes.push("거리를 넓히거나 제외한 종류를 줄여 보세요.");
  }
  if (data.unknown_ingredients?.length) notes.push(`레시피에 없는 재료: ${data.unknown_ingredients.join(", ")}`);
  $("results-note").textContent = notes.join(" ");
  $("results").replaceChildren(...data.items.map(card));
  actions(false);
  $("results-title").focus({ preventScroll: true });
}

function actions(failed) {
  const empty = !$("results").children.length;
  const nodes = [];
  if (state.remaining > 0 && !failed) nodes.push(el("button", { type: "button", className: "primary", onclick: more }, `다른 거 ${Math.min(2, state.remaining)}개 더`));
  else if (!empty) nodes.push(el("p", { className: "hint" }, "추천할 메뉴를 다 보여드렸어요."));
  if (failed) nodes.push(el("button", { type: "button", className: "primary", onclick: () => recommend() }, "다시 시도"));
  if ((failed || empty) && state.place !== "home") nodes.push(el("button", { type: "button", onclick: () => { state.demo = true; recommend(); } }, "샘플로 둘러보기"));
  nodes.push(el("button", { type: "button", onclick: () => go("filter") }, "조건 바꾸기"));
  $("results-actions").replaceChildren(...nodes);
}

async function more(e) {
  const button = e.currentTarget;
  const run = state.run;
  button.disabled = true;
  try {
    const data = await api.more(state.session);
    if (run !== state.run) return;
    state.remaining = data.remaining;
    const cards = data.items.map(card);
    cards.forEach((c) => c.classList.add("new"));
    $("results").append(...cards);
    actions(false);
    cards[0]?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
  } catch (err) {
    if (run !== state.run) return;
    $("results-note").textContent = err.message;
    actions(true);
  }
}

const distance = (m) => (m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`);

function card(item) {
  const node = el("article", {}, el("h2", {}, item.name));
  const facts = item.kind === "recipe"
    ? [item.cuisine_label, `${item.minutes}분`]
    : [item.cuisine_label, distance(item.distance_m), item.rating && `평점 ${item.rating} (${item.rating_count}개)`, item.price, item.open_now && "영업 중"];
  node.append(el("p", {}, facts.filter(Boolean).join(", ")));
  if (item.reasons.length) node.append(el("p", { className: "why" }, item.reasons.join(" ")));
  for (const w of item.warnings) node.append(el("p", { className: "warn" }, w));
  if (item.kind === "recipe") {
    node.append(el("p", {}, `있는 재료: ${item.matched.join(", ")}`));
    if (item.missing.length) node.append(el("p", {}, `더 필요해요: ${item.missing.join(", ")}`));
    node.append(el("details", {}, el("summary", {}, "만드는 법"),
      el("p", {}, `양념: ${item.pantry.join(", ")}`), el("ol", {}, ...item.steps.map((s) => el("li", {}, s)))));
  } else {
    if (item.address) node.append(el("p", {}, item.address));
    if (item.hours) node.append(el("p", {}, `영업시간: ${item.hours}`));
    if (item.maps_url) {
      const q = encodeURIComponent(item.name);
      const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
      node.append(el("div", { className: "links" }, link(item.maps_url, "지도에서 보기"),
        link(`https://www.ubereats.com/search?q=${q}`, "Uber Eats 검색"),
        link(`https://www.grubhub.com/search?queryText=${q}`, "Grubhub 검색")));
    }
  }
  return node;
}

/* ---------- 시작 ---------- */
for (const b of document.querySelectorAll("button[data-meal]")) b.onclick = () => { state.meal = b.dataset.meal; go("place"); };
for (const b of document.querySelectorAll("button[data-place]")) b.onclick = () => { state.place = b.dataset.place; state.session = null; go("filter"); };
const hour = new Date().getHours();
const suggested = hour >= 5 && hour < 15 ? "lunch" : "dinner";
document.querySelector(`button[data-meal=${suggested}] small`).textContent = "지금 고르기 좋은 시간이에요";

try {
  config = await api.config();
  addEventListener("hashchange", render);
  render();
} catch (err) {
  document.querySelector("main").replaceChildren(el("section", { className: "page" }, el("h1", {}, "시작하지 못했어요"), el("p", {}, err.message)));
  $("open-prefs").hidden = true;
}
