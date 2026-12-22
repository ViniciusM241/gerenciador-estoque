import { describe, expect, it } from 'vitest';
import { countLabels, detectSize, normalizeZpl, splitLabels } from './zpl';

describe('ZPL', () => {
  it('conta as etiquetas pelos blocos ^XA', () => {
    expect(countLabels('^XA^FDum^FS^XZ\n^XA^FDdois^FS^XZ')).toBe(2);
    expect(countLabels('texto qualquer')).toBe(0);
    // Bloco que só apaga o gráfico da memória não é etiqueta.
    expect(countLabels('~DGR:A.GRF,4,1,:Z64:eJxjYGBgAAAABAAB:1234^XA^FO0,0^XGR:A.GRF,1,1^FS^XZ^XA^IDR:A.GRF^FS^XZ')).toBe(1);
  });

  it('completa o base64 sem "=" dos gráficos Z64 e descarta o CRC', () => {
    expect(normalizeZpl('~DGR:A.GRF,9,1,:Z64:eJxjYGBgYGAAAAAJAAE:ABCD^XA^XZ')).toBe('~DGR:A.GRF,9,1,:Z64:eJxjYGBgYGAAAAAJAAE=^XA^XZ');
    expect(normalizeZpl('~DGR:A.GRF,4,1,:Z64:eJxjYGBgAAAABAAB:1234^XA^XZ')).toBe('~DGR:A.GRF,4,1,:Z64:eJxjYGBgAAAABAAB^XA^XZ');
    expect(normalizeZpl('^XA^FDsem grafico^FS^XZ')).toBe('^XA^FDsem grafico^FS^XZ');
  });

  it('separa cada etiqueta com seus gráficos e detecta o texto cortado', () => {
    const a = '~DGR:A.GRF,4,1,:Z64:eJxjYGBgAAAABAAB:1234^XA^FO0,0^XGR:A.GRF,1,1^FS^XZ';
    const b = '~DGR:A.GRF,4,1,:Z64:eJxjYGBgAAAABAAB:5678^XA^FDdois^FS^XZ';
    const idr = '^XA^IDR:A.GRF^FS^XZ';
    expect(splitLabels(`${a}${idr}\n${b}${idr}`)).toEqual({ labels: [a, b], incomplete: false });
    // Última etiqueta cortada ao copiar: fica de fora e é sinalizada.
    expect(splitLabels(`${a}${idr}\n~DGR:A.GRF,4,1,:Z64:eJxjYGBg`)).toEqual({ labels: [a], incomplete: true });
    expect(splitLabels('~DGR:A.GRF,4,1,:Z64:eJxj')).toEqual({ labels: [], incomplete: true });
  });

  it('lê o tamanho de ^PW/^LL em pontos', () => {
    expect(detectSize('^XA^PW800^LL1200^XZ', 8)).toEqual({ widthMm: 100, heightMm: 150 });
    expect(detectSize('^XA^PW1200^LL1800^XZ', 12)).toEqual({ widthMm: 100, heightMm: 150 });
    expect(detectSize('^XA^FDsem tamanho^XZ', 8)).toBeNull();
  });
});
