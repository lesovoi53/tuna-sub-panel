import type { Context, Next } from 'hono';
import type { AuthAttemptRow, Env } from './types';
import {
  constantTimeEqual,
  decodeBase64UrlBytes,
  encodeBase64UrlBytes,
  sha256Hex,
} from './utils/crypto';

export const SESSION_COOKIE_NAME = 'sub_panel_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_FAILED_ATTEMPTS = 10;
const LOCKOUT_WINDOW_SECONDS = 15 * 60;

interface SessionPayload {
  sub: 'admin';
  iat: number;
  exp: number;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signSessionToken(
  secret: string,
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeBase64UrlBytes(
    new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
  );
  const payload: SessionPayload = {
    sub: 'admin',
    iat: now,
    exp: now + ttlSeconds,
  };
  const payloadB64 = encodeBase64UrlBytes(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const signingInput = `${header}.${payloadB64}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signingInput),
  );
  const sigB64 = encodeBase64UrlBytes(new Uint8Array(signature));
  return `${signingInput}.${sigB64}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return false;
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  if (!headerB64 || !payloadB64 || !sigB64) {
    return false;
  }

  try {
    const key = await importHmacKey(secret);
    const sigBytes = decodeBase64UrlBytes(sigB64);
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify('HMAC', key, sigBytes, signingInput);
    if (!valid) {
      return false;
    }

    const payloadJson = new TextDecoder().decode(decodeBase64UrlBytes(payloadB64));
    const payload = JSON.parse(payloadJson) as Partial<SessionPayload>;
    const now = Math.floor(Date.now() / 1000);
    return payload.sub === 'admin' && typeof payload.exp === 'number' && payload.exp > now;
  } catch {
    return false;
  }
}

export async function verifyAdminCredentials(
  username: string,
  password: string,
  env: Env,
): Promise<{ ok: boolean; misconfigured?: string }> {
  const expectedUsername = env.ADMIN_USERNAME?.trim();
  const expectedHash = env.ADMIN_PASSWORD_HASH?.trim();
  const expectedPlain = env.ADMIN_PASSWORD;

  if (!env.JWT_SECRET || !env.JWT_SECRET.trim()) {
    return { ok: false, misconfigured: 'JWT_SECRET is not configured' };
  }

  let usernameOk = true;
  if (expectedUsername) {
    usernameOk = await constantTimeEqual(username.trim(), expectedUsername);
  }

  if (expectedHash) {
    const candidateHash = await sha256Hex(password);
    const passwordOk = await constantTimeEqual(candidateHash, expectedHash.toLowerCase());
    return { ok: usernameOk && passwordOk };
  }

  if (expectedPlain && expectedPlain.length > 0) {
    const passwordOk = await constantTimeEqual(password, expectedPlain);
    return { ok: usernameOk && passwordOk };
  }

  return { ok: false, misconfigured: 'ADMIN_PASSWORD is not configured' };
}

export async function verifyAdminPassword(
  candidate: string,
  env: Env,
): Promise<{ ok: boolean; misconfigured?: string }> {
  return verifyAdminCredentials(env.ADMIN_USERNAME?.trim() ?? '', candidate, env);
}

export function extractCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      return pair.slice(idx + 1).trim();
    }
  }
  return null;
}

export function buildSessionCookie(token: string, requestUrl: string, maxAge = SESSION_TTL_SECONDS): string {
  const isHttps = new URL(requestUrl).protocol === 'https:';
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function getClientIp(c: Context<{ Bindings: Env }>): string {
  return (
    c.req.header('CF-Connecting-IP') ||
    c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local'
  );
}

export async function checkLoginThrottle(
  db: D1Database,
  ip: string,
): Promise<{ allowed: boolean; retryAfterSeconds?: number }> {
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare('SELECT ip, failed_count, locked_until, updated_at FROM auth_attempts WHERE ip = ?')
    .bind(ip)
    .first<AuthAttemptRow>();

  if (!row) {
    return { allowed: true };
  }
  if (row.locked_until > now) {
    return { allowed: false, retryAfterSeconds: row.locked_until - now };
  }
  return { allowed: true };
}

export async function recordLoginFailure(db: D1Database, ip: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare('SELECT ip, failed_count, locked_until, updated_at FROM auth_attempts WHERE ip = ?')
    .bind(ip)
    .first<AuthAttemptRow>();

  const withinWindow = row && now - row.updated_at <= LOCKOUT_WINDOW_SECONDS;
  const nextCount = withinWindow ? row.failed_count + 1 : 1;
  const lockedUntil = nextCount >= MAX_FAILED_ATTEMPTS ? now + LOCKOUT_WINDOW_SECONDS : 0;

  await db
    .prepare(
      `INSERT INTO auth_attempts (ip, failed_count, locked_until, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(ip) DO UPDATE SET
         failed_count = excluded.failed_count,
         locked_until = excluded.locked_until,
         updated_at = excluded.updated_at`,
    )
    .bind(ip, nextCount, lockedUntil, now)
    .run();
}

export async function clearLoginFailures(db: D1Database, ip: string): Promise<void> {
  await db.prepare('DELETE FROM auth_attempts WHERE ip = ?').bind(ip).run();
}

export async function isAuthenticated(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const secret = c.env.JWT_SECRET?.trim();
  if (!secret) {
    return false;
  }
  const cookieToken = extractCookie(c.req.header('Cookie'), SESSION_COOKIE_NAME);
  if (cookieToken) {
    return verifySessionToken(cookieToken, secret);
  }
  const authHeader = c.req.header('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    return verifySessionToken(authHeader.slice(7).trim(), secret);
  }
  return false;
}

export async function requireAdmin(
  c: Context<{ Bindings: Env }>,
  next: Next,
): Promise<Response | void> {
  const ok = await isAuthenticated(c);
  if (!ok) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  await next();
}
