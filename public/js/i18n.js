// UI strings live in /locales/*.json; English fills any gaps.
let strings = {};
let fallback = {};
let current = 'en';

export const uiLanguages = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिंदी' },
  { code: 'mr', label: 'मराठी' },
];

export async function loadLanguage(code) {
  const load = async (c) => (await fetch(`/locales/${c}.json`)).json();
  if (!Object.keys(fallback).length) fallback = await load('en');
  current = uiLanguages.some((l) => l.code === code) ? code : 'en';
  strings = current === 'en' ? fallback : await load(current);
  document.documentElement.lang = current;
  applyTranslations();
}

export const lang = () => current;

// t('key') or t('key', { n: 3 }) for "{n} students"
export function t(key, vars) {
  const s = strings[key] ?? fallback[key] ?? key;
  if (!vars || typeof s !== 'string') return s;
  return s.replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');
}

export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); el.setAttribute('aria-label', t(el.dataset.i18nTitle)); });
}
