import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, ColorDot, CopyButton, StatTile, Empty, ErrorBox, Input, Loading, Modal, Notice, PageTitle, Table, Td, useInvalidateStock } from '../../components/ui';
import { fmtDateTime, fmtDay } from '../../domain/dates';
import { get, newKey, post } from '../../lib/api';
import { groupByColor } from '../../domain/stockGrid';
import { DefinePrintModal } from '../orders/DefinePrintModal';

interface BuyRow {
  id: string;
  kind: 'garment' | 'print';
  label: string;
  color_name: string | null;
  color_hex: string | null;
  size_code: string | null;
  size_sort: number | null;
  garment_type_name: string | null;
  on_hand: number;
  reserved: number;
  free: number;
  min_qty: number | null;
  incoming: number;
  to_buy: number;
}
interface ReadyOrder {
  id: string;
  external_id: string;
  ship_by: string | null;
  has_tracking: boolean;
  batch_name: string | null;
  pieces: { color: string; size: string; type: string; print: string | null }[];
  missing?: { itemId: string; label: string; need: number; available: number }[];
}
interface Report {
  lastImport: { created_at: string; file_name: string } | null;
  settings: { customer_message: string; stock_cutoff_at: string | null };
  resolve: {
    pendingSkus: number;
    pendingLines: number;
    unconfiguredListings: number;
    unknownStatuses: { external_status: string; orders: number }[];
    openReturnReviews: number;
    qtyDivergences: { order_id: string; external_id: string; qty: number; reported_qty: number; variation_name: string }[];
    negativeStock: { id: string; label: string; on_hand: number }[];
    balanceMismatches: number;
    invalidTracking: { order_id: string; external_id: string; code_norm: string }[];
  };
  customer: { piece_id: string; order_id: string; external_id: string; ship_by: string | null; color_name: string; size_code: string; garment_type_name: string; variation_name: string }[];
  finishedSuggestions: FinishedSuggestion[];
  buy: {
    incomplete: boolean;
    garments: BuyRow[];
    prints: BuyRow[];
    customPrints: { piece_id: string; order_id: string; external_id: string; ship_by: string | null; custom_print_note: string; color_name: string; size_code: string }[];
  };
  waiting: ReadyOrder[];
  ready: { withTracking: ReadyOrder[]; withoutTracking: ReadyOrder[] };
}

export function ReportPage() {
  const report = useQuery({ queryKey: ['report'], queryFn: () => get<Report>('/report') });
  const [printFor, setPrintFor] = useState<{ pieceId: string; title: string } | null>(null);
  const [buying, setBuying] = useState<BuyRow[] | null>(null);

  if (report.isLoading) return <Loading />;
  if (report.error) return <ErrorBox error={report.error} />;
  const r = report.data!;
  const resolveCount =
    r.resolve.pendingSkus +
    r.resolve.unconfiguredListings +
    r.resolve.unknownStatuses.length +
    r.resolve.openReturnReviews +
    r.resolve.qtyDivergences.length +
    r.resolve.negativeStock.length +
    r.resolve.invalidTracking.length +
    (r.resolve.balanceMismatches > 0 ? 1 : 0);

  const buyCount = r.buy.garments.length + r.buy.prints.length;
  const readyCount = r.ready.withTracking.length + r.ready.withoutTracking.length;
  const piecesToBuy = [...r.buy.garments, ...r.buy.prints].reduce((n, b) => n + b.to_buy, 0);

  return (
    <div className="space-y-5">
      <PageTitle
        subtitle={r.lastImport ? `Última importação: ${fmtDateTime(r.lastImport.created_at)} · ${r.lastImport.file_name}` : 'Nenhuma importação ainda'}
        actions={
          <ButtonLink to="/importar" icon="upload">
            Importar planilha
          </ButtonLink>
        }
      >
        Início
      </PageTitle>
      {!r.settings.stock_cutoff_at && (
        <Notice>
          Defina a <Link className="font-medium underline" to="/configuracoes">data de corte</Link> após a contagem inicial, antes da primeira importação.
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile href="#resolver" icon="alert" label="Resolver antes" value={resolveCount} tone={resolveCount ? 'red' : 'green'} hint={resolveCount ? 'pendências' : 'tudo certo'} />
        <StatTile href="#cliente" icon="chat" label="Falar com o cliente" value={r.customer.length} tone={r.customer.length ? 'amber' : 'slate'} hint="estampas a definir" />
        <StatTile href="#comprar" icon="cart" label="Comprar" value={piecesToBuy} tone={buyCount ? 'blue' : 'slate'} hint={`${buyCount} item(ns)`} />
        <StatTile href="#aguardando" icon="clock" label="Aguardando reposição" value={r.waiting.length} tone={r.waiting.length ? 'amber' : 'slate'} hint="pedidos" />
        <StatTile href="#prontos" icon="truck" label="Prontos para separar" value={readyCount} tone={readyCount ? 'green' : 'slate'} hint={`${r.ready.withTracking.length} com rastreio`} />
      </div>

      {/* 1. Resolver antes */}
      <Card id="resolver" icon="alert" title="Resolver antes" count={resolveCount}>
        {resolveCount === 0 ? (
          <Empty>Nada pendente.</Empty>
        ) : (
          <ul className="-my-2 divide-y divide-slate-100 text-sm [&>li]:py-2.5">
            {r.resolve.unconfiguredListings > 0 && (
              <li>
                <Badge tone="amber">{r.resolve.unconfiguredListings}</Badge> anúncio(s) a configurar —{' '}
                <Link className="underline" to="/composicao">Composição</Link>
              </li>
            )}
            {r.resolve.pendingSkus > 0 && (
              <li>
                <Badge tone="amber">{r.resolve.pendingSkus}</Badge> SKU(s) sem composição ({r.resolve.pendingLines} linha(s) de pedido) —{' '}
                <Link className="underline" to="/composicao">Composição</Link>
              </li>
            )}
            {r.resolve.unknownStatuses.map((s) => (
              <li key={s.external_status}>
                <Badge tone="red">{s.orders}</Badge> pedido(s) com status desconhecido “{s.external_status}” —{' '}
                <Link className="underline" to="/configuracoes">associar status</Link>
              </li>
            ))}
            {r.resolve.openReturnReviews > 0 && (
              <li>
                <Badge tone="amber">{r.resolve.openReturnReviews}</Badge> peça(s) em revisão de devolução —{' '}
                <Link className="underline" to="/devolucoes">Devoluções</Link>
              </li>
            )}
            {r.resolve.qtyDivergences.map((d) => (
              <li key={d.order_id + d.variation_name}>
                <Badge tone="red">Qtd</Badge> Pedido <Link className="font-mono underline" to={`/pedidos/${d.order_id}`}>{d.external_id}</Link>: quantidade mudou de {d.qty} para{' '}
                {d.reported_qty} ({d.variation_name}). Revisar manualmente.
              </li>
            ))}
            {r.resolve.negativeStock.map((n) => (
              <li key={n.id}>
                <Badge tone="red">Divergência de contagem</Badge> {n.label}: físico {n.on_hand} —{' '}
                <Link className="underline" to="/estoque">contar novamente</Link>
              </li>
            ))}
            {r.resolve.invalidTracking.map((t) => (
              <li key={t.code_norm}>
                <Badge tone="amber">Rastreio</Badge> Pedido <span className="font-mono">{t.external_id}</span>: código fora do formato ({t.code_norm})
              </li>
            ))}
            {r.resolve.balanceMismatches > 0 && (
              <li>
                <Badge tone="red">Integridade</Badge> {r.resolve.balanceMismatches} saldo(s) diferentes da soma das movimentações
              </li>
            )}
          </ul>
        )}
      </Card>

      {/* 2. Falar com o cliente */}
      <Card id="cliente" icon="chat" title="Falar com o cliente" count={r.customer.length} actions={<CopyButton text={r.settings.customer_message} label="Copiar mensagem" />}>
        {r.customer.length === 0 ? (
          <Empty>Nenhuma estampa aguardando o cliente.</Empty>
        ) : (
          <Table head={['Pedido', 'Peça', 'Prazo', '']}>
            {r.customer.map((c) => (
              <tr key={c.piece_id}>
                <Td>
                  <span className="select-all font-mono">{c.external_id}</span> <CopyButton text={c.external_id} label="ID" />
                </Td>
                <Td>
                  {c.color_name} {c.size_code} <span className="text-slate-500">({c.garment_type_name})</span>
                </Td>
                <Td>{fmtDay(c.ship_by)}</Td>
                <Td className="text-right">
                  <Button variant="secondary" onClick={() => setPrintFor({ pieceId: c.piece_id, title: `${c.external_id} · ${c.color_name} ${c.size_code}` })}>
                    Definir estampa
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {r.finishedSuggestions.length > 0 && <FinishedSuggestionsCard rows={r.finishedSuggestions} />}

      {/* 3. Comprar */}
      <Card
        id="comprar"
        icon="cart"
        title="Comprar"
        count={r.buy.garments.length + r.buy.prints.length}
        actions={
          r.buy.garments.length + r.buy.prints.length > 0 && (
            <Button onClick={() => setBuying([...r.buy.garments, ...r.buy.prints])}>Registrar compra</Button>
          )
        }
      >
        {r.buy.incomplete && (
          <div className="mb-3">
            <Notice>Total <strong>incompleto</strong>: há linhas de pedido pendentes de composição.</Notice>
          </div>
        )}
        <GarmentBuyTable rows={r.buy.garments} />
        <BuyTable title="Estampas" rows={r.buy.prints} />
        <h3 className="mb-1 mt-4 text-sm font-semibold">Estampas sob medida a produzir</h3>
        {r.buy.customPrints.length === 0 ? (
          <Empty>Nenhuma.</Empty>
        ) : (
          <ul className="space-y-1 text-sm">
            {r.buy.customPrints.map((c) => (
              <li key={c.piece_id}>
                <Link className="font-mono underline" to={`/pedidos/${c.order_id}`}>{c.external_id}</Link> · {c.color_name} {c.size_code} · {c.custom_print_note} · prazo{' '}
                {fmtDay(c.ship_by)}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* 4. Aguardando reposição */}
      <Card id="aguardando" icon="clock" title="Aguardando reposição" count={r.waiting.length}>
        {r.waiting.length === 0 ? (
          <Empty>Nenhum pedido aguardando peças.</Empty>
        ) : (
          <Table head={['Pedido', 'Prazo', 'Falta']}>
            {r.waiting.map((o) => (
              <tr key={o.id}>
                <Td>
                  <Link className="font-mono underline" to={`/pedidos/${o.id}`}>{o.external_id}</Link>
                </Td>
                <Td>{fmtDay(o.ship_by)}</Td>
                <Td>
                  {o.missing!.map((m) => (
                    <div key={m.itemId}>
                      {m.label}: precisa {m.need}, disponível {m.available}
                    </div>
                  ))}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {/* 5. Prontos para separar */}
      <ReadyBlock withTracking={r.ready.withTracking} withoutTracking={r.ready.withoutTracking} />

      {printFor && <DefinePrintModal pieceId={printFor.pieceId} title={printFor.title} onClose={() => setPrintFor(null)} />}
      {buying && <PurchaseModal rows={buying} onClose={() => setBuying(null)} />}
    </div>
  );
}

/** Camisetas a comprar agrupadas por cor: uma linha por cor, uma coluna por tamanho. */
function GarmentBuyTable({ rows }: { rows: BuyRow[] }) {
  const blocks = groupByColor(rows);
  const total = (list: BuyRow[]) => list.reduce((n, b) => n + b.to_buy, 0);
  return (
    <>
      <h3 className="mb-1 mt-2 text-sm font-semibold">Camisetas</h3>
      {rows.length === 0 && <Empty>Nada a comprar.</Empty>}
      {blocks.map(({ type, sizes, colors }) => (
        <div key={type} className="mb-3">
          {blocks.length > 1 && <p className="mb-1 text-xs font-medium uppercase text-slate-500">{type}</p>}
          <Table head={['Cor', ...sizes, 'Total']}>
            {colors.map((c) => (
              <tr key={c.name}>
                <Td className="whitespace-nowrap">
                  <ColorDot hex={c.hex} /> {c.name}
                </Td>
                {sizes.map((size) => {
                  const b = c.bySize.get(size);
                  return (
                    <Td
                      key={size}
                      className={b && b.on_hand < 0 ? 'font-semibold text-red-700' : 'font-semibold'}
                      title={b ? `Físico ${b.on_hand} · Reservado ${b.reserved} · Livre ${b.free} · Mínimo ${b.min_qty ?? '—'} · A caminho ${b.incoming}` : undefined}
                    >
                      {b ? b.to_buy : <span className="text-slate-300">·</span>}
                    </Td>
                  );
                })}
                <Td className="font-bold">{total([...c.bySize.values()])}</Td>
              </tr>
            ))}
            <tr className="border-t-2">
              <Td className="text-slate-500">Total</Td>
              {sizes.map((size) => (
                <Td key={size} className="text-slate-500">
                  {total(colors.flatMap((c) => (c.bySize.has(size) ? [c.bySize.get(size)!] : [])))}
                </Td>
              ))}
              <Td className="font-bold">{total(colors.flatMap((c) => [...c.bySize.values()]))}</Td>
            </tr>
          </Table>
        </div>
      ))}
      {rows.some((b) => b.on_hand < 0) && <p className="text-xs text-slate-500">Em vermelho: físico negativo (divergência de contagem). Passe o mouse num número para ver físico, reservado, livre e a caminho.</p>}
    </>
  );
}

function BuyTable({ title, rows }: { title: string; rows: BuyRow[] }) {
  return (
    <>
      <h3 className="mb-1 mt-2 text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <Empty>Nada a comprar.</Empty>
      ) : (
        <Table head={['Item', 'Físico', 'Reservado', 'Livre', 'Mínimo', 'A caminho', 'Comprar']}>
          {rows.map((b) => (
            <tr key={b.id}>
              <Td>{b.label}</Td>
              <Td className={b.on_hand < 0 ? 'font-semibold text-red-700' : ''}>{b.on_hand}</Td>
              <Td>{b.reserved}</Td>
              <Td>{b.free}</Td>
              <Td>{b.min_qty ?? '—'}</Td>
              <Td>{b.incoming}</Td>
              <Td className="font-bold">{b.to_buy}</Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

function PurchaseModal({ rows, onClose }: { rows: BuyRow[]; onClose: () => void }) {
  const invalidate = useInvalidateStock();
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(rows.map((r) => [r.id, r.to_buy])));
  const [supplier, setSupplier] = useState('');
  const [key] = useState(newKey);
  const save = useMutation({
    mutationFn: () =>
      post('/purchases', {
        supplier: supplier || null,
        idempotencyKey: key,
        items: Object.entries(qty)
          .filter(([, q]) => q > 0)
          .map(([itemId, q]) => ({ itemId, qty: q })),
      }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal title="Registrar compra" onClose={onClose}>
      <div className="space-y-3">
        <Input placeholder="Fornecedor (opcional)" value={supplier} onChange={(e) => setSupplier(e.target.value)} className="w-full" />
        <Table head={['Item', 'Quantidade']}>
          {rows.map((r) => (
            <tr key={r.id}>
              <Td>{r.label}</Td>
              <Td>
                <Input type="number" min={0} className="w-24" value={qty[r.id]} onChange={(e) => setQty({ ...qty, [r.id]: Math.max(0, Number(e.target.value)) })} />
              </Td>
            </tr>
          ))}
        </Table>
        <ErrorBox error={save.error} />
        <div className="flex justify-end">
          <Button disabled={save.isPending || !Object.values(qty).some((q) => q > 0)} onClick={() => save.mutate()}>
            Registrar
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ReadyBlock({ withTracking, withoutTracking }: { withTracking: ReadyOrder[]; withoutTracking: ReadyOrder[] }) {
  const navigate = useNavigate();
  const invalidate = useInvalidateStock();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const create = useMutation({
    mutationFn: () => post<{ id: string }>('/batches', { orderIds: [...selected] }),
    onSuccess: async (b) => {
      await invalidate();
      navigate(`/lotes/${b.id}`);
    },
  });
  const toggle = (id: string) => {
    const s = new Set(selected);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setSelected(s);
  };
  const notInBatch = withTracking.filter((o) => !o.batch_name);

  return (
    <Card
      id="prontos"
      icon="truck"
      title="Prontos para separar"
      count={withTracking.length + withoutTracking.length}
      actions={
        withTracking.length > 0 && (
          <>
            <Button variant="secondary" onClick={() => setSelected(new Set(notInBatch.map((o) => o.id)))}>
              Selecionar fora de lote
            </Button>
            <Button disabled={selected.size === 0 || create.isPending} onClick={() => create.mutate()}>
              Preparar lote ({selected.size})
            </Button>
          </>
        )
      }
    >
      <ErrorBox error={create.error} />
      <h3 className="mb-1 text-sm font-semibold">Com rastreio</h3>
      {withTracking.length === 0 ? (
        <Empty>Nenhum.</Empty>
      ) : (
        <Table head={['', 'Pedido', 'Prazo', 'Peças', 'Lote']}>
          {withTracking.map((o) => (
            <tr key={o.id}>
              <Td>
                <input type="checkbox" aria-label={`Selecionar ${o.external_id}`} checked={selected.has(o.id)} onChange={() => toggle(o.id)} />
              </Td>
              <Td>
                <Link className="font-mono underline" to={`/pedidos/${o.id}`}>{o.external_id}</Link>
              </Td>
              <Td>{fmtDay(o.ship_by)}</Td>
              <Td>{o.pieces.map((p) => `${p.color} ${p.size}${p.print ? ` > ${p.print}` : ''}`).join(' · ')}</Td>
              <Td>{o.batch_name ?? '—'}</Td>
            </tr>
          ))}
        </Table>
      )}
      <h3 className="mb-1 mt-4 text-sm font-semibold">Sem rastreio</h3>
      {withoutTracking.length === 0 ? (
        <Empty>Nenhum.</Empty>
      ) : (
        <>
          <Notice tone="blue">Organize o envio na Shopee e importe de novo.</Notice>
          <ul className="mt-2 space-y-1 text-sm">
            {withoutTracking.map((o) => (
              <li key={o.id}>
                <Link className="font-mono underline" to={`/pedidos/${o.id}`}>{o.external_id}</Link> · prazo {fmtDay(o.ship_by)} · {o.pieces.length} peça(s)
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

interface FinishedSuggestion {
  piece_id: string;
  order_id: string;
  external_id: string;
  ship_by: string | null;
  garment_label: string;
  print_code: string;
  available: number;
}

/** Peças prontas (devoluções estampadas) que servem em pedidos a enviar. Uso confirmado pedido a pedido. */
function FinishedSuggestionsCard({ rows }: { rows: FinishedSuggestion[] }) {
  const invalidate = useInvalidateStock();
  const use = useMutation({ mutationFn: (pieceId: string) => post(`/order-pieces/${pieceId}/use-finished`), onSuccess: invalidate });
  return (
    <Card icon="checkCircle" title="Peças prontas de devolução que servem em pedidos" count={rows.length}>
      <p className="mb-3 text-sm text-slate-600">
        Mesma cor, tamanho e estampa. Usar a peça pronta libera a camiseta lisa e a estampa reservadas (e reduz a compra). Confirme pedido a pedido.
      </p>
      <ErrorBox error={use.error} />
      <Table head={['Pedido', 'Peça', 'Prazo', 'Prontas', '']}>
        {rows.map((x) => (
          <tr key={x.piece_id}>
            <Td>
              <Link className="font-mono underline" to={`/pedidos/${x.order_id}`}>
                {x.external_id}
              </Link>
            </Td>
            <Td>
              {x.garment_label} <span className="text-slate-500">estampa</span> <strong>{x.print_code}</strong>
            </Td>
            <Td>{fmtDay(x.ship_by)}</Td>
            <Td>{x.available}</Td>
            <Td className="text-right">
              <Button variant="secondary" disabled={use.isPending} onClick={() => use.mutate(x.piece_id)}>
                {use.isPending && use.variables === x.piece_id ? 'Usando…' : 'Usar peça pronta'}
              </Button>
            </Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}
