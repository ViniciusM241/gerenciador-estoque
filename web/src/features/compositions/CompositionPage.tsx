import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, PageTitle, Select, Table, Td, useInvalidateStock } from '../../components/ui';
import { suggestPiecesPerUnit } from '../../domain/listing';
import { normCode, normText } from '../../domain/text';
import { ISSUE_LABELS, parseVariation, type Issue, type ParseResult } from '../../domain/variation';
import { del, get, patch, post } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { variationCatalog } from '../../lib/catalog';
import { PRINT_MODE_LABELS, type Catalog, type Listing, type PrintMode, type SkuRow } from '../../lib/types';

interface Component {
  garmentItemId: string;
  printItemId: string | null;
  requiresCustomPrint: boolean;
}

interface Suggestion {
  sku: SkuRow;
  parse: ParseResult;
  components: Component[] | null;
  missingCombos: { colorId: string; sizeId: string; label: string }[];
  missingPrintItems: { printId: string; label: string }[];
}

const DISMISS_KEY = 'estoque.dismissedIssues';

function loadDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function suggest(listing: Listing, sku: SkuRow, catalog: Catalog): Suggestion {
  const parse = parseVariation(
    {
      piecesPerUnit: listing.pieces_per_unit ?? 1,
      printMode: listing.print_mode ?? 'none',
      defaultPrintId: listing.default_print_id,
      printCodes: listing.print_codes.map((c) => ({ codeNorm: c.code_norm, printId: c.print_id })),
    },
    sku.variation_name,
    variationCatalog(catalog),
  );
  const missingCombos: Suggestion['missingCombos'] = [];
  const missingPrintItems: Suggestion['missingPrintItems'] = [];
  let components: Component[] | null = null;
  if (parse.ok && parse.sizeId) {
    components = [];
    for (const p of parse.pieces) {
      const garment = catalog.items.find(
        (i) => i.kind === 'garment' && i.garment_type_id === listing.garment_type_id && i.color_id === p.colorId && i.size_id === parse.sizeId,
      );
      if (!garment) {
        const color = catalog.colors.find((c) => c.id === p.colorId)!;
        if (!missingCombos.some((m) => m.colorId === p.colorId)) missingCombos.push({ colorId: p.colorId!, sizeId: parse.sizeId, label: `${color.name} ${parse.sizeText}` });
        components = null;
        continue;
      }
      let printItemId: string | null = null;
      if (p.print === 'defined') {
        const item = catalog.items.find((i) => i.kind === 'print' && i.print_id === p.printId);
        if (!item) {
          const pr = catalog.prints.find((x) => x.id === p.printId)!;
          if (!missingPrintItems.some((m) => m.printId === pr.id)) missingPrintItems.push({ printId: pr.id, label: pr.code });
          components = null;
          continue;
        }
        printItemId = item.id;
      }
      components?.push({ garmentItemId: garment.id, printItemId, requiresCustomPrint: p.print === 'awaiting_customer' });
    }
  }
  return { sku, parse, components, missingCombos, missingPrintItems };
}

export function CompositionPage() {
  const catalog = useCatalog();
  const listings = useQuery({ queryKey: ['listings'], queryFn: () => get<Listing[]>('/listings') });
  const skus = useQuery({ queryKey: ['skus', 'pending'], queryFn: () => get<SkuRow[]>('/skus?status=pending') });
  const [dismissed, setDismissed] = useState(loadDismissed);
  const [manual, setManual] = useState<{ listing: Listing; sku: SkuRow; initial: Component[] } | null>(null);
  const [showAll, setShowAll] = useState(false);

  const grouped = useMemo(() => {
    if (!catalog.data || !listings.data || !skus.data) return [];
    return listings.data
      .map((l) => ({
        listing: l,
        suggestions: l.configured ? skus.data.filter((s) => s.listing_id === l.id).map((s) => suggest(l, s, catalog.data!)) : [],
        pending: skus.data.filter((s) => s.listing_id === l.id),
      }))
      .filter((g) => g.pending.length > 0 || (showAll && !g.listing.configured));
  }, [catalog.data, listings.data, skus.data, showAll]);

  const issues = useMemo(() => {
    const map = new Map<string, { issue: Issue; units: number; skus: number }>();
    for (const g of grouped) {
      for (const s of g.suggestions) {
        for (const i of s.parse.issues) {
          if (!['unknown_color', 'unknown_size', 'unknown_print'].includes(i.kind)) continue;
          const key = `${i.kind}|${i.text}`;
          const e = map.get(key) ?? { issue: i, units: 0, skus: 0 };
          e.units += s.sku.effect_units;
          e.skus++;
          map.set(key, e);
        }
      }
    }
    return [...map.entries()].filter(([k]) => !dismissed.has(k)).map(([key, v]) => ({ key, ...v }));
  }, [grouped, dismissed]);

  if (catalog.isLoading || listings.isLoading || skus.isLoading) return <Loading />;
  const error = catalog.error || listings.error || skus.error;
  if (error) return <ErrorBox error={error} />;

  const dismiss = (key: string) => {
    const next = new Set(dismissed).add(key);
    localStorage.setItem(DISMISS_KEY, JSON.stringify([...next]));
    setDismissed(next);
  };

  return (
    <div className="space-y-5">
      <PageTitle
        actions={
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Mostrar anúncios não configurados sem pendência
          </label>
        }
      >
        Composição dos SKUs
      </PageTitle>
      <Notice tone="blue">
        A importação diária já cadastra o que falta e confirma as composições sem ambiguidade. Aqui ficam só as exceções: anúncios sem
        configuração e SKUs que a leitura não resolveu. Pedidos já expandidos não mudam se a composição for alterada depois.
      </Notice>

      {issues.length > 0 && <IssuesCard issues={issues} catalog={catalog.data!} onDismiss={dismiss} />}

      {grouped.length === 0 && (
        <Card>
          <Empty>Nenhum SKU pendente em pedidos com efeito no estoque.</Empty>
        </Card>
      )}

      {grouped.map((g) =>
        g.listing.configured ? (
          <ListingSkus key={g.listing.id} listing={g.listing} suggestions={g.suggestions} catalog={catalog.data!} onManual={(sku, initial) => setManual({ listing: g.listing, sku, initial })} />
        ) : (
          <ListingConfig key={g.listing.id} listing={g.listing} catalog={catalog.data!} pendingCount={g.pending.length} />
        ),
      )}

      {manual && (
        <ManualComposition listing={manual.listing} sku={manual.sku} initial={manual.initial} catalog={catalog.data!} onClose={() => setManual(null)} />
      )}
    </div>
  );
}

function IssuesCard({
  issues,
  catalog,
  onDismiss,
}: {
  issues: { key: string; issue: Issue; units: number; skus: number }[];
  catalog: Catalog;
  onDismiss: (key: string) => void;
}) {
  const qc = useQueryClient();
  const [creating, setCreating] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: async ({ kind, text }: Issue) => {
      if (kind === 'unknown_color') return post('/colors', { name: text.charAt(0).toUpperCase() + text.slice(1) });
      if (kind === 'unknown_size') return post('/sizes', { code: text, sortOrder: (Math.max(0, ...catalog.sizes.map((s) => s.sortOrder)) || 0) + 10 });
      const printName = window.prompt(`Nome da estampa de sigla ${text}:`, text);
      if (!printName) return null;
      const p = await post<{ id: string }>('/prints', { name: printName, code: text });
      return post('/stock-items/print', { printId: p.id });
    },
    onSettled: () => {
      setCreating(null);
      void qc.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
  return (
    <Card title="Cadastros ausentes" count={issues.length}>
      <ErrorBox error={create.error} />
      <Table head={['Problema', 'Texto exato', 'SKUs', 'Peças afetadas', '']}>
        {issues.map(({ key, issue, units, skus }) => (
          <tr key={key}>
            <Td>{ISSUE_LABELS[issue.kind]}</Td>
            <Td>
              <code className="rounded bg-slate-100 px-1">{issue.text}</code>
            </Td>
            <Td>{skus}</Td>
            <Td>{units}</Td>
            <Td className="space-x-2 whitespace-nowrap text-right">
              <Button
                disabled={creating === key}
                onClick={() => {
                  setCreating(key);
                  create.mutate(issue);
                }}
              >
                Cadastrar
              </Button>
              <Button variant="secondary" onClick={() => onDismiss(key)}>
                Já corrigi na Shopee
              </Button>
            </Td>
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-xs text-slate-500">
        Atenção à grafia: acentos e variações contam (“branco” ≠ “branca”). Corrija na Shopee quando o erro estiver no anúncio.
      </p>
    </Card>
  );
}

function ListingConfig({ listing, catalog, pendingCount }: { listing: Listing; catalog: Catalog; pendingCount: number }) {
  const qc = useQueryClient();
  const defaultType = catalog.garmentTypes.find((t) => t.isDefault)?.id ?? '';
  const [typeId, setTypeId] = useState(listing.garment_type_id ?? defaultType);
  const [pieces, setPieces] = useState(listing.pieces_per_unit ?? suggestPiecesPerUnit(listing.title));
  const [mode, setMode] = useState<PrintMode | ''>(listing.print_mode ?? '');
  const [printId, setPrintId] = useState(listing.default_print_id ?? '');
  const save = useMutation({
    mutationFn: () => patch(`/listings/${listing.id}`, { garmentTypeId: typeId, piecesPerUnit: pieces, printMode: mode, defaultPrintId: printId || null }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['listings'] }),
  });
  return (
    <Card title={<>Configurar anúncio: {listing.title}</>} actions={<Badge tone="amber">{pendingCount} SKU(s) aguardando</Badge>}>
      <p className="mb-3 text-xs text-slate-500">Ref. {listing.external_product_id}. Confirme o tipo de peça, as peças por unidade e o modo de estampa.</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Tipo de peça">
          <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            {catalog.garmentTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Peças por unidade" hint={`Sugerido pelo título: ${suggestPiecesPerUnit(listing.title)}`}>
          <Input type="number" min={1} max={50} value={pieces} onChange={(e) => setPieces(Number(e.target.value))} />
        </Field>
        <Field label="Estampa">
          <Select value={mode} onChange={(e) => setMode(e.target.value as PrintMode)}>
            <option value="">Selecione…</option>
            {Object.entries(PRINT_MODE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        {mode === 'fixed' && (
          <Field label="Estampa padrão">
            <Select value={printId} onChange={(e) => setPrintId(e.target.value)}>
              <option value="">Selecione…</option>
              {catalog.prints.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <ErrorBox error={save.error} />
      <div className="mt-3">
        <Button disabled={!mode || !typeId || (mode === 'fixed' && !printId) || save.isPending} onClick={() => save.mutate()}>
          Confirmar configuração
        </Button>
      </div>
    </Card>
  );
}

function ListingSkus({
  listing,
  suggestions,
  catalog,
  onManual,
}: {
  listing: Listing;
  suggestions: Suggestion[];
  catalog: Catalog;
  onManual: (sku: SkuRow, initial: Component[]) => void;
}) {
  const invalidate = useInvalidateStock();
  const qc = useQueryClient();
  const ready = suggestions.filter((s) => s.components);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [codesOpen, setCodesOpen] = useState(false);
  const [reconfig, setReconfig] = useState(false);
  const type = catalog.garmentTypes.find((t) => t.id === listing.garment_type_id);

  const confirm = useMutation({
    mutationFn: (items: Suggestion[]) => post<{ reserved: number }>('/skus/compositions', { items: items.map((s) => ({ skuId: s.sku.id, components: s.components })) }),
    onSuccess: async () => {
      setSelected(new Set());
      await invalidate();
    },
  });
  const createCombo = useMutation({
    mutationFn: (m: { colorId: string; sizeId: string }) => post('/stock-items/grid', { garmentTypeId: listing.garment_type_id, colorIds: [m.colorId], sizeIds: [m.sizeId] }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['catalog'] }),
  });
  const createPrintItem = useMutation({
    mutationFn: (printId: string) => post('/stock-items/print', { printId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['catalog'] }),
  });

  const label = (c: Component) => {
    const g = catalog.items.find((i) => i.id === c.garmentItemId)!;
    const color = catalog.colors.find((x) => x.id === g.color_id)?.name;
    const size = catalog.sizes.find((x) => x.id === g.size_id)?.code;
    const pi = c.printItemId ? catalog.items.find((i) => i.id === c.printItemId) : null;
    const print = pi ? catalog.prints.find((p) => p.id === pi.print_id)?.code : null;
    return `${color} ${size}${print ? ` > ${print}` : c.requiresCustomPrint ? ' > aguarda cliente' : ''}`;
  };

  return (
    <Card
      title={listing.title}
      count={suggestions.length}
      actions={
        <>
          <Button variant="secondary" onClick={() => setReconfig(true)}>
            Configuração
          </Button>
          <Button variant="secondary" onClick={() => setCodesOpen(true)}>
            Siglas do anúncio ({listing.print_codes.length})
          </Button>
          <Button variant="secondary" disabled={ready.length === 0} onClick={() => setSelected(new Set(ready.map((s) => s.sku.id)))}>
            Selecionar sem ambiguidade ({ready.length})
          </Button>
          <Button disabled={selected.size === 0 || confirm.isPending} onClick={() => confirm.mutate(ready.filter((s) => selected.has(s.sku.id)))}>
            Confirmar selecionados ({selected.size})
          </Button>
        </>
      }
    >
      <p className="mb-2 text-xs text-slate-500">
        {type?.name} · {listing.pieces_per_unit} peça(s) por unidade · {listing.print_mode && PRINT_MODE_LABELS[listing.print_mode]}
      </p>
      <ErrorBox error={confirm.error || createCombo.error || createPrintItem.error} />
      <Table head={['', 'Variação', 'Pedidos', 'Sugestão', '']}>
        {suggestions.map((s) => (
          <tr key={s.sku.id}>
            <Td>
              <input
                type="checkbox"
                aria-label={`Selecionar ${s.sku.variation_name}`}
                disabled={!s.components}
                checked={selected.has(s.sku.id)}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(s.sku.id);
                  else next.delete(s.sku.id);
                  setSelected(next);
                }}
              />
            </Td>
            <Td>
              <code className="rounded bg-slate-100 px-1">{s.sku.variation_name}</code>
              <div className="text-xs text-slate-500">{s.sku.sku_raw}</div>
            </Td>
            <Td>
              {s.sku.pending_lines} linha(s) · {s.sku.effect_units} un.
            </Td>
            <Td>
              {s.components ? (
                <span>{s.components.map(label).join(' · ')}</span>
              ) : (
                <div className="space-y-1">
                  {s.parse.issues.map((i, n) => (
                    <div key={n}>
                      <Badge tone="amber">{ISSUE_LABELS[i.kind]}</Badge> <code>{i.text}</code>
                      {i.piece ? <span className="text-xs text-slate-500"> (peça {i.piece})</span> : null}
                    </div>
                  ))}
                  {s.missingCombos.map((m) => (
                    <div key={m.colorId}>
                      <Badge tone="amber">Combinação não é um item</Badge> {m.label}{' '}
                      <Button variant="secondary" className="ml-1 !py-0.5" disabled={createCombo.isPending} onClick={() => createCombo.mutate(m)}>
                        Criar com estoque zero
                      </Button>
                    </div>
                  ))}
                  {s.missingPrintItems.map((m) => (
                    <div key={m.printId}>
                      <Badge tone="amber">Estampa sem item de estoque</Badge> {m.label}{' '}
                      <Button variant="secondary" className="ml-1 !py-0.5" onClick={() => createPrintItem.mutate(m.printId)}>
                        Criar com estoque zero
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </Td>
            <Td className="text-right">
              <Button variant="ghost" onClick={() => onManual(s.sku, s.components ?? manualFromParse(listing, s, catalog))}>
                Montar manualmente
              </Button>
            </Td>
          </tr>
        ))}
      </Table>
      {codesOpen && <PrintCodesModal listing={listing} catalog={catalog} onClose={() => setCodesOpen(false)} />}
      {reconfig && (
        <Modal title="Configuração do anúncio" onClose={() => setReconfig(false)}>
          <ListingConfig listing={listing} catalog={catalog} pendingCount={suggestions.length} />
        </Modal>
      )}
    </Card>
  );
}

/** Pré-preenche a composição manual com o que foi possível ler (peças sem sigla ficam lisas, para o usuário confirmar). */
function manualFromParse(listing: Listing, s: Suggestion, catalog: Catalog): Component[] {
  if (!s.parse.sizeId) return [];
  return s.parse.pieces.flatMap((p) => {
    const g = catalog.items.find(
      (i) => i.kind === 'garment' && i.garment_type_id === listing.garment_type_id && i.color_id === p.colorId && i.size_id === s.parse.sizeId,
    );
    if (!g) return [];
    const pi = p.printId ? catalog.items.find((i) => i.kind === 'print' && i.print_id === p.printId) : null;
    return [{ garmentItemId: g.id, printItemId: pi?.id ?? null, requiresCustomPrint: p.print === 'awaiting_customer' }];
  });
}

function ManualComposition({ listing, sku, initial, catalog, onClose }: { listing: Listing; sku: SkuRow; initial: Component[]; catalog: Catalog; onClose: () => void }) {
  const invalidate = useInvalidateStock();
  type Row = { typeId: string; colorId: string; sizeId: string; print: string };
  const toRow = (c: Component): Row => {
    const g = catalog.items.find((i) => i.id === c.garmentItemId)!;
    return { typeId: g.garment_type_id!, colorId: g.color_id!, sizeId: g.size_id!, print: c.requiresCustomPrint ? 'custom' : (c.printItemId ?? '') };
  };
  const blank = (): Row => ({ typeId: listing.garment_type_id ?? '', colorId: '', sizeId: catalog.sizes.find((s) => normCode(s.code) === sku.size_code)?.id ?? '', print: '' });
  const [rows, setRows] = useState<Row[]>(() => (initial.length ? initial.map(toRow) : Array.from({ length: listing.pieces_per_unit ?? 1 }, blank)));
  const printItems = catalog.items.filter((i) => i.kind === 'print').map((i) => ({ id: i.id, print: catalog.prints.find((p) => p.id === i.print_id)! }));
  const resolved = rows.map((r) =>
    catalog.items.find((i) => i.kind === 'garment' && i.garment_type_id === r.typeId && i.color_id === r.colorId && i.size_id === r.sizeId),
  );
  const save = useMutation({
    mutationFn: () =>
      post('/skus/compositions', {
        items: [
          {
            skuId: sku.id,
            components: rows.map((r, i) => ({
              garmentItemId: resolved[i]!.id,
              printItemId: r.print && r.print !== 'custom' ? r.print : null,
              requiresCustomPrint: r.print === 'custom',
            })),
          },
        ],
      }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  const set = (i: number, patchRow: Partial<Row>) => setRows(rows.map((r, n) => (n === i ? { ...r, ...patchRow } : r)));
  const colors = [...catalog.colors].filter((c) => c.active).sort((a, b) => normText(a.name).localeCompare(normText(b.name)));

  return (
    <Modal title={`Composição manual — ${sku.variation_name}`} onClose={onClose}>
      <div className="space-y-3">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 rounded border border-slate-200 p-2 sm:grid-cols-5">
            <Select value={r.typeId} onChange={(e) => set(i, { typeId: e.target.value })} aria-label="Tipo">
              <option value="">Tipo…</option>
              {catalog.garmentTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
            <Select value={r.colorId} onChange={(e) => set(i, { colorId: e.target.value })} aria-label="Cor">
              <option value="">Cor…</option>
              {colors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select value={r.sizeId} onChange={(e) => set(i, { sizeId: e.target.value })} aria-label="Tamanho">
              <option value="">Tamanho…</option>
              {catalog.sizes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code}
                </option>
              ))}
            </Select>
            <Select value={r.print} onChange={(e) => set(i, { print: e.target.value })} aria-label="Estampa">
              <option value="">Lisa</option>
              <option value="custom">Aguarda cliente</option>
              {printItems.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.print.code} — {p.print.name}
                </option>
              ))}
            </Select>
            <div className="flex items-center justify-between gap-2">
              {!resolved[i] && r.colorId && r.sizeId && r.typeId ? <Badge tone="red">Item inexistente</Badge> : <span />}
              <Button variant="ghost" onClick={() => setRows(rows.filter((_, n) => n !== i))} aria-label="Remover peça">
                ✕
              </Button>
            </div>
          </div>
        ))}
        <Button variant="secondary" onClick={() => setRows([...rows, blank()])}>
          + Peça
        </Button>
        {rows.length !== (listing.pieces_per_unit ?? 1) && (
          <Notice>
            O anúncio está configurado com {listing.pieces_per_unit} peça(s) por unidade; esta composição tem {rows.length}.
          </Notice>
        )}
        <ErrorBox error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={rows.length === 0 || resolved.some((x) => !x) || save.isPending} onClick={() => save.mutate()}>
            Confirmar composição
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PrintCodesModal({ listing, catalog, onClose }: { listing: Listing; catalog: Catalog; onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [printId, setPrintId] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['listings'] });
  const add = useMutation({ mutationFn: () => post(`/listings/${listing.id}/print-codes`, { code, printId }), onSuccess: () => { setCode(''); return refresh(); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/listings/${listing.id}/print-codes/${id}`), onSuccess: refresh });
  return (
    <Modal title={`Siglas do anúncio — ${listing.title}`} onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">“1” ou “estampa 1” podem significar estampas diferentes em cada anúncio. Estas siglas têm prioridade sobre as siglas gerais das estampas.</p>
      <Table head={['Sigla', 'Estampa', '']}>
        {listing.print_codes.map((c) => (
          <tr key={c.id}>
            <Td>
              <code>{c.code_norm}</code>
            </Td>
            <Td>{catalog.prints.find((p) => p.id === c.print_id)?.name}</Td>
            <Td className="text-right">
              <Button variant="ghost" onClick={() => remove.mutate(c.id)}>
                Remover
              </Button>
            </Td>
          </tr>
        ))}
      </Table>
      <div className="mt-3 flex flex-wrap gap-2">
        <Input placeholder="Sigla (ex.: estampa 1)" value={code} onChange={(e) => setCode(e.target.value)} />
        <Select value={printId} onChange={(e) => setPrintId(e.target.value)}>
          <option value="">Estampa…</option>
          {catalog.prints.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} — {p.name}
            </option>
          ))}
        </Select>
        <Button disabled={!code.trim() || !printId} onClick={() => add.mutate()}>
          Adicionar
        </Button>
      </div>
      <ErrorBox error={add.error || remove.error} />
    </Modal>
  );
}
