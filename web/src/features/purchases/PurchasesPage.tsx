import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, Empty, ErrorBox, Icon, Input, Loading, Modal, PageTitle, Select, Table, Td, useInvalidateStock } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { get, newKey, post } from '../../lib/api';
import { useStock } from '../../lib/queries';

export type PurchaseStatus = 'open' | 'partial' | 'received' | 'cancelled';

interface PurchaseRow {
  id: string;
  supplier: string | null;
  status: PurchaseStatus;
  ordered_at: string;
  items: number;
  garments: number;
  prints: number;
  qty_ordered: number;
  qty_received: number;
  qty_cancelled: number;
  qty_pending: number;
}

export const PURCHASE_STATUS = {
  open: ['Aberta', 'blue'],
  partial: ['Parcial', 'amber'],
  received: ['Recebida', 'green'],
  cancelled: ['Cancelada', 'slate'],
} as const;

const FILTERS = [
  { value: 'pending', label: 'A receber' },
  { value: 'all', label: 'Todas' },
] as const;

export function PurchasesPage() {
  const list = useQuery({ queryKey: ['purchases'], queryFn: () => get<PurchaseRow[]>('/purchases') });
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['value']>('pending');
  const rows = (list.data ?? []).filter((p) => filter === 'all' || p.status === 'open' || p.status === 'partial');

  return (
    <div className="space-y-4">
      <PageTitle
        subtitle="Pedidos a fornecedores: o que está a caminho e o que já chegou"
        actions={
          <Button icon="plus" onClick={() => setCreating(true)}>
            Registrar compra
          </Button>
        }
      >
        Compras
      </PageTitle>
      <div className="flex gap-2">
        {FILTERS.map((f) => (
          <Button key={f.value} size="sm" variant={filter === f.value ? 'primary' : 'secondary'} onClick={() => setFilter(f.value)}>
            {f.label}
          </Button>
        ))}
      </div>
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : rows.length === 0 ? (
        <Empty>{filter === 'pending' ? 'Nenhuma compra a receber.' : 'Nenhuma compra registrada.'}</Empty>
      ) : (
        <Card flush>
          <Table head={['Compra', 'Itens', 'Pedido', 'Recebido', 'Pendente', 'Situação', '']}>
            {rows.map((p) => {
              const pending = p.qty_pending;
              return (
                <tr key={p.id} className="cursor-pointer" onClick={() => navigate(`/compras/${p.id}`)}>
                  <Td>
                    <span className="block font-medium text-slate-900">{p.supplier || 'Compra'}</span>
                    <span className="text-xs text-slate-500">{fmtDateTime(p.ordered_at)}</span>
                  </Td>
                  <Td className="whitespace-nowrap text-slate-600">
                    {p.garments > 0 && <span className="block">{p.garments} camiseta(s)</span>}
                    {p.prints > 0 && <span className="block">{p.prints} estampa(s)</span>}
                  </Td>
                  <Td>{p.qty_ordered}</Td>
                  <Td>{p.qty_received}</Td>
                  <Td className="font-semibold">{pending}</Td>
                  <Td>
                    <Badge tone={PURCHASE_STATUS[p.status][1]}>{PURCHASE_STATUS[p.status][0]}</Badge>
                  </Td>
                  <Td className="text-right">
                    <Icon name="chevronRight" className="text-slate-400" />
                  </Td>
                </tr>
              );
            })}
          </Table>
        </Card>
      )}
      {creating && <NewPurchase onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewPurchase({ onClose }: { onClose: () => void }) {
  const stock = useStock();
  const invalidate = useInvalidateStock();
  const navigate = useNavigate();
  const [supplier, setSupplier] = useState('');
  const [lines, setLines] = useState<{ itemId: string; qty: number }[]>([{ itemId: '', qty: 1 }]);
  const [key] = useState(newKey);
  const valid = lines.filter((l) => l.itemId && l.qty > 0);
  const save = useMutation({
    mutationFn: () => post<{ id: string }>('/purchases', { supplier: supplier || null, idempotencyKey: key, items: valid }),
    onSuccess: async (r) => {
      await invalidate();
      onClose();
      navigate(`/compras/${r.id}`);
    },
  });
  return (
    <Modal title="Registrar compra" onClose={onClose}>
      <div className="space-y-3">
        <Input placeholder="Fornecedor (opcional)" value={supplier} onChange={(e) => setSupplier(e.target.value)} className="w-full" />
        {lines.map((l, i) => (
          <div key={i} className="flex gap-2">
            <Select className="flex-1" value={l.itemId} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, itemId: e.target.value } : x)))} aria-label="Item">
              <option value="">Item…</option>
              {stock.data
                ?.filter((s) => s.active)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
            </Select>
            <Input type="number" min={1} className="w-24" value={l.qty} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, qty: Number(e.target.value) } : x)))} />
          </div>
        ))}
        <Button variant="secondary" onClick={() => setLines([...lines, { itemId: '', qty: 1 }])}>
          + Item
        </Button>
        <ErrorBox error={save.error} />
        <div className="flex justify-end">
          <Button disabled={valid.length === 0 || save.isPending} onClick={() => save.mutate()}>
            Registrar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
