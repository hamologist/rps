import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './server/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'rps-backend',
    compatibilityDate: '2026-12-17',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    domains: ['rps.hamologist.com'],
    // The app. Everything else goes to the Worker.
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*', '/ws/*'] },
    observability: { enabled: true, logs: { enabled: true } },
    exports: {
      RpsGame: exports.durableObject({ storage: 'sqlite' }),
    },
    triggers: [triggers.scheduled({ schedule: '0 * * * *' })],
    env: {
      DB: bindings.d1({ id: '715a8860-943f-4436-a1bd-b2e02914b656' }),
      // Requests per visitor, in each Cloudflare location.
      RATE_LIMIT: bindings.rateLimit({ namespace: '1001', simple: { limit: 50, period: 10 } }),
    },
  },
});
