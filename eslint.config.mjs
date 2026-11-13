import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

// Module names from ADR-0011. A module may only be consumed through its package
// entry point (`@sme/<module>`); deep imports and relative escapes are errors.
const MODULES = [
  'foundation',
  'finance',
  'inventory',
  'crm-sales',
  'pos',
  'procurement',
  'cost-intelligence',
  'hr',
  'projects',
  'reporting',
  'automation-ai',
  'integrations',
].join('|');

const boundaryMessage =
  'Modules may only be imported through their public entry point (@sme/<module>). See ADR-0011.';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/*.tsbuildinfo',
      'pnpm-lock.yaml',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@sme/*/*'], message: boundaryMessage },
            { regex: `^(\\.\\./)+(${MODULES})(/|$)`, message: boundaryMessage },
          ],
        },
      ],
    },
  },
  {
    // The Nest API relies on decorators with explicit @Inject tokens (no emitted metadata).
    files: ['apps/api/**/*.ts'],
    rules: { '@typescript-eslint/consistent-type-imports': 'off' },
  },
  prettier,
);
