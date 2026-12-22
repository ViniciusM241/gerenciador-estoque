import { useState } from 'react';
import { useParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, ConfirmButton, ErrorBox, Icon, Input, Loading, Notice, PageTitle, Select, Table, Td, useInvalidateStock } from '../../components/ui';
import { useStock } from '../../lib/queries';
import { fmtDateTime } from '../../domain/dates';
import { get, newKey, post } from '../../lib/api';
import { useDocumentTitle } from '../../lib/title';
import { PURCHASE_STATUS, type PurchaseStatus } from './PurchasesPage';

interface PurchaseItem {
  id: string;
  item_id: string;
  label: string;
  kind: 'garment' | 'print';
  qty_ordered: number;
  qty_received: number;
  qty_cancelled: number;
}
interface Purchase {
  id: string;
  supplier: string | null;
  status: PurchaseStatus;
  ordered_at: string;
  notes: string | null;
  items: PurchaseItem[];
}

/** O que ainda falta chegar (recebido a mais não deixa negativo). */
const pendingOf = (i: PurchaseItem) => Math.max(0, i.qty_ordered - i.qty_received - i.qty_cancelled);

interface ExtraLine {
  itemId: string;
  qty: string;
}

/**
 * Detalhe da compra: camisetas e estampas, com "Recebido agora" conferido
 * linha a linha (0 = não chegou; pode passar do previsto) e itens não
 * previstos. Só o que for preenchido entra no estoque físico. Finalizar só
 * libera com tudo preenchido.
 */
export function PurchaseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const query = useQuery({ queryKey: ['purchases', id], queryFn: () => get<Purchase>(`/purchases/${id}`) });
  const p = query.data;
  useDocumentTitle(p && `Compra ${p.supplier ?? fmtDateTime(p.ordered_at)}`);
  const invalidate = useInvalidateStock();
  const stock = useStock();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<ExtraLine[]>([]);
  const [key, setKey] = useState(newKey);
  const done = async () => {
    setTyped({});
    setExtra([]);
    setKey(newKey());
    await invalidate();
  };

  const pendingItems = p?.items.filter((i) => pendingOf(i) > 0) ?? [];
  const value = (itemId: string) => (typed[itemId] === undefined || typed[itemId] === '' ? null : Number(typed[itemId]));
  const invalid = (i: PurchaseItem) => {
    const v = value(i.id);
    return v !== null && (!Number.isInteger(v) || v < 0);
  };
  const extraQty = (e: ExtraLine) => (e.qty === '' ? null : Number(e.qty));
  const extraOk = (e: ExtraLine) => !!e.itemId && Number.isInteger(extraQty(e)) && extraQty(e)! > 0;

  const receive = useMutation({
    mutationFn: (cancelRest: boolean) =>
      post(`/purchases/${id}/receive`, {
        idempotencyKey: key,
        cancelRest,
        items: pendingItems.map((i) => ({ purchaseItemId: i.id, qty: value(i.id)! })),
        extra: extra.map((e) => ({ itemId: e.itemId, qty: extraQty(e)! })),
      }),
    onSuccess: done,
  });
  const cancel = useMutation({ mutationFn: () => post(`/purchases/${id}/cancel`, { idempotencyKey: newKey() }), onSuccess: done });

  if (query.isLoading) return <Loading />;
  if (query.error) return <ErrorBox error={query.error} />;
  const purchase = p!;
  const open = purchase.status === 'open' || purchase.status === 'partial';
  const filled = pendingItems.filter((i) => value(i.id) !== null && !invalid(i)).length;
  const extrasValid = extra.every(extraOk);
  const complete = open && pendingItems.length > 0 && filled === pendingItems.length && extrasValid;
  const receivedNow = complete ? pendingItems.reduce((n, i) => n + value(i.id)!, 0) + extra.reduce((n, e) => n + extraQty(e)!, 0) : 0;
  const shortfall = complete ? pendingItems.reduce((n, i) => n + Math.max(0, pendingOf(i) - value(i.id)!), 0) : 0;
  const excess = complete ? pendingItems.reduce((n, i) => n + Math.max(0, value(i.id)! - pendingOf(i)), 0) + extra.reduce((n, e) => n + extraQty(e)!, 0) : 0;
  const inPurchase = new Set(purchase.items.map((i) => i.item_id));
  const choices = (stock.data ?? []).filter((s) => s.active && !inPurchase.has(s.id));
  const busy = receive.isPending || cancel.isPending;
  const groups = [
    { title: 'Camisetas', items: purchase.items.filter((i) => i.kind === 'garment') },
    { title: 'Estampas', items: purchase.items.filter((i) => i.kind !== 'garment') },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="space-y-4">
      <PageTitle
        subtitle={`Registrada em ${fmtDateTime(purchase.ordered_at)}`}
        actions={
          <>
            <ButtonLink to="/compras" variant="secondary">
              Voltar
            </ButtonLink>
            {open && (
              <ConfirmButton variant="danger" question="Cancelar todo o saldo ainda não recebido?" confirmLabel="Cancelar compra" disabled={busy} onConfirm={() => cancel.mutate()}>
                Cancelar compra
              </ConfirmButton>
            )}
          </>
        }
      >
        <span className="flex flex-wrap items-center gap-2">
          {purchase.supplier || 'Compra'} <Badge tone={PURCHASE_STATUS[purchase.status][1]}>{PURCHASE_STATUS[purchase.status][0]}</Badge>
        </span>
      </PageTitle>
      {purchase.notes && <Notice>{purchase.notes}</Notice>}
      <ErrorBox error={receive.error || cancel.error} />

      {open && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
          <span>Confira a mercadoria e preencha quanto chegou de cada item: 0 se não chegou, ou mais que o pendente se veio a mais. Só o que você preencher entra no estoque.</span>
          <button
            type="button"
            className="text-brand-700 underline hover:text-brand-800"
            onClick={() => setTyped(Object.fromEntries(pendingItems.map((i) => [i.id, String(pendingOf(i))])))}
          >
            Chegou tudo
          </button>
        </div>
      )}

      {groups.map((g) => (
        <Card key={g.title} title={g.title} count={g.items.length} flush>
          <Table head={open ? ['Item', 'Pedido', 'Já recebido', 'Cancelado', 'Pendente', 'Recebido agora'] : ['Item', 'Pedido', 'Recebido', 'Cancelado', 'Pendente']}>
            {g.items.map((i) => {
              const pending = pendingOf(i);
              const bad = invalid(i);
              const empty = value(i.id) === null;
              return (
                <tr key={i.id}>
                  <Td>{i.label}</Td>
                  <Td>{i.qty_ordered}</Td>
                  <Td>{i.qty_received}</Td>
                  <Td>{i.qty_cancelled}</Td>
                  <Td className="font-semibold">{pending}</Td>
                  {open && (
                    <Td className="w-32">
                      {pending > 0 ? (
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          step={1}
                          placeholder="—"
                          value={typed[i.id] ?? ''}
                          onChange={(e) => setTyped({ ...typed, [i.id]: e.target.value })}
                          aria-label={`Recebido agora: ${i.label}`}
                          aria-invalid={bad}
                          title={bad ? 'Número inteiro, 0 ou mais' : undefined}
                          className={`w-24 ${bad ? '!border-red-500 !ring-red-500/20' : empty ? '!border-amber-400 bg-amber-50/60' : ''}`}
                        />
                      ) : null}
                      {pending > 0 && !empty && !bad && value(i.id) !== pending && (
                        <span className={`mt-1 block text-xs font-medium ${value(i.id)! > pending ? 'text-brand-700' : 'text-amber-700'}`}>
                          {value(i.id)! > pending ? `+${value(i.id)! - pending} a mais` : `faltam ${pending - value(i.id)!}`}
                        </span>
                      )}
                      {pending === 0 && <span className="text-slate-400">—</span>}
                    </Td>
                  )}
                </tr>
              );
            })}
          </Table>
        </Card>
      ))}

      {open && (
        <Card
          title="Não previstos"
          subtitle="Itens que chegaram sem estar na compra"
          count={extra.length}
          actions={
            <Button size="sm" variant="secondary" icon="plus" onClick={() => setExtra([...extra, { itemId: '', qty: '' }])}>
              Item não previsto
            </Button>
          }
        >
          {extra.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhum. Use o botão acima se veio algo que não estava na compra.</p>
          ) : (
            <ul className="space-y-2">
              {extra.map((e, n) => {
                const used = new Set(extra.filter((_, m) => m !== n).map((x) => x.itemId));
                const set = (patch: Partial<ExtraLine>) => setExtra(extra.map((x, m) => (m === n ? { ...x, ...patch } : x)));
                return (
                  <li key={n} className="flex flex-wrap items-center gap-2">
                    <Select className={`min-w-0 flex-1 ${e.itemId ? '' : '!border-amber-400'}`} value={e.itemId} onChange={(ev) => set({ itemId: ev.target.value })} aria-label="Item não previsto">
                      <option value="">Item…</option>
                      {choices
                        .filter((c) => !used.has(c.id))
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                    </Select>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      step={1}
                      placeholder="Qtd"
                      value={e.qty}
                      onChange={(ev) => set({ qty: ev.target.value })}
                      aria-label="Quantidade recebida"
                      className={`w-24 ${extraOk(e) || e.qty === '' ? '' : '!border-red-500'} ${e.qty === '' ? '!border-amber-400 bg-amber-50/60' : ''}`}
                    />
                    <button type="button" aria-label="Remover" className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => setExtra(extra.filter((_, m) => m !== n))}>
                      <Icon name="x" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}

      {open && (
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur lg:bottom-4">
          <span className="mr-auto text-sm text-slate-600">
            {complete
              ? [`Entram no estoque: ${receivedNow} peça(s)`, excess > 0 && `${excess} a mais`, shortfall > 0 && `faltaram ${shortfall}`].filter(Boolean).join(' · ')
              : !extrasValid
                ? 'Complete os itens não previstos (item e quantidade)'
                : `Preenchidos ${filled} de ${pendingItems.length}`}
          </span>
          {complete && shortfall > 0 && receivedNow > 0 && (
            <Button variant="secondary" disabled={busy} onClick={() => receive.mutate(false)}>
              Dar entrada parcial · o resto continua a caminho
            </Button>
          )}
          <Button disabled={!complete || busy} onClick={() => receive.mutate(true)} title={complete ? undefined : 'Preencha o recebido de todas as linhas'}>
            {receive.isPending ? 'Registrando…' : shortfall > 0 ? 'Finalizar compra · cancelar o que faltou' : 'Finalizar compra (dar entrada)'}
          </Button>
        </div>
      )}
    </div>
  );
}
