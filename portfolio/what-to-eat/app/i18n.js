// 화면 문구 번역. Expo에서는 locales/*.json을 import해서 같은 t()를 쓴다.
export const LANGS = ["ko", "en", "ja", "zh"];
const SEP = { ko: ", ", en: ", ", ja: "、", zh: "、" };
const CURRENCY = { ko: "KRW", en: "USD", ja: "JPY", zh: "CNY" };
let dict = {};
let lang = "ko";

export async function loadLocale(next) {
  const res = await fetch(`locales/${next}.json`);
  if (!res.ok) throw new Error("locale");
  dict = await res.json();
  lang = next;
  document.documentElement.lang = next;
  document.title = dict.title;
  document.querySelector('meta[name="claude:search"]')?.setAttribute("content", dict.search_meta);
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-ph]")) el.placeholder = t(el.dataset.i18nPh);
  for (const el of document.querySelectorAll("[data-i18n-label]")) el.setAttribute("aria-label", t(el.dataset.i18nLabel));
}

export const currentLang = () => lang;
export const defaultCurrency = (l) => CURRENCY[l];
export const list = (items) => items.join(SEP[lang]);

export function t(key, vars = {}) {
  const text = dict[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
}

export function guessLang() {
  for (const l of navigator.languages || [navigator.language]) {
    const code = (l || "").slice(0, 2).toLowerCase();
    if (LANGS.includes(code)) return code;
  }
  return "ko";
}

// 한국어 원화는 "1만 5천원"처럼, 나머지는 각 언어의 통화 표기법으로.
export function formatPrice(amount, currency) {
  if (lang === "ko" && currency === "KRW") {
    const man = Math.floor(amount / 10000);
    const cheon = Math.round((amount % 10000) / 1000);
    return [man && `${man}만`, cheon && `${cheon}천`].filter(Boolean).join(" ") + "원";
  }
  return new Intl.NumberFormat({ zh: "zh-CN" }[lang] || lang, {
    style: "currency", currency, maximumFractionDigits: 0,
  }).format(amount);
}
