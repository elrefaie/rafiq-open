// Meeting screens: the recording page, the meetings list, and the meeting page itself
// (speakers, summary, action points, transcript). All text comes from the translation
// dictionary, and direction follows the interface language like the rest of Rafiq.
import { escapeHtml } from './pages.js';
import { mmss } from '../time.js';
import { emptyState, page } from './app.js';
import { normalizeLang, t } from './i18n.js';

const STATUS_KEY = {
  recording: 'mt_status_recording',
  transcribing: 'mt_status_transcribing',
  analyzing: 'mt_status_analyzing',
  ready: 'mt_status_ready',
  failed: 'mt_status_failed',
};

const STATUS_CLASS = {
  recording: 'mt-rec',
  transcribing: 'mt-busy',
  analyzing: 'mt-busy',
  ready: 'mt-ok',
  failed: 'mt-bad',
};

const LANG_KEY = { ar: 'mt_lang_ar', en: 'mt_lang_en', zh: 'mt_lang_zh', other: 'mt_lang_other' };

function statusBadge(code, status) {
  const label = t(code, STATUS_KEY[status] || 'mt_status_failed');
  return `<span class="badge ${STATUS_CLASS[status] || ''}">${escapeHtml(label)}</span>`;
}

function durationText(code, seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h) return t(code, 'mt_hour_short', { h, m });
  // Seconds are shown with the minutes: 119 seconds is 1:59, not 1m.
  if (m) return mmss(total);
  return t(code, 'mt_sec_short', { n: total % 60 });
}

function clockText(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function whenText(code, value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(code === 'en' ? 'en-GB' : 'ar-EG', {
    timeZone: 'Africa/Cairo',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

// ---------- List and recording page ----------

export function meetingsPage({ user, meetings = [], csrf, theme = 'light', lang = 'ar', nonce = null }) {
  const code = normalizeLang(lang);
  const L = (key, vars) => escapeHtml(t(code, key, vars));
  const js = (key, vars) => JSON.stringify(t(code, key, vars));

  const rows = meetings
    .map((m) => `<a class="mt-row" href="/web/meetings/${escapeHtml(m.id)}">
        <div class="mt-row-main">
          <strong>${escapeHtml(m.title || t(code, 'mt_title'))}</strong>
          <span class="note">${escapeHtml(whenText(code, m.created_at))}${m.duration_sec ? ` · ${escapeHtml(durationText(code, m.duration_sec))}` : ''}</span>
        </div>
        ${statusBadge(code, m.status)}
      </a>`)
    .join('');

  const body = `
  <h1>${L('mt_title')}</h1>
  <p class="note"><strong>${L('mt_pilot_short')}:</strong> ${L('mt_pilot_note')}</p>
  <p class="note">${L('mt_intro')}</p>

  <section class="card mt-recorder" aria-label="${L('mt_title')}">
    <label for="mt-title">${L('mt_new_title')}</label>
    <input id="mt-title" name="title" maxlength="120" placeholder="${L('mt_new_placeholder')}">
    <div class="mt-controls">
      <button type="button" id="mt-start" class="mt-mic-btn" aria-label="${L('mt_start')}">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5 11.5a7 7 0 0 0 14 0"/><path d="M12 18.5V21"/></svg>
        <span>${L('mt_start')}</span>
      </button>
      <button type="button" id="mt-pause" class="secondary mt-pause-btn" hidden>
        <span>${L('mt_pause')}</span>
      </button>
      <button type="button" id="mt-stop" class="danger mt-stop-btn" hidden>
        <span>${L('mt_stop')}</span>
      </button>
    </div>
    <p class="mt-timer" id="mt-timer" hidden>0:00 <span class="note" id="mt-parts"></span></p>
    <p class="note" id="mt-hint">${L('mt_rec_hint')}</p>
    <div class="error" id="mt-error" role="alert" hidden></div>

    <hr class="mt-sep">
    <label for="mt-file" class="note">${L('mt_upload_label')}</label>
    <div class="filepick">
      <input id="mt-file" type="file" accept="audio/*,video/mp4,video/3gpp" capture="user">
      <label for="mt-file" class="file-btn">${L('mt_file_pick')}</label>
      <span class="file-name" id="mt-file-name">${L('mt_file_none')}</span>
    </div>
    <button type="button" id="mt-upload" class="secondary">${L('mt_upload_btn')}</button>
    <p class="note" id="mt-up-status"></p>
  </section>

  <h2>${L('mt_recent')}</h2>
  <div class="mt-list">${rows || `${emptyState('mic', L('mt_empty'))}`}</div>

  ${nonce ? `<script nonce="${escapeHtml(nonce)}">
  (function () {
    const csrf = ${JSON.stringify(csrf)};
    const MSG = {
      errCreate: ${js('mt_err_create')},
      errMic: ${js('mt_err_mic')},
      errStart: ${js('mt_err_start', { error: '' })},
      errPart: ${js('mt_err_upload_part', { n: '' })},
      errFinish: ${js('mt_err_finish')},
      errPick: ${js('mt_err_pick_file')},
      fileNone: ${js('mt_file_none')},
      uploading: ${js('mt_uploading', { pct: '' })},
      uploadingPlain: ${js('mt_uploading_plain')},
      uploadedTranscribing: ${js('mt_uploaded_transcribing')},
      errUpload: ${js('mt_err_upload')},
      partUploaded: ${js('mt_part_uploaded', { n: '' })},
      preparing: ${js('mt_preparing')},
      stop: ${js('mt_stop')},
      pause: ${js('mt_pause')},
      resume: ${js('mt_resume')},
      pausedNote: ${js('mt_paused_note')},
    };
    const titleEl = document.getElementById('mt-title');
    const startBtn = document.getElementById('mt-start');
    const stopBtn = document.getElementById('mt-stop');
    const timerEl = document.getElementById('mt-timer');
    const partsEl = document.getElementById('mt-parts');
    const errEl = document.getElementById('mt-error');
    const hintEl = document.getElementById('mt-hint');
    const fileEl = document.getElementById('mt-file');
    const fileNameEl = document.getElementById('mt-file-name');
    fileEl.addEventListener('change', () => {
      const picked = fileEl.files && fileEl.files[0];
      fileNameEl.textContent = picked ? picked.name : MSG.fileNone;
    });
    const uploadBtn = document.getElementById('mt-upload');
    const upStatus = document.getElementById('mt-up-status');
    let meetingId = null, stream = null, rec = null, parts = [], idx = 0, startedAt = 0;
    let tick = null, segTimer = null, pending = Promise.resolve(), recording = false, wakeLock = null;
    let paused = false, activeMs = 0, resumedAt = 0;
    const pauseBtn = document.getElementById('mt-pause');

    function fail(msg) { errEl.hidden = false; errEl.textContent = msg; }
    function clearErr() { errEl.hidden = true; errEl.textContent = ''; }

    async function createMeeting(title) {
      const res = await fetch('/web/meetings/new', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-csrf': csrf },
        body: 'title=' + encodeURIComponent(title || ''),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.id) throw new Error(data.error || MSG.errCreate);
      return data.id;
    }

    async function uploadPart(blob, n) {
      const res = await fetch('/web/meetings/' + meetingId + '/chunk?idx=' + n, {
        method: 'POST',
        headers: { 'content-type': blob.type || 'audio/webm', 'x-csrf': csrf },
        body: blob,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || MSG.errPart.replace('{n}', n));
      }
    }

    // We wait for the onstop event itself before waiting on the upload, otherwise the last
    // chunk can be lost because the upload only starts after onstop fires.
    function stopSegment() {
      return new Promise((resolve) => {
        if (!rec || rec.state === 'inactive') return resolve();
        const prev = rec.onstop;
        rec.onstop = () => {
          if (prev) prev();
          resolve();
        };
        rec.stop();
      });
    }

    function startSegment() {
      const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus'))
        ? 'audio/webm;codecs=opus' : 'audio/webm';
      rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 16000 });
      parts = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
      rec.onstop = () => {
        const blob = new Blob(parts, { type: mime });
        const n = ++idx;
        if (blob.size > 2000) {
          pending = pending.then(() => uploadPart(blob, n)).then(
            () => { partsEl.textContent = MSG.partUploaded.replace('{n}', n); },
            (err) => { fail(err.message); },
          );
        }
        // If recording is paused we do not start a new chunk - resuming does that.
        if (recording && !paused) startSegment();
      };
      rec.start();
      clearTimeout(segTimer);
      segTimer = setTimeout(() => { if (rec && rec.state === 'recording') rec.stop(); }, 5 * 60 * 1000);
    }

    async function start() {
      clearErr();
      startBtn.disabled = true;
      try {
        meetingId = await createMeeting(titleEl.value);
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
        });
        recording = true;
        startedAt = Date.now();
        startSegment();
        startBtn.hidden = true;
        stopBtn.hidden = false;
        pauseBtn.hidden = false;
        timerEl.hidden = false;
        hintEl.hidden = true;
        activeMs = 0;
        resumedAt = Date.now();
        tick = setInterval(() => {
          const ms = activeMs + (paused ? 0 : Date.now() - resumedAt);
          const sec = Math.floor(ms / 1000);
          timerEl.firstChild.textContent = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' ';
        }, 1000);
        try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
      } catch (err) {
        startBtn.disabled = false;
        fail(err && err.name === 'NotAllowedError' ? MSG.errMic : MSG.errStart + (err && err.message ? err.message : err));
      }
    }

    // Pause: close and upload the current chunk and close the microphone. Time between
    // pause and resume is not counted in the duration, and transcription continues in order.
    async function pause() {
      if (!recording || paused) return;
      paused = true;
      activeMs += Date.now() - resumedAt;
      clearTimeout(segTimer);
      await stopSegment();
      await pending;
      if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
      if (wakeLock) { try { await wakeLock.release(); } catch (e) {} wakeLock = null; }
      pauseBtn.textContent = MSG.resume;
      hintEl.hidden = false;
      hintEl.textContent = MSG.pausedNote;
    }

    async function resume() {
      if (!recording || !paused) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
        });
        paused = false;
        resumedAt = Date.now();
        hintEl.hidden = true;
        pauseBtn.textContent = MSG.pause;
        startSegment();
        try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
      } catch (err) {
        fail(MSG.errMic);
      }
    }

    pauseBtn.addEventListener('click', () => (paused ? resume() : pause()));

    async function stop() {
      stopBtn.disabled = true;
      stopBtn.textContent = MSG.preparing;
      recording = false;
      clearInterval(tick);
      clearTimeout(segTimer);
      if (!paused) activeMs += Date.now() - resumedAt;
      paused = false;
      try {
        await stopSegment();
        await pending;
        if (stream) stream.getTracks().forEach((t) => t.stop());
        if (wakeLock) { try { await wakeLock.release(); } catch (e) {} wakeLock = null; }
        const res = await fetch('/web/meetings/' + meetingId + '/finish', {
          method: 'POST', headers: { 'x-csrf': csrf },
        });
        if (!res.ok) throw new Error(MSG.errFinish);
        location.href = '/web/meetings/' + meetingId;
      } catch (err) {
        fail(err.message);
        stopBtn.disabled = false;
        stopBtn.textContent = MSG.stop;
      }
    }

    startBtn.addEventListener('click', start);
    stopBtn.addEventListener('click', stop);

    uploadBtn.addEventListener('click', async () => {
      const file = fileEl.files && fileEl.files[0];
      clearErr();
      if (!file) { upStatus.textContent = MSG.errPick; return; }
      uploadBtn.disabled = true;
      upStatus.textContent = MSG.uploadingPlain;
      try {
        const id = await createMeeting(titleEl.value || file.name.replace(/\\.[^.]+$/, ''));
        await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', '/web/meetings/' + id + '/upload');
          xhr.setRequestHeader('x-csrf', csrf);
          xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) upStatus.textContent = MSG.uploading.replace('{pct}', Math.round((e.loaded / e.total) * 100));
          };
          xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(MSG.errUpload)));
          xhr.onerror = () => reject(new Error(MSG.errUpload));
          xhr.send(file);
        });
        upStatus.textContent = MSG.uploadedTranscribing;
        await fetch('/web/meetings/' + id + '/finish', { method: 'POST', headers: { 'x-csrf': csrf } });
        location.href = '/web/meetings/' + id;
      } catch (err) {
        fail(err.message || MSG.errUpload);
        uploadBtn.disabled = false;
        upStatus.textContent = '';
      }
    });
  })();
  </script>` : ''}
  `;

  return page({ title: t(code, 'mt_title'), user, body, active: '/web/meetings', theme, lang: code });
}

// ---------- Meeting page ----------

function pointCard(code, point) {
  const kindKey = { decision: 'mt_kind_decision', action: 'mt_kind_action', info: 'mt_kind_info', risk: 'mt_kind_risk' }[point.kind] || 'mt_kind_info';
  const actionable = point.actionable;
  const bits = [];
  if (point.owner) bits.push(`${t(code, 'mt_owner')}: ${point.owner}`);
  if (point.due) bits.push(`${t(code, 'mt_due')}: ${point.due}`);
  return `<article class="mt-point ${actionable ? 'mt-point-do' : 'mt-point-info'}">
      <header>
        <span class="badge ${actionable ? 'mt-ok' : ''}">${escapeHtml(t(code, actionable ? 'mt_actionable' : 'mt_not_actionable'))}</span>
        <span class="badge">${escapeHtml(t(code, kindKey))}</span>
        ${point.speaker ? `<span class="note">${escapeHtml(point.speaker)}</span>` : ''}
      </header>
      <p dir="auto">${escapeHtml(point.text)}</p>
      ${point.why ? `<p class="note" dir="auto">${escapeHtml(point.why)}</p>` : ''}
      ${bits.length ? `<p class="note">${escapeHtml(bits.join(' · '))}</p>` : ''}
    </article>`;
}

export function meetingPage({ user, meeting, speakers = [], lines = [], chunks = [], audio = null, previousNames = [], tasks = [], csrf, theme = 'light', lang = 'ar', nonce = null }) {
  const code = normalizeLang(lang);
  const L = (key, vars) => escapeHtml(t(code, key, vars));
  const analysis = meeting.analysis || {};
  const points = Array.isArray(analysis.points) ? analysis.points : [];
  const done = chunks.filter((c) => c.status === 'done').length;
  const total = chunks.length;
  const busy = meeting.status === 'transcribing' || meeting.status === 'analyzing';
  const labels = speakers.map((s) => s.label).join(' · ');
  const pastNames = [...new Set((previousNames || []).map((x) => x.name))].filter(Boolean);

  const datalist = pastNames.length
    ? `<datalist id="mt-past-names">${pastNames.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('')}</datalist>`
    : '';

  const speakerChips = speakers.length
    ? `<div class="mt-speakers">
        ${speakers.map((s, i) => `<div class="mt-speaker">
            <span class="mt-chip mt-chip-${i % 6}">${escapeHtml(s.label)}</span>
            <input name="name_${escapeHtml(s.label)}" value="${escapeHtml(s.name || '')}" placeholder="${L('mt_speaker_name')}" maxlength="60" aria-label="${escapeHtml(s.label)}"${pastNames.length ? ' list="mt-past-names"' : ''}>
            <label class="mt-confirm"><input type="checkbox" name="confirm_${escapeHtml(s.label)}" value="1"${s.name ? ' checked' : ''}> <span>${L('mt_confirm')}</span></label>
          </div>`).join('')}
      </div>${datalist}`
    : '';

  const transcript = lines.length
    ? `<div class="mt-transcript">${lines.map((line) => {
        if (line.kind === 'gap') {
          return `<div class="mt-gap"><span>${L('mt_gap', { n: durationText(code, line.sec) })}</span></div>`;
        }
        const i = Math.max(0, speakers.findIndex((s) => s.label === line.speaker));
        const translated = line.ar && line.ar !== line.text;
        return `<div class="mt-line">
            <span class="mt-chip mt-chip-${i % 6}">${escapeHtml(line.name)}</span>
            <span class="mt-time">${escapeHtml(clockText(line.at))}</span>
            <p dir="auto">${escapeHtml(line.text)}</p>
            ${translated ? `<p class="mt-ar" dir="rtl">${escapeHtml(line.ar)}</p>` : ''}
          </div>`;
      }).join('')}</div>`
    : `${emptyState('notes', L('mt_no_transcript'))}`;

  const body = `
  <p class="note"><a href="/web/meetings">← ${L('mt_back')}</a></p>
  <h1>${escapeHtml(meeting.title || t(code, 'mt_title'))}</h1>
  <p class="note">${escapeHtml(whenText(code, meeting.created_at))}${meeting.duration_sec ? ` · ${escapeHtml(meeting.gap_sec ? t(code, 'mt_duration_gap', { talk: durationText(code, meeting.duration_sec), gap: durationText(code, meeting.gap_sec) }) : durationText(code, meeting.duration_sec))}` : ''} · ${statusBadge(code, meeting.status)}${meeting.lang && meeting.lang !== 'ar' ? ` · <span class="badge">${L(LANG_KEY[meeting.lang] || 'mt_lang_other')}</span>` : ''}</p>
  ${meeting.status === 'ready' && speakers.length ? `<p class="note">${L('mt_speakers_detected', { count: speakers.length, labels })}</p>` : ''}

  ${meeting.error ? `<div class="alert">${escapeHtml(meeting.error)}</div>` : ''}

  ${meeting.status === 'recording' ? `<div class="card">
      <p>${L('mt_recording_open')}</p>
      <form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/finish-form">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
        <button type="submit">${L('mt_finish_now')}</button>
      </form>
    </div>` : ''}

  ${busy ? `<div class="card mt-progress" data-status="${escapeHtml(meeting.status)}" data-meeting="${escapeHtml(meeting.id)}">
      <p><strong>${meeting.status === 'transcribing' ? L('mt_status_transcribing') : L('mt_status_analyzing')}</strong>${total ? ` — ${done}/${total}` : ''}</p>
      <div class="mt-bar"><span style="width:${total ? Math.round((done / total) * 100) : 10}%"></span></div>
      <p class="note">${L('mt_progress_note')}</p>
    </div>` : ''}

  ${analysis.summary ? `<section class="card">
      <h2>${L('mt_summary')}</h2>
      <p class="mt-summary" dir="auto">${escapeHtml(analysis.summary)}</p>
      ${Array.isArray(analysis.decisions) && analysis.decisions.length ? `<h3>${L('mt_decisions')}</h3><ul>${analysis.decisions.map((d) => `<li dir="auto">${escapeHtml(d)}</li>`).join('')}</ul>` : ''}
      ${Array.isArray(analysis.open) && analysis.open.length ? `<h3>${L('mt_open_items')}</h3><ul>${analysis.open.map((d) => `<li dir="auto">${escapeHtml(d)}</li>`).join('')}</ul>` : ''}
    </section>` : ''}

  ${points.length ? `<section class="card">
      <h2>${L('mt_points_title', { done: points.filter((p) => p.actionable).length, total: points.length })}</h2>
      <div class="mt-points">${points.map((p) => pointCard(code, p)).join('')}</div>
    </section>` : ''}

  ${tasks.length ? `<section class="card">
      <h2>${L('mt_tasks_title')}</h2>
      <p class="note">${L('mt_tasks_note')}</p>
      <ul class="mt-tasks">
        ${tasks.map((task) => `<li class="${task.status === 'done' ? 'done' : ''}">
            <span dir="auto">${escapeHtml(task.text)}${task.due_text ? ` <span class="note">(${escapeHtml(task.due_text)})</span>` : ''}</span>
            ${task.status === 'done' ? `<span class="badge mt-ok">${L('mt_task_done_badge')}</span>` : `<form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/task-done">
              <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
              <input type="hidden" name="id" value="${escapeHtml(task.id)}">
              <button type="submit" class="ghost small">${L('mt_task_done')}</button>
            </form>`}
          </li>`).join('')}
      </ul>
    </section>` : ''}

  ${speakerChips ? `<section class="card">
      <h2>${L('mt_naming_title')}</h2>
      <p class="note">${L('mt_naming_note')}</p>
      ${pastNames.length ? `<p class="note">${L('mt_past_names', { names: pastNames.join(', ') })}</p>` : ''}
      <form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/speakers">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
        ${speakerChips}
        <button type="submit" class="secondary">${L('mt_save_names')}</button>
      </form>
    </section>` : ''}

  ${meeting.status === 'ready' ? `<section class="card">
      <h2>${L('mt_reanalyze_title')}</h2>
      <p class="note">${L('mt_reanalyze_note')}</p>
      <form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/analyze">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
        <button type="submit" class="secondary">${L('mt_reanalyze_btn')}</button>
      </form>
    </section>` : ''}

  ${(meeting.status === 'ready' || meeting.status === 'failed') && audio && audio.ok ? `<section class="card">
      <h2>${L('mt_reprocess_title')}</h2>
      <p class="note">${L('mt_reprocess_note')}</p>
      <p class="note">${meeting.trim_silence === false ? L('mt_reprocess_state_full') : L('mt_reprocess_state_trim')}</p>
      <div class="mt-reprocess">
        <form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/reprocess">
          <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
          <input type="hidden" name="trim" value="1">
          <button type="submit" class="secondary small">${L('mt_reprocess_trim')}</button>
        </form>
        <form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/reprocess">
          <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
          <input type="hidden" name="trim" value="0">
          <button type="submit" class="secondary small">${L('mt_reprocess_full')}</button>
        </form>
      </div>
    </section>` : ''}

  ${(meeting.status === 'ready' || meeting.status === 'failed') && audio && !audio.ok ? `<section class="card">
      <h2>${L('mt_reprocess_title')}</h2>
      <p class="note">${L('mt_reprocess_gone')}</p>
    </section>` : ''}

  <section class="card">
    <h2>${L('mt_transcript')}</h2>
    ${transcript}
  </section>

  <form method="post" action="/web/meetings/${escapeHtml(meeting.id)}/delete" onsubmit="return confirm(${JSON.stringify(t(code, 'mt_delete_confirm'))})">
    <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
    <button type="submit" class="danger small">${L('mt_delete')}</button>
  </form>

  ${nonce && busy ? `<script nonce="${escapeHtml(nonce)}">
    (function () {
      const start = ${JSON.stringify(meeting.status)};
      const id = ${JSON.stringify(String(meeting.id))};
      const timer = setInterval(async () => {
        try {
          const res = await fetch('/web/meetings/' + id + '/state', { headers: { accept: 'application/json' } });
          if (!res.ok) return;
          const data = await res.json();
          if (data.status && data.status !== start) { clearInterval(timer); location.reload(); }
        } catch (e) {}
      }, 4000);
    })();
  </script>` : ''}
  `;

  return page({ title: meeting.title || t(code, 'mt_title'), user, body, active: '/web/meetings', path: `/web/meetings/${meeting.id}`, theme, lang: code });
}