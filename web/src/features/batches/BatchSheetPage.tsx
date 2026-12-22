import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useDocumentTitle } from '../../lib/title';
import { Button, ErrorBox, Loading } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { get } from '../../lib/api';

export interface BatchSheet {
  batch: { id: string; name: string; created_at: string };
  collect: { item_id: string; type: string; color: string; color_hex: string | null; size: string; qty: number }[];
  stamp: { key: string; garment: string; print: string; qty: number; orders: string[] }[];
  /** Peças prontas (devoluções estampadas) usadas no lugar de coletar + estampar. */
  finished: { key: string; garment: string; print: string; qty: number; orders: string[] }[];
  cards: {
    sequence: number;
    order_id: string;
    external_id: string;
    last4: string;
    packed_at: string | null;
    blockers: string[];
    pieces: { color: string; size: string; type: string; print: string | null; finished: boolean }[];
  }[];
}

/**
 * Folha A4 do lote (seção 10.3): preto e branco, sem depender de cor, sem
 * nome nem endereço. Fichas não quebram entre páginas.
 */
export function BatchSheetPage() {
  const { id } = useParams<{ id: string }>();
  const sheet = useQuery({ queryKey: ['batches', id, 'sheet'], queryFn: () => get<BatchSheet>(`/batches/${id}/sheet`) });
  useDocumentTitle(sheet.data && `Folha — ${sheet.data.batch.name}`);
  const [withCards, setWithCards] = useState(true);

  if (sheet.isLoading) return <Loading />;
  if (sheet.error) return <ErrorBox error={sheet.error} />;
  const s = sheet.data!;
  const total = s.collect.reduce((n, c) => n + c.qty, 0);

  return (
    <div className="bg-white text-black">
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <Button onClick={() => window.print()}>Imprimir</Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={withCards} onChange={(e) => setWithCards(e.target.checked)} /> Incluir fichas de reserva
        </label>
        <Link to={`/lotes/${s.batch.id}`}>
          <Button variant="secondary">Voltar ao lote</Button>
        </Link>
      </div>

      <h1 className="text-xl font-bold">
        {s.batch.name} — {s.cards.length} pedidos
      </h1>
      <p className="text-xs">Gerado em {fmtDateTime(new Date())}</p>

      <section className="avoid-break mt-4">
        <h2 className="border-b-2 border-black text-lg font-bold">1. Coleta ({total} camisetas)</h2>
        <table className="mt-1 w-full text-sm">
          <thead>
            <tr className="border-b border-black text-left">
              <th className="py-1">Tipo</th>
              <th>Cor</th>
              <th>Tamanho</th>
              <th className="text-right">Qtd</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {s.collect.map((c) => (
              <tr key={c.item_id} className="border-b border-dotted border-black">
                <td className="py-1">{c.type}</td>
                <td className="font-semibold uppercase">{c.color}</td>
                <td className="font-semibold">{c.size}</td>
                <td className="text-right text-base font-bold">{c.qty}</td>
                <td className="text-center">[ ]</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="avoid-break mt-4">
        <h2 className="border-b-2 border-black text-lg font-bold">2. Estampar</h2>
        {s.stamp.length === 0 ? (
          <p className="text-sm">Nenhuma estampa neste lote.</p>
        ) : (
          <table className="mt-1 w-full text-sm">
            <thead>
              <tr className="border-b border-black text-left">
                <th className="py-1">Camiseta</th>
                <th>Estampa</th>
                <th className="text-right">Qtd</th>
                <th className="pl-3">Pedidos</th>
              </tr>
            </thead>
            <tbody>
              {s.stamp.map((x) => (
                <tr key={x.key} className="border-b border-dotted border-black">
                  <td className="py-1 uppercase">{x.garment}</td>
                  <td className="font-semibold">→ {x.print}</td>
                  <td className="text-right font-bold">{x.qty}</td>
                  <td className="pl-3 font-mono text-xs">{x.orders.join(' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {s.finished.length > 0 && (
        <section className="avoid-break mt-4">
          <h2 className="border-b-2 border-black text-lg font-bold">Peças prontas (devolução) — pegar já estampadas</h2>
          <table className="mt-1 w-full text-sm">
            <tbody>
              {s.finished.map((x) => (
                <tr key={x.key} className="border-b border-dotted border-black">
                  <td className="py-1 uppercase">{x.garment}</td>
                  <td className="font-semibold">{x.print}</td>
                  <td className="text-right font-bold">{x.qty}</td>
                  <td className="pl-3 font-mono text-xs">{x.orders.join(' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {withCards && (
        <section className="page-break mt-4">
          <h2 className="border-b-2 border-black text-lg font-bold">3. Fichas de reserva</h2>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 print:grid-cols-3">
            {s.cards.map((c) => (
              <div key={c.order_id} className="avoid-break border-2 border-black p-2 font-mono text-sm">
                <div className="flex justify-between font-bold">
                  <span>{c.sequence}</span>
                  <span>...{c.last4}</span>
                  <span>{c.pieces.length} PEÇA(S)</span>
                </div>
                {c.packed_at ? (
                  <p className="mt-1 font-bold">JÁ EMBALADO</p>
                ) : c.blockers.length > 0 ? (
                  <div className="mt-1 border-2 border-black p-1 text-center">
                    <p className="font-black">NÃO EMBALAR</p>
                    <p className="text-xs">{c.blockers.join('; ')}</p>
                  </div>
                ) : (
                  <ul className="mt-1">
                    {c.pieces.map((p, i) => (
                      <li key={i}>
                        [ ] {p.color.toUpperCase().padEnd(8, ' ')} {p.size}
                        {p.print ? ` > ${p.print}` : ''}
                        {p.finished ? ' (PRONTA)' : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
