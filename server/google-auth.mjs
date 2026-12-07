import { createPrivateKey, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PlanningError } from '../shared/domain.mjs';
import { readUpstreamJson } from './http-json.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

function authError() {
  return new PlanningError('Could not obtain Google OAuth credentials.', { status: 502, code: 'GOOGLE_AUTH_ERROR' });
}

export async function createGoogleAuth({ project, accessToken, serviceAccountPath }, fetcher = fetch) {
  const configured = Boolean(project && (accessToken || serviceAccountPath));
  let account;
  if (configured && !accessToken) {
    try {
      const payload = JSON.parse(await readFile(serviceAccountPath, 'utf8'));
      if (payload.type !== 'service_account' || typeof payload.client_email !== 'string'
        || !/^[^\s@]+@[^\s@]+$/.test(payload.client_email)) throw authError();
      const key = createPrivateKey(payload.private_key);
      if (key.asymmetricKeyType !== 'rsa') throw authError();
      account = { email: payload.client_email, key };
    } catch {
      throw authError();
    }
  }

  let cached;
  let exchange;
  async function exchangeToken() {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claim = [
      encode({ alg: 'RS256', typ: 'JWT' }),
      encode({ iss: account.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }),
    ].join('.');
    const signature = sign('RSA-SHA256', Buffer.from(claim), account.key).toString('base64url');
    try {
      const response = await fetcher(TOKEN_URL, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}`,
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw authError();
      }
      const { access_token, expires_in } = await readUpstreamJson(response, 64 * 1024);
      if (typeof access_token !== 'string' || !/^[!-~]+$/.test(access_token)
        || !Number.isFinite(expires_in) || expires_in <= 0) throw authError();
      cached = { token: access_token, expires: now + expires_in };
      return cached.token;
    } catch {
      throw authError();
    }
  }

  return {
    configured, project,
    async token() {
      if (!configured) {
        throw new PlanningError('Configure a Google project and OAuth credentials first.', { status: 503, code: 'GOOGLE_NOT_CONFIGURED' });
      }
      if (accessToken) return accessToken;
      if (cached && cached.expires > Math.floor(Date.now() / 1000) + 60) return cached.token;
      exchange ??= exchangeToken().finally(() => { exchange = null; });
      return exchange;
    },
  };
}
