import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, ColorDot, ConfirmButton, ErrorBox, Loading, Notice, PageTitle, PrintImage, useInvalidateStock } from '../../components/ui';
import { useDocumentTitle } from '../../lib/title';
import { fmtDateTime, fmtDay } from '../../domain/dates';
import { get, post } from '../../lib/api';
import type { OrderDetail, PieceView } from '../../lib/types';
import { DefinePrintModal } from './DefinePrintModal';
import { FinishedPieceSuggestion, FinishedPieceTag } from './FinishedPieces';
import { StatusBadge } from './OrdersPage';

const STATE_LABELS: Record<PieceView['state'], string> = { reserved: 'Reservada', consumed: 'Baixada', released: 'Liberada', returned: 'Devolvida' };

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const order = useQuery({ queryKey: ['orders', id], queryFn: () => get<OrderDetail>(`/orders/${id}`) });
  const invalidate = useInvalidateStock();
  const [printFor, setPrintFor] = useState<PieceView | null>(null);
  const undo = useMutation({ mutationFn: () => post(`/orders/${id}/undo-pack`), onSuccess: invalidate });
  const ready = useMutation({ mutationFn: (p: PieceView) => post(`/order-pieces/${p.id}/custom-ready`, { ready: !p.custom_print_ready }), onSuccess: invalidate });
  useDocumentTitle(order.data && `Pedido ${order.data.external_id}`);

  if (order.isLoading) return <Loading />;
  if (order.error) return <ErrorBox error={order.error} />;
  const o = order.data!;

  return (
    <div className="space-y-4">
      <PageTitle
        actions={
          o.packed_at && (
            <ConfirmButton variant="danger" question="Devolver as peças à reserva?" confirmLabel="Desfazer" disabled={undo.isPending} onConfirm={() => undo.mutate()}>
              Desfazer embalagem
            </ConfirmButton>
          )
        }
      >
        Pedido <span className="select-all break-all font-mono text-xl sm:text-2xl">{o.external_id}</span>
      </PageTitle>
      <ErrorBox error={undo.error || ready.error} />
      <Card>
        <dl className="grid grid-cols-1 gap-3 text-sm min-[420px]:grid-cols-2 sm:grid-cols-4">
          <div>
            <dt className="text-slate-500">Status</dt>
            <dd>
              <StatusBadge status={o.status} /> <span className="break-words text-xs text-slate-500">({o.external_status})</span>
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Criado</dt>
            <dd>{fmtDateTime(o.ordered_at)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Prazo de envio</dt>
            <dd>{fmtDay(o.ship_by)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Embalado</dt>
            <dd className="break-words">{o.packed_at ? <>{fmtDateTime(o.packed_at)} <span className="break-all text-slate-600">por {o.packed_by_email}</span></> : '—'}</dd>
          </div>
        </dl>
        {o.is_historical && (
          <div className="mt-3">
            <Notice>Pedido histórico (anterior à data de corte): sem efeito no estoque.</Notice>
          </div>
        )}
        {o.return_status && (
          <div className="mt-3">
            <Notice>Devolução/reembolso: {o.return_status}</Notice>
          </div>
        )}
        {!o.packed_at && o.blockers.length > 0 && (
          <div className="mt-3">
            <Notice tone="red">
              <strong>NÃO EMBALAR:</strong> {o.blockers.join(' · ')}
            </Notice>
          </div>
        )}
      </Card>

      <Card title="Linhas" count={o.lines.length}>
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200/80 bg-white">
          {o.lines.map((l) => (
            <li key={l.id} className="space-y-1.5 px-3 py-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <p className="min-w-0 flex-1 break-words font-medium text-slate-900">{l.listing_title}</p>
                {l.status === 'pending' ? <Badge tone="amber">Composição pendente</Badge> : <Badge tone="green">Expandida</Badge>}
              </div>
              <p className="break-words">
                <code className="break-all rounded bg-slate-100 px-1 py-0.5 text-[13px]">{l.variation_name}</code>
                {l.sku_raw && <span className="ml-1.5 break-all text-xs text-slate-500">{l.sku_raw}</span>}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 text-slate-600">
                <span>
                  Qtd: <strong className="text-slate-900">{l.qty}</strong>
                </span>
                {l.reported_qty !== l.qty && <Badge tone="red">Shopee: {l.reported_qty}</Badge>}
                {l.returned_qty > 0 && <Badge tone="amber">Devolvidas: {l.returned_qty}</Badge>}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Peças" count={o.pieces.length}>
        <div className="mb-3 empty:hidden">
          <FinishedPieceSuggestion order={o} />
        </div>
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200/80 bg-white">
          {o.pieces.map((p) => (
            <li key={p.id} className="flex flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:items-center sm:gap-4">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className="mt-0.5 shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600" title="Unidade.posição">
                  {p.unit_index}.{p.position}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="flex flex-wrap items-center gap-x-1.5">
                    <ColorDot hex={p.color_hex} />
                    <span className="font-medium text-slate-900">
                      {p.color_name} {p.size_code}
                    </span>
                    <span className="text-xs text-slate-500">{p.garment_type_name}</span>
                    <span className="ml-auto text-xs text-slate-500 sm:hidden">{STATE_LABELS[p.state]}</span>
                  </p>
                  <div className="text-slate-700">
                    {p.print_status === 'awaiting_customer' && <Badge tone="amber">Aguardando cliente</Badge>}
                    {p.print_code && (
                      <span className="flex items-center gap-2">
                        {p.print_has_image && p.print_id && <PrintImage printId={p.print_id} className="h-10 w-10 shrink-0" />}
                        <span className="min-w-0 break-words">
                          {p.print_code} — {p.print_name}
                        </span>
                      </span>
                    )}
                    {p.custom_print_note && (
                      <span className="break-words">
                        Sob medida: {p.custom_print_note} {p.custom_print_ready ? <Badge tone="green">Pronta</Badge> : <Badge tone="amber">A produzir</Badge>}
                      </span>
                    )}
                    {p.print_status === 'none' && <span className="text-slate-500">Lisa</span>}
                  </div>
                  <FinishedPieceTag piece={p} order={o} />
                </div>
              </div>
              <span className="hidden w-24 shrink-0 text-slate-600 sm:block">{STATE_LABELS[p.state]}</span>
              {p.state === 'reserved' && !p.finished_piece_id && (p.print_status !== 'none' || p.custom_print_note) && (
                <div className="flex flex-wrap gap-2 sm:shrink-0 sm:justify-end">
                  {p.print_status !== 'none' && (
                    <Button variant="secondary" className="flex-1 sm:flex-none" onClick={() => setPrintFor(p)}>
                      {p.print_status === 'awaiting_customer' ? 'Definir estampa' : 'Trocar estampa'}
                    </Button>
                  )}
                  {p.custom_print_note && (
                    <Button variant="ghost" className="flex-1 sm:flex-none" onClick={() => ready.mutate(p)}>
                      {p.custom_print_ready ? 'Marcar a produzir' : 'Marcar pronta'}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Rastreios">
        {o.tracking_codes.length === 0 ? (
          <p className="text-sm text-slate-500">Sem rastreio. Organize o envio na Shopee e importe de novo.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {o.tracking_codes.map((t) => (
              <li key={t.code_norm} className="break-words">
                <span className="select-all break-all font-mono">{t.code_norm}</span> {!t.valid_format && <Badge tone="amber">Fora do formato</Badge>}{' '}
                <span className="text-xs text-slate-500">
                  {t.source === 'scan' ? 'lido na etiqueta' : 'planilha'} · {fmtDateTime(t.first_seen_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {o.batches.length > 0 && (
          <p className="mt-3 text-sm">
            Lotes:{' '}
            {o.batches.map((b) => (
              <Link key={b.batch_id} className="mr-2 inline-block underline" to={`/lotes/${b.batch_id}/folha`}>
                {b.name} ({b.sequence} de {b.total})
              </Link>
            ))}
          </p>
        )}
      </Card>
      {printFor && <DefinePrintModal pieceId={printFor.id} title={`${o.external_id} · ${printFor.color_name} ${printFor.size_code}`} onClose={() => setPrintFor(null)} />}
    </div>
  );
}
