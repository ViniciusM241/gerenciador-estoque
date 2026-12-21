import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A leitura da variação roda na API (importação) e no navegador (tela de
 * Composição). As duas cópias precisam ser iguais, salvo os imports.
 */
const strip = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('import '))
    .join('\n')
    .replace(/\r/g, '');

describe('cópias do domínio', () => {
  for (const name of ['variation.ts', 'listing.ts']) {
    it(`${name} igual em api/ e web/`, () => {
      const api = path.resolve(import.meta.dirname, name);
      const web = path.resolve(import.meta.dirname, '../../../web/src/domain', name);
      expect(strip(api)).toBe(strip(web));
    });
  }
});
