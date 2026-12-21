/** Agrupa itens de camiseta em grade: um bloco por tipo, uma linha por cor, uma coluna por tamanho. */
export interface GridItem {
  garment_type_name: string | null;
  color_name: string | null;
  color_hex: string | null;
  size_code: string | null;
  size_sort: number | null;
}

export interface GridColor<T> {
  name: string;
  hex: string | null;
  bySize: Map<string, T>;
}

export interface GridBlock<T> {
  type: string;
  sizes: string[];
  colors: GridColor<T>[];
}

/** Mantém a ordem de chegada de tipos e cores; tamanhos seguem a ordem cadastrada (size_sort). */
export function groupByColor<T extends GridItem>(rows: T[]): GridBlock<T>[] {
  const blocks = new Map<string, { sizes: Map<string, number>; colors: Map<string, GridColor<T>> }>();
  for (const r of rows) {
    const type = r.garment_type_name ?? '';
    const size = r.size_code ?? '';
    const color = r.color_name ?? '';
    let b = blocks.get(type);
    if (!b) blocks.set(type, (b = { sizes: new Map(), colors: new Map() }));
    if (!b.sizes.has(size)) b.sizes.set(size, r.size_sort ?? 0);
    let c = b.colors.get(color);
    if (!c) b.colors.set(color, (c = { name: color, hex: r.color_hex, bySize: new Map() }));
    c.bySize.set(size, r);
  }
  return [...blocks.entries()].map(([type, b]) => ({
    type,
    sizes: [...b.sizes.entries()].sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0])).map(([s]) => s),
    colors: [...b.colors.values()],
  }));
}
