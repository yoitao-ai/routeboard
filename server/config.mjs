import { isIP } from 'node:net';

function badConfig(name) {
  throw new Error(`Invalid ${name} configuration.`);
}

function cleanUrl(name, value, originOnly) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    badConfig(name);
  }
  const protocols = originOnly ? ['http:', 'https:'] : ['https:'];
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash
    || (originOnly && (url.pathname !== '/' || url.search))) badConfig(name);
  return originOnly ? url.origin : url.href;
}

export function readConfig(env = process.env) {
  const mode = env.ROUTEBOARD_MODE || 'sandbox';
  if (!['sandbox', 'erp'].includes(mode)) badConfig('ROUTEBOARD_MODE');
  const host = env.ROUTEBOARD_HOST || '127.0.0.1';
  if (host !== 'localhost' && !isIP(host)) badConfig('ROUTEBOARD_HOST');
  const port = Number(env.PORT ?? 3000);
  if (!/^\d+$/.test(env.PORT ?? '3000') || !Number.isInteger(port) || port < 0 || port > 65535) badConfig('PORT');

  const allowedOrigin = cleanUrl('ROUTEBOARD_ALLOWED_ORIGIN', env.ROUTEBOARD_ALLOWED_ORIGIN, true);
  const erpUrl = mode === 'erp' ? cleanUrl('ERP_SNAPSHOT_URL', env.ERP_SNAPSHOT_URL, false) : null;
  if (mode === 'erp' && !erpUrl) badConfig('ERP_SNAPSHOT_URL');

  const project = env.GOOGLE_CLOUD_PROJECT || null;
  if (project && !/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{6,20})$/.test(project)) badConfig('GOOGLE_CLOUD_PROJECT');
  for (const key of ['GOOGLE_ACCESS_TOKEN', 'ERP_ACCESS_TOKEN']) {
    if (env[key] && !/^[!-~]+$/.test(env[key])) badConfig(key);
  }
  return {
    host, port, mode, allowedOrigin, erpUrl, erpAccessToken: env.ERP_ACCESS_TOKEN || null,
    google: {
      project, accessToken: env.GOOGLE_ACCESS_TOKEN || null,
      serviceAccountPath: env.GOOGLE_APPLICATION_CREDENTIALS || null,
    },
  };
}
