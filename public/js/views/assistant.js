// Assistant: the voice console. The teacher speaks, the agent prepares drafts,
// reads them back, and the teacher confirms by voice or by tap. Also: the daily
// briefing, guided roll-by-roll entry, roll-call listening, and documents or
// parent messages the agent prepares.
import { api } from '../api.js';
import { t, lang } from '../i18n.js';
import * as voice from '../voice.js';
import { queue } from '../offline.js';
import { $, esc, icon, store, prefs, toast, fmtDate, today, pageHead, cardTitle, SECTIONS, docCard, wireDocCards } from '../ui.js';
import { refreshShellCounts } from '../app.js';
import { openGuided, openRollcall } from './capture.js';

// A draft card takes the colour of the section its record belongs to.
const SEC_BY_TYPE = { attendance: 'register', marks: 'marks', achievement: 'diary', note: 'students', lesson: 'lessons', remark: 'students' };
const MODES = ['auto', 'attendance', 'marks', 'diary', 'debrief'];

// Conversation survives navigation between pages.
const convo = { messages: [], drafts: [], saved: [] };
const st = { root: null, mode: 'auto', busy: false, listening: null, autoListenedFor: null, sttFailures: 0, speakAfterRender: false, askAfterRender: null };

function sessionId() {
  try {
    let id = localStorage.getItem('cv_session');
    if (!id) { id = crypto.randomUUID(); localStorage.setItem('cv_session', id); }
    return id;
  } catch { return (window.__cvSession ||= crypto.randomUUID()); }
}

const ready = () => Boolean(store.status?.assistant?.ready);
const forcedSpeechLang = () => (prefs.speechLang && prefs.speechLang !== 'auto' ? prefs.speechLang : null);
const replyLang = () => forcedSpeechLang() || `${lang()}-IN`;

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return t(h < 12 ? 'assistant.morning' : h < 17 ? 'assistant.afternoon' : 'assistant.evening');
}

// ---------- page ----------
export async function render(root) {
  st.root = root;
  const name = store.settings.teacher_name;
  root.innerHTML = `
    ${pageHead('assistant', {
      eyebrow: fmtDate(today(), { weekday: 'long', day: 'numeric', month: 'long' }),
      title: `${greeting()}${name ? `, ${name}` : ''}`,
      sub: store.settings.school_name || '',
    })}
    ${ready() ? `<section class="briefing" id="briefing">
      <span class="briefing-ic">${icon('sun')}</span>
      <div class="briefing-main"><p class="eyebrow">${esc(t('briefing.title'))}</p><div id="briefingBody" class="briefing-body muted">${esc(t('briefing.loading'))}</div></div>
      <div class="briefing-actions">
        <button class="btn icon ghost" id="briefingPlay" title="${esc(t('briefing.listen'))}" aria-label="${esc(t('briefing.listen'))}">${icon('volume')}</button>
        <button class="btn icon ghost" id="briefingRefresh" title="${esc(t('briefing.refresh'))}" aria-label="${esc(t('briefing.refresh'))}">${icon('refresh')}</button>
      </div>
    </section>` : ''}
    <div class="assistant">
      <section class="card console">
        <div class="console-head">
          <div class="left">
            <span class="lbl">${esc(t('assistant.recording'))}</span>
            <div class="seg scroll" id="modes" role="tablist">
              ${MODES.map((m) => `<button class="${st.mode === m ? 'active' : ''}" data-mode="${m}">${esc(t(`mode.${m}`))}</button>`).join('')}
            </div>
          </div>
          <div class="right">
            <button class="btn secondary" id="guidedBtn" ${ready() ? '' : 'disabled'} title="${esc(t('guided.help'))}">${icon('list')}${esc(t('guided.title'))}</button>
            <button class="btn secondary" id="rollcallBtn" ${ready() ? '' : 'disabled'} title="${esc(t('rollcall.help'))}">${icon('wave')}${esc(t('rollcall.title'))}</button>
            <button class="btn icon ghost" id="newChat" title="${esc(t('assistant.clear'))}" aria-label="${esc(t('assistant.clear'))}">${icon('refresh')}</button>
          </div>
        </div>
        ${ready() ? '' : `<div class="banner">${icon('alert')}<div><b>${esc(t('assistant.notReadyTitle'))}</b><br>${t('assistant.notReadyText')}</div></div>`}
        <div class="thread" id="thread"></div>
        <div class="dock">
          <div class="live placeholder" id="live"></div>
          <div class="dock-row">
            <button class="btn icon secondary" id="typeToggle" title="${esc(t('assistant.type'))}" aria-label="${esc(t('assistant.type'))}">${icon('keyboard')}</button>
            <button class="orb" id="orb" data-state="idle" aria-label="${esc(t('assistant.tapToSpeak'))}" ${ready() ? '' : 'disabled'}>${icon('mic')}</button>
            <button class="btn icon secondary" id="stopVoice" title="${esc(t('assistant.stop'))}" aria-label="${esc(t('assistant.stop'))}">${icon('stop')}</button>
          </div>
          <div class="typebar hidden" id="typebar">
            <input class="input" id="typeInput" autocomplete="off" placeholder="${esc(t('assistant.typePlaceholder'))}">
            <button class="btn primary icon" id="typeSend" aria-label="${esc(t('assistant.send'))}">${icon('send')}</button>
          </div>
          <div class="orb-label" id="orbLabel"></div>
        </div>
      </section>
      <aside class="side">
        <div class="card hidden" id="pendingCard" data-sec="assistant"><div class="card-head">${cardTitle('alert', t('assistant.awaiting'))}<span class="chip accent" id="pendingNum"></span></div><div id="pendingList"></div></div>
        <div class="card" id="todayCard" data-sec="register"><div class="card-head">${cardTitle('calendar', t('assistant.today'))}<span class="chip" id="mealsChip"></span></div><div id="todayList"></div></div>
        <div class="card hidden" id="attentionCard" data-sec="students"><div class="card-head">${cardTitle('heart', t('assistant.attention'))}<a class="small" href="#students">${esc(t('common.seeAll'))}</a></div><div id="attentionList"></div></div>
        <div class="card" data-sec="settings"><div class="card-head">${cardTitle('sparkle', t('assistant.trySaying'))}</div><div class="suggest" id="suggest"></div></div>
      </aside>
    </div>`;

  wire();
  renderThread();
  setOrb('idle');
  renderSuggestions();
  loadBriefing(false);
  await refreshSide();
  if (st.askAfterRender) { const a = st.askAfterRender; st.askAfterRender = null; send(a.text, null, a.mode); }
  else if (st.speakAfterRender) { st.speakAfterRender = false; listen(); }
}

export function leave() {
  st.listening?.stop();
  voice.stopSpeaking();
  st.root = null;
}

export function speakWhenReady() {
  if (st.root && $('#orb')) { if (!st.busy && !st.listening) listen(); } else st.speakAfterRender = true;
}

// Another page hands a request to the assistant (e.g. "prepare the reply to this circular").
export function askWhenReady(text, mode) {
  if (st.root && $('#orb') && !st.busy) send(text, null, mode || 'auto');
  else st.askAfterRender = { text, mode: mode || 'auto' };
}

function wire() {
  $('#orb').onclick = () => {
    if (st.listening) return st.listening.stop();
    if (st.busy) return;
    voice.stopSpeaking();
    listen();
  };
  // Start over: clear the screen and begin a fresh conversation thread.
  $('#newChat').onclick = () => {
    if (st.busy) return;
    st.listening?.stop();
    voice.stopSpeaking();
    convo.messages = [];
    convo.drafts = [];
    convo.saved = [];
    try { localStorage.setItem('cv_session', crypto.randomUUID()); } catch { window.__cvSession = crypto.randomUUID(); }
    renderThread();
    refreshSide();
  };
  $('#stopVoice').onclick = () => { st.listening?.stop(); voice.stopSpeaking(); if (!st.busy) setOrb('idle'); };
  $('#typeToggle').onclick = () => {
    const bar = $('#typebar');
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) $('#typeInput').focus();
  };
  const submit = () => {
    const text = $('#typeInput').value.trim();
    if (!text || st.busy) return;
    $('#typeInput').value = '';
    send(text);
  };
  $('#typeSend').onclick = submit;
  $('#typeInput').onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  $('#modes').onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    st.mode = b.dataset.mode;
    $('#modes').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  };
  const captured = (text, mode, label) => send(text, null, mode, label);
  $('#guidedBtn').onclick = () => { voice.stopSpeaking(); openGuided({ onDone: captured }); };
  $('#rollcallBtn').onclick = () => { voice.stopSpeaking(); openRollcall({ onDone: captured }); };
  $('#suggest').onclick = (e) => {
    const b = e.target.closest('button');
    if (b && !st.busy && ready()) send(b.dataset.text);
  };
  $('#thread').onclick = (e) => {
    const act = e.target.closest('[data-act]');
    if (act) return decide(act.dataset.id.split(','), act.dataset.act);
    const replay = e.target.closest('[data-replay]');
    if (replay) { const m = convo.messages[Number(replay.dataset.replay)]; speakReply(m.text, m.lang); }
  };
  wireDocCards($('#thread'));
  $('#pendingList').onclick = (e) => {
    const act = e.target.closest('[data-act]');
    if (act) decide([act.dataset.id], act.dataset.act);
  };
  if ($('#briefing')) {
    $('#briefingRefresh').onclick = () => loadBriefing(true);
    $('#briefingPlay').onclick = () => { if (st.briefing) speakReply(st.briefing.text, st.briefing.language, true); };
  }
}

// ---------- daily briefing ----------
async function loadBriefing(refresh) {
  if (!ready() || !$('#briefing')) return;
  const body = $('#briefingBody');
  body.classList.add('muted');
  body.textContent = t('briefing.loading');
  try {
    const b = await api.get(`/api/briefing?language=${encodeURIComponent(replyLang())}${refresh ? '&refresh=true' : ''}`);
    st.briefing = b;
    if (!st.root || !$('#briefingBody')) return;
    body.classList.remove('muted');
    body.innerHTML = b.highlights?.length
      ? `<ul>${b.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>`
      : esc(b.text);
  } catch {
    if ($('#briefingBody')) body.textContent = t('briefing.unavailable');
  }
}

// ---------- orb ----------
function setOrb(state, liveText) {
  if (!st.root) return;
  const orb = $('#orb');
  orb.dataset.state = state;
  orb.style.setProperty('--level', 0);
  const labels = { idle: 'assistant.tapToSpeak', listening: 'assistant.listening', thinking: 'assistant.thinking', speaking: 'assistant.speaking' };
  $('#orbLabel').textContent = t(labels[state]);
  const live = $('#live');
  if (liveText !== undefined) { live.textContent = liveText; live.classList.remove('placeholder'); }
  else if (state === 'idle') { live.textContent = t('assistant.hint'); live.classList.add('placeholder'); }
  st.busy = state === 'thinking';
}

// ---------- conversation ----------
function renderThread() {
  if (!st.root) return;
  const thread = $('#thread');
  if (!convo.messages.length && !convo.drafts.length) {
    thread.innerHTML = `<div class="welcome">
      <span class="brand-mark">${icon('mic')}</span>
      <h2>${esc(t('assistant.welcomeTitle'))}</h2>
      <p>${esc(t('assistant.welcomeText'))}</p>
      <div class="welcome-ways">
        <div><b>${icon('mic')}${esc(t('assistant.wayTalk'))}</b><span>${esc(t('assistant.wayTalkText'))}</span></div>
        <div><b>${icon('list')}${esc(t('guided.title'))}</b><span>${esc(t('guided.help'))}</span></div>
        <div><b>${icon('wave')}${esc(t('rollcall.title'))}</b><span>${esc(t('rollcall.help'))}</span></div>
      </div>
    </div>`;
    return;
  }
  thread.innerHTML = convo.messages.map((m, i) => {
    if (m.role === 'user') return `<div class="msg user"><div class="bubble">${esc(m.text)}</div></div>`;
    if (m.role === 'typing') return `<div class="msg assistant"><span class="avatar">${icon('sparkle')}</span><div class="bubble typing"><i></i><i></i><i></i></div></div>`;
    return `<div class="msg assistant"><span class="avatar">${icon('sparkle')}</span><div class="bubble">${esc(m.text)}<button class="replay" data-replay="${i}" aria-label="${esc(t('assistant.replay'))}">${icon('volume')}</button></div></div>
      ${(m.cards || []).map(docCard).join('')}`;
  }).join('')
    + (convo.drafts.length > 1 ? `<div class="confirm-all">${icon('alert')}<span>${esc(t('ticket.many', { n: convo.drafts.length }))}</span>
        <button class="btn primary" data-act="confirm" data-id="${convo.drafts.map((d) => d.id).join(',')}">${icon('check')}${esc(t('ticket.confirmAll'))}</button>
        <button class="btn secondary" data-act="cancel" data-id="${convo.drafts.map((d) => d.id).join(',')}">${esc(t('ticket.discardAll'))}</button></div>` : '')
    + convo.drafts.map(ticket).join('')
    + (convo.drafts.length ? '' : convo.saved.map(savedTicket).join(''));
  // Bring the newest reply (and the cards under it) into view by scrolling the page.
  const latest = [...thread.querySelectorAll('.msg.assistant')].pop() || thread.lastElementChild;
  requestAnimationFrame(() => latest?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

function ticket(d) {
  const s = d.summary;
  let body = '';
  if (d.type === 'attendance') {
    const absent = new Set(s.absent_rolls);
    const unsure = new Set(s.unsure_rolls || []);
    const rolls = s.all_rolls || Array.from({ length: s.total }, (_, i) => i + 1);
    body = `
      <div class="ticket-stats">
        <div><b>${s.total}</b><span>${esc(t('common.total'))}</span></div>
        <div class="p"><b>${s.present_count}</b><span>${esc(t('common.present'))}</span></div>
        <div class="a"><b>${s.absent_count}</b><span>${esc(t('common.absent'))}</span></div>
        ${s.meals != null ? `<div class="m"><b>${s.meals}</b><span>${esc(t('common.meals'))}</span></div>` : ''}
      </div>
      <div class="rolls">${rolls.map((r) => `<div class="roll ${absent.has(r) ? 'A' : unsure.has(r) ? 'U' : ''}">${r}</div>`).join('')}</div>
      ${unsure.size ? `<div class="issue warn">${icon('alert')}<span>${esc(t('ticket.unsure', { rolls: [...unsure].join(', ') }))}</span></div>` : ''}
      ${s.unknown_rolls?.length ? `<div class="issue">${icon('alert')}<span>${esc(t('ticket.unknownRolls', { rolls: s.unknown_rolls.join(', ') }))}</span></div>` : ''}
      ${s.overwrite ? `<div class="note">${esc(t('ticket.overwrite'))}</div>` : ''}`;
  } else if (d.type === 'marks') {
    const why = (i) => ({ over_max: t('ticket.overMax', { marks: i.marks, max: s.max_marks }), unknown_roll: t('ticket.notInClass'), invalid: t('ticket.unclear') }[i.reason]);
    body = `
      <div class="table-wrap" style="margin-top:12px;max-height:260px"><table>
        <thead><tr><th>${esc(t('common.roll'))}</th><th>${esc(t('common.name'))}</th><th class="r">${esc(t('common.marks'))}</th></tr></thead>
        <tbody>${s.entries.map((e) => `<tr><td>${e.roll}</td><td class="muted">${esc(e.name || '')}</td><td class="r num"><b>${e.absent ? 'AB' : e.marks}</b> / ${s.max_marks}</td></tr>`).join('')}</tbody>
      </table></div>
      ${s.issues.map((i) => `<div class="issue">${icon('alert')}<span>${esc(t('common.roll'))} ${i.roll}: ${esc(why(i))}</span></div>`).join('')}
      ${s.remaining > 0 ? `<div class="note">${esc(t('ticket.remaining', { n: s.remaining }))}</div>` : ''}
      ${s.is_new_test ? `<div class="note">${esc(t('ticket.newTest'))}</div>` : ''}`;
  } else if (d.type === 'note') {
    body = `<div class="quote">${esc(s.text)}</div>
      <div class="tags"><span class="chip brand">${esc(t(`area.${s.area}`))}</span>
        ${s.rolls.map((r) => `<span class="chip">${esc(t('common.roll'))} ${r}</span>`).join('')}</div>`;
  } else if (d.type === 'remark') {
    body = `<div class="quote">${esc(s.text)}</div>
      <div class="tags"><span class="chip brand">${esc(s.term)}</span><span class="chip">${esc(t('common.roll'))} ${s.roll}</span></div>
      ${s.replaces_existing ? `<div class="note">${esc(t('ticket.remarkReplaces'))}</div>` : ''}`;
  } else if (d.type === 'lesson') {
    body = `<div class="quote">${esc(s.topic)}</div>
      <div class="tags">${s.subject ? `<span class="chip brand">${esc(s.subject)}</span>` : ''}
        ${(s.chapters_completed || []).map((c) => `<span class="chip present">${esc(t('lessons.chapterDone', { n: c }))}</span>`).join('')}</div>`;
  } else {
    body = `<div class="quote">${esc(s.text)}</div>
      <div class="tags">
        <span class="chip cat cat-${esc(s.category)}">${esc(t(`cat.${s.category}`))}</span>
        ${s.class_name ? `<span class="chip">${esc(t('common.class'))} ${esc(s.class_name)}</span>` : ''}
        ${s.students_count ? `<span class="chip">${esc(t('ticket.students', { n: s.students_count }))}</span>` : ''}
      </div>`;
  }
  const sec = SEC_BY_TYPE[d.type] || 'assistant';
  return `<div class="ticket" data-sec="${sec}">
    <div class="ticket-top"><span>${icon('alert')}${esc(t('ticket.awaiting'))}</span><span>${icon(SECTIONS[sec] || 'file')}${esc(t(`type.${d.type}`))}</span></div>
    <div class="ticket-body">
      <div class="ticket-title">${esc(ticketTitle(d))}</div>
      <div class="ticket-meta">${esc(fmtDate(s.date))}</div>
      ${body}
    </div>
    <div class="ticket-actions">
      <button class="btn primary" data-act="confirm" data-id="${d.id}">${icon('check')}${esc(t('ticket.confirm'))}</button>
      <button class="btn secondary" data-act="cancel" data-id="${d.id}">${esc(t('ticket.discard'))}</button>
      <span class="hint">${esc(t('ticket.sayYes'))}</span>
    </div>
  </div>`;
}

function ticketTitle(d) {
  const s = d.summary;
  if (d.type === 'attendance') return `${t('common.class')} ${s.class_name}`;
  if (d.type === 'marks') return `${s.test_name} · ${s.subject} · ${t('common.class')} ${s.class_name} · ${t('common.outOf', { max: s.max_marks })}`;
  if (d.type === 'note') return `${t('type.note')} · ${t('common.class')} ${s.class_name}`;
  if (d.type === 'lesson') return `${t('type.lesson')} · ${t('common.class')} ${s.class_name}`;
  if (d.type === 'remark') return `${t('type.remark')} · ${t('common.class')} ${s.class_name} · ${t('common.roll')} ${s.roll}`;
  return t('type.achievement');
}

function savedTicket(d) {
  return `<div class="ticket saved" data-sec="${SEC_BY_TYPE[d.type] || 'assistant'}">
    <div class="ticket-top"><span>${icon('cloud')}${esc(t('ticket.saved'))}</span><span>${esc(t(`type.${d.type}`))}</span></div>
    <div class="ticket-body"><div class="ticket-title">${esc(ticketTitle(d))}</div><div class="ticket-meta">${esc(fmtDate(d.summary.date))} · ${esc(t('ticket.sentToPortal'))}</div></div>
  </div>`;
}

function pushMessage(role, text, language, cards) {
  convo.messages = convo.messages.filter((m) => m.role !== 'typing');
  convo.messages.push({ role, text, lang: language, cards });
  if (convo.messages.length > 40) convo.messages.splice(0, convo.messages.length - 40);
  renderThread();
}

// ---------- talking to the agent ----------
// label: what to show in the user's bubble when the text sent is long (guided entry, roll call).
async function send(text, detectedLanguage, modeOverride, label) {
  const language = forcedSpeechLang() || detectedLanguage || undefined;
  const mode = modeOverride || st.mode;
  if (!navigator.onLine) {
    await queue.add({ kind: 'text', text, mode, language });
    toast(t('offline.queued'));
    return;
  }
  pushMessage('user', label || text);
  convo.messages.push({ role: 'typing' });
  renderThread();
  setOrb('thinking', '');
  try {
    const res = await api.post('/api/agent/message', { session_id: sessionId(), text, mode, language });
    convo.drafts = res.drafts || (res.draft ? [res.draft] : []);
    if (res.committed_all?.length) convo.saved = res.committed_all;
    else if (res.cancelled || convo.drafts.length) convo.saved = [];
    pushMessage('assistant', res.reply, res.language, res.cards);
    if (res.committed_all?.length || res.cancelled) { refreshSide(); refreshShellCounts(); }
    else if (convo.drafts.length) { refreshShellCounts(); refreshSide(); }
    await speakReply(res.reply, res.language);
    setOrb('idle');
    // Hands-free: after reading drafts back, listen for "yes"/"no".
    const key = convo.drafts.map((d) => d.id).join(',');
    if (key && prefs.autoListen && st.autoListenedFor !== key && st.root && document.visibilityState === 'visible') {
      st.autoListenedFor = key;
      listen();
    }
  } catch (err) {
    convo.messages = convo.messages.filter((m) => m.role !== 'typing');
    renderThread();
    setOrb('idle');
    toast(err.message, 'error');
  }
}

async function speakReply(text, language, force = false) {
  if ((!prefs.speakReplies && !force) || !text) return;
  setOrb('speaking');
  await voice.speak(text, language, { useSarvam: store.status?.tts === 'sarvam' });
  if (st.root && $('#orb')?.dataset.state === 'speaking') setOrb('idle');
}

async function decide(ids, action) {
  st.listening?.stop();
  voice.stopSpeaking();
  const done = [];
  for (const id of ids) {
    try {
      const d = await api.post(`/api/drafts/${id}/${action}`);
      done.push(d);
    } catch (err) { toast(err.message, 'error'); }
  }
  if (done.length) {
    const doneIds = new Set(done.map((d) => d.id));
    convo.drafts = convo.drafts.filter((d) => !doneIds.has(d.id));
    if (action === 'confirm') convo.saved = done;
    renderThread();
    toast(t(action === 'confirm' ? 'ticket.saved' : 'ticket.discarded'));
  }
  refreshSide();
  refreshShellCounts();
}

// ---------- listening ----------
async function listen() {
  if (!ready() || !st.root) return;
  const status = store.status || {};
  const useSarvam = status.stt === 'sarvam' && st.sttFailures < 3 && voice.canRecord();
  try {
    if (useSarvam) {
      setOrb('listening', '');
      const rec = await voice.startRecording({
        maxSeconds: status.voice?.maxRecordSeconds,
        silenceMs: status.voice?.silenceStopMs,
        onLevel: (l) => $('#orb')?.style.setProperty('--level', l.toFixed(2)),
      });
      st.listening = rec;
      const { blob, spoke } = await rec.result;
      st.listening = null;
      if (!spoke) return setOrb('idle');
      if (!navigator.onLine) {
        await queue.add({ kind: 'audio', blob, mode: st.mode, language: forcedSpeechLang() });
        setOrb('idle');
        return toast(t('offline.queued'));
      }
      setOrb('thinking', t('assistant.transcribing'));
      try {
        const { transcript, language } = await voice.transcribe(blob, forcedSpeechLang());
        st.sttFailures = 0;
        setOrb('idle');
        if (transcript) await send(transcript, language);
      } catch (err) {
        st.sttFailures += 1; // after 3 failures in a row, use the browser's recognizer instead
        setOrb('idle');
        toast(err.message, 'error');
      }
      return;
    }
    if (voice.canRecognize()) {
      if (!navigator.onLine) { toast(t('offline.needVoiceKey')); return; }
      setOrb('listening', '');
      const r = voice.recognizeOnce({
        language: forcedSpeechLang() || status.languages?.browserRecognition || 'en-IN',
        onInterim: (txt) => { if (st.root) $('#live').textContent = txt; },
      });
      st.listening = r;
      const text = await r.result;
      st.listening = null;
      setOrb('idle');
      if (text) await send(text);
      return;
    }
    toast(t('assistant.noVoice'));
    $('#typebar').classList.remove('hidden');
  } catch (err) {
    st.listening = null;
    setOrb('idle');
    toast(err.name === 'NotAllowedError' || err.message === 'not-allowed' ? t('assistant.micDenied') : err.message, 'error');
  }
}

// ---------- side panel ----------
function renderSuggestions() {
  const list = t('examples');
  $('#suggest').innerHTML = (Array.isArray(list) ? list : []).map((ex) =>
    `<button data-text="${esc(ex)}" ${ready() ? '' : 'disabled'}>${icon('mic')}<span>${esc(ex)}</span></button>`).join('');
}

async function refreshSide() {
  if (!st.root) return;
  try {
    const [dash, drafts, attention] = await Promise.all([
      api.get('/api/dashboard'), api.get('/api/drafts?status=pending'), api.get('/api/attention'),
    ]);
    if (!st.root) return;
    const meals = dash.classes.reduce((n, c) => n + (c.marked ? c.student_count - c.absent : 0), 0);
    $('#mealsChip').innerHTML = store.status?.meals !== false ? `${icon('meal')}${esc(t('assistant.mealsToday', { n: meals }))}` : '';
    $('#mealsChip').classList.toggle('hidden', store.status?.meals === false);
    $('#todayList').innerHTML = dash.classes.length ? dash.classes.map((c) => {
      const pct = c.marked ? Math.round(((c.student_count - c.absent) / Math.max(1, c.student_count)) * 100) : 0;
      return `<div class="class-status">
        <span class="tag">${esc(c.name)}</span>
        <div class="info"><b>${esc(t('common.class'))} ${esc(c.name)}</b>
          <span>${c.marked ? esc(t('assistant.markedLine', { absent: c.absent, total: c.student_count })) : esc(t('assistant.notMarked'))}</span>
          <div class="progress"><i style="width:${pct}%"></i></div></div>
        <span class="chip ${c.marked ? 'present' : 'accent'}">${esc(c.marked ? t('assistant.done') : t('assistant.pending'))}</span>
      </div>`;
    }).join('') : `<p class="muted small">${esc(t('assistant.noClasses'))}</p>`;

    $('#attentionCard').classList.toggle('hidden', !attention.length);
    $('#attentionList').innerHTML = attention.slice(0, 4).map((a) => `<div class="attn-row">
      <span class="tag">${esc(a.class_name)}·${a.roll}</span>
      <div class="info"><b>${esc(a.name || `${t('common.roll')} ${a.roll}`)}</b><span>${esc(reasonText(a.reasons[0]))}</span></div>
      <button class="btn icon ghost" data-ask="${esc(t('assistant.askParent', { cls: a.class_name, roll: a.roll }))}" title="${esc(t('students.messageParent'))}" aria-label="${esc(t('students.messageParent'))}">${icon('whatsapp')}</button>
    </div>`).join('');

    const others = drafts.filter((d) => !convo.drafts.some((c) => c.id === d.id));
    const queued = await queue.all().catch(() => []);
    $('#pendingCard').classList.toggle('hidden', !others.length && !queued.length);
    $('#pendingNum').textContent = others.length + queued.length;
    $('#pendingList').innerHTML = (queued.length ? `<div class="note">${esc(t('offline.waiting', { n: queued.length }))}</div>` : '') +
      others.map((d) => `<div class="pending-item">
        <p><b>${esc(t(`type.${d.type}`))}</b> · ${esc(ticketTitle(d))}</p>
        <button class="btn primary icon" data-act="confirm" data-id="${d.id}" aria-label="${esc(t('ticket.confirm'))}">${icon('check')}</button>
        <button class="btn secondary icon" data-act="cancel" data-id="${d.id}" aria-label="${esc(t('ticket.discard'))}">${icon('x')}</button>
      </div>`).join('');
  } catch { /* offline: keep what is shown */ }
}

export function reasonText(r) {
  if (!r) return '';
  if (r.type === 'absent_streak') return t('reason.streak', { n: r.days });
  if (r.type === 'low_attendance') return t('reason.attendance', { n: r.percent });
  return t('reason.marks', { n: r.percent });
}

// ---------- offline queue ----------
export async function processOfflineQueue() {
  if (!navigator.onLine || !ready()) return;
  const items = await queue.all().catch(() => []);
  if (!items.length) return;
  let done = 0;
  for (const item of items.sort((a, b) => a.createdAt - b.createdAt)) {
    try {
      let { text, language } = item;
      if (item.kind === 'audio') {
        const r = await voice.transcribe(item.blob, item.language);
        text = r.transcript;
        language = item.language || r.language;
      }
      if (text) await api.post('/api/agent/message', { session_id: `offline-${item.id}`, text, mode: item.mode, language });
      await queue.remove(item.id);
      done++;
    } catch (err) { console.warn('offline item failed', err); }
  }
  if (done) toast(t('offline.processed'));
  refreshSide();
  refreshShellCounts();
}
