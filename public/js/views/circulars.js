// Circulars: the teacher photographs or forwards a government circular / data
// request; the assistant explains it in their language, turns every action into
// a to-do with its deadline, and drafts the data reply from saved records.
import { api } from '../api.js';
import { t, lang } from '../i18n.js';
import { $, esc, icon, store, fmtDate, pageHead, cardTitle, emptyState, confirmDialog, toast } from '../ui.js';
import { todoList, showDoc } from './insights.js';

const LANGS = [['en-IN', 'English'], ['hi-IN', 'हिंदी'], ['mr-IN', 'मराठी']];
const ready = () => Boolean(store.status?.assistant?.ready);

export async function render(root) {
  const [items, reminders] = await Promise.all([api.get('/api/circulars'), api.get('/api/reminders')]);
  root.innerHTML = `
    ${pageHead('circulars', { eyebrow: t('nav.school'), title: t('circulars.title'), sub: t('circulars.sub') })}
    <div class="grid-2 circ-top">
      <div class="card">
        <div class="card-head">${cardTitle('upload', t('circulars.add'))}</div>
        <label class="dropzone" id="drop">
          <input type="file" id="file" accept="image/*,application/pdf" hidden>
          ${icon('upload')}<b>${esc(t('circulars.drop'))}</b><span class="muted small">${esc(t('circulars.dropHint'))}</span>
          <span class="file-name" id="fileName"></span>
        </label>
        <label class="field" style="margin-top:12px">${esc(t('circulars.orPaste'))}<textarea id="pasted" rows="3" placeholder="${esc(t('circulars.pastePh'))}"></textarea></label>
        <div class="form-row" style="margin-top:12px;align-items:end">
          <label class="field">${esc(t('circulars.explainIn'))}<select id="cLang">${LANGS.map(([c, n]) => `<option value="${c}" ${c.startsWith(lang()) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <button class="btn voice" id="read" ${ready() ? '' : 'disabled'}>${icon('sparkle')}${esc(t('circulars.read'))}</button>
        </div>
      </div>
      <div class="card" data-sec="circulars">
        <div class="card-head">${cardTitle('bell', t('insights.todo'))}</div>
        <div id="todo">${todoList(reminders)}</div>
        <form class="todo-add" id="todoForm">
          <input class="input" name="text" placeholder="${esc(t('circulars.todoPh'))}" required>
          <input class="input" type="date" name="due" aria-label="${esc(t('circulars.due'))}">
          <button class="btn primary icon" aria-label="${esc(t('common.add'))}">${icon('plus')}</button>
        </form>
      </div>
    </div>
    <h2 class="section-title">${esc(t('circulars.list'))}</h2>
    <div id="list">${items.length ? items.map(circCard).join('') : `<div class="card">${emptyState('inbox', t('circulars.empty'), t('circulars.emptyText'))}</div>`}</div>`;

  const file = $('#file');
  file.onchange = () => { $('#fileName').textContent = file.files[0]?.name || ''; $('#drop').classList.toggle('has-file', Boolean(file.files[0])); };
  const drop = $('#drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (e.dataTransfer.files[0]) { file.files = e.dataTransfer.files; file.onchange(); }
  };
  $('#read').onclick = async (e) => {
    const btn = e.currentTarget;
    const f = file.files[0];
    const text = $('#pasted').value.trim();
    if (!f && !text) return toast(t('circulars.needInput'), 'error');
    btn.disabled = true;
    btn.innerHTML = `${icon('sparkle')}${esc(t('circulars.reading'))}`;
    try {
      const language = $('#cLang').value;
      if (f) await api.upload(`/api/circulars?filename=${encodeURIComponent(f.name)}&language=${language}`, f);
      else await api.post('/api/circulars', { text, language });
      toast(t('circulars.done'));
      render(root);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
      btn.innerHTML = `${icon('sparkle')}${esc(t('circulars.read'))}`;
    }
  };
  $('#todo').onchange = async (e) => {
    const box = e.target.closest('[data-done]');
    if (!box) return;
    await api.put(`/api/reminders/${box.dataset.done}`, { done: box.checked });
    box.closest('.todo-item').classList.toggle('done', box.checked);
  };
  $('#todoForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    await api.post('/api/reminders', { text: f.elements.text.value, due_date: f.elements.due.value || null });
    render(root);
  };
  $('#list').onclick = async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      if (!(await confirmDialog(t('circulars.confirmDelete')))) return;
      await api.del(`/api/circulars/${del.dataset.del}`);
      render(root);
      return;
    }
    const reply = e.target.closest('[data-reply]');
    if (reply) {
      reply.disabled = true;
      try {
        showDoc(await api.post('/api/documents', { kind: 'data_reply', circular_id: Number(reply.dataset.reply), language: `${lang()}-IN` }));
      } catch (err) { toast(err.message, 'error'); }
      reply.disabled = false;
    }
  };
}

function circCard(c) {
  const today = store.status?.today || '';
  return `<article class="card circ-card">
    <div class="circ-head">
      <span class="tile">${icon('inbox')}</span>
      <div><h3>${esc(c.title)}</h3><p class="muted small">${c.issued_by ? `${esc(c.issued_by)} · ` : ''}${esc(t('circulars.added', { date: fmtDate(c.created_at.slice(0, 10)) }))}${c.filename ? ` · ${esc(c.filename)}` : ''}</p></div>
      ${c.deadline ? `<span class="chip ${c.deadline < today ? 'absent' : 'accent'}">${icon('clock')}${esc(t('circulars.deadline', { date: fmtDate(c.deadline, { day: 'numeric', month: 'short' }) }))}</span>` : ''}
    </div>
    <p class="circ-summary">${esc(c.summary)}</p>
    <div class="grid-2 circ-cols">
      ${c.actions?.length ? `<div><h4>${esc(t('circulars.youMust'))}</h4><ul class="check-list">${c.actions.map((a) => `<li>${icon('check')}<span>${esc(a.task)}${a.due_date ? ` <b class="muted">· ${esc(fmtDate(a.due_date, { day: 'numeric', month: 'short' }))}</b>` : ''}</span></li>`).join('')}</ul></div>` : ''}
      ${c.data_requested?.length ? `<div><h4>${esc(t('circulars.dataAsked'))}</h4><ul class="check-list data">${c.data_requested.map((x) => `<li>${icon('file')}<span>${esc(x)}</span></li>`).join('')}</ul></div>` : ''}
    </div>
    <div class="circ-actions">
      ${c.data_requested?.length ? `<button class="btn voice" data-reply="${c.id}" ${ready() ? '' : 'disabled'}>${icon('sparkle')}${esc(t('circulars.prepareReply'))}</button>` : ''}
      <button class="btn ghost" data-del="${c.id}">${icon('trash')}${esc(t('common.delete'))}</button>
    </div>
  </article>`;
}
