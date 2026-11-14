import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // Test files are excluded from the package tsconfigs, so enable the Nest-style (legacy)
  // decorators explicitly for the whole run.
  oxc: { decorator: { legacy: true } },
  resolve: {
    // Tests run against package sources so no prior build is needed.
    alias: {
      '@sme/contracts': src('./packages/contracts/src/index.ts'),
      '@sme/kernel': src('./packages/kernel/src/index.ts'),
      '@sme/foundation': src('./packages/modules/foundation/src/public.ts'),
      '@sme/finance': src('./packages/modules/finance/src/public.ts'),
    },
  },
  test: {
    include: ['apps/**/*.test.ts', 'packages/**/*.test.ts', 'tools/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
  },
});
