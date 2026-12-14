// Browser version of the FastAPI server (app/main.py, engine.py, recipes.py, providers/osm.py, providers/demo.py).
// Same createApi() shape as api.js, so app.js runs unchanged. No server and no API key: restaurants come from
// OpenStreetMap (Overpass, with Nominatim as backup) straight from the visitor's browser.
import {
  CUISINES, DIETS, ALLERGENS, CORE_ALLERGENS, COMMON_ALLERGENS, OSM_CUISINES, NAME_HINTS, FALLBACK_HINTS,
  INGREDIENTS, ALIASES, SUGGESTED, RAW, DEMO,
} from "./data.js";

const FIRST_BATCH = 3, NEXT_BATCH = 2, SESSION_TTL = 3600e3;
const OVERPASS = "https://overpass-api.de/api/interpreter";
const NOMINATIM = "https://nominatim.openstreetmap.org/search";

/* ---------- recipes ---------- */
const MEALS = { l: ["lunch"], d: ["dinner"], ld: ["lunch", "dinner"] };
const RECIPES = RAW.split("\n").map((line, i) => {
  const [name, cuisine, minutes, meals, main, pantry, steps] = line.split("|");
  const m = main.split(","), p = pantry.split(","), all = [...m, ...p];
  return {
    id: `recipe-${i + 1}`, name, cuisine, minutes: +minutes, meals: MEALS[meals], main: m, pantry: p,
    steps: steps.split("/"), kinds: new Set(all.map((x) => INGREDIENTS[x][0])),
    allergens: new Set(all.flatMap((x) => INGREDIENTS[x][1])),
  };
});
const KNOWN_MAIN = new Set(RECIPES.flatMap((r) => r.main));
const normalize = (t) => { const k = t.toLowerCase().split(/\s+/).join(""); return ALIASES[k] ?? k; };

/* ---------- engine ---------- */
const FORBIDDEN_KINDS = {
  none: [], vegan: ["meat", "pork", "fish", "shellfish", "egg", "dairy"],
  vegetarian: ["meat", "pork", "fish", "shellfish"], pescatarian: ["meat", "pork"], halal: ["pork", "alcohol"],
};
const MEAT_FOCUSED = new Set(["chicken", "seafood"]);

function diversify(scored, seen = {}) {
  const pool = [...scored], queue = [];
  while (pool.length) {
    let bi = 0, bv = -Infinity;
    pool.forEach((s, i) => { const v = s[0] - 0.22 * (seen[s[1].cuisine] || 0); if (v > bv) { bv = v; bi = i; } });
    const [best] = pool.splice(bi, 1);
    queue.push(best[1]);
    seen[best[1].cuisine] = (seen[best[1].cuisine] || 0) + 1;
  }
  return queue;
}

function dietStatus(p, diet) {
  if (diet === "none") return true;
  let known = p.diets[diet] ?? null;
  if (known === null && (diet === "vegetarian" || diet === "pescatarian") && p.diets.vegan) known = true;
  if (known === null && diet === "pescatarian") known = p.cuisine === "seafood" ? true : (p.diets.vegetarian || null);
  if (known === null && (diet === "vegetarian" || diet === "vegan")) {
    if (MEAT_FOCUSED.has(p.cuisine) || (diet === "vegan" && p.diets.vegetarian === false)) return false;
  }
  if (known === null && diet === "pescatarian" && p.cuisine === "chicken") return false;
  return known;
}

function restaurantQueue(places, req) {
  const allergies = new Set(req.allergies);
  const mealIsNow = req.meal === "lunch" ? req.local_hour >= 10 && req.local_hour < 16 : req.local_hour >= 16 && req.local_hour < 23;
  const scored = [];
  for (const p of places) {
    const fits = dietStatus(p, req.diet);
    if (req.excluded.includes(p.cuisine) || fits === false || p.distance_m > req.radius_m
        || (CORE_ALLERGENS[p.cuisine] || []).some((a) => allergies.has(a))
        || p.serves[req.meal] === false || (mealIsNow && p.open_now === false)) continue;
    const rating = p.rating == null ? null : (p.rating * p.rating_count + 3.9 * 30) / (p.rating_count + 30);
    const quality = rating == null ? 0.5 : Math.min(Math.max((rating - 3) / 2, 0), 1);
    const closeness = Math.exp(-1.2 * p.distance_m / req.radius_m);
    const risky = (COMMON_ALLERGENS[p.cuisine] || []).filter((a) => allergies.has(a)).sort();
    const score = 0.40 * quality + 0.35 * closeness + (fits ? 0.15 : 0) + (p.open_now ? 0.05 : 0)
      + 0.12 * Math.random() - (risky.length ? 0.15 : 0) - (p.cuisine === "other" ? 0.10 : 0);
    const reasons = [], warnings = [];
    if (p.distance_m <= 500) reasons.push("걸어서 금방이에요");
    if (rating != null && rating >= 4.3) reasons.push("평점이 높아요");
    if (req.diet !== "none" && fits) reasons.push(`${DIETS[req.diet]} 가능 표시가 있어요`);
    if (fits === null) warnings.push(`${DIETS[req.diet]} 메뉴가 있는지 확인이 필요해요`);
    if (risky.length) warnings.push(`${risky.map((a) => ALLERGENS[a]).join("·")} 재료를 자주 쓰는 종류예요`);
    if (p.open_now === false) warnings.push("지금은 영업 중이 아니에요");
    scored.push([score, {
      kind: "restaurant", id: p.id, name: p.name, cuisine: p.cuisine, cuisine_label: CUISINES[p.cuisine],
      distance_m: p.distance_m, address: p.address, rating: p.rating, rating_count: p.rating_count, price: p.price,
      open_now: p.open_now, hours: p.hours, maps_url: p.maps_url, reasons, warnings,
    }]);
  }
  return diversify(scored);
}

function homeQueue(req) {
  const have = [...new Set(req.ingredients.filter((i) => i.trim()).map(normalize))];
  const unknown = have.filter((i) => !KNOWN_MAIN.has(i));
  const forbidden = FORBIDDEN_KINDS[req.diet], allergies = new Set(req.allergies);
  const scored = [];
  for (const r of RECIPES) {
    const matched = r.main.filter((i) => have.includes(i));
    if (!matched.length || req.excluded.includes(r.cuisine) || forbidden.some((k) => r.kinds.has(k))
        || [...r.allergens].some((a) => allergies.has(a))) continue;
    const missing = r.main.filter((i) => !have.includes(i));
    const score = 0.55 * matched.length / r.main.length + 0.35 * matched.length / have.length
      + (r.meals.includes(req.meal) ? 0.10 : 0) + 0.05 * Math.random();
    const reasons = [];
    if (!missing.length) reasons.push("핵심 재료가 다 있어요");
    if (r.minutes <= 15) reasons.push("금방 만들 수 있어요");
    const warnings = req.diet === "halal" && r.kinds.has("meat") ? ["할랄 인증 고기를 사용하세요"] : [];
    scored.push([score, {
      kind: "recipe", id: r.id, name: r.name, cuisine: r.cuisine, cuisine_label: CUISINES[r.cuisine],
      minutes: r.minutes, matched, missing, pantry: r.pantry, steps: r.steps, reasons, warnings,
    }]);
  }
  const queue = [], seen = {};
  const counts = [...new Set(scored.map(([, it]) => it.matched.length))].sort((a, b) => b - a);
  for (const c of counts) queue.push(...diversify(scored.filter(([, it]) => it.matched.length === c), seen));
  return [queue, unknown];
}

/* ---------- places ---------- */
function distanceM(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180, a1 = lat1 * r, a2 = lat2 * r;
  const h = Math.sin((a2 - a1) / 2) ** 2 + Math.cos(a1) * Math.cos(a2) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return Math.round(12742000 * Math.asin(Math.sqrt(h)));
}
function cuisineOf(name, mapped) {
  const low = name.toLowerCase();
  for (const [c, words] of NAME_HINTS) if (words.some((w) => low.includes(w))) return c;
  if (mapped.length) return mapped[0];
  const hit = FALLBACK_HINTS.find(([, words]) => words.some((w) => low.includes(w)));
  return hit ? hit[0] : "other";
}
const DIET_VALUES = { yes: true, only: true, no: false };
function toPlace(el, lat, lng) {
  const tags = el.tags || {}, name = tags["name:ko"] || tags.name, pt = el.center || el;
  if (!name || pt.lat == null) return null;
  const raw = (tags.cuisine || "").split(";").map((c) => c.trim().toLowerCase().replace(/ /g, "_"));
  const diets = {};
  for (const d of ["vegan", "vegetarian", "halal"]) diets[d] = DIET_VALUES[tags[`diet:${d}`]] ?? null;
  if (raw.includes("vegan")) diets.vegan = true;
  if (raw.includes("vegetarian") || diets.vegan) diets.vegetarian = true;
  const address = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ");
  const base = tags.name || name;
  const target = address ? `${base} ${address}` : `${base} ${pt.lat},${pt.lon}`;
  return {
    id: `osm-${el.type}-${el.id}`, name,
    cuisine: cuisineOf(`${name} ${tags.name || ""}`, raw.filter((c) => OSM_CUISINES[c]).map((c) => OSM_CUISINES[c])),
    distance_m: distanceM(lat, lng, pt.lat, pt.lon), address, rating: null, rating_count: 0, price: "",
    open_now: null, hours: tags.opening_hours || "", serves: {}, diets,
    maps_url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(target)}`,
  };
}
async function fetchJson(url, opts, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { ...opts, signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
const cache = new Map();
let overpassRetryAt = 0;
async function osmSearch(lat, lng, radius) {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)},${radius}`, now = Date.now();
  if (cache.has(key) && now - cache.get(key)[0] < 600e3) return cache.get(key)[1];
  let places = null;
  if (now >= overpassRetryAt) {
    const q = `[out:json][timeout:20];nwr["amenity"~"^(restaurant|fast_food)$"]["name"](around:${radius},${lat},${lng});out center tags 400;`;
    try {
      const j = await fetchJson(OVERPASS, { method: "POST", body: new URLSearchParams({ data: q }) }, 12000);
      places = j.elements.map((el) => toPlace(el, lat, lng)).filter(Boolean);
    } catch { overpassRetryAt = now + 300e3; }
  }
  if (!places) {
    const dlat = radius / 111320, dlng = dlat / Math.max(Math.cos(lat * Math.PI / 180), 0.01);
    const params = new URLSearchParams({ q: "restaurant", format: "jsonv2", limit: 40, bounded: 1,
      viewbox: `${lng - dlng},${lat + dlat},${lng + dlng},${lat - dlat}`, extratags: 1, namedetails: 1, addressdetails: 1 });
    let found;
    try { found = await fetchJson(`${NOMINATIM}?${params}`, {}, 15000); }
    catch { throw new Error("무료 지도 서버가 지금 붐벼요. 잠시 뒤 다시 시도하세요."); }
    places = found.filter((r) => r.type === "restaurant" || r.type === "fast_food").map((r) => {
      const a = r.address || {};
      return toPlace({ type: r.osm_type, id: r.osm_id, lat: +r.lat, lon: +r.lon,
        tags: { ...(r.extratags || {}), ...(r.namedetails || {}), "addr:housenumber": a.house_number, "addr:street": a.road } }, lat, lng);
    }).filter(Boolean);
  }
  if (cache.size >= 200) cache.clear();
  cache.set(key, [now, places]);
  return places;
}
const demoPlaces = () => DEMO.map(([name, c, d, r, diets], i) => ({
  id: `demo-${i}`, name: `샘플 ${name}`, cuisine: c, distance_m: d, address: "", rating: r, rating_count: 200,
  price: "", open_now: null, hours: "", serves: {}, diets, maps_url: "",
}));

/* ---------- sessions ---------- */
const sessions = new Map();
function openSession(queue, extra) {
  const id = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);
  sessions.set(id, [Date.now(), queue.slice(FIRST_BATCH)]);
  return { session_id: id, items: queue.slice(0, FIRST_BATCH), remaining: Math.max(queue.length - FIRST_BATCH, 0), ...extra };
}

/* ---------- api ---------- */
export function createApi() {
  const opts = (d) => Object.entries(d).map(([id, label]) => ({ id, label }));
  return {
    async config() {
      return { cuisines: opts(CUISINES), diets: opts(DIETS), allergens: opts(ALLERGENS), suggested_ingredients: SUGGESTED, source: "osm" };
    },
    async geocode(query) {
      const p = new URLSearchParams({ q: query, format: "jsonv2", limit: 1, "accept-language": "ko" });
      let found;
      try { found = await fetchJson(`${NOMINATIM}?${p}`, {}, 12000); }
      catch { throw new Error("주소 검색에 실패했어요. 잠시 뒤 다시 시도하세요."); }
      if (!found.length) throw new Error("그 위치를 찾지 못했어요. 도시 이름을 함께 적어 보세요.");
      return { lat: +found[0].lat, lng: +found[0].lon, label: found[0].display_name };
    },
    async recommend(place, body) {
      const req = { diet: "none", allergies: [], excluded: [], radius_m: 1500, local_hour: 12, ...body };
      if (place === "home") {
        const [queue, unknown] = homeQueue(req);
        return openSession(queue, { source: "recipes", unknown_ingredients: unknown });
      }
      if (!req.demo && (req.lat == null || req.lng == null)) throw new Error("위치가 필요해요.");
      const places = req.demo ? demoPlaces() : await osmSearch(req.lat, req.lng, req.radius_m);
      return openSession(restaurantQueue(places, req), { source: req.demo ? "demo" : "osm", found: places.length });
    },
    async more(id) {
      const s = sessions.get(id);
      if (!s || Date.now() - s[0] > SESSION_TTL) throw new Error("추천이 만료됐어요. 다시 추천받아 주세요.");
      const items = s[1].slice(0, NEXT_BATCH);
      sessions.set(id, [s[0], s[1].slice(NEXT_BATCH)]);
      return { session_id: id, items, remaining: s[1].length - items.length };
    },
  };
}
