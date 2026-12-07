import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGoogleAuth } from '../server/google-auth.mjs';

test('service-account auth signs a JWT and shares a single cached OAuth exchange', async t => {
  const scratch = await mkdtemp(fileURLToPath(new URL('./.auth-', import.meta.url)));
  t.after(() => rm(scratch, { force: true, recursive: true }));
  const path = join(scratch, 'account.json');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clientEmail = 'planner@example.test';
  await writeFile(path, JSON.stringify({
    type: 'service_account', client_email: clientEmail,
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }), { mode: 0o600 });
  let exchanges = 0;
  const auth = await createGoogleAuth({
    serviceAccountPath: path, project: 'example-project',
  }, (url, options) => {
    exchanges++;
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [header, payload, signature] = options.body.get('assertion').split('.');
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    assert.equal(claim.iss, clientEmail);
    assert.equal(claim.aud, url);
    assert.equal(claim.scope, 'https://www.googleapis.com/auth/cloud-platform');
    assert.equal(claim.exp - claim.iat, 3600);
    assert.ok(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url')));
    return Response.json({ access_token: 'fixture-oauth-token', expires_in: 3600 });
  });
  assert.deepEqual(await Promise.all([auth.token(), auth.token()]), ['fixture-oauth-token', 'fixture-oauth-token']);
  assert.equal(await auth.token(), 'fixture-oauth-token');
  assert.equal(exchanges, 1);
});

test('a configured access token takes precedence over a key file path', async () => {
  const auth = await createGoogleAuth({ project: 'example-project', accessToken: 'fixture-oauth-token', serviceAccountPath: '/missing-key' });
  assert.equal(await auth.token(), 'fixture-oauth-token');
});
