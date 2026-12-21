import { describe, expect, it } from 'vitest';
import { loose } from './SetupReview';

describe('loose (sugestão de vínculo)', () => {
  it('ignora hífen, espaço, acento e maiúsculas', () => {
    expect(loose('Off-white')).toBe(loose('Off white'));
    expect(loose('OFFWHITE')).toBe(loose('off white'));
    expect(loose('Bordô')).toBe(loose('bordo'));
    expect(loose('Adulto G')).toBe(loose('ADULTO-G'));
  });
  it('não confunde nomes diferentes', () => {
    expect(loose('Azul royal')).not.toBe(loose('Azul'));
    expect(loose('G1')).not.toBe(loose('G'));
  });
});
