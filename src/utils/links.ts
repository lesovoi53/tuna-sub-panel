import { decodeBase64Utf8, encodeBase64Utf8 } from './crypto';

export interface ParsedLink {
  url: string;
  scheme: string;
  label: string;
}

export interface BulkParseResult {
  valid: ParsedLink[];
  invalid: Array<{ line: number; text: string; reason: string }>;
}

// Принимаем любую корректную URI-схему вида protocol://... или protocol:...
const SCHEME_REGEX = /^([a-zA-Z][a-zA-Z0-9+.-]*):(?:\/\/\S.*|\S+)$/;

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function extractHost(url: string): string {
  const withoutScheme = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const withoutFrag = withoutScheme.split('#')[0] ?? '';
  const withoutQuery = withoutFrag.split('?')[0] ?? '';
  const authority = withoutQuery.split('/')[0] ?? '';
  const atIdx = authority.lastIndexOf('@');
  return atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
}

export type JsonProfileMode =
  | 'auto'
  | 'xray-json'
  | 'singbox-json'
  | 'rawline-xray'
  | 'xray'
  | 'raw';

export type JsonBuildResult =
  | { ok: true; link: ParsedLink }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDirectRawlineEnvelope(obj: Record<string, unknown>): boolean {
  if (obj.type === 'custom' && obj.subtype === 'xrayfullconfig' && typeof obj.config === 'string') {
    return true;
  }
  return (
    typeof obj.type === 'string' &&
    ['mrtt', 'wdttplus', 'masterdns'].includes(obj.type)
  );
}

export function detectJsonProfileScheme(
  obj: Record<string, unknown>,
): 'xray-json' | 'singbox-json' {
  if ('route' in obj || 'experimental' in obj || 'endpoints' in obj) {
    return 'singbox-json';
  }
  if (
    'routing' in obj ||
    'burstObservatory' in obj ||
    'observatory' in obj ||
    'policy' in obj ||
    'fakedns' in obj
  ) {
    return 'xray-json';
  }
  if (Array.isArray(obj.outbounds)) {
    const hasSingboxOutbound = obj.outbounds.some(
      (o) => isPlainObject(o) && typeof o.type === 'string' && !('protocol' in o),
    );
    if (hasSingboxOutbound) return 'singbox-json';
    const hasXrayOutbound = obj.outbounds.some(
      (o) => isPlainObject(o) && typeof o.protocol === 'string',
    );
    if (hasXrayOutbound) return 'xray-json';
  }
  if (Array.isArray(obj.inbounds)) {
    const hasSingboxInbound = obj.inbounds.some(
      (i) => isPlainObject(i) && typeof i.type === 'string' && !('protocol' in i),
    );
    if (hasSingboxInbound) return 'singbox-json';
  }
  return 'xray-json';
}

function extractJsonLabel(
  obj: Record<string, unknown>,
  customLabel: string,
  fallback: string,
): string {
  return (
    customLabel ||
    (typeof obj.remarks === 'string' && obj.remarks.trim()) ||
    (typeof obj.name === 'string' && obj.name.trim()) ||
    (typeof obj.Name === 'string' && obj.Name.trim()) ||
    (typeof obj.tag === 'string' && obj.tag.trim()) ||
    (typeof obj.subtype === 'string' && obj.subtype.trim()) ||
    (typeof obj.type === 'string' && obj.type.trim()) ||
    fallback
  );
}

export function buildProfileFromJson(
  jsonInput: string | Record<string, unknown>,
  customLabel?: string,
  mode: JsonProfileMode = 'auto',
): JsonBuildResult {
  let parsed: unknown;
  if (typeof jsonInput === 'string') {
    const trimmed = jsonInput.trim();
    if (!trimmed) {
      return { ok: false, error: 'Вставьте JSON-конфиг профиля' };
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `Некорректный JSON: ${msg}` };
    }
  } else {
    parsed = jsonInput;
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'JSON профиля должен быть объектом { ... }' };
  }

  const trimmedLabel = customLabel?.trim() || '';

  let effectiveMode = mode;
  if (effectiveMode === 'xray') {
    effectiveMode = 'rawline-xray';
  } else if (effectiveMode === 'auto') {
    if (isDirectRawlineEnvelope(parsed)) {
      effectiveMode = 'raw';
    } else {
      effectiveMode = detectJsonProfileScheme(parsed);
    }
  }

  if (effectiveMode === 'xray-json' || effectiveMode === 'singbox-json') {
    const label = extractJsonLabel(
      parsed,
      trimmedLabel,
      effectiveMode === 'singbox-json' ? 'Sing-box JSON' : 'Xray JSON',
    );
    return {
      ok: true,
      link: {
        url: JSON.stringify(parsed),
        scheme: effectiveMode,
        label,
      },
    };
  }

  if (effectiveMode === 'rawline-xray') {
    const resolvedName = extractJsonLabel(parsed, trimmedLabel, 'Xray Config');
    const envelope = {
      config: `${JSON.stringify(parsed, null, 4)}\n`,
      name: resolvedName,
      subtype: 'xrayfullconfig',
      type: 'custom',
    };
    const b64 = encodeBase64Utf8(JSON.stringify(envelope)).replace(/=+$/, '');
    return {
      ok: true,
      link: {
        url: `rawline://add/${b64}`,
        scheme: 'rawline',
        label: resolvedName,
      },
    };
  }

  // mode === 'raw' -> direct rawline://add/<base64>
  const copy: Record<string, unknown> = { ...parsed };
  if (trimmedLabel && typeof copy.name !== 'string' && typeof copy.tag !== 'string') {
    copy.name = trimmedLabel;
  }
  const resolvedLabel = extractJsonLabel(copy, trimmedLabel, 'rawline');
  const b64 = encodeBase64Utf8(JSON.stringify(copy)).replace(/=+$/, '');
  return {
    ok: true,
    link: {
      url: `rawline://add/${b64}`,
      scheme: 'rawline',
      label: resolvedLabel,
    },
  };
}

// Обратная совместимость для существующих вызовов/тестов
export function buildRawlineFromJson(
  jsonInput: string | Record<string, unknown>,
  customLabel?: string,
  mode: JsonProfileMode = 'auto',
): JsonBuildResult {
  return buildProfileFromJson(jsonInput, customLabel, mode);
}

export function extractLinkMetadata(rawUrl: string): ParsedLink | null {
  const url = rawUrl.trim();
  if (!url) {
    return null;
  }

  if (url.startsWith('{')) {
    try {
      const parsed = JSON.parse(url);
      if (!isPlainObject(parsed)) {
        return null;
      }
      const scheme = detectJsonProfileScheme(parsed);
      const label = extractJsonLabel(
        parsed,
        '',
        scheme === 'singbox-json' ? 'Sing-box JSON' : 'Xray JSON',
      );
      return {
        url: JSON.stringify(parsed),
        scheme,
        label,
      };
    } catch {
      return null;
    }
  }

  if (/[\r\n]/.test(url)) {
    return null;
  }
  const match = SCHEME_REGEX.exec(url);
  if (!match) {
    return null;
  }
  const scheme = match[1]!.toLowerCase();
  let label = '';

  const hashIdx = url.indexOf('#');
  if (hashIdx >= 0 && hashIdx < url.length - 1) {
    label = safeDecodeURIComponent(url.slice(hashIdx + 1)).trim();
  }

  if (!label && scheme === 'rawline') {
    const prefix = 'rawline://add/';
    if (url.startsWith(prefix)) {
      const payload = url.slice(prefix.length).split('#')[0] ?? '';
      try {
        const jsonText = decodeBase64Utf8(payload);
        const parsed = JSON.parse(jsonText) as Record<string, unknown>;
        label = extractJsonLabel(parsed, '', 'rawline');
      } catch {
        label = 'rawline';
      }
    }
  }

  if (!label && scheme === 'happ') {
    const prefix = 'happ://routing/onadd/';
    if (url.startsWith(prefix)) {
      const payload = url.slice(prefix.length).split('#')[0] ?? '';
      try {
        const jsonText = decodeBase64Utf8(payload);
        const parsed = JSON.parse(jsonText) as Record<string, unknown>;
        label = extractJsonLabel(parsed, '', 'happ routing');
      } catch {
        label = 'happ routing';
      }
    }
  }

  if (!label && scheme === 'vmess') {
    const payload = url.slice('vmess://'.length).split('#')[0] ?? '';
    try {
      const parsed = JSON.parse(decodeBase64Utf8(payload)) as Record<string, unknown>;
      if (typeof parsed.ps === 'string' && parsed.ps.trim()) {
        label = parsed.ps.trim();
      } else if (typeof parsed.add === 'string' && parsed.add.trim()) {
        label = parsed.add.trim();
      }
    } catch {
      // ignore non-JSON vmess
    }
  }

  if (!label) {
    label = extractHost(url) || scheme;
  }

  return { url, scheme, label };
}

export function parseBulkLinks(input: string): BulkParseResult {
  const lines = input.split(/\r?\n/);
  const valid: ParsedLink[] = [];
  const invalid: Array<{ line: number; text: string; reason: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) {
      continue;
    }
    const parsed = extractLinkMetadata(raw);
    if (!parsed) {
      invalid.push({
        line: i + 1,
        text: raw.slice(0, 80),
        reason: 'Ожидается ссылка вида protocol://...',
      });
      continue;
    }
    valid.push(parsed);
  }

  return { valid, invalid };
}

export function parseStructuredLinks(entries: unknown): BulkParseResult | null {
  if (!Array.isArray(entries)) {
    return null;
  }
  const valid: ParsedLink[] = [];
  const invalid: Array<{ line: number; text: string; reason: string }> = [];

  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (!item || typeof item !== 'object') {
      invalid.push({
        line: i + 1,
        text: String(item ?? '').slice(0, 80),
        reason: 'Некорректный формат поля профиля',
      });
      continue;
    }

    const record = item as Record<string, unknown>;
    const rawUrl = typeof record.url === 'string' ? record.url.trim() : '';
    const customLabel = typeof record.label === 'string' ? record.label.trim() : '';

    if (!rawUrl && !customLabel) {
      continue;
    }
    if (!rawUrl) {
      invalid.push({
        line: i + 1,
        text: customLabel.slice(0, 80),
        reason: 'Укажите ссылку для этого профиля',
      });
      continue;
    }

    if (rawUrl.startsWith('{')) {
      const jsonConverted = buildRawlineFromJson(rawUrl, customLabel, 'auto');
      if (!jsonConverted.ok) {
        invalid.push({
          line: i + 1,
          text: rawUrl.slice(0, 80),
          reason: jsonConverted.error,
        });
        continue;
      }
      valid.push(jsonConverted.link);
      continue;
    }

    const parsed = extractLinkMetadata(rawUrl);
    if (!parsed) {
      invalid.push({
        line: i + 1,
        text: rawUrl.slice(0, 80),
        reason: 'Ожидается ссылка с любой URI-схемой (например protocol://...)',
      });
      continue;
    }

    if (customLabel) {
      parsed.label = customLabel;
    }
    valid.push(parsed);
  }

  return { valid, invalid };
}

export function isValidTokenFormat(token: string): boolean {
  return /^[a-zA-Z0-9_-]{8,128}$/.test(token);
}
