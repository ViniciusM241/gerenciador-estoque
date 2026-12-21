import { describe, expect, it } from 'vitest';
import { groupByColor } from './stockGrid';

const item = (type: string, color: string, size: string, sort: number) => ({
  garment_type_name: type,
  color_name: color,
  color_hex: null,
  size_code: size,
  size_sort: sort,
});

describe('groupByColor', () => {
  it('agrupa por tipo e cor, com tamanhos na ordem cadastrada', () => {
    const rows = [item('Adulto', 'Preto', 'GG', 40), item('Adulto', 'Preto', 'P', 10), item('Adulto', 'Branco', 'G', 30), item('Infantil', 'Azul', '12', 5)];
    const [adulto, infantil] = groupByColor(rows);
    expect(adulto.type).toBe('Adulto');
    expect(adulto.sizes).toEqual(['P', 'G', 'GG']);
    expect(adulto.colors.map((c) => c.name)).toEqual(['Preto', 'Branco']);
    expect(adulto.colors[0].bySize.get('GG')).toBe(rows[0]);
    expect(adulto.colors[1].bySize.has('P')).toBe(false);
    expect(infantil).toMatchObject({ type: 'Infantil', sizes: ['12'] });
  });
});
