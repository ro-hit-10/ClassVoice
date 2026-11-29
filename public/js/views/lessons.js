// Lessons: the daily teaching diary (filled by voice) and syllabus progress per
// subject, compared with where the class should be by now.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { $, esc, icon, store, fmtDate, classPills, emptyState, emptyVoice, pageHead, openDialog, confirmDialog, toast } from '../ui.js';

const st = { classId: null };

export async function render(root) {
  await store.loadClasses();
  st.classId = store.classes.some((c) => c.id === st.classId) ? st.classId : store.classes[0]?.id;
  root.innerHTML = `
    ${pageHead('lessons', {
      eyebrow: t('nav.daily'), title: t('lessons.title'), sub: t('lessons.sub'),
      actions: `<button class="btn secondary" id="addSyllabus">${icon('plus')}${esc(t('lessons.addSyllabus'))}</button>`,
    })}
    ${store.classes.length ? `<div class="toolbar"><span class="lbl">${esc(t('common.class'))}</span><div id="classPills">${classPills(st.classId)}</div></div>
    <h2 class="section-title">${esc(t('lessons.progress'))}</h2>
    <div class="grid-auto wide" id="syllabus"></div>
    <h2 class="section-title">${esc(t('lessons.diary'))}</h2>
    <div id="diary"></div>` : `<div class="card">${emptyState('users', t('register.noClasses'), t('register.noClassesText'))}</div>`}`;
  if (!store.classes.length) return;
  $('#classPills').onclick = (e) => { const b = e.target.closest('[data-class]'); if (b) { st.classId = Number(b.dataset.class); render(root); } };
  $('#addSyllabus').onclick = () => editSyllabus(null, root);
  $('#syllabus').onclick = (e) => {
    const b = e.target.closest('[data-edit]');
    if (b) editSyllabus(st.items.find((x) => String(x.id) === b.dataset.edit), root);
  };
  $('#diary').onclick = async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b || !(await confirmDialog(t('lessons.confirmDelete')))) return;
    await api.del(`/api/lessons/${b.dataset.del}`);
    render(root);
  };
  await draw();
}

async function draw() {
  const [items, lessons] = await Promise.all([api.get(`/api/syllabus?class_id=${st.classId}`), api.get(`/api/lessons?class_id=${st.classId}`)]);
  st.items = items;
  if (!$('#syllabus')) return;
  $('#syllabus').innerHTML = items.length ? items.map((s) => `
    <div class="card syl-card">
      <div class="syl-head"><b>${esc(s.subject)}</b>${s.status ? `<span class="chip ${{ behind: 'absent', ahead: 'present', on_track: 'brand' }[s.status]}">${esc(t(`lessons.${s.status}`))}</span>` : ''}</div>
      <div class="syl-num"><b>${s.done}</b><span>/ ${s.total} ${esc(t('lessons.chapters'))}</span></div>
      <div class="syl-bar" title="${esc(t('lessons.expectedTip', { n: s.expected_percent ?? '-' }))}">
        <i style="width:${s.percent}%"></i>${s.expected_percent != null ? `<em style="left:${s.expected_percent}%"></em>` : ''}</div>
      <div class="syl-meta"><span>${s.percent}% ${esc(t('lessons.done'))}</span>${s.expected_percent != null ? `<span>${esc(t('lessons.expected', { n: s.expected_percent }))}</span>` : ''}</div>
      ${s.next_unit ? `<p class="syl-next">${esc(t('lessons.next'))}: <b>${s.next_unit.number}. ${esc(s.next_unit.title)}</b></p>` : `<p class="syl-next">${esc(t('lessons.finished'))}</p>`}
      <div class="syl-units">${s.units.map((u, i) => `<span class="unit ${s.done_units.includes(i + 1) ? 'done' : ''}" title="${esc(u)}">${i + 1}</span>`).join('')}</div>
      <div class="syl-foot"><span class="muted small">${s.target_date ? esc(t('lessons.target', { date: fmtDate(s.target_date) })) : ''}</span>
        <button class="btn ghost" data-edit="${s.id}">${icon('edit')}${esc(t('common.edit'))}</button></div>
    </div>`).join('') : `<div class="card" style="grid-column:1/-1">${emptyState('lesson', t('lessons.noSyllabus'), t('lessons.noSyllabusText'))}</div>`;

  let month = '';
  $('#diary').innerHTML = lessons.length ? `<div class="timeline">${lessons.map((l) => {
    const m = l.date.slice(0, 7);
    const head = m !== month ? `<div class="month-label">${esc(fmtDate(`${m}-01`, { month: 'long', year: 'numeric' }))}</div>` : '';
    month = m;
    const [, mo, d] = l.date.split('-');
    return `${head}<div class="entry">
      <div class="date"><b>${Number(d)}</b><span>${esc(fmtDate(l.date, { month: 'short' }))}</span></div>
      <div><p>${esc(l.topic)}</p><div class="tags">
        ${l.subject ? `<span class="chip brand">${esc(l.subject)}</span>` : ''}
        ${(l.units_completed || []).map((u) => `<span class="chip present">${esc(t('lessons.chapterDone', { n: u }))}</span>`).join('')}
      </div></div>
      <button class="btn icon ghost" data-del="${l.id}" aria-label="${esc(t('common.delete'))}" data-m="${mo}">${icon('trash')}</button>
    </div>`;
  }).join('')}</div>` : `<div class="card">${emptyVoice('lesson', t('lessons.empty'), t('lessons.emptyText'), t('lessons.byVoice'))}</div>`;
}

async function editSyllabus(item, root) {
  const subjects = await api.get('/api/subjects');
  const cls = store.classes.find((c) => c.id === (item?.class_id || st.classId));
  const dlg = openDialog(item ? `${item.subject} · ${t('common.class')} ${item.class_name}` : `${t('lessons.addSyllabus')} · ${t('common.class')} ${cls?.name || ''}`, `
    <form class="stack" id="sylForm">
      <label class="field">${esc(t('guided.subject'))}<select name="subject" ${item ? 'disabled' : ''}>${subjects.map((s) => `<option value="${s.id}" ${item?.subject_id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <label class="field">${esc(t('lessons.chapterList'))}<textarea name="units" rows="8" placeholder="1. Knowing Our Numbers&#10;2. Whole Numbers">${esc((item?.units || []).map((u, i) => `${i + 1}. ${u}`).join('\n'))}</textarea></label>
      <p class="muted small">${esc(t('lessons.chapterHelp'))}</p>
      <div class="form-row">
        <label class="field">${esc(t('lessons.startDate'))}<input type="date" name="start" value="${esc(item?.start_date || '')}"></label>
        <label class="field">${esc(t('lessons.targetDate'))}<input type="date" name="target" value="${esc(item?.target_date || '')}"></label>
      </div>
      <div class="dialog-actions" style="justify-content:space-between">
        ${item ? `<button type="button" class="btn danger" id="sylDelete">${icon('trash')}${esc(t('common.delete'))}</button>` : '<span></span>'}
        <button class="btn primary" type="submit">${esc(t('common.save'))}</button>
      </div>
    </form>`, { wide: true });
  const f = dlg.querySelector('form');
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api.put('/api/syllabus', {
        class_id: item?.class_id || st.classId, subject_id: Number(item?.subject_id || f.elements.subject.value),
        units: f.elements.units.value, start_date: f.elements.start.value || null, target_date: f.elements.target.value || null,
      });
      dlg.close();
      toast(t('lessons.saved'));
      render(root);
    } catch (err) { toast(err.message, 'error'); }
  };
  dlg.querySelector('#sylDelete')?.addEventListener('click', async () => {
    if (!(await confirmDialog(t('lessons.confirmDeleteSyllabus')))) return;
    await api.del(`/api/syllabus/${item.id}`);
    dlg.close();
    render(root);
  });
}
