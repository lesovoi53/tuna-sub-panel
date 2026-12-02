import type { GlobalSettings, LinkRow, RoutingLinkRow, SettingRow, UserRow } from './types';
import { buildClashYamlFromUris, buildSingboxFromUris } from './utils/converters';
import { decodeBase64Utf8, encodeBase64Utf8 } from './utils/crypto';

export type SubscriptionFormat =
  | 'auto'
  | 'raw'
  | 'base64'
  | 'xray'
  | 'json'
  | 'singbox'
  | 'clash';

export const DEFAULT_SETTINGS: GlobalSettings = {
  default_profile_title: 'VPN Subscription',
  update_interval_hours: '12',
  support_url: '',
  web_page_url: '',
  announce: '',
  expired_behavior: 'http_403',
  routing_position: 'after',
};

export async function loadGlobalSettings(db: D1Database): Promise<GlobalSettings> {
  const { results } = await db
    .prepare('SELECT key, value FROM settings')
    .all<SettingRow>();

  const merged: GlobalSettings = { ...DEFAULT_SETTINGS };
  for (const row of results) {
    switch (row.key) {
      case 'default_profile_title':
        merged.default_profile_title = row.value;
        break;
      case 'update_interval_hours':
        merged.update_interval_hours = row.value;
        break;
      case 'support_url':
        merged.support_url = row.value;
        break;
      case 'web_page_url':
        merged.web_page_url = row.value;
        break;
      case 'announce':
        merged.announce = row.value;
        break;
      case 'expired_behavior':
        if (row.value === 'http_403' || row.value === 'empty') {
          merged.expired_behavior = row.value;
        }
        break;
      case 'routing_position':
        if (row.value === 'after' || row.value === 'before') {
          merged.routing_position = row.value;
        }
        break;
    }
  }
  return merged;
}

export function resolveEffectiveAnnounce(
  user: UserRow,
  settings: GlobalSettings,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const personal = user.announce?.trim();
  if (personal) {
    return personal;
  }

  if (
    user.is_active === 1 &&
    user.expires_at !== null &&
    user.expires_at > nowSeconds &&
    user.expires_at - nowSeconds <= 3 * 86400
  ) {
    const daysLeft = Math.max(1, Math.ceil((user.expires_at - nowSeconds) / 86400));
    const dateStr = new Date(user.expires_at * 1000).toLocaleDateString('ru-RU');
    return `Подписка истекает через ${daysLeft} дн. (${dateStr}). Не забудьте продлить.`;
  }

  return settings.announce.trim();
}

export function buildSubscriptionHeaders(
  user: UserRow,
  settings: GlobalSettings,
  nowSeconds = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache',
  };

  const rawTitle =
    user.profile_title?.trim() ||
    settings.default_profile_title.trim() ||
    user.name.trim();

  if (rawTitle) {
    headers['Profile-Title'] = `base64:${encodeBase64Utf8(rawTitle)}`;
  }

  const intervalNum = Number.parseInt(settings.update_interval_hours, 10);
  if (Number.isFinite(intervalNum) && intervalNum > 0) {
    headers['Profile-Update-Interval'] = String(intervalNum);
  }

  const hasExpire = user.expires_at !== null && user.expires_at > 0;
  const hasTraffic = user.traffic_limit_gb !== null && user.traffic_limit_gb > 0;
  if (hasExpire || hasTraffic) {
    const totalBytes = hasTraffic
      ? user.traffic_limit_gb! * 1024 * 1024 * 1024
      : 0;
    const expireTs = hasExpire ? user.expires_at! : 0;
    headers['Subscription-Userinfo'] =
      `upload=0; download=0; total=${totalBytes}; expire=${expireTs}`;
  }

  if (settings.support_url.trim()) {
    headers['Support-Url'] = settings.support_url.trim();
  }
  if (settings.web_page_url.trim()) {
    headers['Profile-Web-Page-Url'] = settings.web_page_url.trim();
  }
  const effectiveAnnounce = resolveEffectiveAnnounce(user, settings, nowSeconds);
  if (effectiveAnnounce) {
    headers['Announce'] = `base64:${encodeBase64Utf8(effectiveAnnounce)}`;
  }

  return headers;
}

type SubscriptionEntry = Pick<LinkRow, 'url' | 'scheme' | 'is_active'>;

function tryExtractSingboxObjects(entries: SubscriptionEntry[]): unknown[] {
  const out: unknown[] = [];
  for (const entry of entries) {
    if (entry.scheme !== 'singbox-json') continue;
    try {
      out.push(JSON.parse(entry.url));
    } catch {
      // ignore invalid JSON
    }
  }
  return out;
}

function tryExtractXrayObjects(entries: SubscriptionEntry[]): unknown[] {
  const out: unknown[] = [];
  for (const entry of entries) {
    const trimmed = entry.url.trim();
    if (entry.scheme === 'xray-json') {
      try {
        out.push(JSON.parse(trimmed));
      } catch {
        // ignore invalid JSON
      }
      continue;
    }
    if (trimmed.startsWith('rawline://add/')) {
      const payload = trimmed.slice('rawline://add/'.length).split('#')[0] ?? '';
      try {
        const wrapper = JSON.parse(decodeBase64Utf8(payload)) as Record<string, unknown>;
        if (wrapper.subtype === 'xrayfullconfig' && typeof wrapper.config === 'string') {
          out.push(JSON.parse(wrapper.config));
        }
      } catch {
        // ignore non-xrayfullconfig rawline
      }
    }
  }
  return out;
}

function isSingboxUserAgent(userAgent: string): boolean {
  return /\b(sing-box|sfa|sfi|sfm)\b/i.test(userAgent);
}

function isClashUserAgent(userAgent: string): boolean {
  return /\b(clash|mihomo|flclash|stash|clash-verge|clashmeta)\b/i.test(userAgent);
}

export function isVpnClientUserAgent(userAgent: string): boolean {
  if (!userAgent) return false;
  return /(happ|v2ray|sing-box|sfa|sfi|sfm|clash|mihomo|flclash|stash|hiddify|nekobox|nekoray|shadowrocket|streisand|karing|curl|wget|python|go-http|okhttp)/i.test(
    userAgent,
  );
}

export function buildSubscriptionResponse(
  user: UserRow,
  links: LinkRow[],
  settings: GlobalSettings,
  format: SubscriptionFormat,
  nowSeconds = Math.floor(Date.now() / 1000),
  routingLinks: RoutingLinkRow[] = [],
  userAgent = '',
): Response {
  const headers = buildSubscriptionHeaders(user, settings, nowSeconds);
  const isDisabled = user.is_active !== 1;
  const isExpired = user.expires_at !== null && user.expires_at <= nowSeconds;

  if (isDisabled || isExpired) {
    if (settings.expired_behavior === 'empty') {
      return new Response('', { status: 200, headers });
    }
    const reason = isDisabled ? 'Subscription disabled' : 'Subscription expired';
    return new Response(reason, { status: 403, headers });
  }

  const activeUserEntries = links.filter(
    (link) => link.is_active === 1 && link.url.trim().length > 0,
  );
  const activeRoutingEntries = routingLinks.filter(
    (link) => link.is_active === 1 && link.url.trim().length > 0,
  );

  const orderedEntries: SubscriptionEntry[] =
    settings.routing_position === 'before'
      ? [...activeRoutingEntries, ...activeUserEntries]
      : [...activeUserEntries, ...activeRoutingEntries];

  const singboxObjects = tryExtractSingboxObjects(orderedEntries);
  const allSingbox =
    orderedEntries.length > 0 && orderedEntries.every((e) => e.scheme === 'singbox-json');
  const allXrayJson =
    orderedEntries.length > 0 && orderedEntries.every((e) => e.scheme === 'xray-json');

  // 1. Sing-box JSON (ручной singbox-json или автоконвертация из URI)
  if (
    format === 'singbox' ||
    (format === 'auto' && isSingboxUserAgent(userAgent)) ||
    (format === 'auto' && allSingbox && singboxObjects.length > 0)
  ) {
    const jsonHeaders = {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (singboxObjects.length > 0) {
      return new Response(JSON.stringify(singboxObjects[0], null, 2), {
        status: 200,
        headers: jsonHeaders,
      });
    }
    const autoSingbox = buildSingboxFromUris(orderedEntries.map((e) => e.url));
    if (!autoSingbox) {
      return new Response('No sing-box JSON profile or convertible URIs found', {
        status: 404,
        headers,
      });
    }
    return new Response(JSON.stringify(autoSingbox, null, 2), {
      status: 200,
      headers: jsonHeaders,
    });
  }

  // 2. Clash / Mihomo YAML (автоконвертация из URI)
  if (format === 'clash' || (format === 'auto' && isClashUserAgent(userAgent))) {
    const yaml = buildClashYamlFromUris(orderedEntries.map((e) => e.url));
    if (!yaml) {
      return new Response('No Clash-compatible URIs found', { status: 404, headers });
    }
    return new Response(yaml, {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': 'text/yaml; charset=utf-8',
      },
    });
  }

  // 3. Явный ?format=xray / ?format=json или подписка состоит целиком из xray-json
  if (format === 'xray' || format === 'json' || (format === 'auto' && allXrayJson)) {
    const xrayObjects = tryExtractXrayObjects(orderedEntries);
    if (xrayObjects.length === 0) {
      return new Response('No Xray JSON profile found', { status: 404, headers });
    }
    const jsonHeaders = {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
    };
    const payload = xrayObjects.length === 1 ? xrayObjects[0] : xrayObjects;
    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: jsonHeaders,
    });
  }

  // 4. Обычный plain-text или base64 список
  const lineEntries =
    format === 'auto'
      ? orderedEntries.filter((e) => e.scheme !== 'singbox-json')
      : orderedEntries;

  const plainBody = lineEntries.map((entry) => entry.url.trim()).join('\n');
  const body = format === 'base64' ? encodeBase64Utf8(plainBody) : plainBody;

  return new Response(body, { status: 200, headers });
}
