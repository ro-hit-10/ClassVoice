// Students: who needs attention (with a parent message ready to send), every
// student's profile built from attendance, marks and the teacher's spoken notes,
// and report-card (Holistic Progress Card) remarks written from those notes.
import { api } from '../api.js';
import { t, lang } from '../i18n.js';
import { $, esc, icon, store, fmtDate, classPills, emptyState, emptyVoice, pageHead, tabs, openDialog, confirmDialog,
  toast, docCard, wireDocCards } from '../ui.js';
import { reasonText } from './assistant.js';

const st = { classId: null, tab: 'attention', term: null, rows: [] };
const LANGS = [['en-IN', 'English'], ['hi-IN', 'हिंदी'], ['mr-IN', 'मराठी']];
const ready = () => Boolean(store.status?.assistant?.ready);

export async function render(root) {
  await store.loadClasses();
  st.classId = store.classes.some((c) => c.id === st.classId) ? st.classId : store.classes[0]?.id;
  root.innerHTML = `
    ${pageHead('students', { eyebrow: t('nav.people'), title: t('students.title'), sub: t('students.sub') })}
    ${store.classes.length ? `<div class="toolbar"><span class="lbl">${esc(t('common.class'))}</span><div id="classPills">${classPills(st.classId)}</div></div>
      <div id="tabs"></div><div id="tabBody"></div>`
    : `<div class="card">${emptyState('users', t('register.noClasses'), t('register.noClassesText'))}</div>`}`;
  if (!store.classes.length) return;
  $('#classPills').onclick = (e) => { const b = e.target.closest('[data-class]'); if (b) { st.classId = Number(b.dataset.class); draw(); } };
  $('#tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { st.tab = b.dataset.tab; draw(); } };
  $('#tabBody').addEventListener('click', onClick);
  await draw();
}

async function draw() {
  $('#classPills').querySelectorAll('[data-class]').forEach((b) => b.classList.toggle('active', Number(b.dataset.class) === st.classId));
  st.rows = await api.get(`/api/students/${st.classId}`);
  const flagged = st.rows.filter((r) => r.reasons.length);
  $('#tabs').innerHTML = tabs([
    { id: 'attention', label: t('students.attention'), count: flagged.length },
    { id: 'all', label: t('students.all'), count: st.rows.length },
    { id: 'remarks', label: t('students.remarks') },
  ], st.tab);
  const body = $('#tabBody');
  if (st.tab === 'attention') {
    body.innerHTML = flagged.length ? `<p class="muted tab-intro">${esc(t('students.attentionIntro'))}</p><div class="grid-auto wide">${flagged.map((r) => `
      <div class="card attn-card">
        <div class="attn-head"><span class="roll-badge">${r.roll}</span><div><b>${esc(r.name || `${t('common.roll')} ${r.roll}`)}</b>
          ${r.support_needs ? `<span class="muted small">${icon('heart')} ${esc(r.support_needs)}</span>` : ''}</div></div>
        <div class="tags">${r.reasons.map((x) => `<span class="chip ${x.type === 'low_marks' ? 'accent' : 'absent'}">${esc(reasonText(x))}</span>`).join('')}</div>
        <div class="attn-actions">
          <button class="btn wa" data-message="${r.roll}" ${ready() ? '' : 'disabled'}>${icon('whatsapp')}${esc(t('students.messageParent'))}</button>
          <button class="btn ghost" data-profile="${r.roll}">${esc(t('students.profile'))}</button>
        </div>
      </div>`).join('')}</div>` : `<div class="card">${emptyState('heart', t('students.allGood'), t('students.allGoodText'))}</div>`;
  } else if (st.tab === 'all') {
    body.innerHTML = `<div class="card" style="padding:0"><div class="table-wrap" style="border:0">
      <table class="students-table"><thead><tr><th>${esc(t('common.roll'))}</th><th>${esc(t('common.name'))}</th>
        <th>${esc(t('students.attendance30'))}</th><th>${esc(t('students.lastTest'))}</th><th class="r">${esc(t('students.notes'))}</th><th></th></tr></thead>
      <tbody>${st.rows.map((r) => `<tr data-profile="${r.roll}" class="clickable">
        <td class="num"><b>${r.roll}</b></td>
        <td>${esc(r.name || '-')} ${r.support_needs ? `<span class="chip brand" title="${esc(r.support_needs)}">${icon('heart')}</span>` : ''}
          ${r.reasons.length ? `<span class="chip absent">${esc(t('students.flag'))}</span>` : ''}</td>
        <td>${r.attendance_percent == null ? '<span class="muted">-</span>' : `<div class="cell-bar"><div class="bar"><i class="${r.attendance_percent < 75 ? 'low' : 'high'}" style="width:${r.attendance_percent}%"></i></div><span class="num">${r.attendance_percent}%</span></div>`}</td>
        <td>${r.last_marks ? `<span class="num">${r.last_marks.percent}%</span> <span class="muted small">${esc(r.last_marks.subject)}</span>` : '<span class="muted">-</span>'}</td>
        <td class="r num">${r.notes || ''}</td>
        <td class="r">${r.guardian_phone ? `<span class="muted" title="${esc(t('students.phoneSaved'))}">${icon('phone')}</span>` : ''}</td>
      </tr>`).join('')}</tbody></table></div></div>`;
  } else {
    await drawRemarks(body);
  }
}

async function drawRemarks(body) {
  st.term ||= store.settings.current_term || 'Term 1';
  const [rows, notes] = await Promise.all([
    api.get(`/api/remarks?class_id=${st.classId}&term=${encodeURIComponent(st.term)}`),
    api.get(`/api/notes?class_id=${st.classId}`),
  ]);
  const notesBy = {};
  notes.forEach((n) => { (notesBy[n.roll_no] ||= []).push(n); });
  body.innerHTML = `
    <div class="card">
      <div class="card-head" style="flex-wrap:wrap">
        <div><h3>${esc(t('students.remarksTitle'))}</h3><p>${esc(t('students.remarksSub'))}</p></div>
        <div class="actions">
          <input class="input" id="term" value="${esc(st.term)}" style="width:130px" aria-label="${esc(t('students.term'))}">
          <select class="input" id="remarkLang" style="width:120px">${LANGS.map(([c, n]) => `<option value="${c}" ${c.startsWith(lang()) ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <button class="btn voice" id="genRemarks" ${ready() ? '' : 'disabled'}>${icon('sparkle')}${esc(t('students.generate'))}</button>
        </div>
      </div>
      <div class="remarks-list" id="remarksList">${rows.map((r) => `
        <label class="remark-row"><span class="roll-badge">${r.roll_no}</span>
          <span class="remark-name">${esc(r.name || '')}
            ${(notesBy[r.roll_no] || []).slice(0, 3).map((n) => `<small class="remark-note" title="${esc(fmtDate(n.date))}">${esc(t(`area.${n.area}`))}: ${esc(n.text)}</small>`).join('')}</span>
          <textarea data-roll="${r.roll_no}" rows="2" placeholder="${esc(t('students.remarkPh'))}">${esc(r.text || '')}</textarea></label>`).join('')}</div>
      <div class="dialog-actions" style="margin-top:14px">
        <a class="btn secondary" href="/api/export/remarks?class_id=${st.classId}&term=${encodeURIComponent(st.term)}&format=xlsx">${icon('reports')}Excel</a>
        <button class="btn primary" id="saveRemarks">${icon('check')}${esc(t('common.save'))}</button>
      </div>
    </div>`;
  $('#term').onchange = (e) => { st.term = e.target.value.trim() || 'Term 1'; drawRemarks(body); };
  $('#genRemarks').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = `${icon('sparkle')}${esc(t('students.generating'))}`;
    try {
      const out = await api.post('/api/remarks/generate', { class_id: st.classId, term: st.term, language: $('#remarkLang').value });
      out.forEach((r) => { const ta = body.querySelector(`textarea[data-roll="${r.roll}"]`); if (ta && r.text) ta.value = r.text; });
      toast(t('students.generated'));
    } catch (err) { toast(err.message, 'error'); }
    btn.disabled = false;
    btn.innerHTML = `${icon('sparkle')}${esc(t('students.generate'))}`;
  };
  $('#saveRemarks').onclick = async () => {
    const items = [...body.querySelectorAll('textarea[data-roll]')].map((ta) => ({ roll: Number(ta.dataset.roll), text: ta.value }));
    try { await api.put('/api/remarks', { class_id: st.classId, term: st.term, items }); toast(t('students.remarksSaved')); } catch (err) { toast(err.message, 'error'); }
  };
}

function onClick(e) {
  const msg = e.target.closest('[data-message]');
  if (msg) return messageDialog(Number(msg.dataset.message));
  const prof = e.target.closest('[data-profile]');
  if (prof) return openProfile(Number(prof.dataset.profile));
  return null;
}

// ---------- parent message ----------
function messageDialog(roll) {
  const row = st.rows.find((r) => r.roll === roll);
  const reason = row?.reasons?.[0]?.type;
  const purposes = ['absence', 'marks', 'appreciation', 'meeting', 'custom'];
  const preset = reason === 'low_marks' ? 'marks' : reason ? 'absence' : 'appreciation';
  const dlg = openDialog(`${t('students.messageParent')} · ${t('common.roll')} ${roll}${row?.name ? ` · ${row.name}` : ''}`, `
    <form class="stack" id="msgForm">
      <div class="field">${esc(t('students.about'))}<div class="purpose-grid">${purposes.map((p) => `
        <label class="purpose"><input type="radio" name="purpose" value="${p}" ${p === preset ? 'checked' : ''}><span>${esc(t(`purpose.${p}`))}</span></label>`).join('')}</div></div>
      <label class="field">${esc(t('students.details'))}<textarea name="detail" rows="2" placeholder="${esc(t('students.detailsPh'))}"></textarea></label>
      <label class="field">${esc(t('students.msgLanguage'))}<select name="language">${LANGS.map(([c, n]) => `<option value="${c}" ${c === 'mr-IN' ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div id="msgOut"></div>
      <div class="dialog-actions"><button type="button" class="btn secondary" data-close>${esc(t('common.close'))}</button>
        <button class="btn voice" type="submit">${icon('sparkle')}${esc(t('students.write'))}</button></div>
    </form>`);
  wireDocCards(dlg);
  dlg.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    const purpose = `${t(`purpose.${f.elements.purpose.value}`)}${f.elements.detail.value ? `: ${f.elements.detail.value}` : ''}`;
    try {
      const m = await api.post('/api/parent-message', { class_id: st.classId, roll, purpose, language: f.elements.language.value });
      dlg.querySelector('#msgOut').innerHTML = docCard({ ...m, kind: 'parent_message', has_phone: Boolean(m.phone) });
    } catch (err) { toast(err.message, 'error'); }
    btn.disabled = false;
  };
}

// ---------- profile ----------
async function openProfile(roll) {
  const p = await api.get(`/api/students/${st.classId}/${roll}`);
  const s = p.student;
  const a = p.attendance;
  const dlg = openDialog(`${t('common.roll')} ${roll}${s.name ? ` · ${s.name}` : ''} · ${t('common.class')} ${s.class_name}`, `
    <div class="profile" data-sec="students">
      <div class="kpis three">
        <div class="kpi brand"><span>${esc(t('students.attendance'))}</span><b>${a.percent == null ? '-' : `${a.percent}%`}</b></div>
        <div class="kpi present"><span>${esc(t('common.present'))}</span><b>${a.present}</b></div>
        <div class="kpi absent"><span>${esc(t('common.absent'))}</span><b>${a.absent}</b></div>
      </div>
      ${a.absent_streak >= 2 ? `<div class="issue">${icon('alert')}<span>${esc(t('reason.streak', { n: a.absent_streak }))}</span></div>` : ''}
      <h3 class="section-title">${esc(t('students.marks'))}</h3>
      ${p.marks.length ? `<div class="mini-marks">${p.marks.map((m) => `<div><span>${esc(m.subject)} · ${esc(m.test)}</span>
        ${m.absent ? '<span class="chip absent">AB</span>' : `<div class="bar"><i class="${m.percent >= 75 ? 'high' : m.percent >= 40 ? 'mid' : 'low'}" style="width:${m.percent}%"></i></div><b class="num">${m.marks}/${m.max}</b>`}</div>`).join('')}</div>`
        : `<p class="muted small">${esc(t('students.noMarks'))}</p>`}
      <h3 class="section-title">${esc(t('students.notesTitle'))}</h3>
      ${p.notes.length ? `<div class="note-list">${p.notes.map((n) => `<div class="note-item"><span class="chip brand">${esc(t(`area.${n.area}`))}</span>
        <p>${esc(n.text)}</p><span class="muted small">${esc(fmtDate(n.date))}</span>
        <button class="btn icon ghost" data-del-note="${n.id}" aria-label="${esc(t('common.delete'))}">${icon('trash')}</button></div>`).join('')}</div>`
        : emptyVoice('student', t('students.noNotes'), t('students.noNotesText', { roll }), t('students.noteByVoice'))}
      ${p.remarks.length ? `<h3 class="section-title">${esc(t('students.remarks'))}</h3>${p.remarks.map((r) => `<div class="quote"><b>${esc(r.term)}:</b> ${esc(r.text)}</div>`).join('')}` : ''}
      <h3 class="section-title">${esc(t('students.details2'))}</h3>
      <form class="stack" id="stuForm">
        <div class="form-row">
          <label class="field">${esc(t('students.parentPhone'))}<input name="guardian_phone" inputmode="tel" value="${esc(s.guardian_phone || '')}" placeholder="98XXXXXXXX"></label>
          <label class="field">${esc(t('students.support'))}<input name="support_needs" value="${esc(s.support_needs || '')}" placeholder="${esc(t('students.supportPh'))}"></label>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn wa" id="profMsg" ${ready() ? '' : 'disabled'}>${icon('whatsapp')}${esc(t('students.messageParent'))}</button>
          <button class="btn primary" type="submit">${esc(t('common.save'))}</button></div>
      </form>
    </div>`, { wide: true });
  dlg.querySelector('#stuForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api.put(`/api/students/${st.classId}/${roll}`, { guardian_phone: f.elements.guardian_phone.value, support_needs: f.elements.support_needs.value });
      toast(t('students.saved'));
      dlg.close();
      draw();
    } catch (err) { toast(err.message, 'error'); }
  };
  dlg.querySelector('#profMsg').onclick = () => { dlg.close(); messageDialog(roll); };
  dlg.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-note]');
    if (!b || !(await confirmDialog(t('students.confirmDeleteNote')))) return;
    await api.del(`/api/notes/${b.dataset.delNote}`);
    b.closest('.note-item').remove();
  });
}
