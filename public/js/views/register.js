// Attendance register: a day view and a monthly view laid out like the
// paper register (rolls down, dates across).
import { api } from '../api.js';
import { t, lang } from '../i18n.js';
import { $, esc, icon, store, today, fmtDate, fmtMonth, shiftDate, shiftMonth, classPills, emptyState, emptyVoice, pageHead, cardTitle } from '../ui.js';

const st = { classId: null, view: 'day', date: null, month: null };

export async function render(root) {
  await store.loadClasses();
  st.classId = store.classes.some((c) => c.id === st.classId) ? st.classId : store.classes[0]?.id;
  st.date ||= today();
  st.month ||= today().slice(0, 7);

  root.innerHTML = `
    ${pageHead('register', {
      eyebrow: t('nav.daily'), title: t('register.title'), sub: t('register.sub'),
      actions: `<button class="btn secondary" id="exportBtn">${icon('reports')}${esc(t('register.export'))}</button>`,
    })}
    ${store.classes.length ? `
    <div class="toolbar">
      <span class="lbl">${esc(t('common.class'))}</span>
      <div id="classPills">${classPills(st.classId)}</div>
      <span class="grow"></span>
      <div class="seg" id="viewSeg">
        <button data-view="day" class="${st.view === 'day' ? 'active' : ''}">${esc(t('register.day'))}</button>
        <button data-view="month" class="${st.view === 'month' ? 'active' : ''}">${esc(t('register.month'))}</button>
      </div>
      <div class="stepper"><button class="btn icon ghost" id="prev" aria-label="Previous">${icon('left')}</button><b id="stepLabel"></b><button class="btn icon ghost" id="next" aria-label="Next">${icon('right')}</button></div>
    </div>
    <div id="body"></div>` : `<div class="card">${emptyState('users', t('register.noClasses'), t('register.noClassesText'))}</div>`}`;
  if (!store.classes.length) return;

  $('#classPills').onclick = (e) => { const b = e.target.closest('[data-class]'); if (b) { st.classId = Number(b.dataset.class); render(root); } };
  $('#viewSeg').onclick = (e) => { const b = e.target.closest('[data-view]'); if (b) { st.view = b.dataset.view; render(root); } };
  $('#prev').onclick = () => step(-1);
  $('#next').onclick = () => step(1);
  $('#exportBtn').onclick = () => {
    const [from, to] = st.view === 'day' ? [st.date, st.date] : monthBounds(st.month);
    window.location.href = `/api/export/attendance?${new URLSearchParams({ class_id: st.classId, from, to, format: 'xlsx' })}`;
  };
  await draw();
}

function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  return [`${ym}-01`, `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`];
}

function step(dir) {
  if (st.view === 'day') st.date = shiftDate(st.date, dir);
  else st.month = shiftMonth(st.month, dir);
  draw();
}

async function draw() {
  $('#stepLabel').textContent = st.view === 'day' ? fmtDate(st.date, { weekday: 'short', day: 'numeric', month: 'short' }) : fmtMonth(st.month);
  $('#next').disabled = st.view === 'day' ? st.date >= today() : st.month >= today().slice(0, 7);
  if (st.view === 'day') await drawDay();
  else await drawMonth();
}

async function drawDay() {
  const { rows } = await api.get(`/api/attendance?class_id=${st.classId}&date=${st.date}`);
  const body = $('#body');
  if (!body) return;
  const marked = rows.some((r) => r.status);
  if (!marked) {
    const cls = store.classes.find((c) => c.id === st.classId);
    body.innerHTML = `<div class="card">${emptyVoice('calendar', t('register.notMarked'), t('register.notMarkedText', { cls: cls?.name || '' }), t('register.markByVoice'))}</div>`;
    return;
  }
  const absent = rows.filter((r) => r.status === 'A');
  const present = rows.length - absent.length;
  body.innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>${esc(t('common.total'))}</span><b>${rows.length}</b></div>
      <div class="kpi present"><span>${esc(t('common.present'))}</span><b>${present}</b>${store.status?.meals !== false ? `<small>${icon('meal')} ${esc(t('assistant.mealsToday', { n: present }))}</small>` : ''}</div>
      <div class="kpi absent"><span>${esc(t('common.absent'))}</span><b>${absent.length}</b></div>
      <div class="kpi brand"><span>${esc(t('register.rate'))}</span><b>${Math.round((present / rows.length) * 100)}%</b></div>
    </div>
    <div class="grid-2">
      <div class="card"><div class="card-head">${cardTitle('users', t('register.rollGrid'))}</div>
        <div class="rolls lg">${rows.map((r) => `<div class="roll ${r.status || 'none'}" title="${esc(r.name || '')}">${r.roll_no}</div>`).join('')}</div>
        <div class="legend"><span><i style="background:var(--present-soft)"></i>${esc(t('common.present'))}</span><span><i style="background:var(--absent)"></i>${esc(t('common.absent'))}</span></div>
      </div>
      <div class="card"><div class="card-head">${cardTitle('alert', t('register.absentees'))}<span class="chip absent">${absent.length}</span></div>
        ${absent.length ? absent.map((r) => `<div class="list-row"><div><b>${esc(t('common.roll'))} ${r.roll_no}</b><div class="muted small">${esc(r.name || '-')}</div></div><span class="chip absent">${esc(t('common.absent'))}</span></div>`).join('')
          : emptyState('check', t('register.allPresent'))}
      </div>
    </div>`;
}

async function drawMonth() {
  const data = await api.get(`/api/attendance/register?class_id=${st.classId}&month=${st.month}`);
  const body = $('#body');
  if (!body) return;
  const cell = new Map(data.records.map((r) => [`${r.roll_no}|${r.date}`, r.status]));
  const days = Array.from({ length: data.days }, (_, i) => `${st.month}-${String(i + 1).padStart(2, '0')}`);
  const markedDays = new Set(data.records.map((r) => r.date));
  const weekday = (iso) => new Intl.DateTimeFormat(`${lang()}-IN`, { weekday: 'narrow', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const isWeekend = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;

  const rows = data.roster.map((s) => {
    let p = 0;
    let a = 0;
    const cells = days.map((d) => {
      const v = cell.get(`${s.roll_no}|${d}`);
      if (v === 'P') p++;
      if (v === 'A') a++;
      return `<td class="${v || ''} ${isWeekend(d) ? 'we' : ''}">${v === 'P' ? '•' : v === 'A' ? 'A' : ''}</td>`;
    }).join('');
    const pct = p + a ? Math.round((p / (p + a)) * 100) : null;
    return `<tr><td class="sticky num">${s.roll_no}</td><td class="sticky2">${esc(s.name || '-')}</td>${cells}
      <td class="tot num">${p}</td><td class="tot num">${a}</td><td class="tot num">${pct === null ? '-' : `${pct}%`}</td></tr>`;
  }).join('');

  body.innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>${esc(t('register.daysMarked'))}</span><b>${markedDays.size}</b></div>
      <div class="kpi"><span>${esc(t('register.students'))}</span><b>${data.roster.length}</b></div>
      <div class="kpi absent"><span>${esc(t('register.absences'))}</span><b>${data.records.filter((r) => r.status === 'A').length}</b></div>
      <div class="kpi brand"><span>${esc(t('register.avgRate'))}</span><b>${data.records.length ? `${Math.round((data.records.filter((r) => r.status === 'P').length / data.records.length) * 100)}%` : '-'}</b></div>
    </div>
    <div class="card" style="padding:0">
      <div class="table-wrap" style="border:0;border-radius:var(--radius);max-height:620px">
        <table class="register">
          <thead><tr><th class="sticky">${esc(t('common.roll'))}</th><th class="sticky2">${esc(t('common.name'))}</th>
            ${days.map((d) => `<th class="${isWeekend(d) ? 'we' : ''}">${Number(d.slice(8))}<small>${esc(weekday(d))}</small></th>`).join('')}
            <th>${esc(t('register.p'))}</th><th>${esc(t('register.a'))}</th><th>%</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
    <div class="legend"><span><i style="background:var(--present-soft)"></i>• ${esc(t('common.present'))}</span><span><i style="background:var(--absent)"></i>A ${esc(t('common.absent'))}</span><span><i style="background:var(--paper-2)"></i>${esc(t('register.sunday'))}</span></div>`;
}
