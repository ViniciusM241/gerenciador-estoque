import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, ColorDot, Empty, ErrorBox, Field, Input, Loading, Modal, Notice, PageTitle, SearchInput, Table, Td, useInvalidateStock } from '../../components/ui';
import { get, newKey, patch, post } from '../../lib/api';
import { useStock } from '../../lib/queries';
import type { StockRow } from '../../lib/types';
import { groupByColor } from '../../domain/stockGrid';

const sum = (items: StockRow[], key: 'on_hand' | 'reserved' | 'free') => items.reduce((n, r) => n + r[key], 0);

export function StockPage() {
  const stock = useStock();
  const check = useQuery({ queryKey: ['stock', 'check'], queryFn: () => get<unknown[]>('/stock/check') });
  const [filter, setFilter] = useState('');
  const [adjusting, setAdjusting] = useState<StockRow | null>(null);
  const [counting, setCounting] = useState(false);
  const [editing, setEditing] = useState<StockRow | null>(null);
  const [selected, setSelected] = useState<StockRow | null>(null);

  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (stock.data ?? []).filter((r) => !f || r.label.toLowerCase().includes(f));
  }, [stock.data, filter]);

  const garments = rows.filter((r) => r.kind === 'garment');
  const prints = rows.filter((r) => r.kind === 'print');

  if (stock.isLoading) return <Loading />;
  if (stock.error) return <ErrorBox error={stock.error} />;

  return (
    <div className="space-y-4">
      <PageTitle
        subtitle="Saldos por cor e tamanho"
        actions={
          <>
            <ButtonLink to="/estoque/movimentacoes" variant="secondary" icon="history">
              Histórico
            </ButtonLink>
            <Button icon="edit" onClick={() => setCounting(true)}>
              Contagem
            </Button>
          </>
        }
      >
        Estoque
      </PageTitle>
      {check.data && check.data.length > 0 && <Notice tone="red">{check.data.length} saldo(s) diferente(s) da soma das movimentações.</Notice>}
      <SearchInput placeholder="Buscar cor, tamanho ou estampa…" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-full sm:w-80" />
      <Card icon="box" title="Camisetas lisas" count={garments.length}>
        {garments.length === 0 ? (
          <Empty>Nenhum item.</Empty>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              <span>
                Número grande = <strong className="text-slate-700">físico</strong> (na prateleira) · <strong className="text-slate-700">res.</strong> = reservado para pedidos ·{' '}
                <strong className="text-slate-700">livre</strong> = físico − reservado
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-3 w-3 rounded bg-amber-100 ring-1 ring-amber-300" /> abaixo do mínimo
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-3 w-3 rounded bg-red-100 ring-1 ring-red-300" /> faltando / divergência
              </span>
              <span>Clique num tamanho para ajustar ou editar.</span>
            </div>
            {groupByColor(garments).map(({ type, sizes, colors }, _, blocks) => (
              <div key={type} className="mb-3">
                {blocks.length > 1 && <p className="mb-1 text-xs font-medium uppercase text-slate-500">{type}</p>}
                <Table head={['Cor', ...sizes, 'Total']}>
                  {colors.map((c) => {
                    const items = [...c.bySize.values()];
                    return (
                      <tr key={c.name}>
                        <Td className="whitespace-nowrap">
                          <ColorDot hex={c.hex} /> {c.name}
                        </Td>
                        {sizes.map((size) => {
                          const r = c.bySize.get(size);
                          return <Td key={size}>{r ? <StockCell row={r} onClick={() => setSelected(r)} /> : <span className="text-slate-300">·</span>}</Td>;
                        })}
                        <Td>
                          <div className="font-bold">{sum(items, 'on_hand')}</div>
                          <div className="text-xs text-slate-500">
                            {sum(items, 'reserved') > 0 && <>{sum(items, 'reserved')} res. · </>}{sum(items, 'free')} livre
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </Table>
              </div>
            ))}
          </>
        )}
      </Card>
      <Card icon="tag" title="Estampas" count={prints.length}>
        <Table head={['Item', 'Físico', 'Reservado', 'Livre', 'Mínimo', 'A caminho', 'Comprar', '']}>
          {prints.map((r) => (
            <tr key={r.id} className={r.active ? '' : 'opacity-50'}>
              <Td>
                {r.label} {!r.active && <Badge>Inativo</Badge>}
              </Td>
              <Td>
                {r.on_hand < 0 ? (
                  <span className="font-semibold text-red-700" title="Divergência de contagem">
                    {r.on_hand} ⚠ divergência
                  </span>
                ) : (
                  r.on_hand
                )}
              </Td>
              <Td>{r.reserved}</Td>
              <Td className={r.free < 0 ? 'text-red-700' : ''}>{r.free}</Td>
              <Td>{r.min_qty ?? '—'}</Td>
              <Td>{r.incoming}</Td>
              <Td className="font-semibold">{r.to_buy || ''}</Td>
              <Td className="whitespace-nowrap text-right">
                <Button variant="ghost" onClick={() => setAdjusting(r)}>
                  Ajustar
                </Button>
                <Button variant="ghost" onClick={() => setEditing(r)}>
                  Editar
                </Button>
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
      {selected && (
        <DetailModal
          row={selected}
          onClose={() => setSelected(null)}
          onAdjust={() => {
            setAdjusting(selected);
            setSelected(null);
          }}
          onEdit={() => {
            setEditing(selected);
            setSelected(null);
          }}
        />
      )}
      {adjusting && <AdjustModal row={adjusting} onClose={() => setAdjusting(null)} />}
      {editing && <EditModal row={editing} onClose={() => setEditing(null)} />}
      {counting && <CountModal rows={stock.data!.filter((r) => r.active)} onClose={() => setCounting(false)} />}
    </div>
  );
}

function StockCell({ row, onClick }: { row: StockRow; onClick: () => void }) {
  const tone =
    row.on_hand < 0 || row.free < 0
      ? 'bg-red-50 ring-red-200 hover:ring-red-300'
      : row.to_buy > 0
        ? 'bg-amber-50 ring-amber-200 hover:ring-amber-300'
        : 'bg-white ring-slate-200 hover:ring-brand-300';
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${row.label}: físico ${row.on_hand}, reservado ${row.reserved}, livre ${row.free}`}
      className={`w-full min-w-[4.5rem] rounded-lg px-2 py-1.5 text-left ring-1 ring-inset transition hover:shadow-sm ${tone} ${row.active ? '' : 'opacity-50'}`}
    >
      <div className={`text-base font-semibold leading-tight ${row.on_hand < 0 ? 'text-red-700' : 'text-slate-900'}`}>{row.on_hand}</div>
      <div className="whitespace-nowrap text-[11px] leading-tight text-slate-500">
        {row.reserved > 0 && <>{row.reserved} res. · </>}
        <span className={row.free < 0 ? 'font-semibold text-red-700' : ''}>{row.free} livre</span>
      </div>
      {row.to_buy > 0 && <div className="whitespace-nowrap text-[11px] font-semibold leading-tight text-amber-800">comprar {row.to_buy}</div>}
    </button>
  );
}

function DetailModal({ row, onClose, onAdjust, onEdit }: { row: StockRow; onClose: () => void; onAdjust: () => void; onEdit: () => void }) {
  const facts: [string, string | number][] = [
    ['Físico', row.on_hand],
    ['Reservado', row.reserved],
    ['Livre', row.free],
    ['Mínimo', row.min_qty ?? '—'],
    ['A caminho', row.incoming],
    ['Comprar', row.to_buy],
    ['Custo unitário', row.unit_cost ? `R$ ${row.unit_cost}` : '—'],
  ];
  return (
    <Modal title={row.label} onClose={onClose}>
      <div className="space-y-3">
        {!row.active && <Badge>Inativo</Badge>}
        {row.on_hand < 0 && <Notice tone="red">Físico negativo: divergência de contagem. Conte novamente.</Notice>}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-slate-500">{k}</dt>
              <dd className="font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onEdit}>
            Editar
          </Button>
          <Button onClick={onAdjust}>Ajustar</Button>
        </div>
      </div>
    </Modal>
  );
}

function AdjustModal({ row, onClose }: { row: StockRow; onClose: () => void }) {
  const invalidate = useInvalidateStock();
  const [delta, setDelta] = useState(0);
  const [reason, setReason] = useState('');
  const [key] = useState(newKey);
  const save = useMutation({
    mutationFn: () => post('/stock/adjust', { itemId: row.id, delta, reason, idempotencyKey: key }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal title={`Ajuste — ${row.label}`} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">Físico atual: {row.on_hand}. O ajuste vira uma nova movimentação; nada é apagado.</p>
        <Field label="Quantidade (+ entrada / − saída)">
          <Input type="number" value={delta} onChange={(e) => setDelta(Number(e.target.value))} />
        </Field>
        <Field label="Motivo">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: peça com defeito" />
        </Field>
        <ErrorBox error={save.error} />
        <div className="flex justify-end">
          <Button disabled={delta === 0 || reason.trim().length < 3 || save.isPending} onClick={() => save.mutate()}>
            Registrar ajuste
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function EditModal({ row, onClose }: { row: StockRow; onClose: () => void }) {
  const invalidate = useInvalidateStock();
  const [minQty, setMinQty] = useState(row.min_qty?.toString() ?? '');
  const [cost, setCost] = useState(row.unit_cost ?? '');
  const [active, setActive] = useState(row.active);
  const save = useMutation({
    mutationFn: () => patch(`/stock-items/${row.id}`, { minQty: minQty === '' ? null : Number(minQty), unitCost: cost === '' ? null : Number(cost), active }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal title={`Editar — ${row.label}`} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Estoque mínimo" hint="Vazio = sem mínimo">
          <Input type="number" min={0} value={minQty} onChange={(e) => setMinQty(e.target.value)} />
        </Field>
        <Field label="Custo unitário (R$)">
          <Input type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Ativo
        </label>
        <ErrorBox error={save.error} />
        <div className="flex justify-end">
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            Salvar
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Contagem (inicial ou periódica): grava a diferença entre o contado e o físico. */
function CountModal({ rows, onClose }: { rows: StockRow[]; onClose: () => void }) {
  const invalidate = useInvalidateStock();
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [key] = useState(newKey);
  const [filter, setFilter] = useState('');
  const filled = Object.entries(counts).filter(([, v]) => v !== '');
  const visible = rows.filter((r) => r.label.toLowerCase().includes(filter.toLowerCase()));
  const countInput = (r: StockRow) => (
    <Input
      type="number"
      min={0}
      aria-label={`Contado ${r.label}`}
      title={`${r.label} · físico atual ${r.on_hand}`}
      placeholder={String(r.on_hand)}
      className={`w-16 ${counts[r.id] ? 'border-slate-900 font-semibold' : ''}`}
      value={counts[r.id] ?? ''}
      onChange={(e) => setCounts({ ...counts, [r.id]: e.target.value })}
    />
  );
  const save = useMutation({
    mutationFn: () => post('/stock/count', { idempotencyKey: key, counts: filled.map(([itemId, v]) => ({ itemId, qty: Number(v) })) }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal title="Contagem de estoque" onClose={onClose} wide>
      <div className="space-y-3">
        <Notice tone="blue">Preencha só os itens contados. Na implantação: conte tudo, salve, grave a data de corte em Configurações e importe em seguida.</Notice>
        <Input placeholder="Filtrar" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-full" />
        <p className="text-xs text-slate-500">O número cinza em cada campo é o físico atual.</p>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto">
          {groupByColor(visible.filter((r) => r.kind === 'garment')).map(({ type, sizes, colors }) => (
            <div key={type}>
              <p className="mb-1 text-xs font-medium uppercase text-slate-500">{type}</p>
              <Table head={['Cor', ...sizes]}>
                {colors.map((c) => (
                  <tr key={c.name}>
                    <Td className="whitespace-nowrap">
                      <ColorDot hex={c.hex} /> {c.name}
                    </Td>
                    {sizes.map((size) => {
                      const r = c.bySize.get(size);
                      return <Td key={size}>{r ? countInput(r) : <span className="text-slate-300">·</span>}</Td>;
                    })}
                  </tr>
                ))}
              </Table>
            </div>
          ))}
          {visible.some((r) => r.kind === 'print') && (
            <div>
              <p className="mb-1 text-xs font-medium uppercase text-slate-500">Estampas</p>
              <Table head={['Estampa', 'Físico atual', 'Contado']}>
                {visible
                  .filter((r) => r.kind === 'print')
                  .map((r) => (
                    <tr key={r.id}>
                      <Td>{r.label}</Td>
                      <Td>{r.on_hand}</Td>
                      <Td>{countInput(r)}</Td>
                    </tr>
                  ))}
              </Table>
            </div>
          )}
        </div>
        <ErrorBox error={save.error} />
        <div className="flex justify-end">
          <Button disabled={filled.length === 0 || save.isPending} onClick={() => save.mutate()}>
            Gravar contagem ({filled.length})
          </Button>
        </div>
      </div>
    </Modal>
  );
}
