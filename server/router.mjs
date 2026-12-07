import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { PlanningError } from '../shared/domain.mjs';
import { checkFields } from '../shared/schedule.mjs';
import { readJson } from './http-json.mjs';

const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.avif', 'image/avif'], ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);
const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];
const unbuiltPage = Buffer.from(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Routeboard</title>
<h1>Routeboard</h1>
<p>Build the dispatch console with <code>cd web &amp;&amp; npm install &amp;&amp; npm run build</code>, then reload this page.</p>
</html>
`);

function httpError(status, code, message) {
  return new PlanningError(message, { status, code });
}

function pathFrom(raw) {
  let path;
  try {
    path = decodeURIComponent(raw.split('?')[0]);
  } catch {
    throw httpError(400, 'INVALID_PATH', 'Invalid request path.');
  }
  if (!path.startsWith('/') || path.startsWith('//') || /[%\\\x00-\x1f\x7f]/.test(path)
    || path.split('/').some(segment => segment.startsWith('.'))) {
    throw httpError(400, 'INVALID_PATH', 'Invalid request path.');
  }
  return path;
}

function setHeaders(req, res, { host, allowedOrigin }) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');
  const requestHost = req.headers.host?.toLowerCase();
  const authority = requestHost === '::1' ? '[::1]' : requestHost;
  const hostName = authority?.match(/^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/)?.[1];
  const bindHost = host.includes(':') ? `[${host}]` : host;
  const wildcard = host === '0.0.0.0' || host === '::';
  const matchesBind = !wildcard && hostName === bindHost;
  const localHost = loopbackHosts.includes(hostName) && (wildcard || loopbackHosts.includes(bindHost));
  const allowedHost = allowedOrigin && new URL(allowedOrigin).host === authority;
  if (!hostName || !(matchesBind || localHost || allowedHost)) {
    throw httpError(403, 'FORBIDDEN_HOST', 'Host is not allowed.');
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (origin !== `http://${authority}` && origin !== allowedOrigin) {
      throw httpError(403, 'FORBIDDEN_ORIGIN', 'Origin is not allowed.');
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function createRouter({ config, schedule, optimizer, webRoot }) {
  const api = new Map([
    ['/api/health', ['GET', () => ({ ok: true, mode: config.mode, nodeVersion: process.versions.node, solvers: optimizer.solvers })]],
    ['/api/state', ['GET', () => schedule.read()]],
    ['/api/reset', ['POST', async req => {
      checkFields(await readJson(req, { optional: true }), [], 'reset');
      if (config.mode !== 'sandbox') throw httpError(403, 'RESET_NOT_AVAILABLE', 'Reset is available in sandbox mode.');
      return schedule.reset();
    }]],
    ['/api/setup', ['PATCH', async req => schedule.patch(await readJson(req))]],
    ['/api/optimize/prepare', ['POST', async req => optimizer.prepare(await readJson(req, { optional: true }))]],
    ['/api/optimize/run', ['POST', async req => optimizer.run(await readJson(req))]],
    ['/api/optimize/apply', ['POST', async req => optimizer.apply(await readJson(req))]],
  ]);

  return async (req, res) => {
    let path;
    try {
      setHeaders(req, res, config);
      path = pathFrom(req.url);
      if (path === '/api' || path.startsWith('/api/')) {
        const endpoint = api.get(path);
        if (!endpoint) throw httpError(404, 'NOT_FOUND', 'Endpoint not found.');
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Methods': endpoint[0],
            'Access-Control-Allow-Headers': 'Content-Type',
          });
          res.end();
          return;
        }
        const [method, handle] = endpoint;
        if (req.method !== method) {
          res.setHeader('Allow', `${method}, OPTIONS`);
          throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
        }
        json(res, 200, await handle(req));
        return;
      }

      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD');
        throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      }
      const candidate = resolve(webRoot, `.${path === '/' ? '/index.html' : path}`);
      const contentType = types.get(extname(candidate).toLowerCase());
      if (!contentType || path.split('/').some(segment => segment === 'package.json' || segment === 'node_modules')) {
        throw httpError(404, 'NOT_FOUND', 'File not found.');
      }
      let body;
      try {
        // Keep the build root anchored even if web or dist is replaced by a symlink.
        if (await realpath(candidate) !== candidate) throw httpError(404, 'NOT_FOUND', 'File not found.');
        body = await readFile(candidate);
      } catch (error) {
        if (path === '/' && error.code === 'ENOENT') body = unbuiltPage;
        else if (['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(error.code)) {
          throw httpError(404, 'NOT_FOUND', 'File not found.');
        } else throw error;
      }
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      const expected = error instanceof PlanningError;
      if (!expected) console.error('Unhandled request error', req.method, path ?? '-', error);
      if (res.destroyed) return;
      if (!req.complete || (expected && error.status === 413)) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      const problem = expected ? error : httpError(500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
      json(res, problem.status, { error: { code: problem.code, message: problem.message, status: problem.providerStatus } });
    }
  };
}
