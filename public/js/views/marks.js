// Marks: tests per class as cards; a selected test opens its full sheet.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { $, esc, icon, store, fmtDate, classPills, emptyState, emptyVoice, pageHead } from '../ui.js';

const st = { classId: null, testId: null };

export async function render(root) {
  await store.loadClasses();
  st.classId = store.classes.some((c) => c.id === st.classId) ? st.classId : store.classes[0]?.id;

  root.innerHTML = `
    ${pageHead('marks', { eyebrow: t('nav.daily'), title: t('marks.title'), sub: t('marks.sub') })}
    ${store.classes.length ? `<div class="toolbar"><span class="lbl">${esc(t('common.class'))}</span><div id="classPills">${classPills(st.classId)}</div></div>
    <h2 class="section-title">${esc(t('marks.tests'))}</h2>
    <div class="grid-auto" id="tests"></div>
    <h2 class="section-title" id="sheetTitle">${esc(t('marks.sheet'))}</h2>
    <div id="sheet"></div>` : `<div class="card">${emptyState('users', t('register.noClasses'), t('register.noClassesText'))}</div>`}`;
  if (!store.classes.length) return;

  $('#classPills').onclick = (e) => {
    const b = e.target.closest('[data-class]');
    if (b) { st.classId = Number(b.dataset.class); st.testId = null; render(root); }
  };
  $('#tests').onclick = (e) => {
    const b = e.target.closest('[data-test]');
    if (b) { st.testId = Number(b.dataset.test); drawTests(); }
  };

  await drawTests();
}

async function drawTests() {
  const tests = await api.get(`/api/assessments?class_id=${st.classId}`);
  const cls = store.classes.find((c) => c.id === st.classId);
  if (!$('#tests')) return;
  if (!tests.length) {
    $('#tests').innerHTML = `<div class="card" style="grid-column:1/-1">${emptyVoice('marks', t('marks.none'), t('marks.noneText', { cls: cls?.name || '' }), t('marks.byVoice'))}</div>`;
    $('#sheet').innerHTML = '';
    $('#sheetTitle').classList.add('hidden');
    return;
  }
  if (!tests.some((a) => a.id === st.testId)) st.testId = tests[0].id;
  $('#tests').innerHTML = tests.map((a) => {
    const pct = Math.round((a.entries / Math.max(1, cls?.student_count || a.entries)) * 100);
    return `<button class="test-card ${a.id === st.testId ? 'active' : ''}" data-test="${a.id}">
      <span class="subject">${esc(a.subject)}</span>
      <b>${esc(a.name)}</b>
      <span class="meta"><span>${esc(fmtDate(a.held_on))}</span><span>${esc(t('common.outOf', { max: a.max_marks }))}</span></span>
      <div class="progress"><i style="width:${Math.min(100, pct)}%"></i></div>
      <span class="meta"><span>${esc(t('marks.entered', { n: a.entries, total: cls?.student_count ?? '-' }))}</span><span>${pct}%</span></span>
    </button>`;
  }).join('');
  await drawSheet();
}

async function drawSheet() {
  const { assessment: a, rows } = await api.get(`/api/assessments/${st.testId}`);
  const scored = rows.filter((r) => r.marks !== null);
  const values = scored.map((r) => r.marks);
  const avg = values.length ? values.reduce((x, y) => x + y, 0) / values.length : null;
  const absent = rows.filter((r) => r.absent).length;
  const level = (p) => (p >= 75 ? 'high' : p >= 40 ? 'mid' : 'low');
  if (!$('#sheet')) return;
  $('#sheet').innerHTML = `
    <div class="card">
      <div class="card-head">
        <div><h2>${esc(a.name)} · ${esc(a.subject)}</h2><p>${esc(t('common.class'))} ${esc(a.class_name)} · ${esc(fmtDate(a.held_on))} · ${esc(t('common.outOf', { max: a.max_marks }))}</p></div>
        <div class="actions">
          <a class="btn secondary" href="/api/export/marks?assessment_id=${a.id}&format=xlsx">${icon('reports')}Excel</a>
          <a class="btn ghost" href="/api/export/marks?assessment_id=${a.id}&format=csv">CSV</a>
        </div>
      </div>
      <div class="kpis">
        <div class="kpi brand"><span>${esc(t('marks.average'))}</span><b>${avg === null ? '-' : avg.toFixed(1)}</b></div>
        <div class="kpi present"><span>${esc(t('marks.highest'))}</span><b>${values.length ? Math.max(...values) : '-'}</b></div>
        <div class="kpi absent"><span>${esc(t('marks.lowest'))}</span><b>${values.length ? Math.min(...values) : '-'}</b></div>
        <div class="kpi"><span>${esc(t('marks.absentMissing'))}</span><b>${absent} / ${rows.length - scored.length - absent}</b></div>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>${esc(t('common.roll'))}</th><th>${esc(t('common.name'))}</th><th class="r">${esc(t('common.marks'))}</th><th>${esc(t('marks.score'))}</th><th class="r">%</th></tr></thead>
        <tbody>${rows.map((r) => {
          if (r.absent) return `<tr><td class="num">${r.roll_no}</td><td>${esc(r.name || '-')}</td><td class="r"><span class="chip absent">AB</span></td><td></td><td class="r muted">-</td></tr>`;
          if (r.marks === null) return `<tr><td class="num">${r.roll_no}</td><td>${esc(r.name || '-')}</td><td class="r"><span class="chip">${esc(t('marks.notEntered'))}</span></td><td></td><td class="r muted">-</td></tr>`;
          const p = Math.round((r.marks / a.max_marks) * 100);
          return `<tr><td class="num">${r.roll_no}</td><td>${esc(r.name || '-')}</td><td class="r num"><b>${r.marks}</b></td>
            <td><div class="bar"><i class="${level(p)}" style="width:${p}%"></i></div></td><td class="r num">${p}%</td></tr>`;
        }).join('')}</tbody>
      </table></div>
    </div>`;
}
