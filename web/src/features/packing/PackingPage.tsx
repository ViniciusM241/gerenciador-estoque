import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, ErrorBox, Input, Notice, PageTitle, PrintImage, useInvalidateStock } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { last4 } from '../../domain/text';
import { normalizeTracking } from '../../domain/tracking';
import { ApiError, OfflineError, get, post } from '../../lib/api';
import { stopCamera } from '../../lib/camera';
import { useLastImport } from '../../lib/queries';
import { feedback } from '../../lib/scanner';
import type { OrderDetail } from '../../lib/types';
import { FinishedPieceSuggestion, FinishedPieceTag } from '../orders/FinishedPieces';
import { CameraScanner } from './CameraScanner';

interface Match {
  id: string;
  external_id: string;
  status: string;
  packed_at: string | null;
  matched_by: string;
}
interface Batch {
  id: string;
  name: string;
  orders: { sequence: number; id: string; external_id: string; packed_at: string | null }[];
}

type View =
  | { kind: 'waiting'; message?: string }
  | { kind: 'choose'; matches: Match[]; learnCode: string | null }
  | { kind: 'unknown'; code: string }
  | { kind: 'order'; order: OrderDetail; learnCode: string | null }
  | { kind: 'packed'; order: OrderDetail; already: boolean };

const STALE_MS = 12 * 60 * 60 * 1000;

export function PackingPage() {
  const { batchId } = useParams<{ batchId?: string }>();
  const invalidate = useInvalidateStock();
  const lastImport = useLastImport();
  const batch = useQuery({ queryKey: ['batches', batchId], queryFn: () => get<Batch>(`/batches/${batchId}`), enabled: !!batchId });
  const [view, setView] = useState<View>({ kind: 'waiting' });
  const [input, setInput] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [camera, setCamera] = useState(false);
  const [cameraMode, setCameraMode] = useState(false);
  const [lastPacked, setLastPacked] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [params, setParams] = useSearchParams();

  // Ao sair da conferência, desliga a câmera de vez.
  useEffect(() => stopCamera, []);

  // Leitor USB funciona como teclado: mantém o campo sempre focado na espera.
  useEffect(() => {
    if (view.kind === 'waiting' || view.kind === 'unknown' || view.kind === 'choose') inputRef.current?.focus();
  });

  const openOrder = useCallback(async (id: string, learnCode: string | null) => {
    setBusy('Abrindo pedido…');
    try {
      const order = await get<OrderDetail>(`/orders/${id}`);
      if (learnCode) {
        await post(`/orders/${id}/tracking-codes`, { code: learnCode }).catch(() => undefined);
      }
      setChecked(new Set());
      setView(order.packed_at ? { kind: 'packed', order, already: true } : { kind: 'order', order, learnCode });
    } finally {
      setBusy(null);
    }
  }, []);

  // Vindo da lista do lote (?pedido=…): abre direto o pedido escolhido.
  const pedido = params.get('pedido');
  useEffect(() => {
    if (!pedido) return;
    setParams({}, { replace: true });
    openOrder(pedido, null).catch(setError);
  }, [pedido, openOrder, setParams]);

  const process = useCallback(
    async (raw: string, learnCode: string | null = null) => {
      const value = raw.trim();
      if (!value) return;
      setError(null);
      const tracking = normalizeTracking(value);
      const looksLikeOrder = /^[0-9A-Za-z]{4}$/.test(value) || /^[0-9A-Za-z]{10,}$/.test(value);
      // Ignora leituras que não sejam rastreio nem pedido.
      if (!tracking.valid && !looksLikeOrder) return;
      setBusy('Buscando pedido…');
      try {
        const res = await get<{ matches: Match[]; unknownTracking: string | null }>(`/orders/lookup?q=${encodeURIComponent(value)}`);
        if (res.matches.length === 1) {
          await openOrder(res.matches[0].id, learnCode);
        } else if (res.matches.length > 1) {
          setView({ kind: 'choose', matches: res.matches, learnCode });
        } else if (res.unknownTracking) {
          feedback(false);
          setView({ kind: 'unknown', code: res.unknownTracking });
        } else {
          feedback(false);
          setView({ kind: 'waiting', message: `Nenhum pedido encontrado para “${value}”.` });
        }
      } catch (e) {
        setError(e);
      } finally {
        setBusy(null);
      }
    },
    [openOrder],
  );

  const pack = useMutation({
    mutationFn: (id: string) => post<{ result: 'packed' | 'already_packed'; order: OrderDetail }>(`/orders/${id}/pack`),
    onSuccess: async (r) => {
      feedback(true);
      if (r.result === 'packed') setLastPacked(r.order);
      setView({ kind: 'packed', order: r.order, already: r.result === 'already_packed' });
      await invalidate();
      void batch.refetch();
      setTimeout(() => {
        setView((v) => (v.kind === 'packed' && v.order.id === r.order.id && !v.already ? { kind: 'waiting' } : v));
        if (cameraMode) setCamera(true);
      }, 1500);
    },
    onError: (e) => {
      feedback(false);
      setError(e);
      if (e instanceof ApiError && view.kind === 'order') void openOrder(view.order.id, null);
    },
  });

  const undo = useMutation({
    mutationFn: (id: string) => post<OrderDetail>(`/orders/${id}/undo-pack`),
    onSuccess: async (o) => {
      setLastPacked(null);
      setChecked(new Set());
      setView({ kind: 'order', order: o, learnCode: null });
      await invalidate();
      void batch.refetch();
    },
    onError: setError,
  });

  const activePieces = view.kind === 'order' ? view.order.pieces.filter((p) => p.state === 'reserved') : [];
  const allChecked = activePieces.length > 0 && activePieces.every((p) => checked.has(p.id));
  const blocked = view.kind === 'order' && view.order.blockers.length > 0;

  // Atalhos: 1–9 marcam peças; Espaço marca todas; Enter confirma; Esc volta.
  useEffect(() => {
    if (view.kind !== 'order') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'Escape') setView({ kind: 'waiting' });
      if (blocked) return;
      const n = Number(e.key);
      if (n >= 1 && n <= activePieces.length) {
        const id = activePieces[n - 1].id;
        setChecked((c) => {
          const next = new Set(c);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }
      if (e.key === ' ') {
        e.preventDefault();
        setChecked(new Set(activePieces.map((p) => p.id)));
      }
      if (e.key === 'Enter' && allChecked && !pack.isPending) pack.mutate(view.order.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, blocked, activePieces, allChecked, pack]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const v = input;
    setInput('');
    if (view.kind === 'unknown') void process(v, view.code);
    else void process(v);
  }

  const onCameraCode = useCallback(
    (code: string) => {
      setCamera(false);
      void process(code);
    },
    [process],
  );

  const stale = lastImport.data && Date.now() - new Date(lastImport.data.created_at).getTime() > STALE_MS;
  const position = (id: string) => {
    const o = batch.data?.orders.find((x) => x.id === id);
    return o ? `${o.sequence} de ${batch.data!.orders.length}` : null;
  };
  const remaining = batch.data?.orders.filter((o) => !o.packed_at) ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-3 sm:space-y-4">
      <PageTitle subtitle="Leia a etiqueta e confira cada peça antes de fechar o pacote" actions={batch.data && <ButtonLink to={`/lotes/${batch.data.id}`} variant="secondary">Voltar ao lote</ButtonLink>}>
        Conferência {batch.data ? `— ${batch.data.name}` : ''}
      </PageTitle>
      <p className="text-xs text-slate-600 sm:text-sm">
        Última importação: {lastImport.data ? fmtDateTime(lastImport.data.created_at) : 'nenhuma'}. O sistema não enxerga cancelamentos posteriores a ela.
      </p>
      {stale && <Notice tone="red">A última importação tem mais de 12 horas. Importe a planilha antes de embalar.</Notice>}
      <ErrorBox error={error instanceof OfflineError ? new Error('Sem conexão: nada foi registrado. Use as fichas A4 e registre depois.') : error} />

      {(view.kind === 'waiting' || view.kind === 'unknown' || view.kind === 'choose') && (
        <Card>
          <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
            <Input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={view.kind === 'unknown' ? 'Últimos 4 caracteres do pedido (impressos na etiqueta)' : 'Leia a etiqueta ou digite rastreio, ID ou últimos 4'}
              className="flex-1 !py-3 text-lg"
              autoComplete="off"
              autoCapitalize="characters"
              inputMode="text"
              aria-label="Leitura"
            />
            <Button type="submit" className="!py-3">
              Buscar
            </Button>
            <Button
              variant="secondary"
              className="!py-3"
              onClick={() => {
                setCameraMode(true);
                setCamera(true);
              }}
            >
              📷 Ler etiqueta
            </Button>
          </form>
          {view.kind === 'waiting' && view.message && <p className="mt-3 text-sm text-amber-800">{view.message}</p>}
          {view.kind === 'unknown' && (
            <div className="mt-3">
              <Notice>
                Rastreio <span className="font-mono">{view.code}</span> desconhecido. A planilha pode ser anterior à organização do envio. Digite os
                últimos 4 caracteres do pedido impressos na etiqueta; o sistema aprende o código.
              </Notice>
              <Button variant="ghost" className="mt-2" onClick={() => setView({ kind: 'waiting' })}>
                Cancelar
              </Button>
            </div>
          )}
          {view.kind === 'choose' && (
            <div className="mt-3 space-y-2">
              <p className="text-sm font-medium">Mais de um pedido encontrado. Escolha:</p>
              {view.matches.map((m) => (
                <button
                  key={m.id}
                  className="block w-full rounded border border-slate-300 p-3 text-left hover:bg-slate-50"
                  onClick={() => void openOrder(m.id, view.learnCode).catch(setError)}
                >
                  <span className="font-mono text-lg">{m.external_id}</span> {m.packed_at && <Badge tone="green">Embalado</Badge>}
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      {view.kind === 'order' && (
        <Card className="!overflow-visible">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 className="text-2xl font-bold">
              Pedido <span className="font-mono">...{last4(view.order.external_id)}</span>
            </h2>
            {position(view.order.id) && <span className="text-base text-slate-600 sm:text-lg">{position(view.order.id)}</span>}
          </div>
          <p className="break-all font-mono text-sm text-slate-500">{view.order.external_id}</p>
          <div className="mt-3 empty:hidden">
            <FinishedPieceSuggestion large order={view.order} onUpdated={(o) => setView({ ...view, order: o })} />
          </div>
          {blocked ? (
            <div className="mt-4 rounded-lg border-4 border-red-700 p-4 text-center">
              <p className="text-3xl font-black tracking-wide text-red-700 sm:text-4xl">NÃO EMBALAR</p>
              <ul className="mt-2 break-words text-base sm:text-lg">
                {view.order.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          ) : (
            <>
              <p className="mt-3 text-xl font-bold">{activePieces.length} PEÇA(S)</p>
              <ul className="mt-3 space-y-2">
                {activePieces.map((p, i) => (
                  <li key={p.id}>
                    <label
                      className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 p-3 transition-colors sm:gap-4 ${checked.has(p.id) ? 'border-green-700 bg-green-50' : 'border-slate-300 bg-white'}`}
                    >
                      <input
                        type="checkbox"
                        className="h-7 w-7 shrink-0 accent-green-700"
                        checked={checked.has(p.id)}
                        onChange={() => {
                          const next = new Set(checked);
                          if (next.has(p.id)) next.delete(p.id);
                          else next.add(p.id);
                          setChecked(next);
                        }}
                      />
                      <span className="w-4 shrink-0 text-center text-sm text-slate-400">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="break-words text-xl font-bold uppercase leading-tight sm:text-2xl">{p.color_name}</span>
                          <span className="text-xl font-bold leading-tight sm:text-2xl">{p.size_code}</span>
                        </span>
                        <span className="block text-sm text-slate-500">{p.garment_type_name}</span>
                        {p.print_code && (
                          <span className="mt-1 block break-words text-base sm:text-lg">
                            estampa <strong>{p.print_code}</strong>
                            {p.print_name && p.print_name !== p.print_code && <span className="text-slate-600"> — {p.print_name}</span>}
                          </span>
                        )}
                        {p.custom_print_note && <span className="mt-1 block break-words text-base sm:text-lg">sob medida: {p.custom_print_note}</span>}
                        {p.finished_piece_id && (
                          <span className="mt-1 block">
                            <FinishedPieceTag piece={p} order={view.order} onUpdated={(o) => setView({ ...view, order: o })} />
                          </span>
                        )}
                      </span>
                      {p.print_code && p.print_has_image && p.print_id && <PrintImage printId={p.print_id} className="h-16 w-16 shrink-0 sm:h-20 sm:w-20" />}
                    </label>
                  </li>
                ))}
              </ul>
              <p className="mt-2 hidden text-xs text-slate-500 sm:block">Atalhos: 1–9 marcam a peça · Espaço marca todas · Enter confirma · Esc volta</p>
              {/* No celular o botão fica preso acima da barra inferior, sempre à mão. */}
              <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 -mx-1 mt-4 rounded-xl bg-white/90 px-1 py-1 backdrop-blur lg:bottom-4">
                <Button className="h-auto w-full !py-4 text-lg sm:text-xl" disabled={!allChecked || pack.isPending} onClick={() => pack.mutate(view.order.id)}>
                  {pack.isPending ? <Spinner label="Registrando…" /> : allChecked ? 'CONFERIDO E EMBALADO' : `MARQUE AS ${activePieces.length} PEÇAS`}
                </Button>
              </div>
            </>
          )}
          <Button variant="ghost" className="mt-3" onClick={() => setView({ kind: 'waiting' })}>
            Voltar (Esc)
          </Button>
        </Card>
      )}

      {view.kind === 'packed' && (
        <Card>
          <div className={`rounded-lg p-6 text-center ${view.already ? 'bg-amber-50' : 'bg-green-50'}`}>
            <p className="text-3xl font-black">{view.already ? 'JÁ EMBALADO' : 'EMBALADO ✓'}</p>
            <p className="mt-2 font-mono text-lg">...{last4(view.order.external_id)}</p>
            {view.already && (
              <p className="mt-2">
                Em {fmtDateTime(view.order.packed_at)} por {view.order.packed_by_email}. Nenhuma nova baixa foi feita.
              </p>
            )}
          </div>
          <Button className="mt-3" onClick={() => setView({ kind: 'waiting' })}>
            Próxima leitura
          </Button>
        </Card>
      )}

      {lastPacked && view.kind !== 'order' && (
        <div className="flex items-center justify-between rounded-md border border-slate-200 bg-white p-3 text-sm">
          <span>
            Último embalado: <span className="font-mono">...{last4(lastPacked.external_id)}</span>
          </span>
          <Button variant="secondary" disabled={undo.isPending} onClick={() => undo.mutate(lastPacked.id)}>
            {undo.isPending ? <Spinner label="Desfazendo…" /> : 'Desfazer'}
          </Button>
        </div>
      )}

      {batch.data && (
        <Card title="Ainda não embalados neste lote" count={remaining.length}>
          {remaining.length === 0 ? (
            <p className="text-sm text-green-800">Todos os pedidos do lote foram embalados.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-1 text-sm sm:grid-cols-4">
              {remaining.map((o) => (
                <li key={o.id}>
                  <button className="font-mono underline" onClick={() => void openOrder(o.id, null).catch(setError)}>
                    {o.sequence}. ...{last4(o.external_id)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {(busy || pack.isPending || undo.isPending) && <BusyOverlay label={busy ?? (pack.isPending ? 'Registrando embalagem…' : 'Desfazendo…')} />}

      {camera && (
        <CameraScanner
          onCode={onCameraCode}
          onClose={() => {
            setCamera(false);
            setCameraMode(false);
          }}
        />
      )}
    </div>
  );
}

function Spinner({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
      {label}
    </span>
  );
}

/** Retorno imediato depois de uma leitura ou ação: deixa claro que está carregando. */
function BusyOverlay({ label }: { label: string }) {
  return (
    <div className="animate-fade-in fixed inset-0 z-40 grid place-items-center bg-white/60 backdrop-blur-[2px]" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-3 rounded-2xl bg-white px-8 py-6 shadow-xl ring-1 ring-slate-200">
        <span className="h-10 w-10 animate-spin rounded-full border-4 border-brand-100 border-t-brand-600" />
        <span className="text-lg font-semibold text-slate-800">{label}</span>
      </div>
    </div>
  );
}
