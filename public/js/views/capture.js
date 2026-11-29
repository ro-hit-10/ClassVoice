// Two hands-free ways to fill a whole class:
//   Guided entry - the app shows "Roll 1", the teacher answers ("present", "18"), next roll ...
//   Roll call    - the phone listens to a normal roll call in class.
// Neither interprets anything: at the end the raw answers / transcript go to the
// agent in ONE message, and the agent works out who is present and what each mark is.
import { api } from '../api.js';
import { t } from '../i18n.js';
import * as voice from '../voice.js';
import { $, esc, icon, store, prefs, toast, openDialog, classPills } from '../ui.js';

const forcedLang = () => (prefs.speechLang && prefs.speechLang !== 'auto' ? prefs.speechLang : null);
const useSarvam = () => store.status?.stt === 'sarvam' && voice.canRecord();

// ---------------------------------------------------------------- guided entry
export async function openGuided({ onDone }) {
  await store.loadClasses();
  if (!store.classes.length) return toast(t('register.noClassesText'), 'error');
  const subjects = await api.get('/api/subjects');
  const setup = { classId: store.classes[0].id, kind: 'attendance' };

  const dlg = openDialog(t('guided.title'), `
    <p class="muted">${esc(t('guided.intro'))}</p>
    <div class="field">${esc(t('common.class'))}<div id="gClass">${classPills(setup.classId)}</div></div>
    <div class="field">${esc(t('guided.what'))}
      <div class="seg" id="gKind"><button class="active" data-kind="attendance">${esc(t('mode.attendance'))}</button><button data-kind="marks">${esc(t('mode.marks'))}</button></div></div>
    <div id="gMarks" class="stack hidden">
      <div class="form-row">
        <label class="field">${esc(t('guided.subject'))}<select id="gSubject">${subjects.map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}</select></label>
        <label class="field">${esc(t('guided.test'))}<input id="gTest" list="gTests" placeholder="${esc(t('guided.testPh'))}"><datalist id="gTests"></datalist></label>
        <label class="field">${esc(t('guided.max'))}<input id="gMax" type="number" min="1" placeholder="25"></label>
      </div>
    </div>
    <div class="dialog-actions"><button class="btn secondary" data-close>${esc(t('common.cancel'))}</button>
      <button class="btn voice" id="gStart">${icon('play')}${esc(t('guided.start'))}</button></div>`, { wide: true });

  const fillTests = async () => {
    const tests = await api.get(`/api/assessments?class_id=${setup.classId}`);
    dlg.querySelector('#gTests').innerHTML = [...new Set(tests.map((x) => x.name))].map((n) => `<option value="${esc(n)}">`).join('');
  };
  fillTests();
  dlg.querySelector('#gClass').onclick = (e) => {
    const b = e.target.closest('[data-class]');
    if (!b) return;
    setup.classId = Number(b.dataset.class);
    dlg.querySelectorAll('#gClass button').forEach((x) => x.classList.toggle('active', x === b));
    fillTests();
  };
  dlg.querySelector('#gKind').onclick = (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    setup.kind = b.dataset.kind;
    dlg.querySelectorAll('#gKind button').forEach((x) => x.classList.toggle('active', x === b));
    dlg.querySelector('#gMarks').classList.toggle('hidden', setup.kind !== 'marks');
  };
  dlg.querySelector('#gStart').onclick = async () => {
    if (setup.kind === 'marks') {
      setup.subject = dlg.querySelector('#gSubject').value;
      setup.test = dlg.querySelector('#gTest').value.trim();
      setup.max = dlg.querySelector('#gMax').value;
      if (!setup.test) return toast(t('guided.needTest'), 'error');
    }
    const roster = await api.get(`/api/classes/${setup.classId}/students`);
    dlg.close();
    runGuided(setup, roster, onDone);
  };
}

function runGuided(setup, roster, onDone) {
  const cls = store.classes.find((c) => c.id === setup.classId);
  const answers = new Map(); // roll -> text (or a promise while transcribing)
  const s = { i: 0, paused: false, rec: null, closed: false };

  const dlg = openDialog(`${t('guided.title')} · ${t('common.class')} ${cls.name}`, `
    <div class="guided" data-sec="${setup.kind === 'marks' ? 'marks' : 'register'}">
      <p class="guided-what">${esc(setup.kind === 'marks' ? `${setup.subject} · ${setup.test}${setup.max ? ` · ${t('common.outOf', { max: setup.max })}` : ''}` : t('mode.attendance'))}</p>
      <div class="guided-roll"><span>${esc(t('common.roll'))}</span><b id="gRoll"></b><small id="gName"></small></div>
      <div class="guided-level"><i id="gLevel"></i></div>
      <p class="guided-hint" id="gHint"></p>
      <div class="guided-progress"><i id="gBar"></i></div>
      <div class="guided-strip" id="gStrip"></div>
      ${setup.kind === 'attendance' ? `<div class="guided-quick">
        <button class="btn quick-p" data-quick="present">${icon('check')}${esc(t('common.present'))}</button>
        <button class="btn quick-a" data-quick="absent">${icon('x')}${esc(t('common.absent'))}</button></div>` : ''}
      <div class="guided-controls">
        <button class="btn secondary" id="gBack">${icon('back')}${esc(t('guided.back'))}</button>
        <button class="btn secondary" id="gPause">${icon('pause')}${esc(t('guided.pause'))}</button>
        <button class="btn secondary" id="gSkip">${icon('skip')}${esc(t('guided.skip'))}</button>
        <button class="btn primary" id="gDone">${icon('check')}${esc(t('guided.done'))}</button>
      </div>
    </div>`, { wide: true });
  dlg.addEventListener('close', () => { s.closed = true; s.rec?.stop(); });

  const strip = () => {
    dlg.querySelector('#gStrip').innerHTML = roster.map((st, idx) => {
      const a = answers.get(st.roll_no);
      const label = typeof a === 'string' ? a : a ? '…' : '';
      return `<button class="gs ${idx === s.i ? 'cur' : ''} ${label ? 'done' : ''}" data-go="${idx}" title="${esc(label)}"><b>${st.roll_no}</b><span>${esc(label.slice(0, 10))}</span></button>`;
    }).join('');
    dlg.querySelector('#gStrip .cur')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    dlg.querySelector('#gBar').style.width = `${Math.round((answers.size / roster.length) * 100)}%`;
  };

  async function ask() {
    if (s.closed) return;
    if (s.i >= roster.length) return finish();
    const st = roster[s.i];
    dlg.querySelector('#gRoll').textContent = st.roll_no;
    dlg.querySelector('#gName').textContent = st.name || '';
    strip();
    if (s.paused) { dlg.querySelector('#gHint').textContent = t('guided.paused'); return; }
    dlg.querySelector('#gHint').textContent = t(setup.kind === 'marks' ? 'guided.sayMarks' : 'guided.sayStatus');
    const at = s.i;
    try {
      if (useSarvam()) {
        const rec = await voice.startRecording({ maxSeconds: 8, silenceMs: 900, onLevel: (l) => { const el = dlg.querySelector('#gLevel'); if (el) el.style.width = `${l * 100}%`; } });
        s.rec = rec;
        const { blob, spoke } = await rec.result;
        s.rec = null;
        if (s.closed || s.i !== at) return;
        if (spoke) {
          // Transcribe in the background and move straight on to the next roll.
          const p = voice.transcribe(blob, forcedLang()).then((r) => { answers.set(st.roll_no, r.transcript || ''); strip(); }).catch(() => answers.set(st.roll_no, ''));
          answers.set(st.roll_no, p);
          s.i++;
        }
      } else if (voice.canRecognize()) {
        const r = voice.recognizeOnce({ language: forcedLang() || store.status?.languages?.browserRecognition || 'en-IN' });
        s.rec = r;
        const text = await r.result;
        s.rec = null;
        if (s.closed || s.i !== at) return;
        if (text) { answers.set(st.roll_no, text); s.i++; }
      } else {
        toast(t('assistant.noVoice'), 'error');
        s.paused = true;
      }
    } catch (err) {
      toast(err.message, 'error');
      s.paused = true;
    }
    ask();
  }

  const jump = (idx) => { s.rec?.stop(); s.i = Math.max(0, Math.min(roster.length, idx)); setTimeout(ask, 50); };
  dlg.querySelector('#gStrip').onclick = (e) => { const b = e.target.closest('[data-go]'); if (b) jump(Number(b.dataset.go)); };
  dlg.querySelector('#gBack').onclick = () => jump(s.i - 1);
  dlg.querySelector('#gSkip').onclick = () => jump(s.i + 1);
  dlg.querySelector('#gPause').onclick = (e) => {
    s.paused = !s.paused;
    e.currentTarget.innerHTML = `${icon(s.paused ? 'play' : 'pause')}${esc(t(s.paused ? 'guided.resume' : 'guided.pause'))}`;
    if (s.paused) s.rec?.stop(); else ask();
  };
  dlg.querySelectorAll('[data-quick]').forEach((b) => {
    b.onclick = () => { answers.set(roster[s.i]?.roll_no, t(`common.${b.dataset.quick}`)); jump(s.i + 1); };
  });
  dlg.querySelector('#gDone').onclick = () => finish();

  async function finish() {
    if (s.closed) return;
    s.rec?.stop();
    dlg.querySelector('#gHint').textContent = t('assistant.transcribing');
    await Promise.all([...answers.values()].filter((v) => typeof v !== 'string'));
    s.closed = true;
    dlg.close();
    const lines = roster.map((st) => `${st.roll_no}: ${answers.has(st.roll_no) ? answers.get(st.roll_no) || '(no clear answer)' : '(not asked)'}`);
    const head = setup.kind === 'marks'
      ? `Guided entry for class ${cls.name}: marks for the test "${setup.test}" in ${setup.subject}${setup.max ? `, maximum marks ${setup.max}` : ''}.`
      : `Guided entry for class ${cls.name}: attendance for today.`;
    onDone(`${head}\nAnswer for each roll number:\n${lines.join('\n')}`, 'guided', t('guided.sent', { n: answers.size, cls: cls.name }));
  }

  ask();
}

// ---------------------------------------------------------------- roll-call listening
export async function openRollcall({ onDone }) {
  await store.loadClasses();
  if (!store.classes.length) return toast(t('register.noClassesText'), 'error');
  const v = store.status?.voice || {};
  const s = { classId: store.classes[0].id, rec: null, texts: [], closed: false, timer: 0 };

  const dlg = openDialog(t('rollcall.title'), `
    <div class="rollcall" data-sec="register">
      <p class="muted">${esc(t('rollcall.intro'))}</p>
      <div class="field">${esc(t('common.class'))}<div id="rcClass">${classPills(s.classId)}</div></div>
      <div class="rc-stage" id="rcStage">
        <button class="orb" id="rcOrb" data-state="idle" aria-label="${esc(t('rollcall.start'))}">${icon('wave')}</button>
        <div><b id="rcState">${esc(t('rollcall.ready'))}</b><p class="muted small" id="rcTime"></p></div>
      </div>
      <div class="rc-transcript" id="rcText"></div>
      <div class="dialog-actions"><button class="btn secondary" data-close>${esc(t('common.cancel'))}</button>
        <button class="btn primary" id="rcDone" disabled>${icon('check')}${esc(t('rollcall.finish'))}</button></div>
    </div>`, { wide: true });
  dlg.addEventListener('close', () => { s.closed = true; s.rec?.stop(); clearInterval(s.timer); });

  dlg.querySelector('#rcClass').onclick = (e) => {
    const b = e.target.closest('[data-class]');
    if (!b || s.rec) return;
    s.classId = Number(b.dataset.class);
    dlg.querySelectorAll('#rcClass button').forEach((x) => x.classList.toggle('active', x === b));
  };
  const showText = () => { dlg.querySelector('#rcText').textContent = s.texts.filter(Boolean).join(' '); };

  dlg.querySelector('#rcOrb').onclick = async () => {
    if (s.rec) {
      dlg.querySelector('#rcState').textContent = t('assistant.transcribing');
      return s.rec.stop();
    }
    const orb = dlg.querySelector('#rcOrb');
    orb.dataset.state = 'listening';
    dlg.querySelector('#rcState').textContent = t('rollcall.listening');
    dlg.querySelector('#rcDone').disabled = false;
    const began = Date.now();
    s.timer = setInterval(() => {
      const sec = Math.round((Date.now() - began) / 1000);
      dlg.querySelector('#rcTime').textContent = t('rollcall.elapsed', { m: Math.floor(sec / 60), s: String(sec % 60).padStart(2, '0') });
    }, 500);
    // An old copy of voice.js from before roll call existed: fetch the current release.
    if (typeof voice.startLongRecording !== 'function') {
      clearInterval(s.timer);
      toast(t('common.updating'));
      const regs = await navigator.serviceWorker?.getRegistrations?.() || [];
      await Promise.all(regs.map((r) => r.unregister()));
      await Promise.all((await caches?.keys?.() || []).map((k) => caches.delete(k)));
      location.reload();
      return;
    }
    try {
      if (useSarvam()) {
        s.rec = await voice.startLongRecording({
          maxSeconds: v.rollcallMaxSeconds, endSilenceMs: v.rollcallEndSilenceMs, chunkMaxSeconds: v.chunkMaxSeconds,
          onLevel: (l) => orb.style.setProperty('--level', l.toFixed(2)),
          onChunk: async (blob, n) => {
            const r = await voice.transcribe(blob, forcedLang());
            s.texts[n] = r.transcript || '';
            showText();
          },
        });
        await s.rec.result;
      } else if (voice.canRecognize()) {
        s.rec = voice.recognizeContinuous({
          language: forcedLang() || store.status?.languages?.browserRecognition || 'en-IN',
          onText: (txt) => { s.texts = [txt]; showText(); },
        });
        await s.rec.result;
      } else {
        toast(t('assistant.noVoice'), 'error');
      }
    } catch (err) {
      toast(err.name === 'NotAllowedError' ? t('assistant.micDenied') : err.message, 'error');
    }
    clearInterval(s.timer);
    s.rec = null;
    if (s.closed) return;
    orb.dataset.state = 'idle';
    dlg.querySelector('#rcState').textContent = t('rollcall.stopped');
    if (s.autoFinish) finish();
  };
  dlg.querySelector('#rcDone').onclick = () => {
    if (s.rec) { s.autoFinish = true; dlg.querySelector('#rcState').textContent = t('assistant.transcribing'); s.rec.stop(); } else finish();
  };

  function finish() {
    const text = s.texts.filter(Boolean).join(' ').trim();
    if (!text) return toast(t('rollcall.nothing'), 'error');
    const cls = store.classes.find((c) => c.id === s.classId);
    s.closed = true;
    dlg.close();
    onDone(`Roll call recorded in class ${cls.name} today (${cls.student_count} students). Transcript:\n${text}`, 'rollcall',
      t('rollcall.sent', { cls: cls.name }));
  }
}
