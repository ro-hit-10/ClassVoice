// Shared UI helpers, app-wide store and the icon set.
import { t, lang } from './i18n.js';
import { api } from './api.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function html(markup) {
  const tpl = document.createElement('template');
  tpl.innerHTML = markup.trim();
  return tpl.content.firstElementChild;
}

// ---------- app-wide state ----------
export const store = {
  status: null,
  settings: {},
  classes: [],
  async loadClasses() {
    this.classes = await api.get('/api/classes');
    return this.classes;
  },
};

// ---------- local preferences (per device) ----------
const PREFS_KEY = 'cv_prefs';
export const prefs = (() => {
  const defaults = { autoListen: true, speakReplies: true, speechLang: 'auto', theme: 'light', hiddenGuides: [] };
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return defaults; }
})();
export function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
}
export function applyTheme(theme = prefs.theme) {
  document.documentElement.dataset.theme = ['light', 'dark', 'system'].includes(theme) ? theme : 'light';
}

// ---------- sections ----------
// Every section has its own icon and colour (colours live in app.css under [data-sec]).
export const SECTIONS = {
  assistant: 'mic', register: 'calendar', marks: 'marks', lessons: 'lesson', diary: 'book',
  students: 'student', insights: 'chart', circulars: 'inbox',
  classes: 'users', reports: 'reports', settings: 'settings',
};

// Simple tabs: tabs([{id, label, count?}], active) -> markup; clicks carry data-tab.
export const tabs = (items, active) => `<div class="tabs" role="tablist">${items.map((x) =>
  `<button role="tab" class="${x.id === active ? 'active' : ''}" data-tab="${x.id}">${esc(x.label)}${
    x.count ? `<span class="tab-count">${x.count}</span>` : ''}</button>`).join('')}</div>`;

// Minutes -> "3 h 20 min" / "45 min".
export function fmtMinutes(min) {
  const m = Math.round(min || 0);
  if (m < 60) return t('common.minutes', { n: m });
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? t('common.hoursMinutes', { h, m: r }) : t('common.hours', { h });
}

// Copy text to the clipboard with a toast.
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast(t('common.copied')); } catch { toast(t('common.copyFailed'), 'error'); }
}

// WhatsApp share link (opens the app with the message ready; the teacher taps send).
export function whatsappUrl(phone, text) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) digits = `91${digits}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

// A document or message card (weekly report, handover, parent message ...).
export function docCard(card) {
  const isMsg = card.kind === 'parent_message';
  const wa = card.whatsapp_url || whatsappUrl(card.phone, isMsg ? card.body : `${card.title}\n\n${card.body}`);
  return `<div class="doc-card ${isMsg ? 'wa-msg' : ''}" data-doc="${esc(card.id ?? '')}">
    <div class="doc-top"><span>${icon(isMsg ? 'whatsapp' : 'file')}${esc(t(`doc.${card.kind}`) || card.kind)}</span>
      <span class="muted">${esc(card.title || '')}</span></div>
    <div class="doc-body">${esc(card.body)}</div>
    <div class="doc-actions">
      <a class="btn ${isMsg ? 'wa' : 'secondary'}" href="${esc(wa)}" target="_blank" rel="noopener">${icon('whatsapp')}${esc(t(isMsg ? 'doc.sendWhatsapp' : 'doc.shareWhatsapp'))}</a>
      <button class="btn ghost" data-copy>${icon('copy')}${esc(t('doc.copy'))}</button>
      ${isMsg && card.has_phone === false ? `<span class="hint">${esc(t('doc.noPhone'))}</span>` : ''}
    </div>
  </div>`;
}

// Wire copy buttons inside any container holding doc cards.
export function wireDocCards(root) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const card = b.closest('.doc-card');
    copyText(card.querySelector('.doc-body').textContent);
  });
}

// Page header with the section's icon tile, plus a short "How it works" guide
// the teacher can hide once they know the page.
export function pageHead(sec, { title, sub = '', eyebrow = '', actions = '' }) {
  const steps = t(`${sec}.steps`);
  const showGuide = Array.isArray(steps) && !(prefs.hiddenGuides || []).includes(sec);
  return `<header class="page-head">
      <div class="ph-main">
        <span class="ph-tile">${icon(SECTIONS[sec])}</span>
        <div>${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}<h1>${esc(title)}</h1>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}</div>
      </div>
      ${actions ? `<div class="actions">${actions}</div>` : ''}
    </header>
    ${showGuide ? `<section class="guide" aria-label="${esc(t('guide.how'))}">
      <span class="guide-label">${esc(t('guide.how'))}</span>
      <ol>${steps.map((s, i) => `<li><b>${i + 1}</b><span>${esc(s)}</span></li>`).join('')}</ol>
      <button class="btn icon ghost guide-x" data-hide-guide="${sec}" title="${esc(t('guide.hide'))}" aria-label="${esc(t('guide.hide'))}">${icon('x')}</button>
    </section>` : ''}`;
}

// Card heading with a small icon in the section colour.
export const cardTitle = (ic, text, tag = 'h3') => `<${tag}><span class="ch-ic">${icon(ic)}</span>${esc(text)}</${tag}>`;

// ---------- dates ----------
export const today = () => store.status?.today || new Date().toISOString().slice(0, 10);
const locale = () => `${lang()}-IN`;

export function fmtDate(iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(locale(), { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function fmtMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function shiftDate(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function shiftMonth(ym, months) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return d.toISOString().slice(0, 7);
}

// ---------- feedback ----------
export function toast(message, kind = 'info') {
  const region = $('#toasts');
  const el = html(`<div class="toast ${kind}" role="status">${icon(kind === 'error' ? 'alert' : 'check')}<span>${esc(message)}</span></div>`);
  region.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, 3600);
}

export function emptyState(iconName, title, text = '') {
  return `<div class="empty">${icon(iconName)}<b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ''}</div>`;
}

// Empty state with a "do it by voice" button.
export function emptyVoice(iconName, title, text, cta) {
  return `${emptyState(iconName, title, text)}<div class="empty-cta"><button class="btn voice" data-speak>${icon('mic')}${esc(cta)}</button></div>`;
}

// Modal dialog built on <dialog>; returns the element so callers can wire it.
export function openDialog(title, bodyHtml, { wide = false } = {}) {
  const dlg = html(`<dialog class="dialog ${wide ? 'wide' : ''}">
    <header><h2>${esc(title)}</h2><button class="btn icon ghost" data-close aria-label="${esc(t('common.close'))}">${icon('x')}</button></header>
    <div class="dialog-body">${bodyHtml}</div>
  </dialog>`);
  document.body.append(dlg);
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  return dlg;
}

export function confirmDialog(message) {
  return new Promise((resolve) => {
    const dlg = openDialog(message, `<div class="dialog-actions">
      <button class="btn secondary" data-no>${esc(t('common.cancel'))}</button>
      <button class="btn danger-solid" data-yes>${esc(t('common.delete'))}</button></div>`);
    dlg.querySelector('[data-yes]').onclick = () => { resolve(true); dlg.close(); };
    dlg.querySelector('[data-no]').onclick = () => { resolve(false); dlg.close(); };
    dlg.addEventListener('close', () => resolve(false));
  });
}

export const classOptions = (selected) => store.classes
  .map((c) => `<option value="${c.id}" ${String(c.id) === String(selected) ? 'selected' : ''}>${esc(c.name)}</option>`).join('');

export function classPills(selected, attr = 'data-class') {
  return `<div class="seg scroll" role="tablist">${store.classes.map((c) =>
    `<button class="${String(c.id) === String(selected) ? 'active' : ''}" ${attr}="${c.id}">${esc(c.name)}</button>`).join('')}</div>`;
}

// ---------- icons (24px stroke set) ----------
const PATHS = {
  mic: '<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 10.5a7 7 0 0 0 14 0M12 17.5V21M8.5 21h7"/>',
  keyboard: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17 9.5h.01M7 14.5h10"/>',
  send: '<path d="M4 12 20 4l-6 16-3-7-7-1Z"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  sparkle: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/><circle cx="12" cy="12" r="2.5"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M7.5 13.5h.01M12 13.5h.01M16.5 13.5h.01M7.5 17h.01M12 17h.01"/>',
  marks: '<path d="M9 3.5h6a1 1 0 0 1 1 1V6H8V4.5a1 1 0 0 1 1-1Z"/><path d="M16 5h2a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 18 21H6a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 6 5h2"/><path d="m8.5 13.5 2.5 2.5 4.5-5"/>',
  book: '<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H19v15H5.5A1.5 1.5 0 0 0 4 19.5v-15Z"/><path d="M4 19.5A1.5 1.5 0 0 0 5.5 21H19v-3M8 7.5h7M8 11h5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.2A6.5 6.5 0 0 1 21.5 20"/>',
  reports: '<path d="M12 3v11M7.5 9.5 12 14l4.5-4.5M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3.1 14H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 20.9 10H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
  more: '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  offline: '<path d="M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 4.2-2.6M19 13a10 10 0 0 0-3-2.1M2 9.5a15 15 0 0 1 4.5-3M22 9.5A15 15 0 0 0 11 5.5M12 20h.01"/>',
  cloud: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5 3.8 3.8 0 0 1-.5 7.5Z"/><path d="m9.5 13.5 2 2 3.5-3.5"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>',
  school: '<path d="M3 10 12 5l9 5-9 5-9-5Z"/><path d="M7 12.2v4.3c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5v-4.3M21 10v5"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8Z"/><path d="M14 3v5h5M8.5 13h7M8.5 16.5h5"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
  lesson: '<path d="M12 6.5C10 5 7 4.5 3.5 4.5v13c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2v-13c-3.5 0-6.5.5-8.5 2Z"/><path d="M12 6.5v13"/>',
  student: '<path d="M2.5 9 12 4.5 21.5 9 12 13.5 2.5 9Z"/><path d="M6.5 11v4.5c0 1.4 2.5 3 5.5 3s5.5-1.6 5.5-3V11M21.5 9v5"/>',
  chart: '<path d="M4 20V4M4 20h16"/><rect x="7" y="11" width="3" height="6" rx="1"/><rect x="12" y="7" width="3" height="10" rx="1"/><rect x="17" y="13" width="3" height="4" rx="1"/>',
  inbox: '<path d="M3.5 13.5 6 5.5A1.5 1.5 0 0 1 7.4 4.5h9.2A1.5 1.5 0 0 1 18 5.5l2.5 8v5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-5Z"/><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5"/>',
  whatsapp: '<path d="M4 20l1.3-4A8 8 0 1 1 8 18.8L4 20Z"/><path d="M9 9.5c0 2.8 2.7 5.5 5.5 5.5l1-1.3-1.8-.9-.8.8c-1-.4-2.4-1.8-2.8-2.8l.8-.8-.9-1.8-1 .8"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5A1.5 1.5 0 0 0 14 3.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2ZM10 20.5a2 2 0 0 0 4 0"/>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.5" cy="6.5" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="17.5" r="1.2"/>',
  wave: '<path d="M3 12h2M7 8v8M11 5v14M15 8.5v7M19 10.5v3M21 12h0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  meal: '<path d="M3.5 12h17a8.5 8.5 0 0 1-17 0Z"/><path d="M8 8.5c0-1.5 1-1.5 1-3M12 8.5c0-1.5 1-1.5 1-3M16 8.5c0-1.5 1-1.5 1-3"/>',
  upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v4.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  phone: '<path d="M5 4h3.5l1.5 4.5-2 1.5a11 11 0 0 0 6 6l1.5-2L20 15.5V19a1.5 1.5 0 0 1-1.5 1.5C10.5 20.5 3.5 13.5 3.5 5.5A1.5 1.5 0 0 1 5 4Z"/>',
  back: '<path d="M10 6 4 12l6 6M4 12h16"/>',
  skip: '<path d="m6 6 7 6-7 6V6ZM18 6v12"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/>',
  play: '<path d="M7 5v14l12-7L7 5Z"/>',
  heart: '<path d="M12 20s-7.5-4.5-7.5-10A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7.5 3c0 5.5-7.5 10-7.5 10Z"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}
