import { decodeBase64Utf8 } from './crypto';

interface ParsedTransport {
  network: 'tcp' | 'ws' | 'grpc' | 'httpupgrade' | 'xhttp';
  host?: string;
  path?: string;
  serviceName?: string;
  mode?: string;
}

interface ParsedTls {
  enabled: boolean;
  sni?: string;
  fp?: string;
  alpn?: string[];
  insecure?: boolean;
  reality?: {
    publicKey: string;
    shortId: string;
  };
}

type NormalizedNode =
  | {
      kind: 'vless';
      name: string;
      server: string;
      port: number;
      uuid: string;
      flow?: string;
      tls: ParsedTls;
      transport: ParsedTransport;
    }
  | {
      kind: 'vmess';
      name: string;
      server: string;
      port: number;
      uuid: string;
      alterId: number;
      cipher: string;
      tls: ParsedTls;
      transport: ParsedTransport;
    }
  | {
      kind: 'trojan';
      name: string;
      server: string;
      port: number;
      password: string;
      tls: ParsedTls;
      transport: ParsedTransport;
    }
  | {
      kind: 'ss';
      name: string;
      server: string;
      port: number;
      method: string;
      password: string;
    }
  | {
      kind: 'hysteria2';
      name: string;
      server: string;
      port: number;
      password: string;
      ports?: string;
      obfs?: string;
      obfsPassword?: string;
      tls: ParsedTls;
    }
  | {
      kind: 'anytls';
      name: string;
      server: string;
      port: number;
      password: string;
      tls: ParsedTls;
    }
  | {
      kind: 'tuic';
      name: string;
      server: string;
      port: number;
      uuid: string;
      password: string;
      congestionControl?: string;
      udpRelayMode?: string;
      tls: ParsedTls;
    };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitHostPort(hostPort: string, defaultPort = 443): { server: string; port: number } | null {
  const trimmed = hostPort.trim();
  if (!trimmed) return null;
  let server = '';
  let portStr = '';

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx < 0) return null;
    server = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.startsWith(':')) portStr = rest.slice(1);
  } else {
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx > 0) {
      server = trimmed.slice(0, colonIdx);
      portStr = trimmed.slice(colonIdx + 1);
    } else {
      server = trimmed;
    }
  }

  if (!server) return null;
  const port = portStr ? Number.parseInt(portStr, 10) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { server, port };
}

function parseUrlParts(rawUrl: string): {
  scheme: string;
  userinfo: string;
  hostPort: string;
  params: URLSearchParams;
  fragment: string;
} | null {
  const trimmed = rawUrl.trim();
  const schemeIdx = trimmed.indexOf('://');
  if (schemeIdx <= 0) return null;
  const scheme = trimmed.slice(0, schemeIdx).toLowerCase();
  let rest = trimmed.slice(schemeIdx + 3);

  let fragment = '';
  const hashIdx = rest.indexOf('#');
  if (hashIdx >= 0) {
    fragment = safeDecode(rest.slice(hashIdx + 1)).trim();
    rest = rest.slice(0, hashIdx);
  }

  let query = '';
  const qIdx = rest.indexOf('?');
  if (qIdx >= 0) {
    query = rest.slice(qIdx + 1);
    rest = rest.slice(0, qIdx);
  }

  const slashIdx = rest.indexOf('/');
  const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  const atIdx = authority.lastIndexOf('@');
  const userinfo = atIdx >= 0 ? safeDecode(authority.slice(0, atIdx)) : '';
  const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;

  return {
    scheme,
    userinfo,
    hostPort,
    params: new URLSearchParams(query),
    fragment,
  };
}

function parseTransport(params: URLSearchParams): ParsedTransport {
  const rawType = (params.get('type') || 'tcp').toLowerCase();
  const host = params.get('host') || undefined;
  const path = params.get('path') || undefined;
  const serviceName = params.get('serviceName') || params.get('servicename') || undefined;
  const mode = params.get('mode') || undefined;

  if (rawType === 'ws') {
    return { network: 'ws', host, path: path || '/' };
  }
  if (rawType === 'grpc') {
    return { network: 'grpc', serviceName: serviceName || path || '' };
  }
  if (rawType === 'httpupgrade') {
    return { network: 'httpupgrade', host, path: path || '/' };
  }
  if (rawType === 'xhttp' || rawType === 'splithttp') {
    return { network: 'xhttp', host, path: path || '/', mode };
  }
  return { network: 'tcp', host, path };
}

function parseTls(params: URLSearchParams, defaultEnabled: boolean, defaultSni?: string): ParsedTls {
  const sec = (params.get('security') || (defaultEnabled ? 'tls' : 'none')).toLowerCase();
  const sni = params.get('sni') || params.get('peer') || defaultSni;
  const fp = params.get('fp') || undefined;
  const alpnRaw = params.get('alpn');
  const alpn = alpnRaw
    ? alpnRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const insecure =
    params.get('allowInsecure') === '1' ||
    params.get('allowInsecure') === 'true' ||
    params.get('insecure') === '1' ||
    params.get('insecure') === 'true';

  if (sec === 'reality') {
    const pbk = params.get('pbk') || '';
    const sid = params.get('sid') || '';
    return {
      enabled: true,
      sni,
      fp: fp || 'chrome',
      alpn,
      insecure,
      reality: pbk ? { publicKey: pbk, shortId: sid } : undefined,
    };
  }

  return {
    enabled: sec !== 'none',
    sni,
    fp,
    alpn,
    insecure,
  };
}

export function parseShareUriToNode(rawUrl: string): NormalizedNode | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('rawline://') || trimmed.startsWith('happ://')) {
    return null;
  }

  if (trimmed.startsWith('vmess://')) {
    const payload = trimmed.slice('vmess://'.length).split('#')[0] ?? '';
    try {
      const json = JSON.parse(decodeBase64Utf8(payload)) as Record<string, unknown>;
      const server = typeof json.add === 'string' ? json.add.trim() : '';
      const port = Number(json.port);
      const uuid = typeof json.id === 'string' ? json.id.trim() : '';
      if (!server || !Number.isInteger(port) || !uuid) return null;
      const net = typeof json.net === 'string' ? json.net.toLowerCase() : 'tcp';
      const tlsEnabled = json.tls === 'tls' || json.tls === true;
      const sni = (typeof json.sni === 'string' && json.sni) || (typeof json.host === 'string' && json.host) || server;
      return {
        kind: 'vmess',
        name: (typeof json.ps === 'string' && json.ps.trim()) || `${server}:${port}`,
        server,
        port,
        uuid,
        alterId: Number.isFinite(Number(json.aid)) ? Number(json.aid) : 0,
        cipher: (typeof json.scy === 'string' && json.scy) || 'auto',
        tls: {
          enabled: tlsEnabled,
          sni: tlsEnabled ? sni : undefined,
          fp: typeof json.fp === 'string' ? json.fp : undefined,
          alpn:
            typeof json.alpn === 'string' && json.alpn
              ? json.alpn.split(',').map((s) => s.trim()).filter(Boolean)
              : undefined,
        },
        transport:
          net === 'ws'
            ? {
                network: 'ws',
                host: typeof json.host === 'string' ? json.host : undefined,
                path: (typeof json.path === 'string' && json.path) || '/',
              }
            : net === 'grpc'
              ? {
                  network: 'grpc',
                  serviceName: typeof json.path === 'string' ? json.path : '',
                }
              : { network: 'tcp' },
      };
    } catch {
      return null;
    }
  }

  const parts = parseUrlParts(trimmed);
  if (!parts) return null;
  const hp = splitHostPort(parts.hostPort);
  if (!hp) return null;

  const fallbackName = `${hp.server}:${hp.port}`;
  const name = parts.fragment || fallbackName;

  switch (parts.scheme) {
    case 'vless': {
      if (!parts.userinfo) return null;
      return {
        kind: 'vless',
        name,
        server: hp.server,
        port: hp.port,
        uuid: parts.userinfo,
        flow: parts.params.get('flow') || undefined,
        tls: parseTls(parts.params, false, hp.server),
        transport: parseTransport(parts.params),
      };
    }
    case 'trojan': {
      if (!parts.userinfo) return null;
      return {
        kind: 'trojan',
        name,
        server: hp.server,
        port: hp.port,
        password: parts.userinfo,
        tls: parseTls(parts.params, true, hp.server),
        transport: parseTransport(parts.params),
      };
    }
    case 'ss': {
      let method = '';
      let password = '';
      let server = hp.server;
      let port = hp.port;
      if (parts.userinfo.includes(':')) {
        const idx = parts.userinfo.indexOf(':');
        method = parts.userinfo.slice(0, idx);
        password = parts.userinfo.slice(idx + 1);
      } else if (parts.userinfo) {
        try {
          const decoded = decodeBase64Utf8(parts.userinfo);
          const idx = decoded.indexOf(':');
          if (idx > 0) {
            method = decoded.slice(0, idx);
            password = decoded.slice(idx + 1);
          }
        } catch {
          return null;
        }
      } else {
        // Legacy ss://base64(method:pass@host:port)
        try {
          const decoded = decodeBase64Utf8(parts.hostPort);
          const atIdx = decoded.lastIndexOf('@');
          if (atIdx > 0) {
            const creds = decoded.slice(0, atIdx);
            const target = splitHostPort(decoded.slice(atIdx + 1), 8388);
            const cIdx = creds.indexOf(':');
            if (target && cIdx > 0) {
              method = creds.slice(0, cIdx);
              password = creds.slice(cIdx + 1);
              server = target.server;
              port = target.port;
            }
          }
        } catch {
          return null;
        }
      }
      if (!method || !password) return null;
      return { kind: 'ss', name, server, port, method, password };
    }
    case 'hysteria2':
    case 'hy2': {
      if (!parts.userinfo) return null;
      const obfs = parts.params.get('obfs') || undefined;
      const obfsPassword = parts.params.get('obfs-password') || undefined;
      return {
        kind: 'hysteria2',
        name,
        server: hp.server,
        port: hp.port,
        password: parts.userinfo,
        ports: parts.params.get('mport') || undefined,
        obfs,
        obfsPassword,
        tls: parseTls(parts.params, true, hp.server),
      };
    }
    case 'anytls': {
      if (!parts.userinfo) return null;
      return {
        kind: 'anytls',
        name,
        server: hp.server,
        port: hp.port,
        password: parts.userinfo,
        tls: parseTls(parts.params, true, hp.server),
      };
    }
    case 'tuic': {
      const colonIdx = parts.userinfo.indexOf(':');
      if (colonIdx <= 0) return null;
      const uuid = parts.userinfo.slice(0, colonIdx);
      const password = parts.userinfo.slice(colonIdx + 1);
      return {
        kind: 'tuic',
        name,
        server: hp.server,
        port: hp.port,
        uuid,
        password,
        congestionControl: parts.params.get('congestion_control') || 'bbr',
        udpRelayMode: parts.params.get('udp_relay_mode') || 'native',
        tls: parseTls(parts.params, true, hp.server),
      };
    }
    default:
      return null;
  }
}

function deduplicateNodes(nodes: NormalizedNode[]): NormalizedNode[] {
  const used = new Set<string>(['Proxy', 'Auto', 'direct', 'block', 'DIRECT', 'REJECT', '🚀 Proxy', '⚡ Auto']);
  return nodes.map((node) => {
    const base = node.name.trim() || `${node.server}:${node.port}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base} (${suffix++})`;
    }
    used.add(candidate);
    return { ...node, name: candidate };
  });
}

function buildSingboxTls(tls: ParsedTls): Record<string, unknown> | undefined {
  if (!tls.enabled) return undefined;
  const out: Record<string, unknown> = {
    enabled: true,
    server_name: tls.sni,
  };
  if (tls.insecure) {
    out.insecure = true;
  }
  if (tls.alpn && tls.alpn.length > 0) {
    out.alpn = tls.alpn;
  }
  if (tls.fp) {
    out.utls = { enabled: true, fingerprint: tls.fp };
  }
  if (tls.reality) {
    out.reality = {
      enabled: true,
      public_key: tls.reality.publicKey,
      short_id: tls.reality.shortId,
    };
  }
  return out;
}

function buildSingboxTransport(t: ParsedTransport): Record<string, unknown> | undefined {
  if (t.network === 'ws') {
    const obj: Record<string, unknown> = {
      type: 'ws',
      path: t.path || '/',
    };
    if (t.host) obj.headers = { Host: t.host };
    return obj;
  }
  if (t.network === 'grpc') {
    return {
      type: 'grpc',
      service_name: t.serviceName || '',
    };
  }
  if (t.network === 'httpupgrade') {
    const obj: Record<string, unknown> = {
      type: 'httpupgrade',
      path: t.path || '/',
    };
    if (t.host) obj.host = t.host;
    return obj;
  }
  return undefined;
}

function nodeToSingboxOutbound(node: NormalizedNode): Record<string, unknown> | null {
  switch (node.kind) {
    case 'vless': {
      // xhttp (SplitHTTP) is Xray-specific and not natively in Sing-box
      if (node.transport.network === 'xhttp') {
        return null;
      }
      const out: Record<string, unknown> = {
        type: 'vless',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        uuid: node.uuid,
      };
      if (node.flow && node.transport.network === 'tcp') {
        out.flow = node.flow;
      }
      const tls = buildSingboxTls(node.tls);
      if (tls) out.tls = tls;
      const transport = buildSingboxTransport(node.transport);
      if (transport) out.transport = transport;
      return out;
    }
    case 'vmess': {
      if (node.transport.network === 'xhttp') return null;
      const out: Record<string, unknown> = {
        type: 'vmess',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        uuid: node.uuid,
        security: node.cipher,
        alter_id: node.alterId,
      };
      const tls = buildSingboxTls(node.tls);
      if (tls) out.tls = tls;
      const transport = buildSingboxTransport(node.transport);
      if (transport) out.transport = transport;
      return out;
    }
    case 'trojan': {
      if (node.transport.network === 'xhttp') return null;
      const out: Record<string, unknown> = {
        type: 'trojan',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        password: node.password,
      };
      const tls = buildSingboxTls(node.tls);
      if (tls) out.tls = tls;
      const transport = buildSingboxTransport(node.transport);
      if (transport) out.transport = transport;
      return out;
    }
    case 'ss':
      return {
        type: 'shadowsocks',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        method: node.method,
        password: node.password,
      };
    case 'hysteria2': {
      const out: Record<string, unknown> = {
        type: 'hysteria2',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        password: node.password,
      };
      if (node.obfs === 'salamander' && node.obfsPassword) {
        out.obfs = {
          type: 'salamander',
          password: node.obfsPassword,
        };
      }
      const tls = buildSingboxTls(node.tls);
      if (tls) out.tls = tls;
      return out;
    }
    case 'anytls': {
      const out: Record<string, unknown> = {
        type: 'anytls',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        password: node.password,
      };
      const tls = buildSingboxTls(node.tls);
      if (tls) out.tls = tls;
      return out;
    }
    case 'tuic': {
      const out: Record<string, unknown> = {
        type: 'tuic',
        tag: node.name,
        server: node.server,
        server_port: node.port,
        uuid: node.uuid,
        password: node.password,
        congestion_control: node.congestionControl || 'bbr',
        udp_relay_mode: node.udpRelayMode || 'native',
      };
      const tls = buildSingboxTls(node.tls);
      if (tls) out.tls = tls;
      return out;
    }
  }
}

export function buildSingboxFromUris(urls: string[]): Record<string, unknown> | null {
  const parsed = deduplicateNodes(
    urls.map(parseShareUriToNode).filter((n): n is NormalizedNode => n !== null),
  );
  const outbounds = parsed
    .map(nodeToSingboxOutbound)
    .filter((o): o is Record<string, unknown> => o !== null);

  if (outbounds.length === 0) {
    return null;
  }

  const tags = outbounds.map((o) => String(o.tag));
  return {
    log: {
      level: 'warn',
      timestamp: true,
    },
    dns: {
      servers: [
        {
          tag: 'dns-remote',
          address: 'https://1.1.1.1/dns-query',
          detour: 'Proxy',
        },
        {
          tag: 'dns-direct',
          address: '77.88.8.8',
          detour: 'direct',
        },
      ],
      rules: [
        {
          outbound: 'any',
          server: 'dns-direct',
        },
      ],
      final: 'dns-remote',
    },
    inbounds: [
      {
        type: 'tun',
        tag: 'tun-in',
        interface_name: 'tun0',
        address: ['172.19.0.1/30'],
        auto_route: true,
        strict_route: true,
        sniff: true,
      },
      {
        type: 'mixed',
        tag: 'mixed-in',
        listen: '127.0.0.1',
        listen_port: 2080,
        sniff: true,
      },
    ],
    outbounds: [
      {
        type: 'selector',
        tag: 'Proxy',
        outbounds: ['Auto', ...tags, 'direct'],
        default: 'Auto',
      },
      {
        type: 'urltest',
        tag: 'Auto',
        outbounds: tags,
        url: 'https://cp.cloudflare.com/generate_204',
        interval: '3m',
        tolerance: 50,
      },
      ...outbounds,
      {
        type: 'direct',
        tag: 'direct',
      },
    ],
    route: {
      auto_detect_interface: true,
      rules: [
        {
          protocol: 'dns',
          action: 'hijack-dns',
        },
        {
          ip_is_private: true,
          outbound: 'direct',
        },
      ],
      final: 'Proxy',
    },
  };
}

function nodeToClashProxy(node: NormalizedNode): Record<string, unknown> | null {
  switch (node.kind) {
    case 'vless': {
      if (node.transport.network === 'xhttp') return null;
      const p: Record<string, unknown> = {
        name: node.name,
        type: 'vless',
        server: node.server,
        port: node.port,
        uuid: node.uuid,
        udp: true,
        tls: node.tls.enabled,
        network: node.transport.network,
      };
      if (node.flow && node.transport.network === 'tcp') p.flow = node.flow;
      if (node.tls.sni) p.servername = node.tls.sni;
      if (node.tls.fp) p['client-fingerprint'] = node.tls.fp;
      if (node.tls.alpn) p.alpn = node.tls.alpn;
      if (node.tls.insecure) p['skip-cert-verify'] = true;
      if (node.tls.reality) {
        p['reality-opts'] = {
          'public-key': node.tls.reality.publicKey,
          'short-id': node.tls.reality.shortId,
        };
      }
      if (node.transport.network === 'ws') {
        p['ws-opts'] = {
          path: node.transport.path || '/',
          ...(node.transport.host ? { headers: { Host: node.transport.host } } : {}),
        };
      } else if (node.transport.network === 'grpc') {
        p['grpc-opts'] = {
          'grpc-service-name': node.transport.serviceName || '',
        };
      }
      return p;
    }
    case 'vmess': {
      if (node.transport.network === 'xhttp') return null;
      const p: Record<string, unknown> = {
        name: node.name,
        type: 'vmess',
        server: node.server,
        port: node.port,
        uuid: node.uuid,
        alterId: node.alterId,
        cipher: node.cipher,
        udp: true,
        tls: node.tls.enabled,
        network: node.transport.network,
      };
      if (node.tls.sni) p.servername = node.tls.sni;
      if (node.tls.fp) p['client-fingerprint'] = node.tls.fp;
      if (node.tls.alpn) p.alpn = node.tls.alpn;
      if (node.transport.network === 'ws') {
        p['ws-opts'] = {
          path: node.transport.path || '/',
          ...(node.transport.host ? { headers: { Host: node.transport.host } } : {}),
        };
      } else if (node.transport.network === 'grpc') {
        p['grpc-opts'] = {
          'grpc-service-name': node.transport.serviceName || '',
        };
      }
      return p;
    }
    case 'trojan': {
      if (node.transport.network === 'xhttp') return null;
      const p: Record<string, unknown> = {
        name: node.name,
        type: 'trojan',
        server: node.server,
        port: node.port,
        password: node.password,
        udp: true,
        network: node.transport.network,
      };
      if (node.tls.sni) p.sni = node.tls.sni;
      if (node.tls.fp) p['client-fingerprint'] = node.tls.fp;
      if (node.tls.alpn) p.alpn = node.tls.alpn;
      if (node.tls.insecure) p['skip-cert-verify'] = true;
      if (node.transport.network === 'ws') {
        p['ws-opts'] = {
          path: node.transport.path || '/',
          ...(node.transport.host ? { headers: { Host: node.transport.host } } : {}),
        };
      } else if (node.transport.network === 'grpc') {
        p['grpc-opts'] = {
          'grpc-service-name': node.transport.serviceName || '',
        };
      }
      return p;
    }
    case 'ss':
      return {
        name: node.name,
        type: 'ss',
        server: node.server,
        port: node.port,
        cipher: node.method,
        password: node.password,
        udp: true,
      };
    case 'hysteria2': {
      const p: Record<string, unknown> = {
        name: node.name,
        type: 'hysteria2',
        server: node.server,
        port: node.port,
        password: node.password,
      };
      if (node.ports) p.ports = node.ports;
      if (node.obfs === 'salamander' && node.obfsPassword) {
        p.obfs = 'salamander';
        p['obfs-password'] = node.obfsPassword;
      }
      if (node.tls.sni) p.sni = node.tls.sni;
      if (node.tls.alpn) p.alpn = node.tls.alpn;
      if (node.tls.insecure) p['skip-cert-verify'] = true;
      return p;
    }
    case 'anytls': {
      const p: Record<string, unknown> = {
        name: node.name,
        type: 'anytls',
        server: node.server,
        port: node.port,
        password: node.password,
        udp: true,
      };
      if (node.tls.sni) p.sni = node.tls.sni;
      if (node.tls.fp) p['client-fingerprint'] = node.tls.fp;
      if (node.tls.alpn) p.alpn = node.tls.alpn;
      if (node.tls.insecure) p['skip-cert-verify'] = true;
      return p;
    }
    case 'tuic': {
      const p: Record<string, unknown> = {
        name: node.name,
        type: 'tuic',
        server: node.server,
        port: node.port,
        uuid: node.uuid,
        password: node.password,
        'congestion-controller': node.congestionControl || 'bbr',
        'udp-relay-mode': node.udpRelayMode || 'native',
      };
      if (node.tls.sni) p.sni = node.tls.sni;
      if (node.tls.alpn) p.alpn = node.tls.alpn;
      if (node.tls.insecure) p['skip-cert-verify'] = true;
      return p;
    }
  }
}

function serializeYamlScalar(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return JSON.stringify(String(val));
}

function toYaml(value: unknown, indent = 0): string {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return value
      .map((item) => {
        if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
          const entries = Object.entries(item as Record<string, unknown>).filter(
            ([, v]) => v !== undefined,
          );
          if (entries.length === 0) return `${pad}- {}`;
          const [firstKey, firstVal] = entries[0]!;
          const firstLine = isYamlComposite(firstVal)
            ? `${pad}- ${firstKey}:\n${toYaml(firstVal, indent + 2)}`
            : `${pad}- ${firstKey}: ${serializeYamlScalar(firstVal)}`;
          const restLines = entries.slice(1).map(([k, v]) =>
            isYamlComposite(v)
              ? `${pad}  ${k}:\n${toYaml(v, indent + 2)}`
              : `${pad}  ${k}: ${serializeYamlScalar(v)}`,
          );
          return [firstLine, ...restLines].join('\n');
        }
        return `${pad}- ${serializeYamlScalar(item)}`;
      })
      .join('\n');
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    if (entries.length === 0) return '{}';
    return entries
      .map(([k, v]) =>
        isYamlComposite(v)
          ? `${pad}${k}:\n${toYaml(v, indent + 1)}`
          : `${pad}${k}: ${serializeYamlScalar(v)}`,
      )
      .join('\n');
  }
  return `${pad}${serializeYamlScalar(value)}`;
}

function isYamlComposite(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object' && value !== null) {
    return Object.values(value as Record<string, unknown>).some((v) => v !== undefined);
  }
  return false;
}

export function buildClashYamlFromUris(urls: string[]): string | null {
  const parsed = deduplicateNodes(
    urls.map(parseShareUriToNode).filter((n): n is NormalizedNode => n !== null),
  );
  const proxies = parsed
    .map(nodeToClashProxy)
    .filter((p): p is Record<string, unknown> => p !== null);

  if (proxies.length === 0) {
    return null;
  }

  const names = proxies.map((p) => String(p.name));
  const doc = {
    'mixed-port': 7890,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    ipv6: true,
    dns: {
      enable: true,
      'enhanced-mode': 'fake-ip',
      nameserver: ['https://1.1.1.1/dns-query', '8.8.8.8'],
      fallback: ['77.88.8.8'],
    },
    proxies,
    'proxy-groups': [
      {
        name: '🚀 Proxy',
        type: 'select',
        proxies: ['⚡ Auto', ...names, 'DIRECT'],
      },
      {
        name: '⚡ Auto',
        type: 'url-test',
        proxies: names,
        url: 'https://cp.cloudflare.com/generate_204',
        interval: 300,
        tolerance: 50,
      },
    ],
    rules: [
      'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
      'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
      'DOMAIN-SUFFIX,ru,DIRECT',
      'DOMAIN-SUFFIX,su,DIRECT',
      'GEOIP,RU,DIRECT,no-resolve',
      'MATCH,🚀 Proxy',
    ],
  };

  return `${toYaml(doc)}\n`;
}
