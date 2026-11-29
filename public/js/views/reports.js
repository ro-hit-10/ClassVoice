// Reports: clean exports for the official portals, and the live status of
// automatic portal sync.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { $, esc, icon, store, today, classOptions, fmtDate, toast, emptyState, pageHead } from '../ui.js';
import { refreshShellCounts } from '../app.js';

export async function render(root) {
  await store.loadClasses();
  const [tests, sync] = await Promise.all([api.get('/api/assessments'), api.get('/api/sync')]);
  const d = today();
  const count = (s) => sync.filter((i) => i.status === s).length;

  root.innerHTML = `
    ${pageHead('reports', { eyebrow: t('nav.manage'), title: t('reports.title'), sub: t('reports.sub') })}
    <h2 class="section-title">${esc(t('reports.downloads'))}</h2>
    <div class="grid-3">
      <div class="card export-card" data-sec="register">
        <div class="head"><span class="tile">${icon('calendar')}</span><div><h3>${esc(t('reports.attendance'))}</h3><p class="muted small">${esc(t('reports.attendanceSub'))}</p></div></div>
        <label class="field">${esc(t('common.class'))}<select id="aClass">${classOptions(store.classes[0]?.id)}</select></label>
        <div class="form-row"><label class="field">${esc(t('reports.from'))}<input type="date" id="aFrom" value="${d.slice(0, 7)}-01"></label>
        <label class="field">${esc(t('reports.to'))}<input type="date" id="aTo" value="${d}"></label></div>
        <div class="btns"><button class="btn primary" data-x="attendance" data-f="xlsx">Excel</button><button class="btn secondary" data-x="attendance" data-f="csv">CSV</button></div>
      </div>
      <div class="card export-card" data-sec="marks">
        <div class="head"><span class="tile">${icon('marks')}</span><div><h3>${esc(t('reports.marks'))}</h3><p class="muted small">${esc(t('reports.marksSub'))}</p></div></div>
        <label class="field">${esc(t('reports.test'))}<select id="mTest">${tests.map((a) => `<option value="${a.id}">${esc(a.class_name)} · ${esc(a.subject)} · ${esc(a.name)}</option>`).join('')}</select></label>
        <div class="btns"><button class="btn primary" data-x="marks" data-f="xlsx" ${tests.length ? '' : 'disabled'}>Excel</button><button class="btn secondary" data-x="marks" data-f="csv" ${tests.length ? '' : 'disabled'}>CSV</button></div>
      </div>
      <div class="card export-card" data-sec="diary">
        <div class="head"><span class="tile">${icon('book')}</span><div><h3>${esc(t('reports.diary'))}</h3><p class="muted small">${esc(t('reports.diarySub'))}</p></div></div>
        <div class="form-row"><label class="field">${esc(t('reports.from'))}<input type="date" id="dFrom"></label>
        <label class="field">${esc(t('reports.to'))}<input type="date" id="dTo"></label></div>
        <div class="btns"><button class="btn primary" data-x="achievements" data-f="xlsx">Excel</button><button class="btn secondary" data-x="achievements" data-f="csv">CSV</button></div>
      </div>
      ${store.status?.meals !== false ? `<div class="card export-card" data-sec="circulars">
        <div class="head"><span class="tile">${icon('meal')}</span><div><h3>${esc(t('reports.meals'))}</h3><p class="muted small">${esc(t('reports.mealsSub'))}</p></div></div>
        <div class="form-row"><label class="field">${esc(t('reports.from'))}<input type="date" id="mlFrom" value="${d.slice(0, 7)}-01"></label>
        <label class="field">${esc(t('reports.to'))}<input type="date" id="mlTo" value="${d}"></label></div>
        <div class="btns"><button class="btn primary" data-x="meals" data-f="xlsx">Excel</button><button class="btn secondary" data-x="meals" data-f="csv">CSV</button></div>
      </div>` : ''}
    </div>

    <h2 class="section-title">${esc(t('reports.portal'))}</h2>
    <div class="card">
      <div class="card-head">
        <div class="ph-main" style="gap:12px"><span class="tile">${icon('cloud')}</span><p class="muted">${esc(t('reports.portalSub'))}</p></div>
        <div class="actions">
          <a class="btn secondary" href="/portal" target="_blank" rel="noopener">${icon('external')}${esc(t('reports.openPortal'))}</a>
          <button class="btn primary" id="syncNow">${icon('refresh')}${esc(t('reports.syncNow'))}</button>
        </div>
      </div>
      <div class="sync-stats">
        <div><b style="color:var(--present)">${count('synced')}</b><span>${esc(t('reports.synced'))}</span></div>
        <div><b style="color:var(--warn)">${count('pending')}</b><span>${esc(t('reports.pending'))}</span></div>
        <div><b style="color:var(--absent)">${count('failed')}</b><span>${esc(t('reports.failed'))}</span></div>
      </div>
      ${sync.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${esc(t('reports.record'))}</th><th>${esc(t('reports.details'))}</th><th>${esc(t('reports.time'))}</th><th class="r">${esc(t('reports.status'))}</th></tr></thead>
        <tbody>${sync.map((i) => `<tr>
          <td><span class="chip brand">${esc(t(`type.${i.type}`))}</span></td>
          <td style="white-space:normal;min-width:260px">${esc((i.summary?.readback || '').replace(/[^.।?]*\?\s*$/, ''))}</td>
          <td class="muted small">${esc(fmtDate((i.synced_at || i.created_at).slice(0, 10)))} ${esc(new Date(i.synced_at || i.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
          <td class="r"><span class="chip ${i.status === 'synced' ? 'present' : i.status === 'failed' ? 'absent' : 'accent'}" title="${esc(i.last_error || '')}">${esc(t(`reports.${i.status}`))}</span></td>
        </tr>`).join('')}</tbody></table></div>` : emptyState('cloud', t('reports.noSync'))}
    </div>`;

  root.querySelectorAll('[data-x]').forEach((b) => { b.onclick = () => download(b.dataset.x, b.dataset.f); });
  $('#syncNow').onclick = async () => {
    try {
      const r = await api.post('/api/sync/run');
      toast(t('reports.syncDone', { n: r.synced ?? 0 }));
      refreshShellCounts();
      render(root);
    } catch (err) { toast(err.message, 'error'); }
  };
}

function download(kind, format) {
  const q = new URLSearchParams({ format });
  if (kind === 'attendance') {
    q.set('class_id', $('#aClass').value); q.set('from', $('#aFrom').value); q.set('to', $('#aTo').value);
  } else if (kind === 'marks') {
    q.set('assessment_id', $('#mTest').value);
  } else if (kind === 'meals') {
    q.set('from', $('#mlFrom').value); q.set('to', $('#mlTo').value);
  } else {
    if ($('#dFrom').value) q.set('from', $('#dFrom').value);
    if ($('#dTo').value) q.set('to', $('#dTo').value);
  }
  window.location.href = `/api/export/${kind}?${q}`;
}
