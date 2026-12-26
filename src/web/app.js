// شاشات المنطقة المحمية: الرئيسية، المحادثة، الملاحظات، التذكيرات، المصاريف،
// الحالة، ولوحة الإدارة. كل النصوص من قاموس الترجمة، وكل POST معاه توكن CSRF
// مطابق للكوكي. بيانات الصفحة بتيجي من الجلسة بس.
import { parseMediaMarker } from '../media-store.js';
import { escapeHtml, layout, navHtml, prefsHtml } from './pages.js';
import { normalizeLang, t } from './i18n.js';

export { navHtml } from './pages.js';

export function csrfField(token) {
  return `<input type="hidden" name="csrf" value="${escapeHtml(token)}">`;
}

export function page({ title, user, body, active = '', path = '', theme = 'light', lang = 'ar', header = null }) {
  return layout({ title, body, user, active, path, theme, lang, header });
}

// أيقونات الحالات الفاضية: من نفس عيلة الأيقونات (Lucide، سُمك 1.75) بدل الرموز
// التعبيرية اللي كانت بتطلع بأشكال مختلفة على كل جهاز.
export const EMPTY_ICON = {
  usage: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  notes: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8M16 13H8M16 17H8"/>',
  reminders: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  expenses: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
  members: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  automations: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  mic: '<path d="M12 19v3M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
};

export function emptyState(name, text) {
  const icon = EMPTY_ICON[name] || EMPTY_ICON.notes;
  return `<div class="empty"><span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></span>${escapeHtml(text)}</div>`;
}

export function homePage({ user, usage = [], theme = 'light', lang = 'ar' }) {
  const code = normalizeLang(lang);
  const stats = usage
    .map(
      (row) => `<div class="stat">
        <div class="label">${escapeHtml(row.label)}</div>
        <div class="value">${escapeHtml(row.used)}${
          row.limit ? `<span class="note"> ${escapeHtml(t(code, 'of'))} ${escapeHtml(row.limit)}</span>` : ''
        }</div>
      </div>`,
    )
    .join('');
  const role = user.role === 'owner' ? t(code, 'owner_badge') : t(code, 'member_badge');
  const body = `<h1>${escapeHtml(t(code, 'home_hello'))}، ${escapeHtml(user.display_name || '')}</h1>
    <p class="note">${escapeHtml(role)}</p>
    <h2>${escapeHtml(t(code, 'usage_today'))}</h2>
    <div class="grid-stats">${stats || emptyState('usage', t(code, 'usage_empty'))}</div>
    <div class="card" style="margin-top:var(--s-5)">
      <h2>${escapeHtml(t(code, 'where_to'))}</h2>
      <p class="note">${escapeHtml(t(code, 'where_to_note'))}</p>
      <p><a class="btn" href="/web/chat">${escapeHtml(t(code, 'open_chat'))}</a></p>
    </div>`;
  return page({ title: t(code, 'nav_home'), user, body, active: '/web', theme, lang: code });
}

export function chatPage({ user, messages, csrf, error = '', theme = 'light', lang = 'ar', nonce = null }) {
  const code = normalizeLang(lang);
  const label = key => escapeHtml(t(code, key));
  const locale = code === 'ar' ? 'ar-EG' : 'en-GB';
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: user?.timezone || 'Africa/Cairo' });
  const rows = messages.map(row => {
    const mine = row.role === 'user';
    const receipt = row.read_at ? 'read' : 'sent';
    const when = row.created_at ? new Date(row.created_at) : null;
    const time = when && Number.isFinite(when.getTime())
      ? `<time datetime="${when.toISOString()}">${escapeHtml(timeFormat.format(when))}</time>` : '';
    const ticks = mine
      ? `<span role="img" class="ticks${row.read_at ? ' read' : ''}" data-msg="${escapeHtml(row.id)}" data-read="${row.read_at ? '1' : '0'}"
           aria-label="${label(`read_receipt_${receipt}`)}" title="${label(`read_receipt_${receipt}`)}">${row.read_at ? '✓✓' : '✓'}</span>`
      : '';
    // وسائط: الصورة بتتعرض كصورة والفويس بمشغّل جوه الفقاعة، مش كنص.
    const media = parseMediaMarker(row.content);
    const text = media ? media.rest : row.content;
    let mediaHtml = '';
    if (media) {
      if (media.kind === 'voice') {
        mediaHtml = `<audio class="chat-audio" controls preload="none" src="/web/media/${media.id}"></audio>`;
      } else if (media.kind === 'photo') {
        mediaHtml = `<img class="chat-photo" src="/web/media/${media.id}" alt="${escapeHtml(label('chat_photo'))}" loading="lazy">`;
      } else {
        mediaHtml = `<a class="chat-file" href="/web/media/${media.id}" target="_blank" rel="noreferrer">${escapeHtml(text || label('chat_file'))}</a>`;
      }
    }
    return `<article class="msg${mine ? ' me' : ''}" aria-label="${label(mine ? 'chat_you' : 'chat_bot')}">
      ${mediaHtml}
      ${media && media.kind !== 'file' && text ? `<div class="body" dir="auto">${escapeHtml(text)}</div>` : media && media.kind === 'file' ? '' : `<div class="body" dir="auto">${escapeHtml(row.content)}</div>`}
      <div class="chat-meta">${time}${ticks}</div>
    </article>`;
  }).join('');
  // هيدر واحد للصفحة: صورة رفيق واسمه وحالته مع روابط الموقع وزراير التفضيل،
  // بلون الهوية، بدل هيدرين فوق بعض.
  const header = `<header class="topbar chat-topbar">
      <div class="chat-id">
        <img class="chat-avatar" src="/static/icon-192.png" width="40" height="40" alt="">
        <div class="chat-id-text"><h1>${label('chat_bot')}</h1><p>${label('chat_subtitle')}</p></div>
      </div>
      ${navHtml(user, '/web/chat', code)}
      ${prefsHtml(theme, code, '/web/chat')}
    </header>`;
  const body = `<section class="chat-panel" aria-label="${label('chat_title')}" data-read-label="${label('read_receipt_read')}" data-sent-label="${label('read_receipt_sent')}">
    ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}
    <div class="thread chat-thread" role="log" aria-label="${label('chat_title')}" tabindex="0">${rows || emptyState('chat', t(code, 'chat_empty'))}</div>
    <form class="chat-composer" method="post" action="/web/chat">
      ${csrfField(csrf)}
      <label class="chat-visually-hidden" for="text">${label('chat_new')}</label>
      <textarea id="text" name="text" rows="1" required maxlength="2000" autocomplete="off" dir="auto"
                placeholder="${label('chat_compose_hint')}"></textarea>
      <button type="button" class="chat-mic" id="chat-mic" aria-label="${label('chat_voice')}" title="${label('chat_voice')}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/></svg></button>
      <button type="submit" aria-label="${label('send')}" title="${label('send')}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l16 8-16 8 3-8-3-8zM7 12h13"/></svg></button>
    </form>
    </section>
    ${nonce ? `<script nonce="${escapeHtml(nonce)}">
      // تحديث علامات القراءة كل ٤ ثواني من غير ما الصفحة تترفّرش.
      (function () {
        const panel = document.querySelector('.chat-panel');
        const thread = panel.querySelector('.chat-thread');
        thread.scrollTop = thread.scrollHeight;
        async function tick() {
          try {
            const res = await fetch('/web/chat/state', { headers: { accept: 'application/json' } });
            if (!res.ok) return;
            const data = await res.json();
            for (const item of data.messages || []) {
              const el = document.querySelector('.ticks[data-msg="' + item.id + '"]');
              if (!el) continue;
              const read = item.read ? '1' : '0';
              if (el.dataset.read === read) continue;
              el.dataset.read = read;
              el.textContent = item.read ? '✓✓' : '✓';
              el.classList.toggle('read', Boolean(item.read));
              const label = item.read ? panel.dataset.readLabel : panel.dataset.sentLabel;
              el.setAttribute('aria-label', label);
              el.title = label;
            }
          } catch (e) {}
        }
        setInterval(tick, 4000);
      })();

      // زرار الميكروفون: بيسجل فويس ويبعته لرفيق، والرد بيظهر في نفس المحادثة.
      (function () {
        const mic = document.getElementById('chat-mic');
        const form = document.querySelector('.chat-composer');
        const csrf = form ? form.querySelector('input[name="csrf"]').value : '';
        if (!mic || !navigator.mediaDevices || !window.MediaRecorder) { if (mic) mic.hidden = true; return; }
        let recorder = null;
        let chunks = [];
        let busy = false;
        mic.addEventListener('click', async () => {
          if (busy) return;
          if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            chunks = [];
            recorder = new MediaRecorder(stream);
            recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
            recorder.onstop = async () => {
              stream.getTracks().forEach((t) => t.stop());
              mic.classList.remove('recording');
              busy = true;
              try {
                const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
                const buf = await blob.arrayBuffer();
                let binary = '';
                const bytes = new Uint8Array(buf);
                for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
                const body = new URLSearchParams({ csrf, audio: btoa(binary), mime: blob.type });
                const res = await fetch('/web/chat/voice', { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.ok) alert(data.error === 'empty transcript' ? 'مسجلتش كلام واضح، جرب تاني.' : 'مش قادر أبعت الفويس دلوقتي.');
                else location.reload();
              } catch (e) {
                alert('حصلت مشكلة في إرسال الفويس.');
              } finally {
                busy = false;
              }
            };
            recorder.start();
            mic.classList.add('recording');
          } catch (e) {
            alert('محتاج إذن الميكروفون عشان تبعت فويس.');
          }
        });
      })();
    </script>` : ''}`;
  return page({ title: t(code, 'chat_title'), user, body, active: '/web/chat', theme, lang: code, header });
}

export function notesPage({ user, notes, csrf, theme = 'light', lang = 'ar' }) {
  const code = normalizeLang(lang);
  const items = notes
    .map(
      (note) => `<article class="item">
        <header><h2>${escapeHtml(note.title)}</h2><span class="badge">#${escapeHtml(note.id)}</span></header>
        <pre>${escapeHtml(note.body)}</pre>
        <div class="actions">
          <form method="post" action="/web/notes/edit">
            ${csrfField(csrf)}
            <input type="hidden" name="id" value="${escapeHtml(note.id)}">
            <input name="title" value="${escapeHtml(note.title)}" aria-label="${escapeHtml(t(code, 'note_title'))}" required>
            <input name="body" value="${escapeHtml(note.body)}" aria-label="${escapeHtml(t(code, 'note_body'))}" required>
            <button class="small" type="submit">${escapeHtml(t(code, 'note_save'))}</button>
          </form>
          <form method="post" action="/web/notes/delete">
            ${csrfField(csrf)}
            <input type="hidden" name="id" value="${escapeHtml(note.id)}">
            <input type="hidden" name="confirm" value="yes">
            <button class="danger small" type="submit">${escapeHtml(t(code, 'note_delete'))}</button>
          </form>
        </div>
      </article>`,
    )
    .join('');
  const body = `<h1>${escapeHtml(t(code, 'notes_title'))}</h1>
    <div class="list">${items || emptyState('notes', t(code, 'notes_empty'))}</div>
    <div class="card" style="margin-top:var(--s-5)">
      <h2>${escapeHtml(t(code, 'notes_new'))}</h2>
      <form method="post" action="/web/notes/new">
        ${csrfField(csrf)}
        <label for="title">${escapeHtml(t(code, 'note_title'))}</label>
        <input id="title" name="title" required>
        <label for="body">${escapeHtml(t(code, 'note_body'))}</label>
        <textarea id="body" name="body" required></textarea>
        <button type="submit">${escapeHtml(t(code, 'note_add'))}</button>
      </form>
    </div>`;
  return page({ title: t(code, 'notes_title'), user, body, active: '/web/notes', theme, lang: code });
}

export function remindersPage({ user, reminders, csrf, theme = 'light', lang = 'ar' }) {
  const code = normalizeLang(lang);
  const items = reminders
    .map(
      (row) => `<article class="item">
        <header><p style="margin:0">${escapeHtml(row.text)}</p><span class="badge">#${escapeHtml(row.id)}</span></header>
        <p class="note">${escapeHtml(row.due_at_local)}</p>
        <div class="actions">
          <form method="post" action="/web/reminders/cancel">
            ${csrfField(csrf)}
            <input type="hidden" name="id" value="${escapeHtml(row.id)}">
            <input type="hidden" name="confirm" value="yes">
            <button class="danger small" type="submit">${escapeHtml(t(code, 'reminder_cancel'))}</button>
          </form>
        </div>
      </article>`,
    )
    .join('');
  const body = `<h1>${escapeHtml(t(code, 'reminders_title'))}</h1>
    <div class="list">${items || emptyState('reminders', t(code, 'reminders_empty'))}</div>
    <div class="card" style="margin-top:var(--s-5)">
      <h2>${escapeHtml(t(code, 'reminder_new'))}</h2>
      <form method="post" action="/web/reminders/new">
        ${csrfField(csrf)}
        <label for="text">${escapeHtml(t(code, 'reminder_text'))}</label>
        <input id="text" name="text" required>
        <label for="when">${escapeHtml(t(code, 'reminder_when'))}</label>
        <input id="when" name="when" required>
        <button type="submit">${escapeHtml(t(code, 'reminder_add'))}</button>
      </form>
    </div>`;
  return page({ title: t(code, 'reminders_title'), user, body, active: '/web/reminders', theme, lang: code });
}

export function expensesPage({ user, report, pending, csrf, theme = 'light', lang = 'ar' }) {
  const code = normalizeLang(lang);
  const rows = pending
    .map(
      (row) => `<article class="item">
        <header>
          <p style="margin:0">${escapeHtml(row.amount)} ${escapeHtml(row.currency)} — ${escapeHtml(row.category)}${
            row.note ? ` (${escapeHtml(row.note)})` : ''
          }</p>
          <span class="badge warn">${escapeHtml(t(code, 'expenses_pending'))}</span>
        </header>
        <div class="actions">
          <form method="post" action="/web/expenses/confirm">
            ${csrfField(csrf)}
            <input type="hidden" name="id" value="${escapeHtml(row.id)}">
            <button class="small" type="submit">${escapeHtml(t(code, 'confirm'))}</button>
          </form>
        </div>
      </article>`,
    )
    .join('');
  const body = `<h1>${escapeHtml(t(code, 'expenses_title'))}</h1>
    <div class="grid-stats">
      <div class="stat"><div class="label">${escapeHtml(t(code, 'expenses_total'))}</div><div class="value">${escapeHtml(report.total)}</div></div>
      <div class="stat"><div class="label">${escapeHtml(t(code, 'expenses_month'))}</div><div class="value">${escapeHtml(report.month)}</div></div>
    </div>
    <div class="card" style="margin-top:var(--s-4)"><pre>${escapeHtml(report.text || '')}</pre></div>
    <h2>${escapeHtml(t(code, 'expenses_pending'))}</h2>
    <div class="list">${rows || emptyState('expenses', t(code, 'expenses_empty'))}</div>`;
  return page({ title: t(code, 'expenses_title'), user, body, active: '/web/expenses', theme, lang: code });
}

export function statusPage({ user, status, theme = 'light', lang = 'ar' }) {
  const code = normalizeLang(lang);
  const tr = key => escapeHtml(t(code, `status_${key}`));
  const { chatModel, providers, database, memory, voice, activity } = status;
  const statuses = {
    ready: ['ok', '✓'], recorded: ['ok', '✓'], configured: ['', '●'], unknown: ['', '?'],
    paused: ['warn', 'Ⅱ'], degraded: ['warn', '!'], down: ['error', '×'],
    unavailable: ['error', '×'], disabled: ['', '○'], none: ['', '○'],
  };
  const badge = key => {
    const [color, icon] = statuses[key] || statuses.unknown;
    return `<span class="badge status-badge ${color}"><span aria-hidden="true">${icon}</span>${tr(key)}</span>`;
  };
  const card = (key, icon, content) => `<section class="item status-card">
    <h2 class="status-title"><span class="status-icon" aria-hidden="true">${icon}</span>${tr(key)}</h2>
    ${content}</section>`;
  const date = value => {
    const instant = new Date(value);
    if (!value || !Number.isFinite(instant.getTime())) return '';
    const locale = code === 'ar' ? 'ar-EG' : 'en-GB';
    return escapeHtml(instant.toLocaleString(locale, { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }));
  };
  const model = chatModel.provider ? `<p><bdi>${escapeHtml([chatModel.model, chatModel.provider].filter(Boolean).join(' · '))}</bdi></p>` : '';
  const providerList = providers.length ? `<ul class="status-providers">${providers.map(p =>
    `<li><bdi>${escapeHtml(p.name)}</bdi>${badge(p.state)}</li>`).join('')}</ul>` : `<p class="note">${tr('no_providers')}</p>`;
  const lag = database.latencyMs == null ? '' : `<p class="note">${tr('latency')}: <bdi>${escapeHtml(database.latencyMs)} ${tr('ms')}</bdi></p>`;
  const voiceDate = date(voice.checkedAt);
  const voiceModel = voice.model ? `<p><bdi>${escapeHtml(voice.model)}</bdi></p>` : '';
  const cards = [
    card('model', '✦', `${badge(chatModel.state)}${model}<p class="note">${tr('model_note')}</p>`),
    card('providers', '⇄', providerList),
    card('db', '▤', `${badge(database.state)}${lag}`),
    card('memory', '◈', `${badge(memory.state)}<p class="note">${tr('memory_note')}</p>`),
    card('voice', '♫', `${badge(voice.state)}${voiceModel}${voiceDate ? `<p class="note">${tr('voice_note')}: <bdi>${voiceDate}</bdi></p>` : ''}`),
    card('activity', '◷', `${badge(activity.at ? 'recorded' : activity.known ? 'none' : 'unknown')}<p>${date(activity.at)}</p><p class="note">${tr('activity_note')}</p>`),
  ];
  const technical = user?.role === 'owner'
    ? `<details class="card status-technical"><summary>${tr('tech')}</summary><pre dir="ltr">${escapeHtml(JSON.stringify(status, null, 2))}</pre></details>`
    : '';
  const body = `<h1>${tr('title')}</h1><p class="note">${tr('intro')}</p><div class="status-grid">${cards.join('')}</div>${technical}`;
  return page({ title: t(code, 'status_title'), user, body, active: '/web/status', theme, lang: code });
}

export function adminPage({ user, members, usage, errors, csrf, tts = null, recent = [], improvements = [], providerEvents = [], monjaz = null, newsScan = null, theme = 'light', lang = 'ar' }) {
  const code = normalizeLang(lang);
  const ttsLine = tts
    ? `<p><span class="badge ${tts.ffmpeg ? 'ok' : 'warn'}">ffmpeg ${tts.ffmpeg ? '✓' : '✕'}</span>
       ${tts.model ? `<span class="badge">${escapeHtml(tts.model)}</span>` : ''}
       ${tts.synthesis ? `<span class="badge ok">${escapeHtml(tts.seconds)}s · ${escapeHtml(tts.rate)}Hz · ${escapeHtml(tts.channels)}ch</span>` : ''}
       ${tts.error ? `<span class="badge warn">${escapeHtml(tts.error)}</span>` : ''}</p>`
    : `<p class="note">${escapeHtml(t(code, 'voice_unchecked'))}</p>`;
  const ttsForm = `<form class="inline" method="post" action="/web/admin/tts-test">
      ${csrfField(csrf)}
      <button class="small" type="submit">${escapeHtml(t(code, 'voice_test'))}</button>
    </form>`;

  // آخر قراءة لمصادر الأخبار: لو المصدر وقف، الخط ده هو اللي بيبان المشكلة
  // بدل ما نفتكر إن مفيش أخبار لأن مفيش خبر عدّى الفلتر.
  const scanLine = (() => {
    const ar = code !== 'en';
    if (!newsScan || !newsScan.at) {
      return `<p class="note">${escapeHtml(ar ? 'مفيش قراءة أخبار متسجلة لسه.' : 'No news scan recorded yet.')}</p>`;
    }
    const when = new Date(newsScan.at);
    const mins = Math.round((Date.now() - when.getTime()) / 60000);
    const stale = !Number.isFinite(mins) || mins > 120;
    const stamp = Number.isNaN(when.getTime())
      ? String(newsScan.at)
      : when.toLocaleString('en-GB', { timeZone: 'Africa/Cairo' });
    const ago = !Number.isFinite(mins)
      ? ''
      : ar ? `قبل ${mins} دقيقة` : `${mins} min ago`;
    const parts = ar
      ? `مصادر: ${newsScan.feeds ?? '؟'} · مقروء: ${newsScan.scanned ?? '؟'} · عدّى الفلتر: ${newsScan.matching ?? '؟'} · جديد: ${newsScan.fresh ?? '؟'}`
      : `feeds: ${newsScan.feeds ?? '?'} · scanned: ${newsScan.scanned ?? '?'} · matched: ${newsScan.matching ?? '?'} · new: ${newsScan.fresh ?? '?'}`;
    return `<p><span class="badge ${stale ? 'warn' : 'ok'}">${escapeHtml(stale ? (ar ? 'قراءة متأخرة' : 'scan is stale') : (ar ? 'طازة' : 'fresh'))}</span>
      <span class="badge">${escapeHtml(stamp)}</span>
      ${ago ? `<span class="badge">${escapeHtml(ago)}</span>` : ''}</p>
      <p class="note">${escapeHtml(parts)}</p>`;
  })();

  const memberRows = members
    .map(
      (row) => `<article class="item">
        <header>
          <p style="margin:0">#${escapeHtml(row.id)} ${escapeHtml(row.display_name || '')}</p>
          <span class="badge ${row.status === 'active' ? 'ok' : 'warn'}">${escapeHtml(
            t(code, row.status === 'active' ? 'status_active' : row.status === 'pending' ? 'status_pending' : row.status === 'suspended' ? 'status_suspended' : 'status_removed'),
          )}</span>
        </header>
        <p class="note">${escapeHtml(t(code, row.role === 'owner' ? 'role_owner' : 'role_member'))} · ${escapeHtml(
          row.messages_today,
        )}</p>
        <div class="actions">
          <form method="post" action="/web/admin/member">
            ${csrfField(csrf)}
            <input type="hidden" name="id" value="${escapeHtml(row.id)}">
            <input type="hidden" name="status" value="${row.status === 'active' ? 'suspended' : 'active'}">
            <button class="${row.status === 'active' ? 'danger' : ''} small" type="submit">${escapeHtml(
              t(code, row.status === 'active' ? 'suspend' : row.status === 'pending' ? 'approve' : 'restore'),
            )}</button>
          </form>
        </div>
      </article>`,
    )
    .join('');

  const usageRows = usage
    .map(
      (row) => `<tr><td>${escapeHtml(row.display_name || `#${row.id}`)}</td><td>${escapeHtml(row.messages)}</td>
        <td>${escapeHtml(row.searches)}</td><td>${escapeHtml(row.images)}</td>
        <td>${escapeHtml(row.videos)}</td><td>${escapeHtml(row.errors_24h)}</td></tr>`,
    )
    .join('');

  const senderLabel = (row) => {
    if (row.role === 'assistant') return t(code, 'chat_bot');
    if (row.role === 'tool') return `${row.tool_name || ''}`;
    const name = String(row.display_name || '').trim();
    const handle = String(row.web_username || '').trim();
    if (name && handle) return `${name} (@${handle})`;
    if (name) return name;
    if (handle) return `@${handle}`;
    return row.user_id ? `${t(code, 'member_badge')} #${row.user_id}` : '—';
  };

  const kindLabel = (row) => {
    const preview = String(row.preview || '');
    if (row.kind === 'voice') return t(code, 'kind_voice');
    if (row.kind === 'photo' || preview.startsWith('📷')) return t(code, 'kind_photo');
    if (row.kind === 'file' || preview.startsWith('📎')) return t(code, 'kind_file');
    if (row.role === 'tool') return t(code, 'kind_tool');
    return t(code, 'kind_text');
  };

  const recentRows = recent
    .map((row) => {
      const when = new Date(row.created_at).toLocaleString(code === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo' });
      return `<tr><td>${escapeHtml(row.id)}</td><td>${escapeHtml(senderLabel(row))}</td>
        <td>${escapeHtml(kindLabel(row))}</td>
        <td>${escapeHtml(String(row.preview || '').slice(0, 120))}</td><td>${escapeHtml(when)}</td></tr>`;
    })
    .join('');

  // آخر تحسين لسه ينفع يرجع، عشان زرار «رجّع آخر تحسين».
  const lastRevertible = improvements.find((row) =>
    ['merged_waiting', 'deployed', 'verified'].includes(row.status),
  );
  const improveRows = improvements
    .map((row) => {
      const when = new Date(row.created_at).toLocaleString(code === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo' });
      const statusLabel = {
        verified: t(code, 'improve_verified'),
        merged_waiting: t(code, 'improve_merged'),
        deployed: t(code, 'improve_deployed'),
        reverting: t(code, 'improve_reverting'),
        reverted: t(code, 'improve_reverted'),
        pr_open: t(code, 'improve_pr'),
        closed: t(code, 'improve_closed'),
        rejected: t(code, 'improve_rejected'),
        failed: t(code, 'improve_failed'),
      }[row.status] || row.status;
      // زرار الرجوع بيظهر بس للتحسينات اللي اتنشرت ولسه ينفع ترجع.
      const canRevert = ['merged_waiting', 'deployed', 'verified'].includes(row.status);
      const revertCell = canRevert
        ? `<form method="post" action="/web/admin/revert">
             ${csrfField(csrf)}
             <input type="hidden" name="id" value="${escapeHtml(row.id)}">
             <button class="ghost small" type="submit">${escapeHtml(t(code, 'improve_revert_this'))}</button>
           </form>`
        : '';
      return `<tr><td>${escapeHtml(row.id)}</td><td>${escapeHtml(row.summary || '')}</td>
        <td>${escapeHtml(statusLabel)}</td><td>${escapeHtml(row.reason || '')}</td><td>${escapeHtml(when)}</td>
        <td>${revertCell}</td></tr>`;
    })
    .join('');

  // أحداث المزوّدين: مين فشل، ومين اتبدّل مكانه.
  const providerRows = providerEvents
    .map((row) => {
      const when = new Date(row.created_at).toLocaleString(code === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo' });
      return `<tr><td>${escapeHtml(when)}</td><td>${escapeHtml(row.provider)}</td>
        <td>${escapeHtml(row.kind)}</td><td>${escapeHtml(String(row.error || '').slice(0, 120))}</td></tr>`;
    })
    .join('');

  const errorRows = errors
    .map((row) => `<li><b>${escapeHtml(row.source)}</b>: ${escapeHtml(String(row.message).slice(0, 160))}</li>`)
    .join('');

  const body = `<h1>${escapeHtml(t(code, 'admin_title'))}</h1>
    <h2>${escapeHtml(t(code, 'voice_health'))}</h2>
    <div class="card">${ttsLine}${ttsForm}</div>
    <h2>${escapeHtml(code === 'en' ? 'News scan' : 'قراءة الأخبار')}</h2>
    <div class="card">${scanLine}</div>
    <h2>${escapeHtml(t(code, 'members'))}</h2>
    <div class="list">${memberRows || emptyState('members', t(code, 'members_empty'))}</div>
    <h2>${escapeHtml(t(code, 'usage_heading'))}</h2>
    <div class="card">
      ${
        usageRows
          ? `<div class="table-wrap"><table><thead><tr><th>${escapeHtml(t(code, 'th_user'))}</th><th>${escapeHtml(t(code, 'th_messages'))}</th><th>${escapeHtml(t(code, 'th_searches'))}</th><th>${escapeHtml(t(code, 'th_images'))}</th><th>${escapeHtml(t(code, 'th_videos'))}</th><th>${escapeHtml(t(code, 'th_errors'))}</th></tr></thead><tbody>${usageRows}</tbody></table></div>`
          : `<p class="note">${escapeHtml(t(code, 'usage_empty'))}</p>`
      }
    </div>
    <h2>${escapeHtml(t(code, 'recent_messages'))}</h2>
    <div class="card">
      ${
        recentRows
          ? `<div class="table-wrap"><table><thead><tr><th>${escapeHtml(t(code, 'th_id'))}</th><th>${escapeHtml(t(code, 'th_from'))}</th><th>${escapeHtml(t(code, 'th_kind'))}</th><th>${escapeHtml(t(code, 'th_text'))}</th><th>${escapeHtml(t(code, 'th_time'))}</th></tr></thead><tbody>${recentRows}</tbody></table></div>`
          : `<p class="note">${escapeHtml(t(code, 'recent_empty'))}</p>`
      }
    </div>
    <h2>${escapeHtml(code === 'en' ? 'Monjaz' : 'منجز')}</h2>
    <div class="card">
      ${
        monjaz && monjaz.length
          ? `<div class="table-wrap"><table><thead><tr><th>${escapeHtml(code === 'en' ? 'Task' : 'التاسك')}</th><th>${escapeHtml(code === 'en' ? 'Project' : 'المشروع')}</th><th>${escapeHtml(code === 'en' ? 'Progress' : 'الإنجاز')}</th><th>${escapeHtml(code === 'en' ? 'Items' : 'النقط')}</th></tr></thead><tbody>${monjaz
              .map((row) => `<tr><td>${escapeHtml(row.title)}</td><td>${escapeHtml(row.project || '—')}</td><td><strong>${escapeHtml(String(row.percent))}٪</strong></td><td>${escapeHtml(String(row.done))}/${escapeHtml(String(row.total))}</td></tr>`)
              .join('')}</tbody></table></div>
             <p class="note"><a href="/web/monjaz">${escapeHtml(code === 'en' ? 'Open Monjaz to edit items' : 'افتح منجز لتعديل النقاط')}</a></p>`
          : `<p class="note">${escapeHtml(code === 'en' ? 'No Monjaz tasks yet.' : 'مفيش تاسكات في منجز لسه.')}</p>`
      }
    </div>
    <h2>${escapeHtml(t(code, 'improvements'))}</h2>
    <div class="card">
      ${
        improveRows
          ? `<div class="table-wrap"><table><thead><tr><th>${escapeHtml(t(code, 'th_id'))}</th><th>${escapeHtml(t(code, 'improve_what'))}</th><th>${escapeHtml(t(code, 'improve_status'))}</th><th>${escapeHtml(t(code, 'improve_reason'))}</th><th>${escapeHtml(t(code, 'th_time'))}</th><th></th></tr></thead><tbody>${improveRows}</tbody></table></div>`
          : `<p class="note">${escapeHtml(t(code, 'improve_empty'))}</p>`
      }
      ${
        lastRevertible
          ? `<form class="inline" method="post" action="/web/admin/revert">
               ${csrfField(csrf)}
               <button class="danger small" type="submit">${escapeHtml(t(code, 'improve_revert_last'))}</button>
             </form>
             <p class="note">${escapeHtml(t(code, 'improve_revert_hint'))}</p>`
          : ''
      }
    </div>
    <h2>${escapeHtml(t(code, 'providers'))}</h2>
    <div class="card">
      <p class="note">${escapeHtml(t(code, 'providers_note'))}</p>
      ${
        providerRows
          ? `<div class="table-wrap"><table><thead><tr><th>${escapeHtml(t(code, 'providers_when'))}</th><th>${escapeHtml(t(code, 'providers_provider'))}</th><th>${escapeHtml(t(code, 'providers_kind'))}</th><th>${escapeHtml(t(code, 'providers_error'))}</th></tr></thead><tbody>${providerRows}</tbody></table></div>`
          : `<p class="note">${escapeHtml(t(code, 'providers_empty'))}</p>`
      }
    </div>
    <h2>${escapeHtml(t(code, 'latest_errors'))}</h2>
    <div class="card">${errorRows ? `<ul>${errorRows}</ul>` : `<p class="note">${escapeHtml(t(code, 'errors_empty'))}</p>`}</div>`;
  return page({ title: t(code, 'admin_title'), user, body, active: '/web/admin', theme, lang: code });
}
// شاشة الأوتوميشن: المستخدم بيشوف اللي متظبط، يوقفه أو يمسحه من غير كلام.
export function automationsPage({ user, rows = [], csrf, theme = 'light', lang = 'ar' }) {
    const code = normalizeLang(lang);
    const L = code === 'en'
      ? { title: 'Automations', hint: 'Rafiq runs these on his own at the time you set.', empty: 'No automations yet. Ask Rafiq: every day at 8 send me today’s tasks.', pause: 'Pause', resume: 'Resume', remove: 'Delete', running: 'Running', paused: 'Paused' }
          : { title: 'الأوتوميشن', hint: 'رفيق بينفذ الحاجات دي لوحده في الميعاد اللي اتظبط.', empty: 'مفيش أوتوميشن لسه. قول لرفيق: «كل يوم ٨ الصبح ابعتلي مهام اليوم».', pause: 'وقّف', resume: 'شغّل', remove: 'امسح', running: 'شغال', paused: 'متوقف' };
    const rowsHtml = rows.map((row) => `<article class="item">
            <header>
                      <p style="margin:0">${escapeHtml(row.title)}</p>
                                <span class="badge ${row.enabled ? 'ok' : 'warn'}">${escapeHtml(row.enabled ? L.running : L.paused)}</span>
                                        </header>
                                                <p class="note" style="margin:0 0 var(--s-2)">${escapeHtml(scheduleText(row, code))}</p>${row.statusLine ? `<p class="note" style="margin:0 0 var(--s-2);opacity:.75">${escapeHtml(row.statusLine)}</p>` : ''}
                                                        <pre>${escapeHtml(row.message)}</pre>
                                                                <div class="actions">
                                                                          <form method="post" action="/web/automations/toggle">
                                                                                      ${csrfField(csrf)}
                                                                                                  <input type="hidden" name="id" value="${escapeHtml(row.id)}">
                                                                                                              <button class="small" type="submit">${escapeHtml(row.enabled ? L.pause : L.resume)}</button>
                                                                                                                        </form>
                                                                                                                                  <form method="post" action="/web/automations/delete">
                                                                                                                                              ${csrfField(csrf)}
                                                                                                                                                          <input type="hidden" name="id" value="${escapeHtml(row.id)}">
                                                                                                                                                                      <button class="small ghost" type="submit">${escapeHtml(L.remove)}</button>
                                                                                                                                                                                </form>
                                                                                                                                                                                        </div>
                                                                                                                                                                                              </article>`).join('');  const body = `<h1>${escapeHtml(L.title)}</h1>
                                                                                                                                                                                                  <p class="note">${escapeHtml(L.hint)}</p>
                                                                                                                                                                                                      <div class="list" style="margin-top:var(--s-4)">${rowsHtml || emptyState('automations', L.empty)}</div>`;
    return page({ title: L.title, user, body, active: '/web/automations', theme, lang: code });
}

function scheduleText(row, code) {
    const days = code === 'en'
      ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
          : ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
    if (row.trigger === 'keyword') return code === 'en' ? `when you write «${row.keyword || ''}»` : `لما تكتب «${row.keyword || ''}»`; if (row.trigger === 'expense') return code === 'en' ? 'when you log an expense' : 'لما تسجل مصروف'; if (row.every === 'weekly') {
          return code === 'en' ? `Every ${days[Number(row.weekday) || 0]} at ${row.at_time}` : `كل ${days[Number(row.weekday) || 0]} الساعة ${row.at_time}`;
    }
    return code === 'en' ? `Every day at ${row.at_time}` : `كل يوم الساعة ${row.at_time}`;
}
