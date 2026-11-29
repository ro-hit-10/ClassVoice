// Classes & subjects: the school data the agent works with. Nothing about
// classes, students or subjects is hard-coded; it is all managed here.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { $, esc, icon, store, openDialog, confirmDialog, toast, pageHead } from '../ui.js';

let pageRoot = null;

export async function render(root) {
  pageRoot = root;
  const [dash, subjects] = await Promise.all([api.get('/api/dashboard'), api.get('/api/subjects')]);
  store.classes = dash.classes;

  root.innerHTML = `
    ${pageHead('classes', {
      eyebrow: t('nav.manage'), title: t('classes.title'), sub: t('classes.sub'),
      actions: `<button class="btn primary" id="newClass">${icon('plus')}${esc(t('classes.new'))}</button>`,
    })}
    <h2 class="section-title">${esc(t('classes.yourClasses'))}</h2>
    <div class="grid-auto" id="classGrid">
      ${dash.classes.map((c) => `<button class="class-card" data-open="${c.id}">
        <span class="name">${esc(c.name)}</span>
        <span class="row"><span>${esc(t('classes.students', { n: c.student_count }))}</span>
          <span class="chip ${c.marked ? 'present' : 'accent'}">${esc(c.marked ? t('classes.markedToday') : t('classes.notMarkedToday'))}</span></span>
      </button>`).join('')}
      <button class="class-card add" id="newClass2">${icon('plus')}<span>${esc(t('classes.new'))}</span></button>
    </div>

    <h2 class="section-title">${esc(t('classes.subjects'))}</h2>
    <div class="card">
      <div class="card-head"><div class="ph-main" style="gap:12px"><span class="tile">${icon('marks')}</span><p class="muted">${esc(t('classes.subjectsSub'))}</p></div></div>
      <div id="subjects">${subjects.map((s) => `<div class="list-row">
        <div><b>${esc(s.name)}</b><div class="alias-list">${(s.aliases || []).map((a) => `<span class="chip">${esc(a)}</span>`).join('')}</div></div>
        <button class="btn icon ghost" data-del-subject="${s.id}" aria-label="${esc(t('common.delete'))}">${icon('trash')}</button>
      </div>`).join('')}</div>
      <form class="form-row" id="subjectForm" style="margin-top:16px;align-items:end">
        <label class="field">${esc(t('classes.subjectName'))}<input name="name" required></label>
        <label class="field">${esc(t('classes.aliases'))}<input name="aliases" placeholder="maths, ganit, गणित"></label>
        <button class="btn primary" type="submit">${icon('plus')}${esc(t('classes.addSubject'))}</button>
      </form>
    </div>`;

  $('#newClass').onclick = newClassDialog;
  $('#newClass2').onclick = newClassDialog;
  $('#classGrid').onclick = (e) => { const b = e.target.closest('[data-open]'); if (b) openClass(Number(b.dataset.open)); };
  $('#subjects').onclick = async (e) => {
    const b = e.target.closest('[data-del-subject]');
    if (!b || !(await confirmDialog(t('classes.confirmDeleteSubject')))) return;
    await api.del(`/api/subjects/${b.dataset.delSubject}`);
    render(root);
  };
  $('#subjectForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api.post('/api/subjects', { name: f.elements.name.value, aliases: f.elements.aliases.value });
      toast(t('classes.subjectAdded'));
      render(root);
    } catch (err) { toast(err.message, 'error'); }
  };
}

function newClassDialog() {
  const dlg = openDialog(t('classes.new'), `<form class="stack" id="classForm">
    <label class="field">${esc(t('classes.name'))}<input name="name" required maxlength="20" placeholder="7A"></label>
    <label class="field">${esc(t('classes.count'))}<input name="count" type="number" min="0" max="200" placeholder="40"></label>
    <p class="muted small">${esc(t('classes.countHelp'))}</p>
    <div class="dialog-actions"><button type="button" class="btn secondary" data-close>${esc(t('common.cancel'))}</button>
    <button class="btn primary" type="submit">${esc(t('classes.create'))}</button></div></form>`);
  dlg.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const cls = await api.post('/api/classes', { name: f.elements.name.value, student_count: Number(f.elements.count.value) || 0 });
      dlg.close();
      toast(t('classes.created', { name: cls.name }));
      await render(pageRoot);
      openClass(cls.id);
    } catch (err) { toast(err.message, 'error'); }
  };
}

async function openClass(id) {
  const cls = store.classes.find((c) => c.id === id);
  const roster = await api.get(`/api/classes/${id}/students`);
  const dlg = openDialog(`${t('common.class')} ${cls?.name || ''}`, `
    <div class="toolbar" style="margin:0">
      <span class="chip brand">${esc(t('classes.students', { n: roster.length }))}</span>
      <span class="grow"></span>
      <input class="input" id="rosterSearch" placeholder="${esc(t('classes.search'))}" style="max-width:240px">
    </div>
    <div class="table-wrap" style="max-height:320px"><table>
      <thead><tr><th>${esc(t('common.roll'))}</th><th>${esc(t('common.name'))}</th><th></th></tr></thead>
      <tbody id="rosterBody">${roster.map((s) => `<tr data-q="${esc(`${s.roll_no} ${s.name || ''}`.toLowerCase())}"><td class="num">${s.roll_no}</td><td>${esc(s.name || '-')}</td>
        <td class="r"><button class="btn icon ghost" data-remove="${s.roll_no}" aria-label="${esc(t('common.delete'))}">${icon('x')}</button></td></tr>`).join('')}</tbody>
    </table></div>
    <label class="field">${esc(t('classes.paste'))}<textarea id="rosterText" placeholder="1, Aarav Patil, 9876543210&#10;2, Aditi Jadhav"></textarea></label>
    <p class="muted small">${esc(t('classes.pasteHelp'))}</p>
    <div class="dialog-actions" style="justify-content:space-between">
      <button class="btn danger" id="deleteClass">${icon('trash')}${esc(t('classes.delete'))}</button>
      <button class="btn primary" id="saveRoster">${esc(t('classes.saveRoster'))}</button>
    </div>`, { wide: true });

  dlg.querySelector('#rosterSearch').oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    dlg.querySelectorAll('#rosterBody tr').forEach((tr) => { tr.hidden = q && !tr.dataset.q.includes(q); });
  };
  dlg.querySelector('#rosterBody').onclick = async (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    await api.del(`/api/classes/${id}/students/${b.dataset.remove}`);
    b.closest('tr').remove();
    render(pageRoot);
  };
  dlg.querySelector('#saveRoster').onclick = async () => {
    try {
      await api.post(`/api/classes/${id}/students`, { text: dlg.querySelector('#rosterText').value });
      dlg.close();
      toast(t('classes.rosterSaved'));
      await render(pageRoot);
      openClass(id);
    } catch (err) { toast(err.message, 'error'); }
  };
  dlg.querySelector('#deleteClass').onclick = async () => {
    if (!(await confirmDialog(t('classes.confirmDelete', { name: cls?.name || '' })))) return;
    await api.del(`/api/classes/${id}`);
    dlg.close();
    toast(t('classes.deleted'));
    render(pageRoot);
  };
}
