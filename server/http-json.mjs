import { PlanningError, isRecord, requirePlanning } from '../shared/domain.mjs';

export const BODY_LIMIT = 64 * 1024;

export async function readJson(req, { optional = false } = {}) {
  const tooLarge = () => new PlanningError('JSON body exceeds 64 KiB.', { status: 413, code: 'BODY_TOO_LARGE' });
  if (Number(req.headers['content-length']) > BODY_LIMIT) throw tooLarge();
  const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  const chunks = [];
  let received = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    received += chunk.length;
    if (received > BODY_LIMIT) throw tooLarge();
    chunks.push(chunk);
  }
  if (optional && received === 0) return {};
  if (contentType !== 'application/json') {
    throw new PlanningError('Send application/json.', { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
  }
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new PlanningError('Malformed JSON body.', { code: 'INVALID_JSON' });
  }
  requirePlanning(isRecord(value), 'The JSON body must be an object.');
  return value;
}

export async function readUpstreamJson(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing upstream response body.');
  const chunks = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) throw new Error('Upstream response exceeds the size limit.');
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
