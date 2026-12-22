import { useMutation } from '@tanstack/react-query';
import { Badge, Button, ErrorBox, useInvalidateStock } from '../../components/ui';
import { post } from '../../lib/api';
import type { OrderDetail, PieceView } from '../../lib/types';

/** Peças do pedido que podem usar uma peça pronta (devolução estampada igual). */
export function finishedCandidates(order: OrderDetail): PieceView[] {
  if (order.packed_at || (order.status !== 'to_ship' && order.status !== 'unpaid')) return [];
  return order.pieces.filter((p) => p.state === 'reserved' && !p.finished_piece_id && p.finished_available > 0);
}

/**
 * Sugestão de reaproveitamento: nada muda sem o clique. Usar a peça pronta
 * libera a reserva da camiseta lisa e da estampa.
 */
export function FinishedPieceSuggestion({ order, onUpdated, large }: { order: OrderDetail; onUpdated?: (o: OrderDetail) => void; large?: boolean }) {
  const invalidate = useInvalidateStock();
  const use = useMutation({
    mutationFn: (pieceId: string) => post<OrderDetail>(`/order-pieces/${pieceId}/use-finished`),
    onSuccess: async (o) => {
      onUpdated?.(o);
      await invalidate();
    },
  });
  const candidates = finishedCandidates(order);
  if (candidates.length === 0) return null;
  return (
    <div className={`rounded-xl border-2 border-blue-300 bg-blue-50 p-3 ${large ? 'text-base' : 'text-sm'}`}>
      <p className={`font-semibold text-blue-900 ${large ? 'text-lg' : ''}`}>♻ Há peça pronta de devolução para este pedido</p>
      <p className="mt-0.5 text-blue-900/80">
        Mesma cor, tamanho e estampa. Usar a peça pronta evita gastar uma camiseta lisa e uma estampa.
      </p>
      <ul className="mt-2 space-y-2">
        {candidates.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 ring-1 ring-inset ring-blue-200">
            <span className="min-w-0">
              <strong>
                {p.color_name} {p.size_code}
              </strong>{' '}
              estampa <strong>{p.print_code}</strong>{' '}
              <span className="text-xs text-slate-500">({p.finished_available} disponível(is))</span>
            </span>
            <Button
              variant="secondary"
              className={large ? '!py-2.5' : undefined}
              disabled={use.isPending}
              onClick={(e) => {
                e.stopPropagation();
                use.mutate(p.id);
              }}
            >
              {use.isPending && use.variables === p.id ? 'Usando…' : 'Usar peça pronta'}
            </Button>
          </li>
        ))}
      </ul>
      <ErrorBox error={use.error} />
    </div>
  );
}

/** Marca da peça que já usa uma peça pronta, com a opção de desfazer enquanto não embalada. */
export function FinishedPieceTag({ piece, order, onUpdated }: { piece: PieceView; order: OrderDetail; onUpdated?: (o: OrderDetail) => void }) {
  const invalidate = useInvalidateStock();
  const undo = useMutation({
    mutationFn: () => post<OrderDetail>(`/order-pieces/${piece.id}/unuse-finished`),
    onSuccess: async (o) => {
      onUpdated?.(o);
      await invalidate();
    },
  });
  if (!piece.finished_piece_id) return null;
  const canUndo = piece.state === 'reserved' && !order.packed_at;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone="blue">♻ Peça pronta (devolução)</Badge>
      {canUndo && (
        <button
          type="button"
          className="text-xs text-slate-500 underline hover:text-slate-800"
          disabled={undo.isPending}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            undo.mutate();
          }}
        >
          {undo.isPending ? 'Desfazendo…' : 'Desfazer'}
        </button>
      )}
      {undo.error ? <span className="text-xs text-red-700">Não foi possível desfazer</span> : null}
    </span>
  );
}
