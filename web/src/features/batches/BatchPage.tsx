import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Badge, ButtonLink, Card, ColorDot, ErrorBox, Icon, Loading, Notice, PageTitle, Tabs } from '../../components/ui';
import { get } from '../../lib/api';
import { useDocumentTitle } from '../../lib/title';
import type { BatchSheet } from './BatchSheetPage';

type Mode = 'junto' | 'pedido';
const MODES = [
  { value: 'junto' as const, label: 'Tudo junto' },
  { value: 'pedido' as const, label: 'Por pedido' },
];

/**
 * Marcações da separação agregada. Só guarda chaves de itens do lote
 * (nenhum dado de comprador), para não perder o progresso ao recarregar.
 */
function usePicked(batchId: string) {
  const key = `lote:${batchId}:separacao`;
  const [picked, setPicked] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    if (picked.size === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify([...picked]));
  }, [key, picked]);
  const toggle = (k: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  return { picked, toggle, clear: () => setPicked(new Set()) };
}

export function BatchPage() {
  const { id } = useParams<{ id: string }>();
  const [params, setParams] = useSearchParams();
  const mode: Mode = params.get('modo') === 'pedido' ? 'pedido' : 'junto';
  const sheet = useQuery({ queryKey: ['batches', id, 'sheet'], queryFn: () => get<BatchSheet>(`/batches/${id}/sheet`) });
  useDocumentTitle(sheet.data && `Lote ${sheet.data.batch.name}`);
  const { picked, toggle, clear } = usePicked(id!);

  if (sheet.isLoading) return <Loading />;
  if (sheet.error) return <ErrorBox error={sheet.error} />;
  const s = sheet.data!;
  const packed = s.cards.filter((c) => c.packed_at).length;
  const totalShirts = s.collect.reduce((n, c) => n + c.qty, 0);
  const pickedShirts = s.collect.filter((c) => picked.has(`c:${c.item_id}`)).reduce((n, c) => n + c.qty, 0);
  const stamped = s.stamp.filter((x) => picked.has(`s:${x.key}`)).reduce((n, x) => n + x.qty, 0);
  const totalStamp = s.stamp.reduce((n, x) => n + x.qty, 0);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageTitle
        subtitle={`${s.cards.length} pedido(s) · ${packed} embalado(s)`}
        actions={
          <>
            <ButtonLink to={`/lotes/${s.batch.id}/folha`} variant="secondary" icon="printer">
              Folha A4
            </ButtonLink>
            <ButtonLink to={`/lotes/${s.batch.id}/conferencia`} icon="scan">
              Conferir e embalar
            </ButtonLink>
          </>
        }
      >
        {s.batch.name}
      </PageTitle>

      <div>
        <p className="mb-2 text-sm font-medium text-slate-700">Como separar as camisetas?</p>
        <Tabs tabs={MODES} value={mode} onChange={(m) => setParams(m === 'junto' ? {} : { modo: m }, { replace: true })} />
      </div>

      {mode === 'junto' ? (
        <>
          <p className="text-sm text-slate-600">
            Pegue todas as camisetas do lote de uma vez, direto nesta tela (ou pela{' '}
            <Link className="underline" to={`/lotes/${s.batch.id}/folha`}>
              folha A4
            </Link>
            ). Toque para marcar o que já separou. Depois, embale lendo cada etiqueta em “Conferir e embalar”.
          </p>

          <Card
            title="1. Coleta"
            subtitle={`${pickedShirts} de ${totalShirts} camisetas separadas`}
            actions={
              picked.size > 0 && (
                <button type="button" className="text-sm text-slate-500 underline hover:text-slate-800" onClick={clear}>
                  Limpar marcações
                </button>
              )
            }
          >
            <Progress value={pickedShirts} total={totalShirts} />
            {s.collect.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">Nada a separar: os pedidos do lote já foram embalados ou estão bloqueados.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {s.collect.map((c) => {
                  const done = picked.has(`c:${c.item_id}`);
                  return (
                    <li key={c.item_id}>
                      <PickRow done={done} onToggle={() => toggle(`c:${c.item_id}`)}>
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <ColorDot hex={c.color_hex} />
                          <span className="min-w-0">
                            <span className="block break-words text-lg font-bold uppercase leading-tight">
                              {c.color} <span className="whitespace-nowrap">{c.size}</span>
                            </span>
                            <span className="block text-xs text-slate-500">{c.type}</span>
                          </span>
                        </span>
                        <span className="shrink-0 text-2xl font-black tabular-nums">×{c.qty}</span>
                      </PickRow>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {s.finished.length > 0 && (
            <Card title="Peças prontas (devolução)" subtitle="Já estampadas: pegar na prateleira de peças prontas">
              <ul className="space-y-2">
                {s.finished.map((x) => {
                  const done = picked.has(`f:${x.key}`);
                  return (
                    <li key={x.key}>
                      <PickRow done={done} onToggle={() => toggle(`f:${x.key}`)}>
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-semibold uppercase">
                            {x.garment} <span className="normal-case text-slate-500">com</span> {x.print}
                          </span>
                          <span className="block break-words font-mono text-xs text-slate-500">{x.orders.join(' ')}</span>
                        </span>
                        <span className="shrink-0 text-xl font-black tabular-nums">×{x.qty}</span>
                      </PickRow>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {s.stamp.length > 0 && (
            <Card title="2. Estampar" subtitle={`${stamped} de ${totalStamp} estampadas`}>
              <Progress value={stamped} total={totalStamp} />
              <ul className="mt-3 space-y-2">
                {s.stamp.map((x) => {
                  const done = picked.has(`s:${x.key}`);
                  return (
                    <li key={x.key}>
                      <PickRow done={done} onToggle={() => toggle(`s:${x.key}`)}>
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-semibold uppercase">
                            {x.garment} <span className="normal-case text-slate-500">→</span> {x.print}
                          </span>
                          <span className="block break-words font-mono text-xs text-slate-500">{x.orders.join(' ')}</span>
                        </span>
                        <span className="shrink-0 text-xl font-black tabular-nums">×{x.qty}</span>
                      </PickRow>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </>
      ) : (
        <>
          <Notice>
            Leia a etiqueta de cada pacote: a conferência mostra as peças daquele pedido para separar e marcar, e dá baixa ao confirmar a embalagem.
          </Notice>
          <ButtonLink to={`/lotes/${s.batch.id}/conferencia`} icon="scan" className="!h-12 w-full text-base">
            Ler etiquetas
          </ButtonLink>
          <Card title="Pedidos do lote" count={s.cards.length} flush>
            <ul className="divide-y divide-slate-100">
              {s.cards.map((c) => (
                <li key={c.order_id}>
                  <Link
                    to={`/lotes/${s.batch.id}/conferencia?pedido=${c.order_id}`}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5"
                  >
                    <span className="w-7 shrink-0 text-right text-sm text-slate-400">{c.sequence}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-lg font-bold">...{c.last4}</span>
                        <span className="text-sm text-slate-500">{c.pieces.length} peça(s)</span>
                        {c.packed_at ? (
                          <Badge tone="green">Embalado</Badge>
                        ) : c.blockers.length > 0 ? (
                          <Badge tone="red">Não embalar</Badge>
                        ) : (
                          <Badge tone="amber">A embalar</Badge>
                        )}
                      </span>
                      <span className="block break-words text-xs text-slate-600">
                        {c.blockers.length > 0 && !c.packed_at
                          ? c.blockers.join(' · ')
                          : c.pieces.map((p) => `${p.color} ${p.size}${p.print ? ` > ${p.print}` : ''}`).join(' · ')}
                      </span>
                    </span>
                    <Icon name="chevronRight" className="text-slate-400" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

function Progress({ value, total }: { value: number; total: number }) {
  const pct = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full rounded-full transition-all ${pct === 100 ? 'bg-emerald-500' : 'bg-brand-600'}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function PickRow({ done, onToggle, children }: { done: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={done}
      className={`flex w-full items-center gap-3 rounded-xl border-2 p-3 text-left transition-colors ${
        done ? 'border-emerald-600 bg-emerald-50 text-slate-500 [&_.font-bold]:line-through' : 'border-slate-200 bg-white hover:border-slate-300'
      }`}
    >
      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-md border-2 ${done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300'}`}>
        {done && <Icon name="check" className="h-5 w-5" />}
      </span>
      {children}
    </button>
  );
}
