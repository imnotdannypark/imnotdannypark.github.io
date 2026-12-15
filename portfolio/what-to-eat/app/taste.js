// 취향 기록. 기기에만 저장하고, 추천받을 때 종류별 점수(-1~1)로 줄여서 서버에 보낸다.
export const UNLOCK = 5;
const KEY = "history";
const MAX = 200;

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}
function save(entries) {
  try { localStorage.setItem(KEY, JSON.stringify(entries.slice(-MAX))); } catch { /* 이번 방문에만 */ }
}

export const picks = () => load().filter((e) => e.kind === "pick").length;
export const isPicked = (id) => load().some((e) => e.kind === "pick" && e.id === id);
export const clear = () => save([]);

export function record(kind, id, cuisine, mood = null) {
  save([...load(), { kind, id, cuisine, mood, at: Date.now() }]);
}
export function unpick(id) {
  const entries = load();
  const i = entries.findLastIndex((e) => e.kind === "pick" && e.id === id);
  if (i >= 0) entries.splice(i, 1);
  save(entries);
}

// 최근 기록일수록, 같은 기분일 때 고른 것일수록 무겁게 센다. 넘긴 것은 조금 뺀다.
export function profile(mood = null) {
  const entries = load();
  if (entries.filter((e) => e.kind === "pick").length < UNLOCK) return {};
  const score = {};
  entries.slice().reverse().forEach((e, age) => {
    const weight = 0.97 ** age * (e.kind === "pick" ? 1 : -0.25) * (mood && e.mood === mood ? 2 : 1);
    score[e.cuisine] = (score[e.cuisine] || 0) + weight;
  });
  const top = Math.max(...Object.values(score).map(Math.abs), 1e-9);
  return Object.fromEntries(Object.entries(score).map(([c, v]) => [c, +(v / top).toFixed(2)]));
}
