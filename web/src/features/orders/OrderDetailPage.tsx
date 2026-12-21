import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, ColorDot, ConfirmButton, ErrorBox, Loading, Notice, PageTitle, PrintImage, Table, Td, useInvalidateStock } from '../../components/ui';
import { fmtDateTime, fmtDay } from '../../domain/dates';
import { get, post } from '../../lib/api';
import type { OrderDetail, PieceView } from '../../lib/types';
import { DefinePrintModal } from './DefinePrintModal';
import { StatusBadge } from './OrdersPage';

const STATE_LABELS: Record<PieceView['state'], string> = { reserved: 'Reservada', consumed: 'Baixada', released: 'Liberada', returned: 'Devolvida' };

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const order = useQuery({ queryKey: ['orders', id], queryFn: () => get<OrderDetail>(`/orders/${id}`) });
  const invalidate = useInvalidateStock();
  const [printFor, setPrintFor] = useState<PieceView | null>(null);
  const undo = useMutation({ mutationFn: () => post(`/orders/${id}/undo-pack`), onSuccess: invalidate });
  const ready = useMutation({ mutationFn: (p: PieceView) => post(`/order-pieces/${p.id}/custom-ready`, { ready: !p.custom_print_ready }), onSuccess: invalidate });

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
        Pedido <span className="select-all font-mono">{o.external_id}</span>
      </PageTitle>
      <ErrorBox error={undo.error || ready.error} />
      <Card>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-slate-500">Status</dt>
            <dd>
              <StatusBadge status={o.status} /> <span className="text-xs text-slate-500">({o.external_status})</span>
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
            <dd>{o.packed_at ? `${fmtDateTime(o.packed_at)} por ${o.packed_by_email}` : '—'}</dd>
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

      <Card title="Linhas">
        <Table head={['Anúncio', 'Variação', 'Qtd', 'Situação']}>
          {o.lines.map((l) => (
            <tr key={l.id}>
              <Td>{l.listing_title}</Td>
              <Td>
                <code>{l.variation_name}</code> <span className="text-xs text-slate-500">{l.sku_raw}</span>
              </Td>
              <Td>
                {l.qty}
                {l.reported_qty !== l.qty && <Badge tone="red">Shopee: {l.reported_qty}</Badge>}
                {l.returned_qty > 0 && <Badge tone="amber">Devolvidas: {l.returned_qty}</Badge>}
              </Td>
              <Td>{l.status === 'pending' ? <Badge tone="amber">Composição pendente</Badge> : <Badge tone="green">Expandida</Badge>}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Peças" count={o.pieces.length}>
        <Table head={['Unid.', 'Camiseta', 'Estampa', 'Situação', '']}>
          {o.pieces.map((p) => (
            <tr key={p.id}>
              <Td>
                {p.unit_index}.{p.position}
              </Td>
              <Td>
                <ColorDot hex={p.color_hex} /> {p.color_name} {p.size_code} <span className="text-xs text-slate-500">{p.garment_type_name}</span>
              </Td>
              <Td>
                {p.print_status === 'awaiting_customer' && <Badge tone="amber">Aguardando cliente</Badge>}
                {p.print_code && (
                  <span className="flex items-center gap-2">
                    {p.print_has_image && p.print_id && <PrintImage printId={p.print_id} className="h-10 w-10" />}
                    {p.print_code} — {p.print_name}
                  </span>
                )}
                {p.custom_print_note && (
                  <span>
                    Sob medida: {p.custom_print_note} {p.custom_print_ready ? <Badge tone="green">Pronta</Badge> : <Badge tone="amber">A produzir</Badge>}
                  </span>
                )}
                {p.print_status === 'none' && <span className="text-slate-500">Lisa</span>}
              </Td>
              <Td>{STATE_LABELS[p.state]}</Td>
              <Td className="whitespace-nowrap text-right">
                {p.state === 'reserved' && p.print_status !== 'none' && (
                  <Button variant="secondary" onClick={() => setPrintFor(p)}>
                    {p.print_status === 'awaiting_customer' ? 'Definir estampa' : 'Trocar estampa'}
                  </Button>
                )}
                {p.custom_print_note && p.state === 'reserved' && (
                  <Button variant="ghost" onClick={() => ready.mutate(p)}>
                    {p.custom_print_ready ? 'Marcar a produzir' : 'Marcar pronta'}
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Rastreios">
        {o.tracking_codes.length === 0 ? (
          <p className="text-sm text-slate-500">Sem rastreio. Organize o envio na Shopee e importe de novo.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {o.tracking_codes.map((t) => (
              <li key={t.code_norm}>
                <span className="font-mono">{t.code_norm}</span> {!t.valid_format && <Badge tone="amber">Fora do formato</Badge>}{' '}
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
              <Link key={b.batch_id} className="mr-2 underline" to={`/lotes/${b.batch_id}/folha`}>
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
