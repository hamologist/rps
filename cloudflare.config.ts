import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'rps-backend',
    compatibilityDate: '2026-12-17',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    observability: { enabled: true, logs: { enabled: true } },
    exports: {
      RpsGame: exports.durableObject({ storage: 'sqlite' }),
    },
    triggers: [triggers.scheduled({ schedule: '0 * * * *' })],
    env: {
      DB: bindings.d1({ id: '715a8860-943f-4436-a1bd-b2e02914b656' }),
      // Websites that may use the API from a browser.
      ALLOWED_ORIGINS: bindings.json([
        'https://hamologist.com',
        'https://www.hamologist.com',
        'http://localhost:4321',
      ]),
      // Requests per visitor, in each Cloudflare location.
      RATE_LIMIT: bindings.rateLimit({ namespace: '1001', simple: { limit: 50, period: 10 } }),
    },
  },
});
