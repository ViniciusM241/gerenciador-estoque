import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, ConfirmButton, Empty, ErrorBox, Input, Loading, Modal, PageTitle, Select, Table, Td, useInvalidateStock } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { get, newKey, post } from '../../lib/api';
import { useStock } from '../../lib/queries';

interface Purchase {
  id: string;
  supplier: string | null;
  status: 'open' | 'partial' | 'received' | 'cancelled';
  ordered_at: string;
  items: { id: string; item_id: string; label: string; qty_ordered: number; qty_received: number; qty_cancelled: number }[];
}

const STATUS = { open: ['Aberta', 'blue'], partial: ['Parcial', 'amber'], received: ['Recebida', 'green'], cancelled: ['Cancelada', 'slate'] } as const;

export function PurchasesPage() {
  const list = useQuery({ queryKey: ['purchases'], queryFn: () => get<Purchase[]>('/purchases') });
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState<Purchase | null>(null);
  const invalidate = useInvalidateStock();
  const cancel = useMutation({ mutationFn: (id: string) => post(`/purchases/${id}/cancel`, { idempotencyKey: newKey() }), onSuccess: invalidate });

  return (
    <div className="space-y-4">
      <PageTitle subtitle="Pedidos a fornecedores: o que está a caminho e o que já chegou" actions={<Button icon="plus" onClick={() => setCreating(true)}>Registrar compra</Button>}>Compras</PageTitle>
      <ErrorBox error={cancel.error} />
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : list.data!.length === 0 ? (
        <Empty>Nenhuma compra registrada.</Empty>
      ) : (
        list.data!.map((p) => (
          <Card
            key={p.id}
            title={
              <>
                {p.supplier || 'Compra'} · {fmtDateTime(p.ordered_at)} <Badge tone={STATUS[p.status][1]}>{STATUS[p.status][0]}</Badge>
              </>
            }
            actions={
              (p.status === 'open' || p.status === 'partial') && (
                <>
                  <Button onClick={() => setReceiving(p)}>Receber</Button>
                  <ConfirmButton question="Cancelar o saldo ainda não recebido?" confirmLabel="Cancelar saldo" onConfirm={() => cancel.mutate(p.id)}>
                    Cancelar pendente
                  </ConfirmButton>
                </>
              )
            }
          >
            <Table head={['Item', 'Pedido', 'Recebido', 'Cancelado', 'Pendente']}>
              {p.items.map((i) => (
                <tr key={i.id}>
                  <Td>{i.label}</Td>
                  <Td>{i.qty_ordered}</Td>
                  <Td>{i.qty_received}</Td>
                  <Td>{i.qty_cancelled}</Td>
                  <Td className="font-semibold">{i.qty_ordered - i.qty_received - i.qty_cancelled}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        ))
      )}
      {creating && <NewPurchase onClose={() => setCreating(false)} />}
      {receiving && <Receive purchase={receiving} onClose={() => setReceiving(null)} />}
    </div>
  );
}

function NewPurchase({ onClose }: { onClose: () => void }) {
  const stock = useStock();
  const invalidate = useInvalidateStock();
  const [supplier, setSupplier] = useState('');
  const [lines, setLines] = useState<{ itemId: string; qty: number }[]>([{ itemId: '', qty: 1 }]);
  const [key] = useState(newKey);
  const valid = lines.filter((l) => l.itemId && l.qty > 0);
  const save = useMutation({
    mutationFn: () => post('/purchases', { supplier: supplier || null, idempotencyKey: key, items: valid }),
    onSuccess: async () => {
      await invalidate();
      onClose();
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

function Receive({ purchase, onClose }: { purchase: Purchase; onClose: () => void }) {
  const invalidate = useInvalidateStock();
  const [qty, setQty] = useState<Record<string, number>>(() =>
    Object.fromEntries(purchase.items.map((i) => [i.id, i.qty_ordered - i.qty_received - i.qty_cancelled])),
  );
  const [key] = useState(newKey);
  const items = Object.entries(qty)
    .filter(([, q]) => q > 0)
    .map(([purchaseItemId, q]) => ({ purchaseItemId, qty: q }));
  const save = useMutation({
    mutationFn: () => post(`/purchases/${purchase.id}/receive`, { idempotencyKey: key, items }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal title="Receber compra" onClose={onClose}>
      <Table head={['Item', 'Pendente', 'Recebido agora']}>
        {purchase.items.map((i) => {
          const pending = i.qty_ordered - i.qty_received - i.qty_cancelled;
          return (
            <tr key={i.id}>
              <Td>{i.label}</Td>
              <Td>{pending}</Td>
              <Td>
                <Input type="number" min={0} max={pending} className="w-24" value={qty[i.id]} onChange={(e) => setQty({ ...qty, [i.id]: Math.min(pending, Math.max(0, Number(e.target.value))) })} />
              </Td>
            </tr>
          );
        })}
      </Table>
      <ErrorBox error={save.error} />
      <div className="mt-3 flex justify-end">
        <Button disabled={items.length === 0 || save.isPending} onClick={() => save.mutate()}>
          Confirmar recebimento
        </Button>
      </div>
    </Modal>
  );
}
