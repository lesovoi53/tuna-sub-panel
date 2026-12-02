import { renderSVG } from 'uqr';
import { resolveEffectiveAnnounce } from './subscription';
import type { GlobalSettings, UserRow } from './types';

export interface HtmlProfileItem {
  url: string;
  label: string;
  scheme: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function truncateText(text: string, maxLen = 72): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

export function renderSubscriptionHtmlPage(
  user: UserRow,
  settings: GlobalSettings,
  requestUrl: string,
  profiles: HtmlProfileItem[],
  nowSeconds = Math.floor(Date.now() / 1000),
): Response {
  const urlObj = new URL(requestUrl);
  const subUrl = `${urlObj.origin}${urlObj.pathname}`;

  const title =
    user.profile_title?.trim() ||
    settings.default_profile_title.trim() ||
    user.name.trim() ||
    'VPN Subscription';

  const isDisabled = user.is_active !== 1;
  const isExpired = user.expires_at !== null && user.expires_at <= nowSeconds;
  const isAvailable = !isDisabled && !isExpired;

  let statusLabel = 'Активна';
  let statusClass = 'badge-success';
  if (isDisabled) {
    statusLabel = 'Отключена';
    statusClass = 'badge-danger';
  } else if (isExpired) {
    statusLabel = 'Истёк срок';
    statusClass = 'badge-warning';
  }

  let expiryText = 'Бессрочно';
  if (user.expires_at !== null && user.expires_at > 0) {
    const d = new Date(user.expires_at * 1000);
    expiryText = d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const announce = resolveEffectiveAnnounce(user, settings, nowSeconds);
  const qrSvg = renderSVG(subUrl, {
    ecc: 'M',
    border: 2,
    pixelSize: 7,
    whiteColor: '#ffffff',
    blackColor: '#0f172a',
  });

  const supportUrl = settings.support_url.trim();
  const safeSupportHref =
    supportUrl && /^https?:\/\//i.test(supportUrl) ? escapeHtml(supportUrl) : '';

  const profileRowsHtml = profiles
    .map(
      (p, idx) => `
      <div class="profile-item">
        <div class="profile-item-main">
          <span class="scheme-pill">${escapeHtml(p.scheme || 'uri')}</span>
          <div class="profile-item-text">
            <div class="profile-item-label">${escapeHtml(p.label || '(без названия)')}</div>
            <div class="profile-item-uri">${escapeHtml(truncateText(p.url, 68))}</div>
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-xs" data-copy-idx="${idx}">Копировать</button>
      </div>`,
    )
    .join('');

  const rawProfileUrls = profiles.map((p) => p.url);

  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      background: #0b1120;
      color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .card {
      width: 100%;
      max-width: 560px;
      background: #161f33;
      border: 1px solid #263248;
      border-radius: 16px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-size: 21px;
      line-height: 1.3;
    }
    .muted {
      color: #94a3b8;
      font-size: 13px;
    }
    .badge {
      display: inline-flex;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }
    .badge-success { background: rgba(16,185,129,0.16); color: #6ee7b7; }
    .badge-danger { background: rgba(239,68,68,0.16); color: #fca5a5; }
    .badge-warning { background: rgba(245,158,11,0.16); color: #fcd34d; }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .meta-box {
      background: #0f172a;
      border: 1px solid #263248;
      border-radius: 10px;
      padding: 10px 12px;
    }
    .meta-label {
      font-size: 11px;
      color: #94a3b8;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .meta-val {
      font-size: 14px;
      font-weight: 600;
      margin-top: 2px;
    }
    .announce {
      background: rgba(14,165,233,0.12);
      border: 1px solid rgba(56,189,248,0.35);
      color: #bae6fd;
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 13px;
      line-height: 1.45;
    }
    .qr-wrap {
      display: flex;
      justify-content: center;
      padding: 12px;
      background: #ffffff;
      border-radius: 12px;
      width: fit-content;
      margin: 0 auto;
    }
    .qr-wrap svg {
      display: block;
      width: 196px;
      height: 196px;
    }
    .url-box {
      background: #0f172a;
      border: 1px solid #263248;
      border-radius: 10px;
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      color: #7dd3fc;
      word-break: break-all;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      text-decoration: none;
      border: 1px solid transparent;
      border-radius: 10px;
      padding: 10px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      transition: background 0.15s;
    }
    .btn-xs {
      padding: 6px 10px;
      font-size: 12px;
      border-radius: 8px;
      flex-shrink: 0;
    }
    .btn-primary { background: #0ea5e9; color: #fff; }
    .btn-primary:hover { background: #0284c7; }
    .btn-secondary { background: rgba(148,163,184,0.12); border-color: #263248; color: #f1f5f9; }
    .btn-secondary:hover { background: rgba(148,163,184,0.22); }
    .profiles-section {
      background: #0f172a;
      border: 1px solid #263248;
      border-radius: 12px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .profiles-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .profiles-head h2 {
      margin: 0;
      font-size: 14px;
    }
    .profiles-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 360px;
      overflow-y: auto;
    }
    .profile-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 10px;
      background: #161f33;
      border: 1px solid #263248;
      border-radius: 8px;
    }
    .profile-item-main {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex: 1;
    }
    .scheme-pill {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      padding: 3px 7px;
      border-radius: 999px;
      background: rgba(56,189,248,0.14);
      color: #7dd3fc;
      flex-shrink: 0;
    }
    .profile-item-text {
      min-width: 0;
      flex: 1;
    }
    .profile-item-label {
      font-size: 13px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .profile-item-uri {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      color: #94a3b8;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      color: #94a3b8;
      border-top: 1px solid #263248;
      padding-top: 12px;
    }
    .footer a { color: #7dd3fc; text-decoration: none; }
    @media (max-width: 480px) {
      .meta-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="header">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <div class="muted">Пользователь: ${escapeHtml(user.name)}</div>
      </div>
      <span class="badge ${statusClass}">${statusLabel}</span>
    </div>

    ${announce ? `<div class="announce">${escapeHtml(announce)}</div>` : ''}

    <div class="meta-grid">
      <div class="meta-box">
        <div class="meta-label">Срок действия</div>
        <div class="meta-val">${escapeHtml(expiryText)}</div>
      </div>
      <div class="meta-box">
        <div class="meta-label">Активных профилей</div>
        <div class="meta-val">${profiles.length}</div>
      </div>
    </div>

    ${
      isAvailable
        ? `
    <div class="qr-wrap" aria-label="QR-код подписки">
      ${qrSvg}
    </div>

    <div class="url-box" id="sub-url">${escapeHtml(subUrl)}</div>
    <button type="button" class="btn btn-primary" id="copy-btn">Скопировать ссылку подписки</button>

    ${
      profiles.length > 0
        ? `
    <section class="profiles-section" aria-label="Профили подписки">
      <div class="profiles-head">
        <h2>Отдельные профили (${profiles.length})</h2>
        <button type="button" class="btn btn-secondary btn-xs" id="copy-all-btn">Скопировать все</button>
      </div>
      <div class="profiles-list" id="profiles-list">
        ${profileRowsHtml}
      </div>
    </section>
    `
        : ''
    }
    `
        : `<div class="muted">Подписка сейчас недоступна. Обратитесь к администратору для продления или активации.</div>`
    }

    <div class="footer">
      <span>SubPanel</span>
      ${safeSupportHref ? `<a href="${safeSupportHref}" target="_blank" rel="noopener noreferrer">Поддержка</a>` : ''}
    </div>
  </main>

  <script id="profiles-json" type="application/json">${safeJsonForHtmlScript(rawProfileUrls)}</script>
  <script>
    async function writeClipboard(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }

    function flashButton(btn, okText, origText) {
      btn.textContent = okText;
      setTimeout(() => { btn.textContent = origText; }, 1800);
    }

    const copyBtn = document.getElementById('copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await writeClipboard(${safeJsonForHtmlScript(subUrl)});
          flashButton(copyBtn, 'Скопировано!', 'Скопировать ссылку подписки');
        } catch {
          copyBtn.textContent = 'Скопируйте ссылку вручную';
        }
      });
    }

    let profileUrls = [];
    try {
      profileUrls = JSON.parse(document.getElementById('profiles-json')?.textContent || '[]');
    } catch {}

    const copyAllBtn = document.getElementById('copy-all-btn');
    if (copyAllBtn && profileUrls.length > 0) {
      copyAllBtn.addEventListener('click', async () => {
        try {
          await writeClipboard(profileUrls.join('\\n'));
          flashButton(copyAllBtn, 'Скопировано!', 'Скопировать все');
        } catch {}
      });
    }

    const profilesList = document.getElementById('profiles-list');
    if (profilesList) {
      profilesList.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-copy-idx]');
        if (!btn) return;
        const idx = Number.parseInt(btn.getAttribute('data-copy-idx') || '-1', 10);
        const value = profileUrls[idx];
        if (!value) return;
        try {
          await writeClipboard(value);
          flashButton(btn, 'Скопировано!', 'Копировать');
        } catch {}
      });
    }
  </script>
</body>
</html>`;

  return new Response(html, {
    status: isAvailable ? 200 : 403,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    },
  });
}
