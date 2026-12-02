import { Hono } from 'hono';
import { adminRoutes } from './routes/admin';
import { handleSubscriptionRequest } from './routes/sub';
import type { Env } from './types';

function normalizePrefix(raw: string | undefined, fallback: string): string {
  const val = (raw ?? fallback).trim();
  if (!val || val === '/') return '/';
  const withLead = val.startsWith('/') ? val : `/${val}`;
  return withLead.replace(/\/+$/, '') || '/';
}

async function serveAsset(
  env: Env,
  requestUrl: string,
  assetPath: string,
  originalRequest: Request,
): Promise<Response> {
  if (!env.ASSETS) {
    return new Response('Assets binding unavailable', { status: 404 });
  }
  const targetUrl = new URL(assetPath, requestUrl);
  const assetRequest = new Request(targetUrl.toString(), {
    method: originalRequest.method,
    headers: originalRequest.headers,
  });
  return env.ASSETS.fetch(assetRequest);
}

export function createApp(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.route('/api/admin', adminRoutes);

  app.all('*', async (c) => {
    const method = c.req.method.toUpperCase();
    const url = new URL(c.req.url);
    const pathname = url.pathname;

    const subPrefix = normalizePrefix(c.env.SUB_PREFIX, '/sub');
    const adminPath = normalizePrefix(c.env.ADMIN_PATH, '/admin');
    const rootBehavior = c.env.ROOT_BEHAVIOR === '404' ? '404' : 'redirect';

    // 1. Admin SPA entry path
    if (
      (method === 'GET' || method === 'HEAD') &&
      (pathname === adminPath || (adminPath !== '/' && pathname === `${adminPath}/`))
    ) {
      const resp = await serveAsset(c.env, c.req.url, '/index.html', c.req.raw);
      const headers = new Headers(resp.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(resp.body, { status: resp.status, headers });
    }

    // 2. Root path behavior
    if ((method === 'GET' || method === 'HEAD') && pathname === '/') {
      if (rootBehavior === '404') {
        return c.text('Not Found', 404);
      }
      return c.redirect(adminPath, 302);
    }

    // 3. Prevent direct /index.html bypass when root is hidden
    if (pathname === '/index.html' && rootBehavior === '404' && adminPath !== '/index.html') {
      return c.text('Not Found', 404);
    }

    // 4. Static assets (/styles.css, /app.js, etc.)
    if (
      (method === 'GET' || method === 'HEAD') &&
      c.env.ASSETS &&
      (pathname === '/styles.css' || pathname === '/app.js' || pathname === '/favicon.svg')
    ) {
      const assetResp = await c.env.ASSETS.fetch(c.req.raw);
      if (assetResp.status !== 404) {
        return assetResp;
      }
    }

    // 5. Public subscription endpoint: GET <SUB_PREFIX>/<token>
    if (method === 'GET' || method === 'HEAD') {
      const subBase = subPrefix === '/' ? '/' : `${subPrefix}/`;
      if (pathname.startsWith(subBase)) {
        const rest = pathname.slice(subBase.length);
        // Only single path segment (no nested slashes)
        if (rest && !rest.includes('/')) {
          const response = await handleSubscriptionRequest(c, rest);
          if (method === 'HEAD') {
            return new Response(null, {
              status: response.status,
              headers: response.headers,
            });
          }
          return response;
        }
      }
    }

    // 6. Any other static assets
    if ((method === 'GET' || method === 'HEAD') && c.env.ASSETS) {
      const assetResp = await c.env.ASSETS.fetch(c.req.raw);
      if (assetResp.status !== 404) {
        return assetResp;
      }
    }

    return c.text('Not Found', 404);
  });

  return app;
}

const app = createApp();
export default app;
