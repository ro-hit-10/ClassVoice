import { api } from './api.js';
import { t, loadLanguage, applyTranslations } from './i18n.js';
import { $, $$, store, prefs, savePrefs, applyTheme, SECTIONS, icon, esc, openDialog, fmtMinutes } from './ui.js';
import * as assistant from './views/assistant.js';
import * as register from './views/register.js';
import * as marks from './views/marks.js';
import * as diary from './views/diary.js';
import * as lessons from './views/lessons.js';
import * as students from './views/students.js';
import * as insights from './views/insights.js';
import * as circulars from './views/circulars.js';
import * as classes from './views/classes.js';
import * as reports from './views/reports.js';
import * as settings from './views/settings.js';

// Navigation, grouped the way a teacher's day is: daily work, then setup.
const ROUTES = [
  { id: 'assistant', group: 'nav.daily', view: assistant, mobile: true },
  { id: 'register', group: 'nav.daily', view: register, mobile: true },
  { id: 'marks', group: 'nav.daily', view: marks, mobile: true },
  { id: 'lessons', group: 'nav.daily', view: lessons },
  { id: 'diary', group: 'nav.daily', view: diary },
  { id: 'students', group: 'nav.people', view: students, mobile: true },
  { id: 'insights', group: 'nav.school', view: insights },
  { id: 'circulars', group: 'nav.school', view: circulars },
  { id: 'classes', group: 'nav.manage', view: classes },
  { id: 'reports', group: 'nav.manage', view: reports },
  { id: 'settings', group: 'nav.manage', view: settings },
];

let current = null;

// Each link carries its section colour (data-sec) and a one-line description.
function renderNav() {
  let group = '';
  $('#sideNav').innerHTML = ROUTES.map((r) => {
    const head = r.group !== group ? `<div class="nav-group">${esc(t(r.group))}</div>` : '';
    group = r.group;
    return `${head}<a class="nav-link" href="#${r.id}" data-route="${r.id}" data-sec="${r.id}">
      <span class="ni">${icon(SECTIONS[r.id])}</span>
      <span class="nl">${esc(t(`nav.${r.id}`))}<small>${esc(t(`nav.${r.id}.sub`))}</small></span>${
      r.id === 'assistant' ? '<span class="count hidden" id="pendingCount"></span>' : ''}</a>`;
  }).join('');
  $('#bottomNav').innerHTML = ROUTES.filter((r) => r.mobile).map((r) =>
    `<a href="#${r.id}" data-route="${r.id}" data-sec="${r.id}">${icon(SECTIONS[r.id])}<span>${esc(t(`nav.${r.id}`))}</span></a>`).join('') +
    `<button id="moreBtn" data-route="more">${icon('more')}<span>${esc(t('nav.more'))}</span></button>`;
  $('#moreBtn').onclick = openMore;
  $$('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
  markActive();
}

function openMore() {
  const links = ROUTES.filter((r) => !r.mobile)
    .map((r) => `<a href="#${r.id}" data-sec="${r.id}"><span class="ni">${icon(SECTIONS[r.id])}</span>${esc(t(`nav.${r.id}`))}</a>`).join('');
  const dlg = openDialog(t('nav.more'), `<div class="sheet-links">${links}</div>`);
  dlg.querySelectorAll('a').forEach((a) => { a.onclick = () => dlg.close(); });
}

function markActive() {
  const id = current?.id;
  $$('[data-route]').forEach((el) => {
    const isMore = el.dataset.route === 'more' && ROUTES.find((r) => r.id === id && !r.mobile);
    el.classList.toggle('active', el.dataset.route === id || Boolean(isMore));
  });
  $('.fab').classList.toggle('hidden', id === 'assistant');
}

async function route() {
  const id = location.hash.slice(1).split('?')[0];
  const next = ROUTES.find((r) => r.id === id) || ROUTES[0];
  current?.view.leave?.();
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  current = next;
  markActive();
  const main = $('#main');
  main.innerHTML = '';
  const page = document.createElement('div');
  page.className = 'page';
  page.dataset.sec = next.id;
  main.append(page);
  window.scrollTo(0, 0);
  try {
    await next.view.render(page);
  } catch (err) {
    console.error(err);
    page.innerHTML = `<div class="card">${esc(t('common.error'))}: ${esc(err.message)}</div>`;
  }
}

export function renderStatus() {
  const online = navigator.onLine;
  $('#netDot').className = `dot ${online ? '' : 'off'}`;
  $('#netText').textContent = online ? t('status.online') : t('status.offline');
  $('#netChip').innerHTML = online ? `<span class="dot"></span>${esc(t('status.online'))}` : `${icon('offline')}${esc(t('status.offline'))}`;
  $('#netChip').className = `chip ${online ? 'present' : 'absent'}`;
  $('#sideSchool').textContent = store.settings.school_name || '';
}

export async function refreshShellCounts() {
  try {
    const dash = await api.get('/api/dashboard');
    const n = dash.stats.pending_drafts;
    const badge = $('#pendingCount');
    if (badge) { badge.textContent = n; badge.classList.toggle('hidden', !n); }
    const pending = dash.stats.sync_pending;
    $('#syncDot').className = `dot ${pending ? 'warn' : ''}`;
    $('#syncText').textContent = pending ? t('status.syncPending', { n: pending }) : t('status.synced');
    const saved = await api.get('/api/time-saved');
    $('#savedText').textContent = t('status.timeSaved', { time: fmtMinutes(saved.month_minutes) });
  } catch { /* offline */ }
}

// Re-render everything after a language change.
export async function changeLanguage(code) {
  await loadLanguage(code);
  renderNav();
  renderStatus();
  route();
}

async function init() {
  applyTheme();
  if ('serviceWorker' in navigator) {
    // Always check for a new version; when one takes over, reload once so every
    // script on the page comes from the same release.
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !sessionStorage.getItem('cv_reloaded')) {
        sessionStorage.setItem('cv_reloaded', '1');
        location.reload();
      }
    });
  }
  try {
    [store.status, store.settings] = await Promise.all([api.get('/api/status'), api.get('/api/settings')]);
    try { localStorage.setItem('cv_boot', JSON.stringify({ status: store.status, settings: store.settings })); } catch { /* ignore */ }
  } catch {
    try { Object.assign(store, JSON.parse(localStorage.getItem('cv_boot') || '{}')); } catch { /* ignore */ }
  }
  const uiLang = prefs.uiLang || (store.settings.ui_language || store.status?.languages?.ui || 'en-IN').slice(0, 2);
  await loadLanguage(uiLang);
  renderNav();
  renderStatus();
  applyTranslations();

  document.addEventListener('click', (e) => {
    const hide = e.target.closest('[data-hide-guide]');
    if (hide) {
      prefs.hiddenGuides = [...new Set([...(prefs.hiddenGuides || []), hide.dataset.hideGuide])];
      savePrefs();
      hide.closest('.guide')?.remove();
      return;
    }
    // [data-ask="..."]: hand a request to the assistant (e.g. "prepare the reply to this circular").
    const ask = e.target.closest('[data-ask]');
    if (ask) {
      if (location.hash !== '#assistant') location.hash = '#assistant';
      assistant.askWhenReady(ask.dataset.ask, ask.dataset.mode);
      return;
    }
    if (!e.target.closest('[data-speak]')) return;
    if (location.hash !== '#assistant') location.hash = '#assistant';
    assistant.speakWhenReady();
  });
  window.addEventListener('hashchange', route);
  window.addEventListener('online', () => { renderStatus(); assistant.processOfflineQueue(); });
  window.addEventListener('offline', renderStatus);

  await route();
  refreshShellCounts();
  setInterval(refreshShellCounts, 15000);
  assistant.processOfflineQueue();
}

init();
