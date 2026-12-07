import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSchedule } from './shared/schedule.mjs';
import { readConfig } from './server/config.mjs';
import { loadPlanningData } from './server/erp-adapter.mjs';
import { createGoogleAuth } from './server/google-auth.mjs';
import { createOptimizerService } from './server/optimizer-service.mjs';
import { createRouter } from './server/router.mjs';

export async function createRouteboard({ env = process.env, fetcher = fetch, staticRoot = new URL('./web/dist/', import.meta.url) } = {}) {
  const config = readConfig(env);
  const webRoot = resolve(staticRoot instanceof URL ? fileURLToPath(staticRoot) : staticRoot);
  const [initialData, auth] = await Promise.all([
    loadPlanningData(config, fetcher), createGoogleAuth(config.google, fetcher),
  ]);
  const schedule = createSchedule(initialData);
  const optimizer = createOptimizerService({ schedule, auth, mode: config.mode, fetcher });
  const server = createServer({ requestTimeout: 20_000, headersTimeout: 10_000, keepAliveTimeout: 5_000 },
    createRouter({ config, schedule, optimizer, webRoot }));
  return { server, config };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { server, config } = await createRouteboard();
    server.on('error', error => {
      console.error(`Could not start Routeboard (${error.code ?? 'unknown error'}).`);
      process.exitCode = 1;
    });
    server.listen(config.port, config.host, () => {
      const host = config.host.includes(':') ? `[${config.host}]` : config.host;
      console.log(`Routeboard listening on http://${host}:${server.address().port} (${config.mode})`);
    });
  } catch (error) {
    console.error(`Could not start Routeboard. ${error.message}`);
    process.exitCode = 1;
  }
}
