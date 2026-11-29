// Insights: the school today at a glance (for the teacher and the head teacher):
// attendance and mid-day meals, the 14-day attendance trend, who needs attention,
// syllabus status, missing marks, reminders, time saved, and one-tap documents
// (weekly report, substitute handover) written by the assistant.
import { api } from '../api.js';
import { t, lang } from '../i18n.js';
import { $, esc, icon, store, fmtDate, fmtMinutes, pageHead, cardTitle, emptyState, openDialog, toast, docCard, wireDocCards } from '../ui.js';
import { reasonText } from './assistant.js';

const ready = () => Boolean(store.status?.assistant?.ready);

export async function render(root) {
  const d = await api.get('/api/insights');
  const docs = await api.get('/api/documents');
  const totalStudents = d.classes.reduce((n, c) => n + c.students, 0);
  const marked = d.classes.filter((c) => c.marked);
  const present = marked.reduce((n, c) => n + c.present, 0);
  const markedStudents = marked.reduce((n, c) => n + c.students, 0);

  root.innerHTML = `
    ${pageHead('insights', {
      eyebrow: t('nav.school'), title: t('insights.title'), sub: t('insights.sub'),
      actions: `<button class="btn secondary" data-doc-kind="weekly_report" ${ready() ? '' : 'disabled'}>${icon('file')}${esc(t('insights.weekly'))}</button>
        <button class="btn secondary" data-doc-kind="handover" ${ready() ? '' : 'disabled'}>${icon('users')}${esc(t('insights.handover'))}</button>`,
    })}
    <div class="kpis">
      <div class="kpi present"><span>${esc(t('insights.presentToday'))}</span><b>${marked.length ? present : '-'}</b><small>${marked.length ? esc(t('insights.ofMarked', { n: markedStudents })) : esc(t('assistant.notMarked'))}</small></div>
      ${d.meals_enabled ? `<div class="kpi meal"><span>${icon('meal')}${esc(t('insights.mealsToday'))}</span><b>${d.meals_today}</b><small>${esc(t('insights.mealsNote'))}</small></div>` : ''}
      <div class="kpi brand"><span>${esc(t('insights.classesMarked'))}</span><b>${marked.length}/${d.classes.length}</b><small>${esc(t('insights.studentsTotal', { n: totalStudents }))}</small></div>
      <div class="kpi saved"><span>${icon('clock')}${esc(t('insights.timeSaved'))}</span><b>${esc(fmtMinutes(d.time_saved.month_minutes))}</b><small>${esc(t('insights.thisMonth'))}</small></div>
    </div>

    <div class="grid-2">
      <div class="card" data-sec="register">
        <div class="card-head">${cardTitle('chart', t('insights.trend'))}<span class="muted small">${esc(t('insights.trendSub'))}</span></div>
        ${trendChart(d.trend)}
      </div>
      <div class="card" data-sec="register">
        <div class="card-head">${cardTitle('meal', t('insights.classesToday'))}
          ${d.meals_enabled ? `<a class="btn ghost" href="/api/export/meals?format=xlsx">${icon('reports')}${esc(t('insights.mealRegister'))}</a>` : ''}</div>
        <div class="table-wrap"><table>
          <thead><tr><th>${esc(t('common.class'))}</th><th>${esc(t('insights.status'))}</th><th class="r">${esc(t('common.present'))}</th><th class="r">${esc(t('common.absent'))}</th>${d.meals_enabled ? `<th class="r">${esc(t('common.meals'))}</th>` : ''}</tr></thead>
          <tbody>${d.classes.map((c) => `<tr><td><b>${esc(c.class_name)}</b></td>
            <td><span class="chip ${c.marked ? 'present' : 'accent'}">${esc(c.marked ? t('assistant.done') : t('assistant.pending'))}</span></td>
            <td class="r num">${c.marked ? c.present : '-'}</td><td class="r num">${c.marked ? c.absent : '-'}</td>
            ${d.meals_enabled ? `<td class="r num"><b>${c.marked ? c.meals : '-'}</b></td>` : ''}</tr>`).join('')}</tbody>
        </table></div>
      </div>
    </div>

    <div class="grid-2" style="margin-top:16px">
      <div class="card" data-sec="students">
        <div class="card-head">${cardTitle('heart', t('assistant.attention'))}<a class="small" href="#students">${esc(t('common.seeAll'))}</a></div>
        ${d.needs_attention.length ? d.needs_attention.slice(0, 6).map((a) => `<div class="attn-row">
          <span class="tag">${esc(a.class_name)}·${a.roll}</span>
          <div class="info"><b>${esc(a.name || `${t('common.roll')} ${a.roll}`)}</b><span>${a.reasons.map((r) => esc(reasonText(r))).join(' · ')}</span></div>
          <button class="btn icon ghost" data-ask="${esc(t('assistant.askParent', { cls: a.class_name, roll: a.roll }))}" title="${esc(t('students.messageParent'))}" aria-label="${esc(t('students.messageParent'))}">${icon('whatsapp')}</button>
        </div>`).join('') : emptyState('heart', t('students.allGood'))}
      </div>
      <div class="card" data-sec="lessons">
        <div class="card-head">${cardTitle('lesson', t('insights.syllabus'))}<a class="small" href="#lessons">${esc(t('common.seeAll'))}</a></div>
        ${d.syllabus.length ? d.syllabus.map((s) => `<div class="syl-row">
          <div class="syl-row-head"><b>${esc(s.class_name)} · ${esc(s.subject)}</b>
            ${s.status ? `<span class="chip ${{ behind: 'absent', ahead: 'present', on_track: 'brand' }[s.status]}">${esc(t(`lessons.${s.status}`))}</span>` : ''}</div>
          <div class="syl-bar small"><i style="width:${s.percent}%"></i>${s.expected_percent != null ? `<em style="left:${s.expected_percent}%"></em>` : ''}</div>
          <span class="muted small">${esc(t('lessons.doneOf', { done: s.done, total: s.total }))}${s.expected_percent != null ? ` · ${esc(t('lessons.expected', { n: s.expected_percent }))}` : ''}</span>
        </div>`).join('') : emptyState('lesson', t('lessons.noSyllabus'))}
      </div>
    </div>

    <div class="grid-2" style="margin-top:16px">
      <div class="card" data-sec="circulars">
        <div class="card-head">${cardTitle('bell', t('insights.todo'))}<a class="small" href="#circulars">${esc(t('common.seeAll'))}</a></div>
        <div id="todo">${todoList(d.reminders)}</div>
      </div>
      <div class="card" data-sec="marks">
        <div class="card-head">${cardTitle('marks', t('insights.missingMarks'))}<a class="small" href="#marks">${esc(t('common.seeAll'))}</a></div>
        ${d.tests_missing.length ? d.tests_missing.map((x) => `<div class="list-row"><div><b>${esc(x.class_name)} · ${esc(x.subject)} · ${esc(x.name)}</b></div>
          <span class="chip accent">${esc(t('insights.missing', { n: x.missing }))}</span></div>`).join('') : emptyState('check', t('insights.noMissing'))}
      </div>
    </div>

    <div class="grid-2" style="margin-top:16px">
      <div class="card" data-sec="insights">
        <div class="card-head">${cardTitle('clock', t('insights.savedWhere'))}</div>
        ${Object.keys(d.time_saved.month_breakdown).length ? `<div class="saved-list">${Object.entries(d.time_saved.month_breakdown).sort((a, b) => b[1] - a[1]).map(([k, v]) => `
          <div><span>${esc(t(`saved.${k}`))}</span><div class="bar"><i style="width:${Math.round((v / Math.max(...Object.values(d.time_saved.month_breakdown))) * 100)}%"></i></div><b>${esc(fmtMinutes(v))}</b></div>`).join('')}</div>
          <p class="muted small" style="margin-top:10px">${esc(t('insights.savedNote', { total: fmtMinutes(d.time_saved.total_minutes) }))}</p>`
          : emptyState('clock', t('insights.noSaved'))}
      </div>
      <div class="card" data-sec="insights">
        <div class="card-head">${cardTitle('file', t('insights.documents'))}</div>
        ${docs.length ? docs.slice(0, 8).map((x) => `<button class="doc-row" data-open-doc="${x.id}">${icon(x.kind === 'parent_message' ? 'whatsapp' : 'file')}
          <span><b>${esc(x.title)}</b><small>${esc(t(`doc.${x.kind}`))} · ${esc(fmtDate(x.created_at.slice(0, 10)))}</small></span></button>`).join('')
          : emptyState('file', t('insights.noDocs'), t('insights.noDocsText'))}
      </div>
    </div>`;

  root.querySelectorAll('[data-doc-kind]').forEach((b) => { b.onclick = () => makeDocument(b.dataset.docKind, b); });
  root.querySelectorAll('[data-open-doc]').forEach((b) => {
    b.onclick = () => showDoc(docs.find((x) => String(x.id) === b.dataset.openDoc));
  });
  $('#todo').onchange = async (e) => {
    const box = e.target.closest('[data-done]');
    if (!box) return;
    await api.put(`/api/reminders/${box.dataset.done}`, { done: box.checked });
    box.closest('.todo-item').classList.toggle('done', box.checked);
  };
}

// Single series (school attendance %), so no legend: the title names it. Bars are
// anchored to the baseline, today's value is labelled, every bar has a tooltip.
function trendChart(trend) {
  const points = trend.filter((p) => p.percent != null);
  if (!points.length) return emptyState('chart', t('insights.noTrend'));
  const min = Math.max(0, Math.min(...points.map((p) => p.percent)) - 10);
  return `<div class="trend" role="img" aria-label="${esc(t('insights.trend'))}">
    <div class="trend-bars">${points.map((p, i) => {
      const h = Math.max(4, ((p.percent - min) / (100 - min)) * 100);
      const last = i === points.length - 1;
      return `<div class="tb ${last ? 'last' : ''}" tabindex="0">
        <span class="tb-tip">${esc(fmtDate(p.date, { weekday: 'short', day: 'numeric', month: 'short' }))}: <b>${p.percent}%</b></span>
        ${last ? `<span class="tb-val">${p.percent}%</span>` : ''}<i style="height:${h}%"></i></div>`;
    }).join('')}</div>
    <div class="trend-axis"><span>${esc(fmtDate(points[0].date, { day: 'numeric', month: 'short' }))}</span><span>${esc(fmtDate(points[points.length - 1].date, { day: 'numeric', month: 'short' }))}</span></div>
    <table class="sr-only"><tr><th>${esc(t('reports.time'))}</th><th>%</th></tr>${points.map((p) => `<tr><td>${p.date}</td><td>${p.percent}</td></tr>`).join('')}</table>
  </div>`;
}

export function todoList(items) {
  if (!items.length) return emptyState('bell', t('insights.noTodo'), t('insights.noTodoText'));
  const today = store.status?.today || '';
  return items.slice(0, 8).map((r) => `<label class="todo-item ${r.done ? 'done' : ''}">
    <input type="checkbox" data-done="${r.id}" ${r.done ? 'checked' : ''}>
    <span><b>${esc(r.text)}</b>${r.circular_title ? `<small>${icon('inbox')} ${esc(r.circular_title)}</small>` : ''}</span>
    ${r.due_date ? `<span class="chip ${r.due_date < today ? 'absent' : r.due_date === today ? 'accent' : ''}">${esc(fmtDate(r.due_date, { day: 'numeric', month: 'short' }))}</span>` : ''}
  </label>`).join('');
}

async function makeDocument(kind, btn) {
  btn.disabled = true;
  const old = btn.innerHTML;
  btn.innerHTML = `${icon('sparkle')}${esc(t('insights.writing'))}`;
  try {
    const doc = await api.post('/api/documents', { kind, language: `${lang()}-IN` });
    showDoc(doc);
  } catch (err) { toast(err.message, 'error'); }
  btn.disabled = false;
  btn.innerHTML = old;
}

export function showDoc(doc) {
  if (!doc) return;
  const dlg = openDialog(doc.title, docCard({ ...doc, has_phone: doc.kind === 'parent_message' ? undefined : true }), { wide: true });
  wireDocCards(dlg);
}
