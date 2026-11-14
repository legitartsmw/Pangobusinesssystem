import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Country and currency are configuration (rows in `countries` / `currencies`), never code.
// This guards the first-configuration rule: nothing Malawi-specific in application code.
const root = fileURLToPath(new URL('../../', import.meta.url));
const FORBIDDEN = /\b(MWK|Malawi\w*|Blantyre|Kwacha|Lilongwe|Limbe)\b/i;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', 'dist', '.git'].includes(name)) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    const isSource = /\.(ts|tsx)$/.test(name) && !/\.(test|testkit)\.tsx?$/.test(name);
    return isSource ? [path] : [];
  });
}

/** Comments may use real examples; code and string literals may not. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('no country or currency hardcoded in application code', () => {
  const files = ['apps', 'packages'].flatMap((dir) => sourceFiles(join(root, dir)));

  it('scans a meaningful number of files', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('finds no Malawi-specific literals outside tests and comments', () => {
    const offenders = files
      .filter((file) => FORBIDDEN.test(stripComments(readFileSync(file, 'utf8'))))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });

  it('the detector itself catches a violation', () => {
    expect(FORBIDDEN.test(stripComments("const c = 'MWK';"))).toBe(true);
    expect(FORBIDDEN.test(stripComments("// MWK is an example\nconst c = 'x';"))).toBe(false);
  });
});
