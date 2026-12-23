import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './server/index.ts' with { type: 'cf-worker' };

export default defineConfig(({ isPreview }) => ({
  worker: {
    name: 'rps-backend',
    compatibilityDate: '2026-12-17',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    domains: ['rps.hamologist.com'],
    // Lets pull requests have a preview on workers.dev.
    previewUrls: true,
    // The app. Everything else goes to the Worker.
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*', '/ws/*'] },
    observability: { enabled: true, logs: { enabled: true } },
    exports: {
      RpsGame: exports.durableObject({ storage: 'sqlite' }),
    },
    // Previews can't have a schedule.
    triggers: isPreview ? [] : [triggers.scheduled({ schedule: '0 * * * *' })],
    env: {
      // Previews share a database of their own, so they can't touch real players.
      DB: bindings.d1({ id: isPreview ? 'd11b492a-2896-4450-a1d0-77453f1fd8f3' : '715a8860-943f-4436-a1bd-b2e02914b656' }),
      // Requests per visitor, in each Cloudflare location.
      RATE_LIMIT: bindings.rateLimit({ namespace: '1001', simple: { limit: 50, period: 10 } }),
    },
  },
}));
