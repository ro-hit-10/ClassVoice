// Demo portal UI: shows each record received over the portal API and
// "fills" the matching form on screen, as a browser automation would.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queue = [];
let playing = false;

const TITLES = {
  attendance: 'Daily Student Attendance', marks: 'Assessment Marks Entry', achievement: 'Teacher Activity Record',
  lesson: 'Teacher Daily Diary (Lesson Log)', remark: 'Holistic Progress Card - Teacher Remark',
};
// The long last field of these forms spans the full width.
const WIDE_LAST = new Set(['achievement', 'lesson', 'remark']);

function label(rec) {
  const p = rec.payload;
  const s = p.summary || {};
  if (rec.type === 'attendance') return `Attendance · ${s.class_name} · ${p.date}`;
  if (rec.type === 'marks') return `Marks · ${s.class_name} · ${s.subject} · ${p.test_name}`;
  if (rec.type === 'lesson') return `Lesson log · ${s.class_name} · ${p.date}`;
  if (rec.type === 'remark') return `Report card · ${s.class_name} · Roll ${s.roll} · ${p.term}`;
  return `Activity · ${p.date}`;
}

function addToFeed(rec, prepend = true) {
  const el = document.createElement('div');
  el.className = 'feed-item';
  el.innerHTML = `${esc(label(rec))}<time>${new Date(rec.received_at).toLocaleString()}</time>`;
  el.onclick = () => enqueue(rec, false);
  const feed = $('#feed');
  prepend ? feed.prepend(el) : feed.append(el);
}

function enqueue(rec, animate = true) {
  queue.push({ rec, animate });
  if (!playing) play();
}

async function play() {
  playing = true;
  while (queue.length) {
    const { rec, animate } = queue.shift();
    await render(rec, animate ? 1 : 0);
  }
  playing = false;
}

async function typeInto(box, text, speed) {
  box.classList.add('typing');
  if (!speed) { box.textContent = text; box.classList.remove('typing'); return; }
  box.textContent = '';
  for (const ch of String(text)) { box.textContent += ch; await sleep(18); }
  box.classList.remove('typing');
}

const field = (lbl, wide = false) => `<div class="f ${wide ? 'wide' : ''}"><label>${esc(lbl)}</label><div class="box"></div></div>`;

async function render(rec, speed) {
  const p = rec.payload;
  const s = p.summary || {};
  const stage = $('#stage');
  stage.className = 'panel';
  let fields = [];
  let body = '';
  if (rec.type === 'attendance') {
    fields = [['Class', s.class_name], ['Date', p.date], ['Total students', s.total], ['Absent', s.absent_count]];
    body = `<div class="att-grid">${p.records.map((r) => `<div class="att" data-roll="${r.roll_no}"><span>Roll ${r.roll_no}</span><span class="s"></span></div>`).join('')}</div>`;
  } else if (rec.type === 'marks') {
    fields = [['Class', s.class_name], ['Subject', s.subject], ['Assessment', p.test_name], ['Maximum marks', p.max_marks], ['Date', p.date]];
    body = `<table><tr><th>Roll No</th><th>Marks obtained</th></tr>${p.entries.map((e) => `<tr class="pending" data-roll="${e.roll_no}"><td>${e.roll_no}</td><td></td></tr>`).join('')}</table>`;
  } else if (rec.type === 'lesson') {
    fields = [['Class', s.class_name], ['Subject', s.subject || '-'], ['Date', p.date],
      ['Chapters completed', (s.chapters_completed || []).join(', ') || '-'], ['Topic taught', p.topic]];
  } else if (rec.type === 'remark') {
    fields = [['Class', s.class_name], ['Roll No', s.roll], ['Term', p.term], ['Teacher remark', p.text]];
  } else {
    fields = [['Date', p.date], ['Category', p.category], ['Class', p.class_name || '-'], ['Students involved', p.students_count ?? '-'], ['Description', p.text]];
  }
  stage.innerHTML = `<h2 class="form-title">${esc(TITLES[rec.type] || 'Record')}</h2>
    <p class="form-sub">Source: ClassVoice voice entry · Ref ${esc(String(rec.source_ref).slice(0, 8))}</p>
    <div class="fields">${fields.map(([l], i) => field(l, WIDE_LAST.has(rec.type) && i === fields.length - 1)).join('')}</div>
    ${body}
    <div class="submit"><button type="button">Submit</button><span class="status"></span></div>`;

  const boxes = stage.querySelectorAll('.fields .box');
  for (let i = 0; i < fields.length; i++) await typeInto(boxes[i], fields[i][1], speed);

  if (rec.type === 'attendance') {
    for (const r of p.records) {
      const cell = stage.querySelector(`.att[data-roll="${r.roll_no}"]`);
      const st = cell.querySelector('.s');
      st.textContent = r.status;
      st.classList.add(r.status);
      cell.classList.add('filled');
      if (speed) await sleep(r.status === 'A' ? 120 : 25);
    }
  } else if (rec.type === 'marks') {
    for (const e of p.entries) {
      const row = stage.querySelector(`tr[data-roll="${e.roll_no}"]`);
      row.classList.remove('pending');
      await typeInto(row.children[1], e.absent ? 'AB' : `${e.marks}`, speed);
    }
  }
  const btn = stage.querySelector('.submit button');
  if (speed) { await sleep(300); btn.classList.add('pressed'); await sleep(200); btn.classList.remove('pressed'); }
  stage.querySelector('.status').innerHTML = `<span class="accepted">✓ Accepted · Portal ID ${rec.id}</span>`;
  if (speed) await sleep(1200);
}

async function init() {
  const records = await (await fetch('/portal/api/records')).json();
  records.forEach((r) => addToFeed(r, false));
  if (records[0]) enqueue(records[0], false);

  const es = new EventSource('/portal/api/stream');
  es.addEventListener('hello', () => { $('#conn').textContent = 'Live - listening for entries'; });
  es.addEventListener('record', (e) => {
    const rec = JSON.parse(e.data);
    addToFeed(rec);
    enqueue(rec, true);
  });
  es.addEventListener('reset', () => { $('#feed').innerHTML = ''; });
  es.onerror = () => { $('#conn').textContent = 'Reconnecting…'; };

  $('#reset').onclick = async () => {
    if (confirm('Clear all demo portal entries?')) await fetch('/portal/api/records', { method: 'DELETE' });
  };
}

init();
