import { Hono } from 'hono';
import { renderSVG } from 'uqr';
import {
  buildSessionCookie,
  checkLoginThrottle,
  clearLoginFailures,
  getClientIp,
  isAuthenticated,
  recordLoginFailure,
  requireAdmin,
  signSessionToken,
  verifyAdminCredentials,
} from '../auth';
import { loadGlobalSettings } from '../subscription';
import type {
  Env,
  GlobalSettings,
  LinkRow,
  RoutingLinkRow,
  UserDeviceRow,
  UserRow,
  UserWithStats,
} from '../types';
import { generateToken } from '../utils/crypto';
import {
  buildProfileFromJson,
  extractLinkMetadata,
  isValidTokenFormat,
  type JsonProfileMode,
  parseBulkLinks,
  parseStructuredLinks,
} from '../utils/links';

export const adminRoutes = new Hono<{ Bindings: Env }>();

function normalizePrefix(raw: string | undefined, fallback: string): string {
  const val = (raw ?? fallback).trim();
  if (!val || val === '/') return '/';
  const withLead = val.startsWith('/') ? val : `/${val}`;
  return withLead.replace(/\/+$/, '') || '/';
}

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

type LinkSubmissionResult =
  | {
      ok: true;
      mode: 'append' | 'replace';
      items: Array<{ url: string; label: string; scheme: string }>;
    }
  | {
      ok: false;
      error: string;
      invalid?: Array<{ line: number; text: string; reason: string }>;
    };

function resolveLinkSubmission(body: {
  links?: unknown;
  urls?: unknown;
  url?: unknown;
  json?: unknown;
  jsonMode?: unknown;
  label?: unknown;
  mode?: unknown;
}): LinkSubmissionResult {
  const mode = body.mode === 'replace' ? 'replace' : 'append';

  if (body.json !== undefined) {
    const allowedModes = new Set<JsonProfileMode>([
      'auto',
      'xray-json',
      'singbox-json',
      'rawline-xray',
      'xray',
      'raw',
    ]);
    const jsonMode: JsonProfileMode =
      typeof body.jsonMode === 'string' && allowedModes.has(body.jsonMode as JsonProfileMode)
        ? (body.jsonMode as JsonProfileMode)
        : 'auto';
    const customLabel = typeof body.label === 'string' ? body.label : undefined;
    const input =
      typeof body.json === 'string' || (typeof body.json === 'object' && body.json !== null)
        ? (body.json as string | Record<string, unknown>)
        : '';
    const converted = buildProfileFromJson(input, customLabel, jsonMode);
    if (!converted.ok) {
      return { ok: false, error: converted.error };
    }
    return { ok: true, mode, items: [converted.link] };
  }

  if (body.links !== undefined) {
    const structured = parseStructuredLinks(body.links);
    if (!structured) {
      return { ok: false, error: 'Поле links должно быть массивом профилей' };
    }
    if (structured.invalid.length > 0) {
      return {
        ok: false,
        error: 'Некоторые профили заполнены некорректно',
        invalid: structured.invalid,
      };
    }
    if (structured.valid.length === 0 && mode === 'append') {
      return { ok: false, error: 'Добавьте хотя бы один профиль со ссылкой' };
    }
    return { ok: true, mode, items: structured.valid };
  }

  if (typeof body.urls === 'string') {
    const parsed = parseBulkLinks(body.urls);
    if (parsed.invalid.length > 0) {
      return {
        ok: false,
        error: 'Некоторые строки не похожи на корректные ссылки',
        invalid: parsed.invalid,
      };
    }
    if (parsed.valid.length === 0 && mode === 'append') {
      return { ok: false, error: 'Не найдено ни одной ссылки для добавления' };
    }
    return { ok: true, mode, items: parsed.valid };
  }

  if (typeof body.url === 'string') {
    const parsed = extractLinkMetadata(body.url);
    if (!parsed) {
      return {
        ok: false,
        error: 'Некорректный формат ссылки (ожидается любая URI-схема, например protocol://...)',
      };
    }
    if (typeof body.label === 'string' && body.label.trim()) {
      parsed.label = body.label.trim();
    }
    return { ok: true, mode, items: [parsed] };
  }

  return { ok: false, error: 'Передайте поле json, links, url или urls' };
}

adminRoutes.get('/session', async (c) => {
  const authenticated = await isAuthenticated(c);
  const base = {
    authenticated,
    requireUsername: Boolean(c.env.ADMIN_USERNAME?.trim()),
  };
  if (!authenticated) {
    return c.json(base, 200, { 'Cache-Control': 'no-store' });
  }
  return c.json(
    {
      ...base,
      config: {
        adminPath: normalizePrefix(c.env.ADMIN_PATH, '/admin'),
        subPrefix: normalizePrefix(c.env.SUB_PREFIX, '/sub'),
        rootBehavior: c.env.ROOT_BEHAVIOR === '404' ? '404' : 'redirect',
      },
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

adminRoutes.post('/login', async (c) => {
  let body: { username?: unknown; password?: unknown };
  try {
    body = await c.req.json<{ username?: unknown; password?: unknown }>();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const requireUsername = Boolean(c.env.ADMIN_USERNAME?.trim());
  const username = typeof body.username === 'string' ? body.username : '';
  if (requireUsername && !username.trim()) {
    return c.json({ error: 'Введите логин' }, 400);
  }

  if (typeof body.password !== 'string' || !body.password) {
    return c.json({ error: 'Введите пароль' }, 400);
  }

  const ip = getClientIp(c);
  const throttle = await checkLoginThrottle(c.env.DB, ip);
  if (!throttle.allowed) {
    const minutes = Math.ceil((throttle.retryAfterSeconds ?? 60) / 60);
    return c.json(
      {
        error: `Слишком много неудачных попыток входа. Повторите через ${minutes} мин.`,
      },
      429,
    );
  }

  const result = await verifyAdminCredentials(username, body.password, c.env);
  if (result.misconfigured) {
    return c.json({ error: `Ошибка конфигурации сервера: ${result.misconfigured}` }, 500);
  }
  if (!result.ok) {
    await recordLoginFailure(c.env.DB, ip);
    return c.json({ error: requireUsername ? 'Неверный логин или пароль' : 'Неверный пароль' }, 401);
  }

  await clearLoginFailures(c.env.DB, ip);
  const token = await signSessionToken(c.env.JWT_SECRET!.trim());
  const cookie = buildSessionCookie(token, c.req.url);

  return c.json(
    {
      ok: true,
      config: {
        adminPath: normalizePrefix(c.env.ADMIN_PATH, '/admin'),
        subPrefix: normalizePrefix(c.env.SUB_PREFIX, '/sub'),
        rootBehavior: c.env.ROOT_BEHAVIOR === '404' ? '404' : 'redirect',
      },
    },
    200,
    {
      'Set-Cookie': cookie,
      'Cache-Control': 'no-store',
    },
  );
});

adminRoutes.post('/logout', (c) => {
  const cookie = buildSessionCookie('', c.req.url, 0);
  return c.json(
    { ok: true },
    200,
    {
      'Set-Cookie': cookie,
      'Cache-Control': 'no-store',
    },
  );
});

// All routes below require admin authentication
adminRoutes.use('*', requireAdmin);

adminRoutes.get('/users', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT
       u.*,
       COUNT(l.id) AS links_count,
       COALESCE(SUM(CASE WHEN l.is_active = 1 THEN 1 ELSE 0 END), 0) AS active_links_count,
       (SELECT COUNT(*) FROM user_devices d WHERE d.user_id = u.id) AS devices_count
     FROM users u
     LEFT JOIN links l ON l.user_id = u.id
     GROUP BY u.id
     ORDER BY u.id DESC`,
  ).all<UserWithStats>();

  return c.json({ users: results }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.post('/users', async (c) => {
  let body: {
    name?: unknown;
    token?: unknown;
    profile_title?: unknown;
    is_active?: unknown;
    expires_at?: unknown;
    traffic_limit_gb?: unknown;
    max_devices?: unknown;
    announce?: unknown;
    note?: unknown;
    bulk_links?: unknown;
    links?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return c.json({ error: 'Укажите имя пользователя' }, 400);
  }

  let token: string;
  if (typeof body.token === 'string' && body.token.trim().length > 0) {
    token = body.token.trim();
    if (!isValidTokenFormat(token)) {
      return c.json(
        { error: 'Токен должен содержать 8–128 символов: латиница, цифры, _ или -' },
        400,
      );
    }
  } else {
    token = generateToken(20);
  }

  const profileTitle =
    typeof body.profile_title === 'string' && body.profile_title.trim().length > 0
      ? body.profile_title.trim()
      : null;

  const isActive = body.is_active === false || body.is_active === 0 ? 0 : 1;

  let expiresAt: number | null = null;
  if (typeof body.expires_at === 'number' && Number.isFinite(body.expires_at) && body.expires_at > 0) {
    expiresAt = Math.floor(body.expires_at);
  }

  let trafficLimitGb: number | null = null;
  if (
    typeof body.traffic_limit_gb === 'number' &&
    Number.isFinite(body.traffic_limit_gb) &&
    body.traffic_limit_gb > 0
  ) {
    trafficLimitGb = Math.floor(body.traffic_limit_gb);
  }

  const note = typeof body.note === 'string' ? body.note.trim() : '';
  const announce = typeof body.announce === 'string' ? body.announce.trim() : '';
  let maxDevices: number | null = null;
  if (
    typeof body.max_devices === 'number' &&
    Number.isFinite(body.max_devices) &&
    body.max_devices > 0
  ) {
    maxDevices = Math.floor(body.max_devices);
  }

  let parsedLinks = { valid: [] as Array<{ url: string; label: string; scheme: string }>, invalid: [] as Array<{ line: number; text: string; reason: string }> };
  if (body.links !== undefined) {
    const structured = parseStructuredLinks(body.links);
    if (!structured) {
      return c.json({ error: 'Поле links должно быть массивом профилей' }, 400);
    }
    parsedLinks = structured;
  } else {
    const bulkText = typeof body.bulk_links === 'string' ? body.bulk_links : '';
    if (bulkText.trim()) {
      parsedLinks = parseBulkLinks(bulkText);
    }
  }

  if (parsedLinks.invalid.length > 0) {
    return c.json(
      {
        error: 'В списке профилей обнаружены некорректные ссылки',
        invalid: parsedLinks.invalid,
      },
      400,
    );
  }

  const now = Math.floor(Date.now() / 1000);
  let createdUser: UserRow | null = null;

  try {
    createdUser = await c.env.DB.prepare(
      `INSERT INTO users (name, token, profile_title, is_active, expires_at, traffic_limit_gb, max_devices, announce, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING *`,
    )
      .bind(
        name,
        token,
        profileTitle,
        isActive,
        expiresAt,
        trafficLimitGb,
        maxDevices,
        announce,
        note,
        now,
        now,
      )
      .first<UserRow>();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return c.json({ error: 'Пользователь с таким токеном уже существует' }, 409);
    }
    throw err;
  }

  if (!createdUser) {
    return c.json({ error: 'Не удалось создать пользователя' }, 500);
  }

  if (parsedLinks.valid.length > 0) {
    const insertStmt = c.env.DB.prepare(
      `INSERT INTO links (user_id, url, label, scheme, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    const statements = parsedLinks.valid.map((item, index) =>
      insertStmt.bind(createdUser!.id, item.url, item.label, item.scheme, index, now, now),
    );
    await c.env.DB.batch(statements);
  }

  return c.json(
    { user: createdUser, links_added: parsedLinks.valid.length },
    201,
    { 'Cache-Control': 'no-store' },
  );
});

adminRoutes.get('/users/:id', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  const [user, linksResult, devicesResult] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>(),
    c.env.DB.prepare(
      'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
    )
      .bind(userId)
      .all<LinkRow>(),
    c.env.DB.prepare(
      'SELECT * FROM user_devices WHERE user_id = ? ORDER BY last_seen_at DESC, id DESC',
    )
      .bind(userId)
      .all<UserDeviceRow>(),
  ]);

  if (!user) {
    return c.json({ error: 'Пользователь не найден' }, 404);
  }

  return c.json(
    { user, links: linksResult.results, devices: devicesResult.results },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

adminRoutes.patch('/users/:id', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!existing) {
    return c.json({ error: 'Пользователь не найден' }, 404);
  }

  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const name =
    typeof body.name === 'string' ? body.name.trim() : existing.name;
  if (!name) {
    return c.json({ error: 'Имя пользователя не может быть пустым' }, 400);
  }

  let token = existing.token;
  if (typeof body.token === 'string') {
    const trimmed = body.token.trim();
    if (!isValidTokenFormat(trimmed)) {
      return c.json(
        { error: 'Токен должен содержать 8–128 символов: латиница, цифры, _ или -' },
        400,
      );
    }
    token = trimmed;
  }

  const profileTitle =
    body.profile_title === null
      ? null
      : typeof body.profile_title === 'string'
        ? body.profile_title.trim() || null
        : existing.profile_title;

  const isActive =
    typeof body.is_active === 'boolean'
      ? body.is_active
        ? 1
        : 0
      : typeof body.is_active === 'number'
        ? body.is_active
          ? 1
          : 0
        : existing.is_active;

  let expiresAt = existing.expires_at;
  if (body.expires_at === null) {
    expiresAt = null;
  } else if (typeof body.expires_at === 'number' && Number.isFinite(body.expires_at)) {
    expiresAt = body.expires_at > 0 ? Math.floor(body.expires_at) : null;
  }

  let trafficLimitGb = existing.traffic_limit_gb;
  if (body.traffic_limit_gb === null) {
    trafficLimitGb = null;
  } else if (
    typeof body.traffic_limit_gb === 'number' &&
    Number.isFinite(body.traffic_limit_gb)
  ) {
    trafficLimitGb = body.traffic_limit_gb > 0 ? Math.floor(body.traffic_limit_gb) : null;
  }

  const note =
    typeof body.note === 'string' ? body.note.trim() : existing.note;

  const announce =
    typeof body.announce === 'string' ? body.announce.trim() : existing.announce;

  let maxDevices = existing.max_devices;
  if (body.max_devices === null) {
    maxDevices = null;
  } else if (typeof body.max_devices === 'number' && Number.isFinite(body.max_devices)) {
    maxDevices = body.max_devices > 0 ? Math.floor(body.max_devices) : null;
  }

  const now = Math.floor(Date.now() / 1000);
  try {
    const updated = await c.env.DB.prepare(
      `UPDATE users
       SET name = ?, token = ?, profile_title = ?, is_active = ?, expires_at = ?, traffic_limit_gb = ?, max_devices = ?, announce = ?, note = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
    )
      .bind(
        name,
        token,
        profileTitle,
        isActive,
        expiresAt,
        trafficLimitGb,
        maxDevices,
        announce,
        note,
        now,
        userId,
      )
      .first<UserRow>();

    return c.json({ user: updated }, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return c.json({ error: 'Такой токен уже занят другим пользователем' }, 409);
    }
    throw err;
  }
});

adminRoutes.post('/users/:id/rotate-token', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  const newToken = generateToken(20);
  const updated = await c.env.DB.prepare(
    'UPDATE users SET token = ?, updated_at = ? WHERE id = ? RETURNING *',
  )
    .bind(newToken, now, userId)
    .first<UserRow>();

  if (!updated) {
    return c.json({ error: 'Пользователь не найден' }, 404);
  }

  return c.json({ user: updated }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.delete('/users/:id', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  const results = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM user_devices WHERE user_id = ?').bind(userId),
    c.env.DB.prepare('DELETE FROM links WHERE user_id = ?').bind(userId),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);

  const userDeleteResult = results[2];
  if (!userDeleteResult || userDeleteResult.meta.changes === 0) {
    return c.json({ error: 'Пользователь не найден' }, 404);
  }

  return c.json({ ok: true });
});

adminRoutes.delete('/users/:id/devices/:deviceId', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  const deviceId = parsePositiveInt(c.req.param('deviceId'));
  if (!userId || !deviceId) {
    return c.json({ error: 'Некорректные параметры' }, 400);
  }

  const res = await c.env.DB.prepare(
    'DELETE FROM user_devices WHERE id = ? AND user_id = ?',
  )
    .bind(deviceId, userId)
    .run();

  if (res.meta.changes === 0) {
    return c.json({ error: 'Устройство не найдено' }, 404);
  }
  return c.json({ ok: true });
});

adminRoutes.delete('/users/:id/devices', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  await c.env.DB.prepare('DELETE FROM user_devices WHERE user_id = ?')
    .bind(userId)
    .run();
  return c.json({ ok: true });
});

adminRoutes.post('/users/:id/links/clone', async (c) => {
  const targetUserId = parsePositiveInt(c.req.param('id'));
  if (!targetUserId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  let body: {
    sourceUserId?: unknown;
    find?: unknown;
    replace?: unknown;
    mode?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const sourceUserId =
    typeof body.sourceUserId === 'number' && Number.isInteger(body.sourceUserId)
      ? body.sourceUserId
      : 0;
  if (sourceUserId <= 0) {
    return c.json({ error: 'Выберите исходного пользователя' }, 400);
  }
  if (sourceUserId === targetUserId) {
    return c.json({ error: 'Нельзя клонировать ссылки в того же пользователя' }, 400);
  }

  const [targetUser, sourceLinksResult] = await Promise.all([
    c.env.DB.prepare('SELECT id FROM users WHERE id = ?')
      .bind(targetUserId)
      .first<{ id: number }>(),
    c.env.DB.prepare(
      'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
    )
      .bind(sourceUserId)
      .all<LinkRow>(),
  ]);

  if (!targetUser) {
    return c.json({ error: 'Целевой пользователь не найден' }, 404);
  }
  if (sourceLinksResult.results.length === 0) {
    return c.json({ error: 'У выбранного пользователя нет профилей' }, 400);
  }

  const find = typeof body.find === 'string' ? body.find : '';
  const replace = typeof body.replace === 'string' ? body.replace : '';
  const mode = body.mode === 'replace' ? 'replace' : 'append';

  const clonedItems: Array<{ url: string; label: string; scheme: string; is_active: number }> = [];
  for (const row of sourceLinksResult.results) {
    const nextUrl = find ? row.url.split(find).join(replace) : row.url;
    const parsed = extractLinkMetadata(nextUrl);
    if (!parsed) {
      return c.json(
        { error: `После замены ссылка стала некорректной: ${nextUrl.slice(0, 80)}` },
        400,
      );
    }
    const oldParsed = extractLinkMetadata(row.url);
    const keepCustomLabel = row.label && oldParsed && row.label !== oldParsed.label;
    clonedItems.push({
      url: parsed.url,
      label: keepCustomLabel ? row.label : parsed.label,
      scheme: parsed.scheme,
      is_active: row.is_active,
    });
  }

  const now = Math.floor(Date.now() / 1000);
  let startOrder = 0;
  if (mode === 'append') {
    const maxRow = await c.env.DB.prepare(
      'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM links WHERE user_id = ?',
    )
      .bind(targetUserId)
      .first<{ max_order: number }>();
    startOrder = (maxRow?.max_order ?? -1) + 1;
  }

  const statements: D1PreparedStatement[] = [];
  if (mode === 'replace') {
    statements.push(
      c.env.DB.prepare('DELETE FROM links WHERE user_id = ?').bind(targetUserId),
    );
  }

  const insertStmt = c.env.DB.prepare(
    `INSERT INTO links (user_id, url, label, scheme, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  clonedItems.forEach((item, index) => {
    statements.push(
      insertStmt.bind(
        targetUserId,
        item.url,
        item.label,
        item.scheme,
        item.is_active,
        startOrder + index,
        now,
        now,
      ),
    );
  });
  statements.push(
    c.env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, targetUserId),
  );

  await c.env.DB.batch(statements);

  const { results: links } = await c.env.DB.prepare(
    'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
  )
    .bind(targetUserId)
    .all<LinkRow>();

  return c.json({ links, added: clonedItems.length }, 201, {
    'Cache-Control': 'no-store',
  });
});

adminRoutes.post('/users/:id/links', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  const user = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: number }>();
  if (!user) {
    return c.json({ error: 'Пользователь не найден' }, 404);
  }

  let body: {
    links?: unknown;
    urls?: unknown;
    url?: unknown;
    json?: unknown;
    jsonMode?: unknown;
    label?: unknown;
    mode?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const resolved = resolveLinkSubmission(body);
  if (!resolved.ok) {
    return c.json(
      resolved.invalid ? { error: resolved.error, invalid: resolved.invalid } : { error: resolved.error },
      400,
    );
  }
  const { mode, items } = resolved;

  const now = Math.floor(Date.now() / 1000);
  let startOrder = 0;
  if (mode === 'append') {
    const maxRow = await c.env.DB.prepare(
      'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM links WHERE user_id = ?',
    )
      .bind(userId)
      .first<{ max_order: number }>();
    startOrder = (maxRow?.max_order ?? -1) + 1;
  }

  const statements: D1PreparedStatement[] = [];
  if (mode === 'replace') {
    statements.push(c.env.DB.prepare('DELETE FROM links WHERE user_id = ?').bind(userId));
  }

  const insertStmt = c.env.DB.prepare(
    `INSERT INTO links (user_id, url, label, scheme, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
  );
  items.forEach((item, index) => {
    statements.push(
      insertStmt.bind(
        userId,
        item.url,
        item.label,
        item.scheme,
        startOrder + index,
        now,
        now,
      ),
    );
  });

  statements.push(
    c.env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, userId),
  );

  await c.env.DB.batch(statements);

  const { results: links } = await c.env.DB.prepare(
    'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
  )
    .bind(userId)
    .all<LinkRow>();

  return c.json(
    { links, added: items.length },
    mode === 'replace' ? 200 : 201,
    { 'Cache-Control': 'no-store' },
  );
});

adminRoutes.delete('/users/:id/links', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM links WHERE user_id = ?').bind(userId),
    c.env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, userId),
  ]);

  return c.json({ ok: true });
});

adminRoutes.patch('/users/:id/links/reorder', async (c) => {
  const userId = parsePositiveInt(c.req.param('id'));
  if (!userId) {
    return c.json({ error: 'Некорректный ID пользователя' }, 400);
  }

  let body: { linkIds?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  if (!Array.isArray(body.linkIds) || body.linkIds.length === 0) {
    return c.json({ error: 'Передайте массив linkIds' }, 400);
  }

  const ids = body.linkIds.filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0,
  );
  if (ids.length !== body.linkIds.length) {
    return c.json({ error: 'Некорректный список linkIds' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  const updateStmt = c.env.DB.prepare(
    'UPDATE links SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?',
  );
  const statements: D1PreparedStatement[] = ids.map((linkId, index) =>
    updateStmt.bind(index, now, linkId, userId),
  );
  statements.push(
    c.env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, userId),
  );

  await c.env.DB.batch(statements);

  const { results: links } = await c.env.DB.prepare(
    'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
  )
    .bind(userId)
    .all<LinkRow>();

  return c.json({ links }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.patch('/links/:linkId', async (c) => {
  const linkId = parsePositiveInt(c.req.param('linkId'));
  if (!linkId) {
    return c.json({ error: 'Некорректный ID ссылки' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM links WHERE id = ?')
    .bind(linkId)
    .first<LinkRow>();
  if (!existing) {
    return c.json({ error: 'Ссылка не найдена' }, 404);
  }

  let body: {
    url?: unknown;
    label?: unknown;
    is_active?: unknown;
    sort_order?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  let url = existing.url;
  let scheme = existing.scheme;
  let derivedLabel = existing.label;

  if (typeof body.url === 'string') {
    const parsed = extractLinkMetadata(body.url);
    if (!parsed) {
      return c.json({ error: 'Некорректный формат ссылки (ожидается любая URI-схема, например protocol://...)' }, 400);
    }
    url = parsed.url;
    scheme = parsed.scheme;
    if (typeof body.label !== 'string') {
      derivedLabel = parsed.label;
    }
  }

  const label =
    typeof body.label === 'string' ? body.label.trim() : derivedLabel;

  const isActive =
    typeof body.is_active === 'boolean'
      ? body.is_active
        ? 1
        : 0
      : typeof body.is_active === 'number'
        ? body.is_active
          ? 1
          : 0
        : existing.is_active;

  const sortOrder =
    typeof body.sort_order === 'number' && Number.isInteger(body.sort_order)
      ? body.sort_order
      : existing.sort_order;

  const now = Math.floor(Date.now() / 1000);
  const [updated] = await Promise.all([
    c.env.DB.prepare(
      `UPDATE links
       SET url = ?, label = ?, scheme = ?, is_active = ?, sort_order = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
    )
      .bind(url, label, scheme, isActive, sortOrder, now, linkId)
      .first<LinkRow>(),
    c.env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?')
      .bind(now, existing.user_id)
      .run(),
  ]);

  return c.json({ link: updated }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.delete('/links/:linkId', async (c) => {
  const linkId = parsePositiveInt(c.req.param('linkId'));
  if (!linkId) {
    return c.json({ error: 'Некорректный ID ссылки' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT id, user_id FROM links WHERE id = ?')
    .bind(linkId)
    .first<{ id: number; user_id: number }>();
  if (!existing) {
    return c.json({ error: 'Ссылка не найдена' }, 404);
  }

  const now = Math.floor(Date.now() / 1000);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM links WHERE id = ?').bind(linkId),
    c.env.DB.prepare('UPDATE users SET updated_at = ? WHERE id = ?').bind(now, existing.user_id),
  ]);

  return c.json({ ok: true });
});

adminRoutes.get('/routing-links', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM routing_links ORDER BY sort_order ASC, id ASC',
  ).all<RoutingLinkRow>();

  return c.json({ links: results }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.post('/routing-links', async (c) => {
  let body: {
    links?: unknown;
    urls?: unknown;
    url?: unknown;
    json?: unknown;
    jsonMode?: unknown;
    label?: unknown;
    mode?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const resolved = resolveLinkSubmission(body);
  if (!resolved.ok) {
    return c.json(
      resolved.invalid ? { error: resolved.error, invalid: resolved.invalid } : { error: resolved.error },
      400,
    );
  }
  const { mode, items } = resolved;

  const now = Math.floor(Date.now() / 1000);
  let startOrder = 0;
  if (mode === 'append') {
    const maxRow = await c.env.DB.prepare(
      'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM routing_links',
    ).first<{ max_order: number }>();
    startOrder = (maxRow?.max_order ?? -1) + 1;
  }

  const statements: D1PreparedStatement[] = [];
  if (mode === 'replace') {
    statements.push(c.env.DB.prepare('DELETE FROM routing_links'));
  }

  const insertStmt = c.env.DB.prepare(
    `INSERT INTO routing_links (url, label, scheme, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
  );
  items.forEach((item, index) => {
    statements.push(
      insertStmt.bind(item.url, item.label, item.scheme, startOrder + index, now, now),
    );
  });

  if (statements.length > 0) {
    await c.env.DB.batch(statements);
  }

  const { results: links } = await c.env.DB.prepare(
    'SELECT * FROM routing_links ORDER BY sort_order ASC, id ASC',
  ).all<RoutingLinkRow>();

  return c.json(
    { links, added: items.length },
    mode === 'replace' ? 200 : 201,
    { 'Cache-Control': 'no-store' },
  );
});

adminRoutes.delete('/routing-links', async (c) => {
  await c.env.DB.prepare('DELETE FROM routing_links').run();
  return c.json({ ok: true });
});

adminRoutes.patch('/routing-links/reorder', async (c) => {
  let body: { linkIds?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  if (!Array.isArray(body.linkIds) || body.linkIds.length === 0) {
    return c.json({ error: 'Передайте массив linkIds' }, 400);
  }

  const ids = body.linkIds.filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0,
  );
  if (ids.length !== body.linkIds.length) {
    return c.json({ error: 'Некорректный список linkIds' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  const updateStmt = c.env.DB.prepare(
    'UPDATE routing_links SET sort_order = ?, updated_at = ? WHERE id = ?',
  );
  await c.env.DB.batch(ids.map((linkId, index) => updateStmt.bind(index, now, linkId)));

  const { results: links } = await c.env.DB.prepare(
    'SELECT * FROM routing_links ORDER BY sort_order ASC, id ASC',
  ).all<RoutingLinkRow>();

  return c.json({ links }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.patch('/routing-links/:linkId', async (c) => {
  const linkId = parsePositiveInt(c.req.param('linkId'));
  if (!linkId) {
    return c.json({ error: 'Некорректный ID ссылки' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM routing_links WHERE id = ?')
    .bind(linkId)
    .first<RoutingLinkRow>();
  if (!existing) {
    return c.json({ error: 'Ссылка маршрутизации не найдена' }, 404);
  }

  let body: {
    url?: unknown;
    label?: unknown;
    is_active?: unknown;
    sort_order?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  let url = existing.url;
  let scheme = existing.scheme;
  let derivedLabel = existing.label;

  if (typeof body.url === 'string') {
    const parsed = extractLinkMetadata(body.url);
    if (!parsed) {
      return c.json(
        { error: 'Некорректный формат ссылки (ожидается любая URI-схема, например protocol://...)' },
        400,
      );
    }
    url = parsed.url;
    scheme = parsed.scheme;
    if (typeof body.label !== 'string') {
      derivedLabel = parsed.label;
    }
  }

  const label =
    typeof body.label === 'string' ? body.label.trim() : derivedLabel;

  const isActive =
    typeof body.is_active === 'boolean'
      ? body.is_active
        ? 1
        : 0
      : typeof body.is_active === 'number'
        ? body.is_active
          ? 1
          : 0
        : existing.is_active;

  const sortOrder =
    typeof body.sort_order === 'number' && Number.isInteger(body.sort_order)
      ? body.sort_order
      : existing.sort_order;

  const now = Math.floor(Date.now() / 1000);
  const updated = await c.env.DB.prepare(
    `UPDATE routing_links
     SET url = ?, label = ?, scheme = ?, is_active = ?, sort_order = ?, updated_at = ?
     WHERE id = ?
     RETURNING *`,
  )
    .bind(url, label, scheme, isActive, sortOrder, now, linkId)
    .first<RoutingLinkRow>();

  return c.json({ link: updated }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.delete('/routing-links/:linkId', async (c) => {
  const linkId = parsePositiveInt(c.req.param('linkId'));
  if (!linkId) {
    return c.json({ error: 'Некорректный ID ссылки' }, 400);
  }

  const res = await c.env.DB.prepare('DELETE FROM routing_links WHERE id = ?')
    .bind(linkId)
    .run();
  if (res.meta.changes === 0) {
    return c.json({ error: 'Ссылка маршрутизации не найдена' }, 404);
  }

  return c.json({ ok: true });
});

adminRoutes.get('/settings', async (c) => {
  const settings = await loadGlobalSettings(c.env.DB);
  return c.json({ settings }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.put('/settings', async (c) => {
  let body: Partial<GlobalSettings>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const current = await loadGlobalSettings(c.env.DB);
  const next: GlobalSettings = {
    default_profile_title:
      typeof body.default_profile_title === 'string'
        ? body.default_profile_title.trim()
        : current.default_profile_title,
    update_interval_hours:
      typeof body.update_interval_hours === 'string' ||
      typeof body.update_interval_hours === 'number'
        ? String(body.update_interval_hours).trim()
        : current.update_interval_hours,
    support_url:
      typeof body.support_url === 'string'
        ? body.support_url.trim()
        : current.support_url,
    web_page_url:
      typeof body.web_page_url === 'string'
        ? body.web_page_url.trim()
        : current.web_page_url,
    announce:
      typeof body.announce === 'string'
        ? body.announce.trim()
        : current.announce,
    expired_behavior:
      body.expired_behavior === 'empty' || body.expired_behavior === 'http_403'
        ? body.expired_behavior
        : current.expired_behavior,
    routing_position:
      body.routing_position === 'before' || body.routing_position === 'after'
        ? body.routing_position
        : current.routing_position,
  };

  const interval = Number.parseInt(next.update_interval_hours, 10);
  if (!Number.isFinite(interval) || interval < 1 || interval > 720) {
    return c.json(
      { error: 'Интервал обновления должен быть числом от 1 до 720 часов' },
      400,
    );
  }
  next.update_interval_hours = String(interval);

  const upsert = c.env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );

  await c.env.DB.batch(
    Object.entries(next).map(([key, value]) => upsert.bind(key, value)),
  );

  return c.json({ settings: next }, 200, { 'Cache-Control': 'no-store' });
});

adminRoutes.post('/tools/replace', async (c) => {
  let body: {
    find?: unknown;
    replace?: unknown;
    scope?: unknown;
    userId?: unknown;
    dryRun?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  const find = typeof body.find === 'string' ? body.find : '';
  const replace = typeof body.replace === 'string' ? body.replace : '';
  if (!find) {
    return c.json({ error: 'Укажите подстроку для поиска' }, 400);
  }

  const scope =
    body.scope === 'users' ||
    body.scope === 'routing' ||
    body.scope === 'user'
      ? body.scope
      : 'all';
  const dryRun = Boolean(body.dryRun);
  const targetUserId =
    typeof body.userId === 'number' && Number.isInteger(body.userId) && body.userId > 0
      ? body.userId
      : null;

  if (scope === 'user' && !targetUserId) {
    return c.json({ error: 'Выберите пользователя для замены' }, 400);
  }

  const userLinks: LinkRow[] =
    scope === 'routing'
      ? []
      : scope === 'user'
        ? (
            await c.env.DB.prepare('SELECT * FROM links WHERE user_id = ?')
              .bind(targetUserId)
              .all<LinkRow>()
          ).results
        : (await c.env.DB.prepare('SELECT * FROM links').all<LinkRow>()).results;

  const routingLinks: RoutingLinkRow[] =
    scope === 'users' || scope === 'user'
      ? []
      : (await c.env.DB.prepare('SELECT * FROM routing_links').all<RoutingLinkRow>())
          .results;

  const updates: Array<{
    table: 'links' | 'routing_links';
    id: number;
    label: string;
    scheme: string;
    before: string;
    after: string;
  }> = [];

  for (const row of userLinks) {
    if (!row.url.includes(find)) continue;
    const afterUrl = row.url.split(find).join(replace);
    const parsed = extractLinkMetadata(afterUrl);
    if (!parsed) {
      return c.json(
        { error: `После замены ссылка #${row.id} стала некорректной: ${afterUrl.slice(0, 80)}` },
        400,
      );
    }
    const oldParsed = extractLinkMetadata(row.url);
    const nextLabel =
      row.label && oldParsed && row.label !== oldParsed.label ? row.label : parsed.label;
    updates.push({
      table: 'links',
      id: row.id,
      label: nextLabel,
      scheme: parsed.scheme,
      before: row.url,
      after: parsed.url,
    });
  }

  for (const row of routingLinks) {
    if (!row.url.includes(find)) continue;
    const afterUrl = row.url.split(find).join(replace);
    const parsed = extractLinkMetadata(afterUrl);
    if (!parsed) {
      return c.json(
        {
          error: `После замены ссылка маршрутизации #${row.id} стала некорректной: ${afterUrl.slice(0, 80)}`,
        },
        400,
      );
    }
    const oldParsed = extractLinkMetadata(row.url);
    const nextLabel =
      row.label && oldParsed && row.label !== oldParsed.label ? row.label : parsed.label;
    updates.push({
      table: 'routing_links',
      id: row.id,
      label: nextLabel,
      scheme: parsed.scheme,
      before: row.url,
      after: parsed.url,
    });
  }

  if (dryRun) {
    return c.json(
      {
        dryRun: true,
        matched: updates.length,
        previews: updates.slice(0, 20).map((u) => ({
          table: u.table,
          id: u.id,
          label: u.label,
          before: u.before,
          after: u.after,
        })),
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const stmts: D1PreparedStatement[] = updates.map((u) =>
    u.table === 'links'
      ? c.env.DB.prepare(
          'UPDATE links SET url = ?, label = ?, scheme = ?, updated_at = ? WHERE id = ?',
        ).bind(u.after, u.label, u.scheme, now, u.id)
      : c.env.DB.prepare(
          'UPDATE routing_links SET url = ?, label = ?, scheme = ?, updated_at = ? WHERE id = ?',
        ).bind(u.after, u.label, u.scheme, now, u.id),
  );

  for (let i = 0; i < stmts.length; i += 100) {
    await c.env.DB.batch(stmts.slice(i, i + 100));
  }

  return c.json(
    { dryRun: false, updated: updates.length },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

adminRoutes.get('/qr', (c) => {
  const text = (c.req.query('text') ?? '').trim();
  if (!text || text.length > 2048) {
    return c.text('Invalid QR text', 400);
  }
  const svg = renderSVG(text, {
    ecc: 'M',
    border: 2,
    pixelSize: 8,
    whiteColor: '#ffffff',
    blackColor: '#0f172a',
  });
  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
});

adminRoutes.get('/backup', async (c) => {
  const [settings, routingRes, usersRes, linksRes, devicesRes] = await Promise.all([
    loadGlobalSettings(c.env.DB),
    c.env.DB.prepare('SELECT * FROM routing_links ORDER BY sort_order ASC, id ASC').all<RoutingLinkRow>(),
    c.env.DB.prepare('SELECT * FROM users ORDER BY id ASC').all<UserRow>(),
    c.env.DB.prepare('SELECT * FROM links ORDER BY user_id ASC, sort_order ASC, id ASC').all<LinkRow>(),
    c.env.DB.prepare('SELECT * FROM user_devices ORDER BY user_id ASC, id ASC').all<UserDeviceRow>(),
  ]);

  const linksByUser = new Map<number, LinkRow[]>();
  for (const l of linksRes.results) {
    const arr = linksByUser.get(l.user_id) ?? [];
    arr.push(l);
    linksByUser.set(l.user_id, arr);
  }

  const devicesByUser = new Map<number, UserDeviceRow[]>();
  for (const d of devicesRes.results) {
    const arr = devicesByUser.get(d.user_id) ?? [];
    arr.push(d);
    devicesByUser.set(d.user_id, arr);
  }

  const nowDate = new Date().toISOString().slice(0, 10);
  const payload = {
    version: 1,
    exported_at: Math.floor(Date.now() / 1000),
    settings,
    routing_links: routingRes.results,
    users: usersRes.results.map((u) => ({
      ...u,
      links: linksByUser.get(u.id) ?? [],
      devices: devicesByUser.get(u.id) ?? [],
    })),
  };

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="subpanel-backup-${nowDate}.json"`,
      'Cache-Control': 'no-store',
    },
  });
});

adminRoutes.post('/backup/import', async (c) => {
  let body: { backup?: unknown; mode?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Некорректный JSON' }, 400);
  }

  if (!body.backup || typeof body.backup !== 'object' || Array.isArray(body.backup)) {
    return c.json({ error: 'Ожидается JSON-объект бэкапа' }, 400);
  }

  const backup = body.backup as Record<string, unknown>;
  if (!Array.isArray(backup.users)) {
    return c.json({ error: 'В файле бэкапа отсутствует массив users' }, 400);
  }

  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const rawRouting = Array.isArray(backup.routing_links) ? backup.routing_links : [];
  const rawUsers = backup.users;

  // Validate users before mutating database
  const parsedUsers: Array<{
    name: string;
    token: string;
    profile_title: string | null;
    is_active: number;
    expires_at: number | null;
    traffic_limit_gb: number | null;
    max_devices: number | null;
    announce: string;
    note: string;
    last_fetched_at: number | null;
    fetch_count: number;
    last_user_agent: string;
    last_country: string;
    created_at: number;
    updated_at: number;
    links: Array<{
      url: string;
      label: string;
      scheme: string;
      is_active: number;
      sort_order: number;
      created_at: number;
      updated_at: number;
    }>;
  }> = [];

  const seenTokens = new Set<string>();
  const now = Math.floor(Date.now() / 1000);

  for (let i = 0; i < rawUsers.length; i++) {
    const rawU = rawUsers[i];
    if (!rawU || typeof rawU !== 'object' || Array.isArray(rawU)) {
      return c.json({ error: `Некорректная запись пользователя #${i + 1}` }, 400);
    }
    const u = rawU as Record<string, unknown>;
    const name = typeof u.name === 'string' ? u.name.trim() : '';
    const token = typeof u.token === 'string' ? u.token.trim() : '';
    if (!name || !isValidTokenFormat(token)) {
      return c.json(
        { error: `Некорректное имя или токен у пользователя #${i + 1}` },
        400,
      );
    }
    if (seenTokens.has(token)) {
      return c.json({ error: `Дублирующийся токен в бэкапе: ${token}` }, 400);
    }
    seenTokens.add(token);

    const rawUserLinks = Array.isArray(u.links) ? u.links : [];
    const parsedUserLinks = [];
    for (let j = 0; j < rawUserLinks.length; j++) {
      const rl = rawUserLinks[j] as Record<string, unknown>;
      const url = typeof rl?.url === 'string' ? rl.url.trim() : '';
      const meta = extractLinkMetadata(url);
      if (!meta) {
        return c.json(
          { error: `Некорректная ссылка #${j + 1} у пользователя «${name}»` },
          400,
        );
      }
      parsedUserLinks.push({
        url: meta.url,
        label: typeof rl.label === 'string' && rl.label.trim() ? rl.label.trim() : meta.label,
        scheme: meta.scheme,
        is_active: rl.is_active === 0 || rl.is_active === false ? 0 : 1,
        sort_order: typeof rl.sort_order === 'number' ? rl.sort_order : j,
        created_at: typeof rl.created_at === 'number' ? rl.created_at : now,
        updated_at: typeof rl.updated_at === 'number' ? rl.updated_at : now,
      });
    }

    parsedUsers.push({
      name,
      token,
      profile_title:
        typeof u.profile_title === 'string' && u.profile_title.trim()
          ? u.profile_title.trim()
          : null,
      is_active: u.is_active === 0 || u.is_active === false ? 0 : 1,
      expires_at: typeof u.expires_at === 'number' && u.expires_at > 0 ? Math.floor(u.expires_at) : null,
      traffic_limit_gb:
        typeof u.traffic_limit_gb === 'number' && u.traffic_limit_gb > 0
          ? Math.floor(u.traffic_limit_gb)
          : null,
      max_devices:
        typeof u.max_devices === 'number' && u.max_devices > 0
          ? Math.floor(u.max_devices)
          : null,
      announce: typeof u.announce === 'string' ? u.announce.trim() : '',
      note: typeof u.note === 'string' ? u.note.trim() : '',
      last_fetched_at: typeof u.last_fetched_at === 'number' ? u.last_fetched_at : null,
      fetch_count: typeof u.fetch_count === 'number' ? u.fetch_count : 0,
      last_user_agent: typeof u.last_user_agent === 'string' ? u.last_user_agent : '',
      last_country: typeof u.last_country === 'string' ? u.last_country : '',
      created_at: typeof u.created_at === 'number' ? u.created_at : now,
      updated_at: typeof u.updated_at === 'number' ? u.updated_at : now,
      links: parsedUserLinks,
    });
  }

  const parsedRouting: Array<{
    url: string;
    label: string;
    scheme: string;
    is_active: number;
    sort_order: number;
    created_at: number;
    updated_at: number;
  }> = [];

  for (let i = 0; i < rawRouting.length; i++) {
    const r = rawRouting[i] as Record<string, unknown>;
    const url = typeof r?.url === 'string' ? r.url.trim() : '';
    const meta = extractLinkMetadata(url);
    if (!meta) {
      return c.json({ error: `Некорректная ссылка маршрутизации #${i + 1}` }, 400);
    }
    parsedRouting.push({
      url: meta.url,
      label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : meta.label,
      scheme: meta.scheme,
      is_active: r.is_active === 0 || r.is_active === false ? 0 : 1,
      sort_order: typeof r.sort_order === 'number' ? r.sort_order : i,
      created_at: typeof r.created_at === 'number' ? r.created_at : now,
      updated_at: typeof r.updated_at === 'number' ? r.updated_at : now,
    });
  }

  if (mode === 'replace') {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM user_devices'),
      c.env.DB.prepare('DELETE FROM links'),
      c.env.DB.prepare('DELETE FROM users'),
      c.env.DB.prepare('DELETE FROM routing_links'),
    ]);
  }

  if (mode === 'replace' && backup.settings && typeof backup.settings === 'object') {
    const upsert = c.env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    const allowedKeys = new Set([
      'default_profile_title',
      'update_interval_hours',
      'support_url',
      'web_page_url',
      'announce',
      'expired_behavior',
      'routing_position',
    ]);
    const settingsStmts = Object.entries(backup.settings as Record<string, unknown>)
      .filter(([k, v]) => allowedKeys.has(k) && typeof v === 'string')
      .map(([k, v]) => upsert.bind(k, v as string));
    if (settingsStmts.length > 0) {
      await c.env.DB.batch(settingsStmts);
    }
  }

  let routingAdded = 0;
  if (parsedRouting.length > 0) {
    const existingRouting =
      mode === 'merge'
        ? new Set(
            (
              await c.env.DB.prepare('SELECT url FROM routing_links').all<{ url: string }>()
            ).results.map((r) => r.url),
          )
        : new Set<string>();
    const insertRouting = c.env.DB.prepare(
      `INSERT INTO routing_links (url, label, scheme, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const routingStmts: D1PreparedStatement[] = [];
    for (const r of parsedRouting) {
      if (existingRouting.has(r.url)) continue;
      routingStmts.push(
        insertRouting.bind(
          r.url,
          r.label,
          r.scheme,
          r.is_active,
          r.sort_order,
          r.created_at,
          r.updated_at,
        ),
      );
      routingAdded++;
    }
    for (let i = 0; i < routingStmts.length; i += 100) {
      await c.env.DB.batch(routingStmts.slice(i, i + 100));
    }
  }

  const existingTokens =
    mode === 'merge'
      ? new Set(
          (await c.env.DB.prepare('SELECT token FROM users').all<{ token: string }>())
            .results.map((u) => u.token),
        )
      : new Set<string>();

  let usersAdded = 0;
  let usersSkipped = 0;
  let linksAdded = 0;

  for (const u of parsedUsers) {
    if (existingTokens.has(u.token)) {
      usersSkipped++;
      continue;
    }
    const created = await c.env.DB.prepare(
      `INSERT INTO users (name, token, profile_title, is_active, expires_at, traffic_limit_gb, max_devices, announce, note, last_fetched_at, fetch_count, last_user_agent, last_country, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
    )
      .bind(
        u.name,
        u.token,
        u.profile_title,
        u.is_active,
        u.expires_at,
        u.traffic_limit_gb,
        u.max_devices,
        u.announce,
        u.note,
        u.last_fetched_at,
        u.fetch_count,
        u.last_user_agent,
        u.last_country,
        u.created_at,
        u.updated_at,
      )
      .first<{ id: number }>();

    if (!created) continue;
    usersAdded++;

    if (u.links.length > 0) {
      const insertLink = c.env.DB.prepare(
        `INSERT INTO links (user_id, url, label, scheme, is_active, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const stmts = u.links.map((l) =>
        insertLink.bind(
          created.id,
          l.url,
          l.label,
          l.scheme,
          l.is_active,
          l.sort_order,
          l.created_at,
          l.updated_at,
        ),
      );
      for (let i = 0; i < stmts.length; i += 100) {
        await c.env.DB.batch(stmts.slice(i, i + 100));
      }
      linksAdded += u.links.length;
    }
  }

  return c.json(
    { ok: true, usersAdded, usersSkipped, linksAdded, routingAdded },
    200,
    { 'Cache-Control': 'no-store' },
  );
});
