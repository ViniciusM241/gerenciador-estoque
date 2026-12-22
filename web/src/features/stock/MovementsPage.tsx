import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, ErrorBox, Loading, PageTitle, Select, Table, Td } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { get } from '../../lib/api';
import { useStock } from '../../lib/queries';
import { MOVEMENT_LABELS } from '../../lib/types';

interface Movement {
  id: string;
  label: string;
  migrated_from: string | null;
  type: string;
  delta_on_hand: number;
  delta_reserved: number;
  delta_incoming: number;
  reason: string | null;
  created_at: string;
  user_email: string | null;
  order_external_id: string | null;
}

const sign = (n: number) => (n > 0 ? `+${n}` : n === 0 ? '' : String(n));

export function MovementsPage() {
  const stock = useStock();
  const [itemId, setItemId] = useState('');
  const [type, setType] = useState('');
  const params = new URLSearchParams({ limit: '500', ...(itemId && { itemId }), ...(type && { type }) });
  const list = useQuery({ queryKey: ['movements', itemId, type], queryFn: () => get<Movement[]>(`/stock/movements?${params}`) });

  return (
    <div className="space-y-4">
      <PageTitle subtitle="Toda entrada, saída e reserva, na ordem em que aconteceu">Histórico de movimentações</PageTitle>
      <div className="flex flex-wrap gap-2">
        <Select value={itemId} onChange={(e) => setItemId(e.target.value)} aria-label="Item">
          <option value="">Todos os itens</option>
          {stock.data?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
        <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Tipo">
          <option value="">Todos os tipos</option>
          {Object.entries(MOVEMENT_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </div>
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : (
        <Card>
          <Table head={['Quando', 'Item', 'Tipo', 'Físico', 'Reservado', 'A caminho', 'Pedido', 'Motivo', 'Usuário']}>
            {list.data!.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap">{fmtDateTime(m.created_at)}</Td>
                <Td>
                  {m.label}
                  {m.migrated_from && <span className="block text-xs text-slate-500">migrado de {m.migrated_from}</span>}
                </Td>
                <Td>{MOVEMENT_LABELS[m.type] ?? m.type}</Td>
                <Td>{sign(m.delta_on_hand)}</Td>
                <Td>{sign(m.delta_reserved)}</Td>
                <Td>{sign(m.delta_incoming)}</Td>
                <Td className="font-mono">{m.order_external_id ?? ''}</Td>
                <Td>{m.reason ?? ''}</Td>
                <Td>{m.user_email ?? ''}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}
