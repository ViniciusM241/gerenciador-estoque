import { describe, expect, it } from 'vitest';
import { countLabels, detectSize } from './zpl';

describe('ZPL', () => {
  it('conta as etiquetas pelos blocos ^XA', () => {
    expect(countLabels('^XA^FDum^FS^XZ\n^XA^FDdois^FS^XZ')).toBe(2);
    expect(countLabels('texto qualquer')).toBe(0);
  });

  it('lê o tamanho de ^PW/^LL em pontos', () => {
    expect(detectSize('^XA^PW800^LL1200^XZ', 8)).toEqual({ widthMm: 100, heightMm: 150 });
    expect(detectSize('^XA^PW1200^LL1800^XZ', 12)).toEqual({ widthMm: 100, heightMm: 150 });
    expect(detectSize('^XA^FDsem tamanho^XZ', 8)).toBeNull();
  });
});
