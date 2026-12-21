import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Badge, Card, ErrorBox, Input, Loading, PageTitle, Select, Table, Td } from '../../components/ui';
import { fmtDateTime, fmtDay } from '../../domain/dates';
import { get } from '../../lib/api';
import { STATUS_LABELS } from '../../lib/types';

interface OrderRow {
  id: string;
  external_id: string;
  status: string;
  external_status: string;
  ordered_at: string;
  ship_by: string | null;
  packed_at: string | null;
  is_historical: boolean;
  pending_lines: number;
  pieces: number;
}

export function OrdersPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [historical, setHistorical] = useState(false);
  const params = new URLSearchParams({ limit: '300', includeHistorical: String(historical), ...(q && { q }), ...(status && { status }) });
  const list = useQuery({ queryKey: ['orders', q, status, historical], queryFn: () => get<OrderRow[]>(`/orders?${params}`) });

  return (
    <div className="space-y-4">
      <PageTitle subtitle="Busque por ID do pedido ou rastreio">Pedidos</PageTitle>
      <div className="flex flex-wrap items-center gap-2">
        <Input placeholder="Buscar ID do pedido" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">Todos os status</option>
          {Object.entries(STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={historical} onChange={(e) => setHistorical(e.target.checked)} /> Incluir históricos
        </label>
      </div>
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : (
        <Card>
          <Table head={['Pedido', 'Status', 'Criado', 'Prazo', 'Peças', 'Embalado']}>
            {list.data!.map((o) => (
              <tr key={o.id}>
                <Td>
                  <Link className="font-mono underline" to={`/pedidos/${o.id}`}>
                    {o.external_id}
                  </Link>{' '}
                  {o.is_historical && <Badge>Histórico</Badge>}
                </Td>
                <Td>
                  <StatusBadge status={o.status} /> {o.pending_lines > 0 && <Badge tone="amber">Pendente</Badge>}
                </Td>
                <Td>{fmtDateTime(o.ordered_at)}</Td>
                <Td>{fmtDay(o.ship_by)}</Td>
                <Td>{o.pieces}</Td>
                <Td>{o.packed_at ? fmtDateTime(o.packed_at) : ''}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone = status === 'cancelled' || status === 'unknown' ? 'red' : status === 'to_ship' ? 'blue' : status === 'unpaid' ? 'amber' : 'green';
  return <Badge tone={tone}>{STATUS_LABELS[status] ?? status}</Badge>;
}
