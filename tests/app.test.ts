import { describe, expect, it } from 'vitest';
import {
  signSessionToken,
  verifyAdminCredentials,
  verifyAdminPassword,
  verifySessionToken,
} from '../src/auth';
import {
  buildSubscriptionResponse,
  DEFAULT_SETTINGS,
  isVpnClientUserAgent,
  resolveEffectiveAnnounce,
} from '../src/subscription';
import { renderSubscriptionHtmlPage } from '../src/subscription-html';
import type { Env, LinkRow, RoutingLinkRow, UserRow } from '../src/types';
import { buildClashYamlFromUris, buildSingboxFromUris } from '../src/utils/converters';
import {
  decodeBase64Utf8,
  encodeBase64Utf8,
  generateToken,
  sha256Hex,
} from '../src/utils/crypto';
import {
  buildProfileFromJson,
  buildRawlineFromJson,
  extractLinkMetadata,
  parseBulkLinks,
  parseStructuredLinks,
} from '../src/utils/links';

describe('crypto utils', () => {
  it('generates URL-safe alphanumeric tokens of expected length', () => {
    const t1 = generateToken(20);
    const t2 = generateToken(20);
    expect(t1).toMatch(/^[a-z0-9]{20}$/);
    expect(t2).toMatch(/^[a-z0-9]{20}$/);
    expect(t1).not.toBe(t2);
  });

  it('encodes and decodes UTF-8 base64 with Cyrillic', () => {
    const original = 'германия vless — тест 🚀';
    const encoded = encodeBase64Utf8(original);
    expect(decodeBase64Utf8(encoded)).toBe(original);
  });
});

describe('link parsing', () => {
  it('extracts decoded Cyrillic fragment label and scheme', () => {
    const parsed = extractLinkMetadata(
      'vless://uuid@de.example.com:443?type=xhttp#%D0%B3%D0%B5%D1%80%D0%BC%D0%B0%D0%BD%D0%B8%D1%8F%20vless',
    );
    expect(parsed).toEqual({
      url: 'vless://uuid@de.example.com:443?type=xhttp#%D0%B3%D0%B5%D1%80%D0%BC%D0%B0%D0%BD%D0%B8%D1%8F%20vless',
      scheme: 'vless',
      label: 'германия vless',
    });
  });

  it('extracts name from rawline://add/ base64 JSON', () => {
    const payload = encodeBase64Utf8(
      JSON.stringify({ type: 'masterdns', name: '[обход бс] Москва' }),
    ).replace(/=+$/, '');
    const parsed = extractLinkMetadata(`rawline://add/${payload}`);
    expect(parsed?.scheme).toBe('rawline');
    expect(parsed?.label).toBe('[обход бс] Москва');
  });

  it('parses bulk links ignoring blank lines and comments and flags invalid lines', () => {
    const bulk = [
      '',
      '# comment line',
      'vless://abc@example.com:443#Node1',
      'hysteria2://pass@example.com:443#Node2',
      'not a valid link',
      'mierus://u:p@example.com:20715?profile=test',
    ].join('\n');

    const res = parseBulkLinks(bulk);
    expect(res.valid).toHaveLength(3);
    expect(res.valid.map((v) => v.scheme)).toEqual(['vless', 'hysteria2', 'mierus']);
    expect(res.invalid).toHaveLength(1);
    expect(res.invalid[0]?.line).toBe(5);
  });

  it('supports arbitrary URI schemes and structured per-profile fields', () => {
    const structured = parseStructuredLinks([
      { url: '', label: '' },
      { url: 'custom-vpn://user:pass@1.2.3.4:8443#Мой сервер', label: '' },
      { url: 'anytls://secret@node.example.com:443/?sni=cdn.example.com', label: 'Москва AnyTLS' },
      { url: 'ssconf://example.com/sub.json', label: '' },
      { url: '', label: 'Без ссылки' },
      { url: 'vless://a@b:443\nvless://c@d:443', label: '' },
    ]);

    expect(structured).not.toBeNull();
    expect(structured!.valid).toEqual([
      {
        url: 'custom-vpn://user:pass@1.2.3.4:8443#Мой сервер',
        scheme: 'custom-vpn',
        label: 'Мой сервер',
      },
      {
        url: 'anytls://secret@node.example.com:443/?sni=cdn.example.com',
        scheme: 'anytls',
        label: 'Москва AnyTLS',
      },
      {
        url: 'ssconf://example.com/sub.json',
        scheme: 'ssconf',
        label: 'example.com',
      },
    ]);
    expect(structured!.invalid).toHaveLength(2);
    expect(structured!.invalid.map((e) => e.line)).toEqual([5, 6]);
  });

  it('handles plain Xray JSON, Sing-box JSON, rawline xrayfullconfig, direct rawline JSON, and happ routing links', () => {
    const xrayJson = JSON.stringify({
      burstObservatory: { pingConfig: { interval: '30s' } },
      dns: { tag: 'dns_out' },
      outbounds: [{ protocol: 'freedom', tag: 'direct' }],
      remarks: 'Автовыбор RoundRobin CF + Backup MSK/SPB + RU Direct',
      routing: { domainStrategy: 'IPIfNonMatch', rules: [] },
    });

    // Auto mode keeps Xray JSON as plain xray-json
    const plainXray = buildProfileFromJson(xrayJson, '', 'auto');
    expect(plainXray.ok).toBe(true);
    if (!plainXray.ok) return;
    expect(plainXray.link.scheme).toBe('xray-json');
    expect(plainXray.link.label).toBe('Автовыбор RoundRobin CF + Backup MSK/SPB + RU Direct');
    expect(JSON.parse(plainXray.link.url).remarks).toBe(
      'Автовыбор RoundRobin CF + Backup MSK/SPB + RU Direct',
    );

    // Explicit rawline-xray wraps Xray JSON into rawline://add/ xrayfullconfig
    const wrapped = buildRawlineFromJson(xrayJson, '', 'rawline-xray');
    expect(wrapped.ok).toBe(true);
    if (!wrapped.ok) return;
    expect(wrapped.link.scheme).toBe('rawline');
    expect(wrapped.link.url.startsWith('rawline://add/')).toBe(true);
    const decodedEnvelope = JSON.parse(
      decodeBase64Utf8(wrapped.link.url.slice('rawline://add/'.length)),
    ) as { type: string; subtype: string; name: string; config: string };
    expect(decodedEnvelope.type).toBe('custom');
    expect(decodedEnvelope.subtype).toBe('xrayfullconfig');
    expect(decodedEnvelope.name).toBe('Автовыбор RoundRobin CF + Backup MSK/SPB + RU Direct');
    expect(JSON.parse(decodedEnvelope.config).remarks).toBe(
      'Автовыбор RoundRobin CF + Backup MSK/SPB + RU Direct',
    );

    // Auto mode detects Sing-box JSON cleanly
    const singboxJson = JSON.stringify({
      log: { level: 'warn' },
      outbounds: [{ type: 'vless', tag: 'de-vless', server: 'de.example.com', server_port: 443 }],
      route: { rules: [], final: 'de-vless' },
    });
    const plainSingbox = buildProfileFromJson(singboxJson, 'Мой Sing-box', 'auto');
    expect(plainSingbox.ok).toBe(true);
    if (!plainSingbox.ok) return;
    expect(plainSingbox.link.scheme).toBe('singbox-json');
    expect(plainSingbox.link.label).toBe('Мой Sing-box');

    // Direct rawline transport object stays flat rawline://add/
    const directJson = JSON.stringify({
      type: 'masterdns',
      name: '[обход бс] Москва',
      domain: 'm.example.com',
    });
    const direct = buildRawlineFromJson(directJson, '', 'auto');
    expect(direct.ok).toBe(true);
    if (!direct.ok) return;
    expect(direct.link.scheme).toBe('rawline');
    const decodedDirect = JSON.parse(
      decodeBase64Utf8(direct.link.url.slice('rawline://add/'.length)),
    ) as { type: string; subtype?: string };
    expect(decodedDirect.type).toBe('masterdns');
    expect(decodedDirect.subtype).toBeUndefined();

    // happ://routing/onadd/ extracts Name
    const happB64 = encodeBase64Utf8(JSON.stringify({ Name: 'RU Direct' })).replace(/=+$/, '');
    const happParsed = extractLinkMetadata(`happ://routing/onadd/${happB64}`);
    expect(happParsed?.scheme).toBe('happ');
    expect(happParsed?.label).toBe('RU Direct');

    const invalid = buildRawlineFromJson('[1, 2, 3]');
    expect(invalid.ok).toBe(false);
  });
});

describe('auth helpers', () => {
  it('signs and verifies JWT session tokens', async () => {
    const secret = 'super-secret-jwt-key-123456';
    const jwt = await signSessionToken(secret, 3600);
    expect(await verifySessionToken(jwt, secret)).toBe(true);
    expect(await verifySessionToken(jwt, 'wrong-secret')).toBe(false);
    expect(await verifySessionToken(`${jwt}x`, secret)).toBe(false);
  });

  it('verifies plain password and sha256 hash password', async () => {
    const envPlain = {
      ADMIN_PASSWORD: 'my-password',
      JWT_SECRET: 'jwt-secret',
    } as Env;
    expect((await verifyAdminPassword('my-password', envPlain)).ok).toBe(true);
    expect((await verifyAdminPassword('bad', envPlain)).ok).toBe(false);

    const hash = await sha256Hex('hashed-pass');
    const envHashed = {
      ADMIN_PASSWORD_HASH: hash,
      JWT_SECRET: 'jwt-secret',
    } as Env;
    expect((await verifyAdminPassword('hashed-pass', envHashed)).ok).toBe(true);
    expect((await verifyAdminPassword('wrong', envHashed)).ok).toBe(false);

    const envWithUser = {
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'my-password',
      JWT_SECRET: 'jwt-secret',
    } as Env;
    expect((await verifyAdminCredentials('admin', 'my-password', envWithUser)).ok).toBe(true);
    expect((await verifyAdminCredentials('wrong', 'my-password', envWithUser)).ok).toBe(false);
    expect((await verifyAdminCredentials('admin', 'wrong', envWithUser)).ok).toBe(false);
  });
});

describe('subscription response builder', () => {
  const baseUser: UserRow = {
    id: 1,
    name: 'Иван',
    token: 'sampletoken12345',
    profile_title: 'Моя подписка',
    is_active: 1,
    expires_at: 2000000000,
    traffic_limit_gb: 100,
    note: '',
    announce: '',
    max_devices: null,
    last_fetched_at: null,
    fetch_count: 0,
    last_user_agent: '',
    last_country: '',
    created_at: 1700000000,
    updated_at: 1700000000,
  };

  const sampleLinks: LinkRow[] = [
    {
      id: 1,
      user_id: 1,
      url: 'vless://1@msk.example.com:443#msk',
      label: 'msk',
      scheme: 'vless',
      is_active: 1,
      sort_order: 0,
      created_at: 1700000000,
      updated_at: 1700000000,
    },
    {
      id: 2,
      user_id: 1,
      url: 'hysteria2://2@spb.example.com:443#disabled',
      label: 'disabled',
      scheme: 'hysteria2',
      is_active: 0,
      sort_order: 1,
      created_at: 1700000000,
      updated_at: 1700000000,
    },
    {
      id: 3,
      user_id: 1,
      url: 'rawline://add/eyJ0eXBlIjoibXJ0dCJ9',
      label: 'mrtt',
      scheme: 'rawline',
      is_active: 1,
      sort_order: 2,
      created_at: 1700000000,
      updated_at: 1700000000,
    },
  ];

  it('returns plain-text active links and proper headers by default', async () => {
    const resp = buildSubscriptionResponse(
      baseUser,
      sampleLinks,
      DEFAULT_SETTINGS,
      'raw',
      1750000000,
    );
    expect(resp.status).toBe(200);
    expect(resp.headers.get('Profile-Title')).toBe(
      `base64:${encodeBase64Utf8('Моя подписка')}`,
    );
    expect(resp.headers.get('Profile-Update-Interval')).toBe('12');
    expect(resp.headers.get('Subscription-Userinfo')).toBe(
      `upload=0; download=0; total=${100 * 1024 * 1024 * 1024}; expire=2000000000`,
    );
    expect(resp.headers.get('Cache-Control')).toContain('no-store');

    const body = await resp.text();
    expect(body).toBe('vless://1@msk.example.com:443#msk\nrawline://add/eyJ0eXBlIjoibXJ0dCJ9');
  });

  it('encodes subscription body in base64 when format=base64', async () => {
    const resp = buildSubscriptionResponse(
      baseUser,
      sampleLinks,
      DEFAULT_SETTINGS,
      'base64',
      1750000000,
    );
    expect(resp.status).toBe(200);
    const body = await resp.text();
    expect(decodeBase64Utf8(body)).toBe(
      'vless://1@msk.example.com:443#msk\nrawline://add/eyJ0eXBlIjoibXJ0dCJ9',
    );
  });

  it('blocks or returns empty response when expired or disabled', async () => {
    const resp403 = buildSubscriptionResponse(
      { ...baseUser, expires_at: 1700000000 },
      sampleLinks,
      { ...DEFAULT_SETTINGS, expired_behavior: 'http_403' },
      'raw',
      1750000000,
    );
    expect(resp403.status).toBe(403);

    const respEmpty = buildSubscriptionResponse(
      { ...baseUser, is_active: 0 },
      sampleLinks,
      { ...DEFAULT_SETTINGS, expired_behavior: 'empty' },
      'raw',
      1750000000,
    );
    expect(respEmpty.status).toBe(200);
    expect(await respEmpty.text()).toBe('');
  });

  it('merges global active routing links before or after user links', async () => {
    const routingLinks: RoutingLinkRow[] = [
      {
        id: 10,
        url: 'rawline://add/eyJzdWJ0eXBlIjoieHJheWZ1bGxjb25maWcifQ',
        label: 'Автовыбор',
        scheme: 'rawline',
        is_active: 1,
        sort_order: 0,
        created_at: 1700000000,
        updated_at: 1700000000,
      },
      {
        id: 11,
        url: 'rawline://add/ZGlzYWJsZWQ',
        label: 'Disabled route',
        scheme: 'rawline',
        is_active: 0,
        sort_order: 1,
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    ];

    const respAfter = buildSubscriptionResponse(
      baseUser,
      sampleLinks,
      { ...DEFAULT_SETTINGS, routing_position: 'after' },
      'raw',
      1750000000,
      routingLinks,
    );
    expect(await respAfter.text()).toBe(
      'vless://1@msk.example.com:443#msk\nrawline://add/eyJ0eXBlIjoibXJ0dCJ9\nrawline://add/eyJzdWJ0eXBlIjoieHJheWZ1bGxjb25maWcifQ',
    );

    const respBefore = buildSubscriptionResponse(
      baseUser,
      sampleLinks,
      { ...DEFAULT_SETTINGS, routing_position: 'before' },
      'raw',
      1750000000,
      routingLinks,
    );
    expect(await respBefore.text()).toBe(
      'rawline://add/eyJzdWJ0eXBlIjoieHJheWZ1bGxjb25maWcifQ\nvless://1@msk.example.com:443#msk\nrawline://add/eyJ0eXBlIjoibXJ0dCJ9',
    );
  });

  it('serves plain Xray JSON and Sing-box JSON properly by format, User-Agent, or pure-JSON list', async () => {
    const xrayEntry: LinkRow = {
      id: 20,
      user_id: 1,
      url: JSON.stringify({ outbounds: [{ protocol: 'freedom', tag: 'direct' }], remarks: 'Xray1' }),
      label: 'Xray1',
      scheme: 'xray-json',
      is_active: 1,
      sort_order: 0,
      created_at: 1700000000,
      updated_at: 1700000000,
    };
    const singboxEntry: RoutingLinkRow = {
      id: 21,
      url: JSON.stringify({ outbounds: [{ type: 'direct', tag: 'direct' }], route: { final: 'direct' } }),
      label: 'Singbox1',
      scheme: 'singbox-json',
      is_active: 1,
      sort_order: 0,
      created_at: 1700000000,
      updated_at: 1700000000,
    };

    // Pure xray-json list returns application/json automatically
    const pureXrayResp = buildSubscriptionResponse(
      baseUser,
      [xrayEntry],
      DEFAULT_SETTINGS,
      'auto',
      1750000000,
    );
    expect(pureXrayResp.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(JSON.parse(await pureXrayResp.text()).remarks).toBe('Xray1');

    // Mixed list: auto plain-text skips singbox-json so Happ doesn't break,
    // while Sing-box User-Agent or ?format=singbox receives Sing-box JSON
    const mixedAuto = buildSubscriptionResponse(
      baseUser,
      [sampleLinks[0]!, xrayEntry],
      DEFAULT_SETTINGS,
      'auto',
      1750000000,
      [singboxEntry],
      'Happ/3.13.0',
    );
    expect(mixedAuto.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    const mixedLines = (await mixedAuto.text()).split('\n');
    expect(mixedLines).toHaveLength(2);
    expect(mixedLines[0]).toBe('vless://1@msk.example.com:443#msk');

    const singboxUaResp = buildSubscriptionResponse(
      baseUser,
      [sampleLinks[0]!],
      DEFAULT_SETTINGS,
      'auto',
      1750000000,
      [singboxEntry],
      'SFA/1.14.0 (sing-box)',
    );
    expect(singboxUaResp.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(JSON.parse(await singboxUaResp.text()).route.final).toBe('direct');

    const explicitXray = buildSubscriptionResponse(
      baseUser,
      [sampleLinks[0]!, xrayEntry],
      DEFAULT_SETTINGS,
      'xray',
      1750000000,
      [singboxEntry],
    );
    expect(explicitXray.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(JSON.parse(await explicitXray.text()).remarks).toBe('Xray1');
  });

  it('auto-converts URIs to Sing-box JSON and Clash YAML and supports personal/expiry announce', async () => {
    const uriLinks: LinkRow[] = [
      {
        id: 1,
        user_id: 1,
        url: 'vless://11111111-1111-1111-1111-111111111111@de.example.com:443?security=reality&sni=www.example.com&pbk=pubKey123&sid=abcd&fp=chrome&flow=xtls-rprx-vision&type=tcp#Germany%20Reality',
        label: 'Germany Reality',
        scheme: 'vless',
        is_active: 1,
        sort_order: 0,
        created_at: 1700000000,
        updated_at: 1700000000,
      },
      {
        id: 2,
        user_id: 1,
        url: 'hysteria2://pass@fr.example.com:443?sni=fr.example.com&obfs=salamander&obfs-password=sal123&alpn=h3#France%20HY2',
        label: 'France HY2',
        scheme: 'hysteria2',
        is_active: 1,
        sort_order: 1,
        created_at: 1700000000,
        updated_at: 1700000000,
      },
      {
        id: 3,
        user_id: 1,
        url: 'anytls://secret@msk.example.com:443/?sni=video.example.com#MSK%20AnyTLS',
        label: 'MSK AnyTLS',
        scheme: 'anytls',
        is_active: 1,
        sort_order: 2,
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    ];

    const singboxCfg = buildSingboxFromUris(uriLinks.map((l) => l.url));
    expect(singboxCfg).not.toBeNull();
    const sbOutbounds = singboxCfg!.outbounds as Array<Record<string, unknown>>;
    expect(sbOutbounds.some((o) => o.tag === 'Germany Reality' && o.type === 'vless')).toBe(true);
    expect(sbOutbounds.some((o) => o.tag === 'France HY2' && o.type === 'hysteria2')).toBe(true);
    expect(sbOutbounds.some((o) => o.tag === 'MSK AnyTLS' && o.type === 'anytls')).toBe(true);

    const clashYaml = buildClashYamlFromUris(uriLinks.map((l) => l.url));
    expect(clashYaml).not.toBeNull();
    expect(clashYaml).toContain('Germany Reality');
    expect(clashYaml).toContain('type: "hysteria2"');
    expect(clashYaml).toContain('type: "anytls"');
    expect(clashYaml).toContain('proxy-groups:');

    const clashResp = buildSubscriptionResponse(
      baseUser,
      uriLinks,
      DEFAULT_SETTINGS,
      'clash',
      1750000000,
    );
    expect(clashResp.headers.get('Content-Type')).toBe('text/yaml; charset=utf-8');
    expect(await clashResp.text()).toContain('Germany Reality');

    const singboxFallbackResp = buildSubscriptionResponse(
      baseUser,
      uriLinks,
      DEFAULT_SETTINGS,
      'singbox',
      1750000000,
    );
    expect(singboxFallbackResp.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    const sbJson = JSON.parse(await singboxFallbackResp.text());
    expect(sbJson.route.final).toBe('Proxy');

    // Personal announce takes priority, otherwise 3-day expiry warning triggers
    expect(
      resolveEffectiveAnnounce(
        { ...baseUser, announce: 'Персональное сообщение' },
        { ...DEFAULT_SETTINGS, announce: 'Глобальное' },
        1750000000,
      ),
    ).toBe('Персональное сообщение');

    const soonUser = { ...baseUser, expires_at: 1750000000 + 2 * 86400 };
    expect(resolveEffectiveAnnounce(soonUser, DEFAULT_SETTINGS, 1750000000)).toContain(
      'Подписка истекает через 2 дн.',
    );
  });

  it('renders browser HTML page with QR SVG and individual profile copy without client deep links', async () => {
    const htmlResp = renderSubscriptionHtmlPage(
      { ...baseUser, name: '<Иван>' },
      DEFAULT_SETTINGS,
      'https://sub.example.com/sub/sampletoken12345',
      [
        { url: 'vless://1@msk.example.com:443#msk</script>', label: 'msk', scheme: 'vless' },
        { url: 'hysteria2://2@spb.example.com:443#spb', label: 'spb', scheme: 'hysteria2' },
      ],
      1750000000,
    );
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    const html = await htmlResp.text();
    expect(html).toContain('<svg');
    expect(html).toContain('https://sub.example.com/sub/sampletoken12345');
    expect(html).not.toContain('apps-grid');
    expect(html).not.toContain('happ://add/');
    expect(html).toContain('data-copy-idx="0"');
    expect(html).toContain('data-copy-idx="1"');
    expect(html).toContain('&lt;Иван&gt;');
    expect(html).not.toContain('msk</script>');
    expect(isVpnClientUserAgent('Mozilla/5.0')).toBe(false);
    expect(isVpnClientUserAgent('Happ/3.13.0')).toBe(true);
  });
});
