import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const migrations = await readD1Migrations('migrations');

export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
  test: { provide: { migrations }, setupFiles: ['test/setup.ts'] },
});
