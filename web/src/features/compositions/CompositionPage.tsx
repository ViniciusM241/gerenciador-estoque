import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, PageTitle, Select, Table, Tabs, Td, useInvalidateStock } from '../../components/ui';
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

/** Resposta de POST /skus/compositions. */
interface ConfirmResult {
  skus: number;
  reserved: number;
  openPieces: { updated: number; skipped: number };
}

const fromRow = (c: SkuRow['components'][number]): Component => ({
  garmentItemId: c.garment_item_id,
  printItemId: c.print_item_id,
  requiresCustomPrint: c.requires_custom_print,
});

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
      printSequence: listing.print_sequence,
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

type View = 'pending' | 'confirmed';

export function CompositionPage() {
  const [view, setView] = useState<View>('pending');
  return (
    <div className="space-y-5">
      <PageTitle>Composição dos SKUs</PageTitle>
      <Tabs<View>
        tabs={[
          { value: 'pending', label: 'Pendências' },
          { value: 'confirmed', label: 'Composições confirmadas' },
        ]}
        value={view}
        onChange={setView}
      />
      {view === 'pending' ? <PendingView /> : <ConfirmedView />}
    </div>
  );
}

function PendingView() {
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
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Mostrar anúncios não configurados sem pendência
      </label>
      <Notice tone="blue">
        A importação diária já cadastra o que falta e confirma as composições sem ambiguidade. Aqui ficam só as exceções: anúncios sem
        configuração e SKUs que a leitura não resolveu. Para trocar a estampa de uma composição já confirmada, use a aba Composições confirmadas.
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
          <ListingConfig key={g.listing.id} listing={g.listing} catalog={catalog.data!} pending={g.pending} />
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

function ListingConfig({ listing, catalog, pending, onSaved }: { listing: Listing; catalog: Catalog; pending: SkuRow[]; onSaved?: () => void }) {
  const qc = useQueryClient();
  const invalidate = useInvalidateStock();
  const defaultType = catalog.garmentTypes.find((t) => t.isDefault)?.id ?? '';
  const [typeId, setTypeId] = useState(listing.garment_type_id ?? defaultType);
  const [pieces, setPieces] = useState(listing.pieces_per_unit ?? suggestPiecesPerUnit(listing.title));
  const [mode, setMode] = useState<PrintMode | ''>(listing.print_mode ?? '');
  const [printId, setPrintId] = useState(listing.default_print_id ?? '');
  // '' = lisa
  const [sequence, setSequence] = useState<string[]>(() => (listing.print_sequence ?? []).map((p) => p ?? ''));
  const seq = Array.from({ length: Math.max(0, Math.min(50, pieces || 0)) }, (_, i) => sequence[i] ?? '');
  const prints = [...catalog.prints].sort((a, b) => a.code.localeCompare(b.code));

  const draft: Listing = {
    ...listing,
    garment_type_id: typeId,
    pieces_per_unit: pieces,
    print_mode: mode || null,
    default_print_id: printId || null,
    print_sequence: mode === 'sequence' ? seq.map((p) => p || null) : null,
  };
  const preview = useMemo(
    () => (mode && typeId && pieces > 0 ? pending.map((sku) => suggest(draft, sku, catalog)) : []),
    [mode, typeId, pieces, printId, seq.join('|'), pending, catalog],
  );
  const ready = preview.filter((p) => p.components);

  const body = () => ({
    garmentTypeId: typeId,
    piecesPerUnit: pieces,
    printMode: mode,
    defaultPrintId: printId || null,
    printSequence: mode === 'sequence' ? seq.map((p) => p || null) : null,
  });
  const save = useMutation({
    mutationFn: async (confirmAll: boolean) => {
      await patch(`/listings/${listing.id}`, body());
      if (confirmAll && ready.length) {
        await post('/skus/compositions', { items: ready.map((s) => ({ skuId: s.sku.id, components: s.components })) });
      }
    },
    onSuccess: async (_, confirmAll) => {
      await qc.invalidateQueries({ queryKey: ['listings'] });
      if (confirmAll) await invalidate();
      onSaved?.();
    },
  });
  const invalid = !mode || !typeId || pieces < 1 || (mode === 'fixed' && !printId);

  return (
    <Card title={<>Configurar anúncio: {listing.title}</>} actions={<Badge tone="amber">{pending.length} SKU(s) aguardando</Badge>}>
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
              {prints.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>

      {mode === 'sequence' && (
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="mb-2 text-sm text-slate-600">
            Escolha a estampa de cada peça do kit. A mesma sequência vale para todas as variações do anúncio, inclusive as que vierem nas próximas
            importações; as cores e o tamanho continuam vindo da variação. Se a variação trouxer uma sigla, a sigla tem prioridade.
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            {seq.map((value, i) => (
              <Field key={i} label={`Peça ${i + 1}`}>
                <Select value={value} onChange={(e) => setSequence(seq.map((v, n) => (n === i ? e.target.value : v)))}>
                  <option value="">Lisa</option>
                  {prints.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
          </div>
          {seq.length > 1 && seq[0] && (
            <Button variant="ghost" className="mt-2" onClick={() => setSequence(seq.map(() => seq[0]))}>
              Usar a estampa da peça 1 em todas
            </Button>
          )}
        </div>
      )}

      {preview.length > 0 && (
        <div className="mt-4">
          <p className="mb-1 text-sm font-medium text-slate-700">
            Prévia: {ready.length} de {preview.length} variação(ões) pendente(s) ficam prontas com esta configuração
          </p>
          <ul className="max-h-56 space-y-0.5 overflow-auto rounded-lg border border-slate-200 p-2 text-xs">
            {preview.map((p) => (
              <li key={p.sku.id} className="flex flex-wrap gap-x-2">
                <code className="rounded bg-slate-100 px-1">{p.sku.variation_name}</code>
                {p.components ? (
                  <span className="text-slate-600">→ {p.components.map((c) => componentLabel(c, catalog)).join(' · ')}</span>
                ) : (
                  <span className="text-amber-700">
                    →{' '}
                    {[
                      ...p.parse.issues.map((i) => `${ISSUE_LABELS[i.kind]}: ${i.text}`),
                      ...p.missingCombos.map((m) => `sem item ${m.label}`),
                      ...p.missingPrintItems.map((m) => `estampa ${m.label} sem item de estoque`),
                    ].join('; ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ErrorBox error={save.error} />
      <div className="mt-3 flex flex-wrap gap-2">
        {ready.length > 0 && (
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate(true)}>
            Salvar e confirmar {ready.length} variação(ões)
          </Button>
        )}
        <Button variant={ready.length > 0 ? 'secondary' : 'primary'} disabled={invalid || save.isPending} onClick={() => save.mutate(false)}>
          {ready.length > 0 ? 'Só salvar a configuração' : 'Confirmar configuração'}
        </Button>
      </div>
    </Card>
  );
}

function componentLabel(c: Component, catalog: Catalog) {
  const g = catalog.items.find((i) => i.id === c.garmentItemId)!;
  const color = catalog.colors.find((x) => x.id === g.color_id)?.name;
  const size = catalog.sizes.find((x) => x.id === g.size_id)?.code;
  const pi = c.printItemId ? catalog.items.find((i) => i.id === c.printItemId) : null;
  const print = pi ? catalog.prints.find((p) => p.id === pi.print_id)?.code : null;
  return `${color} ${size}${print ? ` > ${print}` : c.requiresCustomPrint ? ' > aguarda cliente' : ''}`;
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

  const label = (c: Component) => componentLabel(c, catalog);

  return (
    <Card
      title={listing.title}
      count={suggestions.length}
      actions={
        <>
          <ButtonLink to={`/pedidos?anuncio=${listing.id}`} variant="secondary">
            Ver pedidos
          </ButtonLink>
          <Button variant="secondary" onClick={() => setReconfig(true)}>
            Configuração e estampas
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
        <Modal title="Configuração do anúncio" wide onClose={() => setReconfig(false)}>
          <ListingConfig listing={listing} catalog={catalog} pending={suggestions.map((x) => x.sku)} onSaved={() => setReconfig(false)} />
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

function ManualComposition({
  listing,
  sku,
  initial,
  catalog,
  onClose,
  onDone,
}: {
  listing: Listing;
  sku: SkuRow;
  initial: Component[];
  catalog: Catalog;
  onClose: () => void;
  onDone?: (r: ConfirmResult) => void;
}) {
  const invalidate = useInvalidateStock();
  const maintenance = sku.composition_status === 'confirmed';
  const [applyToOpen, setApplyToOpen] = useState(true);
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
      post<ConfirmResult>('/skus/compositions', {
        ...(maintenance ? { applyToOpen } : {}),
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
    onSuccess: async (r) => {
      await invalidate();
      onDone?.(r);
      onClose();
    },
  });
  const set = (i: number, patchRow: Partial<Row>) => setRows(rows.map((r, n) => (n === i ? { ...r, ...patchRow } : r)));
  const colors = [...catalog.colors].filter((c) => c.active).sort((a, b) => normText(a.name).localeCompare(normText(b.name)));

  return (
    <Modal title={`${maintenance ? 'Editar composição' : 'Composição manual'} — ${sku.variation_name}`} onClose={onClose}>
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
        {maintenance && <OpenOrdersOption openPieces={sku.open_pieces} checked={applyToOpen} onChange={setApplyToOpen} />}
        <ErrorBox error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={rows.length === 0 || resolved.some((x) => !x) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Salvando…' : maintenance ? 'Salvar composição' : 'Confirmar composição'}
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

function OpenOrdersOption({ openPieces, checked, onChange }: { openPieces: number; checked: boolean; onChange: (v: boolean) => void }) {
  if (openPieces === 0) {
    return <p className="text-xs text-slate-500">Nenhuma peça reservada em pedidos a enviar: vale para os próximos pedidos.</p>;
  }
  return (
    <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-sm ring-1 ring-inset ring-slate-200">
      <input type="checkbox" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Trocar também nos pedidos a enviar ainda não embalados ({openPieces} peça(s) reservadas)
        <span className="block text-xs text-slate-500">
          A reserva passa do item antigo para o novo. Peças ajustadas à mão (estampa definida com o cliente) ficam como estão.
        </span>
      </span>
    </label>
  );
}

function resultText(r: ConfirmResult) {
  const parts = [`${r.skus} SKU(s) atualizados`];
  if (r.openPieces.updated) parts.push(`${r.openPieces.updated} peça(s) trocadas em pedidos a enviar`);
  if (r.openPieces.skipped) parts.push(`${r.openPieces.skipped} peça(s) mantidas (ajustadas à mão ou com outro número de peças)`);
  return parts.join(' · ');
}

/** Manutenção das composições já confirmadas: editar um SKU ou trocar uma estampa em todo o anúncio. */
function ConfirmedView() {
  const catalog = useCatalog();
  const listings = useQuery({ queryKey: ['listings'], queryFn: () => get<Listing[]>('/listings') });
  const skus = useQuery({ queryKey: ['skus', 'confirmed'], queryFn: () => get<SkuRow[]>('/skus?status=confirmed') });
  const [q, setQ] = useState('');
  const [printFilter, setPrintFilter] = useState('');
  const [edit, setEdit] = useState<{ listing: Listing; sku: SkuRow } | null>(null);
  const [swap, setSwap] = useState<{ listing: Listing; skus: SkuRow[] } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const groups = useMemo(() => {
    if (!listings.data || !skus.data) return [];
    const term = normText(q);
    return listings.data
      .map((listing) => ({
        listing,
        skus: skus.data.filter(
          (s) =>
            s.listing_id === listing.id &&
            (!printFilter || s.components.some((c) => c.print_item_id === printFilter)) &&
            (!term || normText(`${listing.title} ${s.variation_name} ${s.sku_raw}`).includes(term)),
        ),
      }))
      .filter((g) => g.skus.length > 0);
  }, [listings.data, skus.data, q, printFilter]);

  if (catalog.isLoading || listings.isLoading || skus.isLoading) return <Loading />;
  const error = catalog.error || listings.error || skus.error;
  if (error) return <ErrorBox error={error} />;
  const cat = catalog.data!;
  const printItems = printItemOptions(cat);
  const label = (c: Component) => componentLabel(c, cat);
  const shown = groups.slice(0, 30);

  return (
    <div className="space-y-5">
      <Notice tone="blue">
        Troque estampas ou peças de composições já confirmadas. A mudança vale para os próximos pedidos e, se marcado, também para os pedidos a
        enviar que ainda não foram embalados.
      </Notice>
      {done && <Notice tone="green">{done}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Input className="min-w-0 flex-1 sm:max-w-sm" placeholder="Buscar anúncio, variação ou SKU" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={printFilter} onChange={(e) => setPrintFilter(e.target.value)} aria-label="Filtrar por estampa">
          <option value="">Todas as estampas</option>
          {printItems.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
      </div>

      {groups.length === 0 && (
        <Card>
          <Empty>Nenhuma composição confirmada com esse filtro.</Empty>
        </Card>
      )}

      {shown.map(({ listing, skus: list }) => (
        <Card
          key={listing.id}
          title={listing.title}
          count={list.length}
          actions={
            <Button variant="secondary" onClick={() => setSwap({ listing, skus: list })}>
              Trocar estampa
            </Button>
          }
        >
          <div className="divide-y divide-slate-100">
            {list.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <code className="break-all rounded bg-slate-100 px-1">{s.variation_name}</code>
                  <div className="text-xs text-slate-500">{s.sku_raw}</div>
                </div>
                <div className="min-w-0 flex-[2] text-slate-700">{s.components.map((c) => label(fromRow(c))).join(' · ')}</div>
                {s.open_pieces > 0 && <Badge tone="amber">{s.open_pieces} peça(s) a enviar</Badge>}
                <Button variant="ghost" onClick={() => setEdit({ listing, sku: s })}>
                  Editar
                </Button>
              </div>
            ))}
          </div>
        </Card>
      ))}
      {groups.length > shown.length && (
        <p className="text-sm text-slate-500">Mostrando 30 de {groups.length} anúncios. Use a busca para encontrar os demais.</p>
      )}

      {edit && (
        <ManualComposition
          listing={edit.listing}
          sku={edit.sku}
          initial={edit.sku.components.map(fromRow)}
          catalog={cat}
          onClose={() => setEdit(null)}
          onDone={(r) => setDone(resultText(r))}
        />
      )}
      {swap && <PrintSwapModal listing={swap.listing} skus={swap.skus} catalog={cat} onClose={() => setSwap(null)} onDone={(r) => setDone(resultText(r))} />}
    </div>
  );
}

function printItemOptions(catalog: Catalog) {
  return catalog.items
    .filter((i) => i.kind === 'print')
    .map((i) => {
      const p = catalog.prints.find((x) => x.id === i.print_id);
      return { id: i.id, label: p ? `${p.code} — ${p.name}` : i.id };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Troca uma estampa por outra em todas as composições (listadas) de um anúncio. */
function PrintSwapModal({
  listing,
  skus,
  catalog,
  onClose,
  onDone,
}: {
  listing: Listing;
  skus: SkuRow[];
  catalog: Catalog;
  onClose: () => void;
  onDone: (r: ConfirmResult) => void;
}) {
  const invalidate = useInvalidateStock();
  const options = printItemOptions(catalog);
  const used = options.filter((o) => skus.some((s) => s.components.some((c) => c.print_item_id === o.id)));
  const [from, setFrom] = useState(used[0]?.id ?? '');
  const [to, setTo] = useState('');
  const [applyToOpen, setApplyToOpen] = useState(true);
  const affected = skus.filter((s) => s.components.some((c) => c.print_item_id === from));
  const openPieces = affected.reduce((n, s) => n + s.open_pieces, 0);
  const target = to === 'plain' ? null : to;

  const save = useMutation({
    mutationFn: () =>
      post<ConfirmResult>('/skus/compositions', {
        applyToOpen,
        items: affected.map((s) => ({
          skuId: s.id,
          components: s.components.map((c) => (c.print_item_id === from ? { ...fromRow(c), printItemId: target } : fromRow(c))),
        })),
      }),
    onSuccess: async (r) => {
      await invalidate();
      onDone(r);
      onClose();
    },
  });

  return (
    <Modal title={`Trocar estampa — ${listing.title}`} onClose={onClose}>
      <div className="space-y-3">
        {used.length === 0 ? (
          <Notice>Nenhuma composição deste anúncio usa estampa.</Notice>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Trocar a estampa">
                <Select value={from} onChange={(e) => setFrom(e.target.value)}>
                  {used.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Por">
                <Select value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">Selecione…</option>
                  <option value="plain">Lisa (sem estampa)</option>
                  {options
                    .filter((o) => o.id !== from)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                </Select>
              </Field>
            </div>
            <p className="text-sm text-slate-600">
              {affected.length} variação(ões) deste anúncio usam essa estampa
              {affected.length > 0 && (
                <span className="block text-xs text-slate-500">{affected.map((s) => s.variation_name).join(' · ')}</span>
              )}
            </p>
            <OpenOrdersOption openPieces={openPieces} checked={applyToOpen} onChange={setApplyToOpen} />
          </>
        )}
        <ErrorBox error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={!from || !to || affected.length === 0 || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Trocando…' : `Trocar em ${affected.length} variação(ões)`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
