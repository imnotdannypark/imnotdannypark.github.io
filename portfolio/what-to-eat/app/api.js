// 서버 없는 웹 버전용 api.js. tools/build_static.py가 이 파일을 api.js 이름으로 복사한다.
// app/engine.py, app/providers/osm.py, app/providers/demo.py 를 브라우저에서 그대로 돌린다.
// createApi()가 돌려주는 모양은 web/api.js와 같아서 app.js는 고치지 않는다.
// 데이터(data/*.json)는 파이썬 원본에서 뽑은 것이라, 메뉴·레시피를 고치면 build_static.py를 다시 실행한다.

const FIRST_BATCH = 3, NEXT_BATCH = 2, SESSION_TTL = 3600e3;
const OVERPASS = "https://overpass-api.de/api/interpreter";
const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const FORBIDDEN_KINDS = {
  none: [], vegan: ["meat", "pork", "fish", "shellfish", "egg", "dairy"],
  vegetarian: ["meat", "pork", "fish", "shellfish"], pescatarian: ["meat", "pork"], halal: ["pork", "alcohol"],
};
const MEAT_FOCUSED = new Set(["chicken", "seafood"]);
const DIET_VALUES = { yes: true, only: true, no: false };

const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const overlap = (a, b) => a.some((x) => b.includes(x));
let E; // engine.json
const ready = fetch(new URL("data/engine.json", import.meta.url)).then((r) => r.json()).then((d) => { E = d; });

/* ---------- 공통 ---------- */
function req(body) {
  return { lang: "ko", diet: "none", allergies: [], excluded: [], taste: {}, radius_m: 1500, local_hour: 12, demo: false, ...body };
}
function distanceM(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180, a1 = lat1 * r, a2 = lat2 * r;
  const h = Math.sin((a2 - a1) / 2) ** 2 + Math.cos(a1) * Math.cos(a2) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return Math.round(12742000 * Math.asin(Math.sqrt(h)));
}
function diversify(scored, seen = {}) {
  const pool = [...scored], queue = [];
  while (pool.length) {
    let bi = 0, bv = -Infinity;
    pool.forEach((s, i) => { const v = s[0] - 0.22 * (seen[s[1].cuisine] || 0); if (v > bv) { bv = v; bi = i; } });
    const [[, item]] = pool.splice(bi, 1);
    queue.push(item);
    seen[item.cuisine] = (seen[item.cuisine] || 0) + 1;
  }
  return queue;
}
const sessions = new Map();
function openSession(queue, extra) {
  const id = crypto.randomUUID();
  sessions.set(id, { at: Date.now(), queue: queue.slice(FIRST_BATCH) });
  return { session_id: id, items: queue.slice(0, FIRST_BATCH), remaining: Math.max(queue.length - FIRST_BATCH, 0), ...extra };
}

/* ---------- 식당 ---------- */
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
const bayes = (p) => (p.rating == null ? null : (p.rating * p.rating_count + 3.9 * 30) / (p.rating_count + 30));

function placeCard(p, r, fits) {
  const risky = r.allergies.filter((a) => (E.common_allergens[p.cuisine] || []).includes(a)).sort();
  const rating = bayes(p), reasons = [], warnings = [];
  if (p.distance_m <= 500) reasons.push("near");
  if (rating != null && rating >= 4.3) reasons.push("top_rated");
  if (r.diet !== "none" && fits) reasons.push("diet_ok");
  if ((r.taste[p.cuisine] || 0) >= 0.4) reasons.push("taste");
  if (fits === null) warnings.push({ code: "diet_unknown" });
  if (risky.length) warnings.push({ code: "allergen_risk", allergens: risky });
  if (p.open_now === false) warnings.push({ code: "closed" });
  return {
    kind: "restaurant", id: p.id, name: p.name, cuisine: p.cuisine, distance_m: p.distance_m, address: p.address,
    rating: p.rating, rating_count: p.rating_count, price: "", open_now: p.open_now, hours: p.hours,
    maps_url: p.maps_url, reasons, warnings,
  };
}
const blocked = (p, r, fits) => r.excluded.includes(p.cuisine) || fits === false || p.distance_m > r.radius_m
  || overlap(r.allergies, E.core_allergens[p.cuisine] || []);

function restaurantQueue(places, r) {
  const mealIsNow = r.meal === "lunch" ? r.local_hour >= 10 && r.local_hour < 16 : r.local_hour >= 16 && r.local_hour < 23;
  const scored = [];
  for (const p of places) {
    const fits = dietStatus(p, r.diet);
    if (blocked(p, r, fits) || (mealIsNow && p.open_now === false)) continue;
    const rating = bayes(p);
    const quality = rating == null ? 0.5 : Math.min(Math.max((rating - 3) / 2, 0), 1);
    const closeness = Math.exp((-1.2 * p.distance_m) / r.radius_m);
    const card = placeCard(p, r, fits);
    const score = 0.4 * quality + 0.35 * closeness + (fits ? 0.15 : 0) + (p.open_now ? 0.05 : 0) + 0.12 * Math.random()
      + 0.15 * (r.taste[p.cuisine] || 0)
      - (card.warnings.some((w) => w.code === "allergen_risk") ? 0.15 : 0) - (p.cuisine === "other" ? 0.1 : 0);
    scored.push([score, card]);
  }
  return diversify(scored);
}

/* ---------- 집밥 ---------- */
function normalize(text) {
  const key = text.toLowerCase().split(/\s+/).join("");
  for (const k of [key, key.replace(/s$/, ""), key.replace(/es$/, "")]) {
    if (k in E.aliases || k in E.name_index) return E.aliases[k] || E.name_index[k];
  }
  return key;
}
function homeQueue(r) {
  const have = [...new Set(r.ingredients.filter((i) => i.trim()).map(normalize))];
  const unknown = have.filter((i) => !E.known_main.includes(i));
  const t = (c) => r.taste[c] || 0;
  const scored = [];
  for (const rc of E.recipes) {
    const matched = rc.main.filter((i) => have.includes(i));
    if (!matched.length || r.excluded.includes(rc.cuisine) || overlap(rc.kinds, FORBIDDEN_KINDS[r.diet])
        || overlap(rc.allergens, r.allergies)) continue;
    const missing = rc.main.filter((i) => !have.includes(i));
    const score = 0.55 * matched.length / rc.main.length + 0.35 * matched.length / have.length
      + (rc.meals.includes(r.meal) ? 0.1 : 0) + 0.05 * Math.random() + 0.1 * t(rc.cuisine);
    const reasons = [];
    if (!missing.length) reasons.push("have_all");
    if (rc.minutes <= 15) reasons.push("quick");
    if (t(rc.cuisine) >= 0.4) reasons.push("taste");
    const warnings = r.diet === "halal" && rc.kinds.includes("meat") ? [{ code: "halal_meat" }] : [];
    scored.push([score, { kind: "recipe", id: rc.id, cuisine: rc.cuisine, minutes: rc.minutes, matched, missing,
      pantry: rc.pantry, reasons, warnings }]);
  }
  // 고른 재료가 많이 들어가는 메뉴가 항상 먼저. 종류 섞기는 일치 수가 같은 메뉴끼리만.
  const queue = [], seen = {};
  for (const n of [...new Set(scored.map(([, i]) => i.matched.length))].sort((a, b) => b - a)) {
    queue.push(...diversify(scored.filter(([, i]) => i.matched.length === n), seen));
  }
  return { queue, unknown };
}

/* ---------- 기분 ---------- */
function moodQueue(r) {
  const target = r.ceiling < 8 ? Math.min(r.ceiling - 1, 7) : 7;
  const weights = r.mood ? E.moods[r.mood] : {};
  const positive = Object.values(weights).filter((w) => w > 0).reduce((a, b) => a + b, 0) || 1;
  const scored = [];
  for (const d of E.dishes) {
    if (d.level > target || r.excluded.includes(d.cuisine) || overlap(d.kinds, FORBIDDEN_KINDS[r.diet])
        || overlap(d.allergens, r.allergies)) continue;
    const affinity = Object.entries(weights).reduce((s, [tag, w]) => s + (d.tags.includes(tag) ? w : 0), 0) / positive;
    const closeness = Math.max(0, 1 - (target - d.level) / 4);
    const taste = r.taste[d.cuisine] || 0;
    const score = r.mood
      ? 0.5 * affinity + 0.35 * closeness + 0.2 * taste + 0.08 * Math.random()
      : 0.55 * (taste + 1) / 2 + 0.35 * closeness + 0.1 * Math.random();
    const reasons = affinity >= 0.5 ? ["mood_match"] : [];
    if (taste >= 0.4) reasons.push("taste");
    scored.push([score, { kind: "dish", id: d.id, cuisine: d.cuisine, level: d.level, reasons }]);
  }
  return diversify(scored.sort((a, b) => b[0] - a[0]).slice(0, 12)).slice(0, 8);
}

/* ---------- 지도 (OpenStreetMap) ---------- */
function cuisineOf(name, mapped) {
  const lowered = name.toLowerCase();
  for (const [c, words] of E.name_hints) if (words.some((w) => lowered.includes(w))) return c;
  if (mapped.length) return mapped[0];
  return E.fallback_hints.find(([, words]) => words.some((w) => lowered.includes(w)))?.[0] || "other";
}
function toPlace(el, lat, lng, lang) {
  const tags = el.tags || {}, name = tags[`name:${lang}`] || tags.name, point = el.center || el;
  if (!name || point.lat == null) return null;
  const raw = (tags.cuisine || "").split(";").map((c) => c.trim().toLowerCase().replace(/ /g, "_"));
  const diets = Object.fromEntries(["vegan", "vegetarian", "halal"].map((d) => [d, DIET_VALUES[tags[`diet:${d}`]] ?? null]));
  if (raw.includes("vegan")) diets.vegan = true;
  if (raw.includes("vegetarian") || diets.vegan) diets.vegetarian = true;
  const address = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ");
  const base = tags.name || name;
  const target = address ? `${base} ${address}` : `${base} ${point.lat},${point.lon}`;
  return {
    id: `osm-${el.type}-${el.id}`, name, address, hours: tags.opening_hours || "", diets,
    cuisine: cuisineOf(`${name} ${tags.name || ""}`, raw.filter((c) => c in E.osm_cuisines).map((c) => E.osm_cuisines[c])),
    distance_m: distanceM(lat, lng, point.lat, point.lon), rating: null, rating_count: 0, open_now: null,
    maps_url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(target)}`,
  };
}
async function getJson(url, init, ms) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}
const cache = new Map();
let overpassRetryAt = 0;
async function overpass(lat, lng, radius, lang) {
  const q = `[out:json][timeout:20];nwr["amenity"~"^(restaurant|fast_food)$"]["name"](around:${radius},${lat},${lng});out center tags 400;`;
  try {
    const data = await getJson(OVERPASS, { method: "POST", body: new URLSearchParams({ data: q }) }, 8000);
    return data.elements.map((el) => toPlace(el, lat, lng, lang)).filter(Boolean);
  } catch { return null; }
}
async function nominatim(lat, lng, radius, lang) {
  const dlat = radius / 111320, dlng = dlat / Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
  const params = new URLSearchParams({
    q: "restaurant", format: "jsonv2", limit: 40, bounded: 1, viewbox: `${lng - dlng},${lat + dlat},${lng + dlng},${lat - dlat}`,
    extratags: 1, namedetails: 1, addressdetails: 1, "accept-language": lang,
  });
  let found;
  try { found = await getJson(`${NOMINATIM}?${params}`, {}, 15000); } catch { fail("osm_busy"); }
  return found.filter((f) => f.type === "restaurant" || f.type === "fast_food").map((f) => {
    const addr = f.address || {};
    const tags = { ...(f.extratags || {}), ...(f.namedetails || {}), "addr:housenumber": addr.house_number, "addr:street": addr.road };
    return toPlace({ type: f.osm_type, id: f.osm_id, tags, lat: +f.lat, lon: +f.lon }, lat, lng, lang);
  }).filter(Boolean);
}
async function searchOsm(lat, lng, radius, lang) {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)},${radius},${lang}`, now = Date.now();
  if (cache.has(key) && now - cache.get(key).at < 600e3) return cache.get(key).places;
  let places = null;
  if (now >= overpassRetryAt) {
    places = await overpass(lat, lng, radius, lang);
    if (places === null) overpassRetryAt = now + 300e3; // 붐빌 때는 5분 동안 예비 경로만
  }
  if (places === null) places = await nominatim(lat, lng, radius, lang);
  cache.set(key, { at: now, places });
  return places;
}
function demoPlaces(lang) {
  const names = E.demo.cuisines[lang];
  return E.demo.rows.map(([c, d, rating, diets], i) => ({
    id: `demo-${i}`, name: `${E.demo.sample[lang]} ${names[c]} ${i + 1}`, cuisine: c, distance_m: d, rating, rating_count: 200,
    diets, address: "", hours: "", open_now: null, maps_url: "",
  }));
}

/* ---------- api.js와 같은 모양 ---------- */
export function createApi() {
  const call = async (fn) => {
    await ready;
    try { return await fn(); } catch (err) { throw err.code ? err : Object.assign(err, { code: "generic" }); }
  };
  return {
    content: (lang) => call(() => fetch(new URL(`data/content.${lang}.json`, import.meta.url)).then((r) => r.json())),
    geocode: (query, lang) => call(async () => {
      let found;
      try {
        found = await getJson(`${NOMINATIM}?${new URLSearchParams({ q: query, format: "jsonv2", limit: 1, "accept-language": lang })}`, {}, 12000);
      } catch { fail("geocode_failed"); }
      if (!found.length) fail("place_not_found");
      return { lat: +found[0].lat, lng: +found[0].lon, label: found[0].display_name };
    }),
    recommend: (place, body) => call(async () => {
      const r = req(body);
      if (place === "home") {
        const { queue, unknown } = homeQueue(r);
        return openSession(queue, { source: "recipes", unknown_ingredients: unknown });
      }
      if (!r.demo && (r.lat == null || r.lng == null)) fail("location_required");
      const places = r.demo ? demoPlaces(r.lang) : await searchOsm(r.lat, r.lng, r.radius_m, r.lang);
      return openSession(restaurantQueue(places, r), { source: r.demo ? "demo" : "osm", found: places.length });
    }),
    more: (id) => call(async () => {
      const s = sessions.get(id);
      if (!s || Date.now() - s.at > SESSION_TTL) fail("session_expired");
      const items = s.queue.splice(0, NEXT_BATCH);
      return { session_id: id, items, remaining: s.queue.length };
    }),
    mood: (body) => call(async () => ({ items: moodQueue(req(body)) })),
    moodPlaces: () => call(async () => fail("feature_off")), // 웹 버전에서는 꺼 둔 기능
  };
}
