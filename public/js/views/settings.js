// Settings: school profile, languages, voice behaviour and service status.
import { api } from '../api.js';
import { t, lang, uiLanguages } from '../i18n.js';
import { $, esc, icon, store, prefs, savePrefs, toast, pageHead, cardTitle, applyTheme, SECTIONS } from '../ui.js';
import { changeLanguage, renderStatus } from '../app.js';

const SPEECH_NAMES = { 'en-IN': 'English', 'hi-IN': 'हिंदी', 'mr-IN': 'मराठी' };

export async function render(root) {
  const s = store.settings;
  const status = store.status || {};
  const speech = ['auto', ...(status.languages?.supported || ['en-IN', 'hi-IN', 'mr-IN'])];

  root.innerHTML = `
    ${pageHead('settings', { eyebrow: t('nav.manage'), title: t('settings.title'), sub: t('settings.sub') })}
    <form id="settingsForm" class="grid-2">
      <div class="card">
        <div class="card-head">${cardTitle('school', t('settings.profile'))}</div>
        <div class="stack">
          <label class="field">${esc(t('settings.teacher'))}<input name="teacher_name" value="${esc(s.teacher_name || '')}"></label>
          <label class="field">${esc(t('settings.school'))}<input name="school_name" value="${esc(s.school_name || '')}"></label>
          <div class="form-row">
            <label class="field">${esc(t('settings.udise'))}<input name="udise_code" value="${esc(s.udise_code || '')}"></label>
            <label class="field">${esc(t('settings.year'))}<input name="academic_year" value="${esc(s.academic_year || '')}"></label>
            <label class="field">${esc(t('settings.term'))}<input name="current_term" value="${esc(s.current_term || 'Term 1')}"></label>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head">${cardTitle('volume', t('settings.languageVoice'))}</div>
        <div class="stack">
          <div class="form-row">
            <label class="field">${esc(t('settings.appLanguage'))}
              <select name="ui_language">${uiLanguages.map((l) => `<option value="${l.code}-IN" ${l.code === lang() ? 'selected' : ''}>${l.label}</option>`).join('')}</select></label>
            <label class="field">${esc(t('settings.theme'))}
              <select id="theme">${['light', 'dark', 'system'].map((v) => `<option value="${v}" ${v === (prefs.theme || 'light') ? 'selected' : ''}>${esc(t(`settings.theme.${v}`))}</option>`).join('')}</select></label>
          </div>
          <label class="field">${esc(t('settings.speechLanguage'))}
            <select id="speechLang">${speech.map((l) => `<option value="${l}" ${l === (prefs.speechLang || 'auto') ? 'selected' : ''}>${esc(l === 'auto' ? t('settings.auto') : SPEECH_NAMES[l] || l)}</option>`).join('')}</select></label>
        </div>
        <div style="margin-top:8px">
          <label class="toggle"><span>${esc(t('settings.autoListen'))}<small>${esc(t('settings.autoListenHelp'))}</small></span><input type="checkbox" class="switch" id="autoListen" ${prefs.autoListen ? 'checked' : ''}></label>
          <label class="toggle"><span>${esc(t('settings.speakReplies'))}<small>${esc(t('settings.speakRepliesHelp'))}</small></span><input type="checkbox" class="switch" id="speakReplies" ${prefs.speakReplies ? 'checked' : ''}></label>
          <label class="toggle"><span>${esc(t('settings.guides'))}<small>${esc(t('settings.guidesHelp'))}</small></span><input type="checkbox" class="switch" id="showGuides" ${(prefs.hiddenGuides || []).length ? '' : 'checked'}></label>
        </div>
      </div>
      <div style="grid-column:1/-1;display:flex;justify-content:flex-end"><button class="btn primary lg" type="submit">${icon('check')}${esc(t('settings.save'))}</button></div>
    </form>

    <div class="card" style="margin-top:20px">
      <div class="card-head"><div>${cardTitle('cloud', t('settings.services'))}<p>${esc(t('settings.servicesSub'))}</p></div></div>
      ${service('sparkle', t('settings.assistant'), status.assistant?.ready, t('settings.assistantOn'), t('settings.assistantOff'))}
      ${service('mic', t('settings.indianVoice'), status.stt === 'sarvam', t('settings.indianVoiceOn'), t('settings.indianVoiceOff'))}
      ${service('cloud', t('settings.portal'), status.portal?.enabled, t('settings.portalOn'), t('settings.portalOff'))}
    </div>

    <div class="card" style="margin-top:20px">
      <div class="card-head">${cardTitle('alert', t('settings.privacy'))}</div>
      <p class="muted">${esc(t('settings.privacyText'))}</p>
    </div>`;

  $('#settingsForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const values = Object.fromEntries(['teacher_name', 'school_name', 'udise_code', 'academic_year', 'current_term', 'ui_language'].map((k) => [k, f.elements[k].value]));
    try {
      store.settings = await api.put('/api/settings', values);
      prefs.uiLang = values.ui_language.slice(0, 2);
      prefs.speechLang = $('#speechLang').value;
      prefs.autoListen = $('#autoListen').checked;
      prefs.speakReplies = $('#speakReplies').checked;
      prefs.theme = $('#theme').value;
      if ($('#showGuides').checked) prefs.hiddenGuides = [];
      else if (!(prefs.hiddenGuides || []).length) prefs.hiddenGuides = Object.keys(SECTIONS);
      savePrefs();
      applyTheme();
      renderStatus();
      await changeLanguage(prefs.uiLang);
      toast(t('settings.saved'));
    } catch (err) { toast(err.message, 'error'); }
  };
}

function service(ic, name, on, onText, offText) {
  return `<div class="service"><span class="tile">${icon(ic)}</span>
    <div class="info"><b>${esc(name)}</b><span>${on ? esc(onText) : offText}</span></div>
    <span class="chip ${on ? 'present' : 'accent'}">${esc(on ? t('settings.ready') : t('settings.keyNotSet'))}</span></div>`;
}
