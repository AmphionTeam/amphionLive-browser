import {defineConfig} from 'vitest/config';
import {resolve} from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@littlea/device/brain': resolve(__dirname, 'packages/device/src/brains/base.mjs'),
      '@littlea/device/client': resolve(__dirname, 'packages/device/src/client.mjs'),
      '@littlea/protocol': resolve(__dirname, 'packages/protocol/src/index.ts'),
      '@littlea/kit/impl': resolve(__dirname, 'packages/kit/src/impl'),
      '@littlea/kit': resolve(__dirname, 'packages/kit/src/index.ts'),
    },
  },
  test: {include: ['tests/**/*.test.ts'], setupFiles: ['tests/setup.ts']},
});
