import type { VariationCatalog } from '../domain/variation';
import type { Catalog } from './types';

/** Catálogo para ler variações: cadastros ativos + apelidos de cadastros migrados (lidos como o destino). */
export function variationCatalog(catalog: Catalog): VariationCatalog {
  const colors = catalog.colors.filter((c) => c.active);
  const prints = catalog.prints.filter((p) => p.active);
  const colorById = new Map(colors.map((c) => [c.id, c]));
  const printById = new Map(prints.map((p) => [p.id, p]));
  return {
    colors: [
      ...colors,
      ...catalog.aliases.colors.flatMap((a) => {
        const c = colorById.get(a.targetId);
        return c ? [{ id: c.id, name: c.name, nameNorm: a.alias }] : [];
      }),
    ],
    sizes: [...catalog.sizes, ...catalog.aliases.sizes.map((a) => ({ id: a.targetId, code: a.alias }))],
    prints: [
      ...prints,
      ...catalog.aliases.prints.flatMap((a) => {
        const p = printById.get(a.targetId);
        return p ? [{ id: p.id, code: a.alias, codeNorm: a.alias }] : [];
      }),
    ],
  };
}
