// Yearly record: the teacher's activities and achievements as a timeline,
// filterable by category, ready for the annual appraisal.
import { api } from '../api.js';
import { t, lang } from '../i18n.js';
import { $, esc, icon, fmtMonth, emptyVoice, confirmDialog, toast, pageHead } from '../ui.js';

const CATEGORIES = ['activity', 'student_achievement', 'training', 'event', 'duty', 'other'];
const st = { filter: 'all', items: [] };

export async function render(root) {
  st.items = await api.get('/api/achievements');
  const counts = Object.fromEntries(CATEGORIES.map((c) => [c, st.items.filter((i) => i.category === c).length]));

  root.innerHTML = `
    ${pageHead('diary', {
      eyebrow: t('nav.daily'), title: t('diary.title'), sub: t('diary.sub', { n: st.items.length }),
      actions: `<a class="btn secondary" href="/api/export/achievements?format=xlsx">${icon('reports')}${esc(t('diary.export'))}</a>`,
    })}
    <div class="filters" id="filters">
      <button class="chip ${st.filter === 'all' ? 'active' : ''}" data-f="all">${esc(t('diary.all'))} · ${st.items.length}</button>
      ${CATEGORIES.filter((c) => counts[c]).map((c) => `<button class="chip ${st.filter === c ? 'active' : ''}" data-f="${c}">${esc(t(`cat.${c}`))} · ${counts[c]}</button>`).join('')}
    </div>
    <div class="timeline" id="timeline"></div>`;

  $('#filters').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { st.filter = b.dataset.f; render(root); } };
  $('#timeline').onclick = async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b || !(await confirmDialog(t('diary.confirmDelete')))) return;
    await api.del(`/api/achievements/${b.dataset.del}`);
    toast(t('diary.deleted'));
    render(root);
  };
  drawTimeline();
}

function drawTimeline() {
  const items = st.items.filter((i) => st.filter === 'all' || i.category === st.filter);
  if (!items.length) {
    $('#timeline').innerHTML = `<div class="card">${emptyVoice('book', t('diary.empty'), t('diary.emptyText'), t('diary.byVoice'))}</div>`;
    return;
  }
  let month = '';
  $('#timeline').innerHTML = items.map((a) => {
    const m = a.date.slice(0, 7);
    const head = m !== month ? `<div class="month-label">${esc(fmtMonth(m))}</div>` : '';
    month = m;
    const [, , d] = a.date.split('-');
    const mon = new Intl.DateTimeFormat(`${lang()}-IN`, { month: 'short', timeZone: 'UTC' }).format(new Date(`${a.date}T00:00:00Z`));
    return `${head}<div class="entry">
      <div class="date"><b>${Number(d)}</b><span>${esc(mon)}</span></div>
      <div><p>${esc(a.text)}</p><div class="tags">
        <span class="chip cat cat-${esc(a.category)}">${esc(t(`cat.${a.category}`))}</span>
        ${a.class_name ? `<span class="chip">${esc(t('common.class'))} ${esc(a.class_name)}</span>` : ''}
        ${a.students_count ? `<span class="chip">${esc(t('ticket.students', { n: a.students_count }))}</span>` : ''}
      </div></div>
      <button class="btn icon ghost" data-del="${a.id}" aria-label="${esc(t('common.delete'))}">${icon('trash')}</button>
    </div>`;
  }).join('');
}
