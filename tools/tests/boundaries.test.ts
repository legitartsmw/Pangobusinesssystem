import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cwd = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd });

async function lint(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath: `${cwd}${filePath}` });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports');
}

const inFoundation = 'packages/modules/foundation/src/example.ts';

describe('module boundary lint rules (ADR-0011)', () => {
  it('allows importing another module through its public entry point', async () => {
    expect(await lint(`import { x } from '@sme/finance';\nexport { x };\n`, inFoundation)).toEqual(
      [],
    );
  });

  it('rejects a deep import into another module', async () => {
    const messages = await lint(
      `import { x } from '@sme/finance/src/internal/ledger';\nexport { x };\n`,
      inFoundation,
    );
    expect(messages).toHaveLength(1);
  });

  it('rejects a relative import that reaches into another module', async () => {
    const messages = await lint(
      `import { x } from '../../finance/src/internal/ledger';\nexport { x };\n`,
      inFoundation,
    );
    expect(messages).toHaveLength(1);
  });

  it('rejects a deep import from application code too', async () => {
    const messages = await lint(
      `import { x } from '@sme/foundation/src/public';\nexport { x };\n`,
      'apps/api/src/example.ts',
    );
    expect(messages).toHaveLength(1);
  });
});
