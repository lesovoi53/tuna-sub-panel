import type { Context } from 'hono';
import {
  buildSubscriptionResponse,
  isVpnClientUserAgent,
  loadGlobalSettings,
  type SubscriptionFormat,
} from '../subscription';
import { renderSubscriptionHtmlPage } from '../subscription-html';
import type { Env, LinkRow, RoutingLinkRow, UserRow } from '../types';
import { isValidTokenFormat } from '../utils/links';

function parseSubscriptionFormat(raw: string | undefined): SubscriptionFormat {
  switch ((raw ?? '').toLowerCase()) {
    case 'base64':
      return 'base64';
    case 'raw':
      return 'raw';
    case 'xray':
    case 'xray-json':
      return 'xray';
    case 'json':
      return 'json';
    case 'singbox':
    case 'sing-box':
    case 'singbox-json':
      return 'singbox';
    case 'clash':
    case 'yaml':
    case 'mihomo':
      return 'clash';
    default:
      return 'auto';
  }
}

export async function handleSubscriptionRequest(
  c: Context<{ Bindings: Env }>,
  token: string,
): Promise<Response> {
  if (!isValidTokenFormat(token)) {
    return c.text('Not found', 404, {
      'Cache-Control': 'no-store',
    });
  }

  const user = await c.env.DB.prepare('SELECT * FROM users WHERE token = ?')
    .bind(token)
    .first<UserRow>();

  if (!user) {
    return c.text('Not found', 404, {
      'Cache-Control': 'no-store',
    });
  }

  const [linksResult, routingResult, settings] = await Promise.all([
    c.env.DB.prepare(
      'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
    )
      .bind(user.id)
      .all<LinkRow>(),
    c.env.DB.prepare(
      'SELECT * FROM routing_links ORDER BY sort_order ASC, id ASC',
    ).all<RoutingLinkRow>(),
    loadGlobalSettings(c.env.DB),
  ]);

  const rawFormat = c.req.query('format');
  const format = parseSubscriptionFormat(rawFormat);
  const userAgent = (c.req.header('User-Agent') ?? '').trim();
  const acceptHeader = (c.req.header('Accept') ?? '').toLowerCase();
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (
    !rawFormat &&
    acceptHeader.includes('text/html') &&
    !isVpnClientUserAgent(userAgent)
  ) {
    const activeUser = linksResult.results
      .filter((l) => l.is_active === 1 && l.url.trim().length > 0)
      .map((l) => ({ url: l.url.trim(), label: l.label, scheme: l.scheme }));
    const activeRouting = routingResult.results
      .filter((l) => l.is_active === 1 && l.url.trim().length > 0)
      .map((l) => ({ url: l.url.trim(), label: l.label, scheme: l.scheme }));
    const orderedProfiles =
      settings.routing_position === 'before'
        ? [...activeRouting, ...activeUser]
        : [...activeUser, ...activeRouting];
    return renderSubscriptionHtmlPage(
      user,
      settings,
      c.req.url,
      orderedProfiles,
      nowSeconds,
    );
  }

  const isPreview = c.req.query('preview') === '1';
  const isAvailable =
    user.is_active === 1 && (user.expires_at === null || user.expires_at > nowSeconds);

  if (isAvailable && !isPreview && c.req.method.toUpperCase() === 'GET') {
    const hwid = (c.req.header('X-Hwid') ?? '').trim().slice(0, 128);
    const deviceOs = (
      c.req.header('X-Device-Os') ||
      c.req.header('X-Device-Model') ||
      ''
    )
      .trim()
      .slice(0, 100);
    const cfCountry = (
      (c.req.raw as Request & { cf?: { country?: string } }).cf?.country ??
      c.req.header('CF-IPCountry') ??
      ''
    )
      .trim()
      .slice(0, 16);
    const clippedUa = userAgent.slice(0, 200);

    if (hwid) {
      const existingDevice = await c.env.DB.prepare(
        'SELECT id FROM user_devices WHERE user_id = ? AND hwid = ?',
      )
        .bind(user.id, hwid)
        .first<{ id: number }>();

      if (!existingDevice && user.max_devices !== null && user.max_devices > 0) {
        const countRow = await c.env.DB.prepare(
          'SELECT COUNT(*) AS cnt FROM user_devices WHERE user_id = ?',
        )
          .bind(user.id)
          .first<{ cnt: number }>();
        const currentCount = countRow?.cnt ?? 0;
        if (currentCount >= user.max_devices) {
          return c.text(
            `Device limit exceeded (${currentCount}/${user.max_devices})`,
            403,
            { 'Cache-Control': 'no-store' },
          );
        }
      }

      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO user_devices (user_id, hwid, user_agent, device_os, country, first_seen_at, last_seen_at, fetch_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)
           ON CONFLICT(user_id, hwid) DO UPDATE SET
             user_agent = CASE WHEN excluded.user_agent != '' THEN excluded.user_agent ELSE user_devices.user_agent END,
             device_os = CASE WHEN excluded.device_os != '' THEN excluded.device_os ELSE user_devices.device_os END,
             country = CASE WHEN excluded.country != '' THEN excluded.country ELSE user_devices.country END,
             last_seen_at = excluded.last_seen_at,
             fetch_count = user_devices.fetch_count + 1`,
        ).bind(user.id, hwid, clippedUa, deviceOs, cfCountry, nowSeconds, nowSeconds),
        c.env.DB.prepare(
          `UPDATE users
           SET last_fetched_at = ?, fetch_count = fetch_count + 1, last_user_agent = ?, last_country = ?
           WHERE id = ?`,
        ).bind(nowSeconds, clippedUa, cfCountry, user.id),
      ]);
    } else {
      await c.env.DB.prepare(
        `UPDATE users
         SET last_fetched_at = ?, fetch_count = fetch_count + 1, last_user_agent = ?, last_country = ?
         WHERE id = ?`,
      )
        .bind(nowSeconds, clippedUa, cfCountry, user.id)
        .run();
    }
  }

  return buildSubscriptionResponse(
    user,
    linksResult.results,
    settings,
    format,
    nowSeconds,
    routingResult.results,
    userAgent,
  );
}
