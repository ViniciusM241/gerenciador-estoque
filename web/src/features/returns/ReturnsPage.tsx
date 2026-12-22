import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, Empty, ErrorBox, Loading, Notice, PageTitle, Table, Td, useInvalidateStock } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { get, post } from '../../lib/api';

interface Review {
  id: string;
  reason: 'return_request' | 'cancelled_after_pack';
  resolution: string | null;
  resolved_at: string | null;
  created_at: string;
  order_id: string;
  external_id: string;
  external_status: string;
  return_status: string | null;
  garment_label: string;
  print_code: string | null;
  custom_print_note: string | null;
}
interface Finished {
  id: string;
  garment_label: string;
  print_code: string | null;
  custom_print_note: string | null;
  qty: number;
  used: number;
  available: number;
  created_at: string;
}

const RESOLUTIONS: Record<string, string> = {
  restock_plain: 'Voltou ao estoque liso',
  finished_piece: 'Peça pronta (estampada)',
  discard: 'Descartada',
  not_returned: 'Não voltou',
};

export function ReturnsPage() {
  const [open, setOpen] = useState(true);
  const list = useQuery({ queryKey: ['returns', open], queryFn: () => get<Review[]>(`/return-reviews?open=${open}`) });
  const finished = useQuery({ queryKey: ['returns', 'finished'], queryFn: () => get<Finished[]>('/finished-pieces') });
  const invalidate = useInvalidateStock();
  const resolve = useMutation({
    mutationFn: (x: { id: string; resolution: string }) => post(`/return-reviews/${x.id}/resolve`, { resolution: x.resolution }),
    onSuccess: invalidate,
  });

  return (
    <div className="space-y-4">
      <PageTitle
        actions={
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!open} onChange={(e) => setOpen(!e.target.checked)} /> Mostrar resolvidas
          </label>
        }
      >
        Revisão de devoluções
      </PageTitle>
      <Notice tone="blue">
        Nada volta ao estoque sozinho: confirme cada peça quando recebê-la. Camiseta lisa boa volta ao estoque liso; camiseta estampada <strong>não</strong> volta como lisa.
      </Notice>
      <ErrorBox error={resolve.error} />
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : list.data!.length === 0 ? (
        <Empty>Nenhuma revisão {open ? 'aberta' : ''}.</Empty>
      ) : (
        <Card>
          <Table head={['Pedido', 'Motivo', 'Peça', 'Aberta em', 'Ação']}>
            {list.data!.map((r) => {
              const printed = !!r.print_code || !!r.custom_print_note;
              return (
                <tr key={r.id}>
                  <Td>
                    <Link className="font-mono underline" to={`/pedidos/${r.order_id}`}>
                      {r.external_id}
                    </Link>
                    <div className="text-xs text-slate-500">{r.return_status ?? r.external_status}</div>
                  </Td>
                  <Td>{r.reason === 'return_request' ? 'Devolução/reembolso' : 'Cancelado após embalar'}</Td>
                  <Td>
                    {r.garment_label}
                    {r.print_code && <> &gt; {r.print_code}</>}
                    {r.custom_print_note && <> &gt; sob medida</>}
                  </Td>
                  <Td>{fmtDateTime(r.created_at)}</Td>
                  <Td className="space-x-1 whitespace-nowrap">
                    {r.resolution ? (
                      <Badge>{RESOLUTIONS[r.resolution]}</Badge>
                    ) : (
                      <>
                        {printed ? (
                          <Button onClick={() => resolve.mutate({ id: r.id, resolution: 'finished_piece' })}>Peça pronta</Button>
                        ) : (
                          <Button onClick={() => resolve.mutate({ id: r.id, resolution: 'restock_plain' })}>Voltar ao estoque</Button>
                        )}
                        <Button variant="secondary" onClick={() => resolve.mutate({ id: r.id, resolution: 'discard' })}>
                          Descartar
                        </Button>
                        <Button variant="ghost" onClick={() => resolve.mutate({ id: r.id, resolution: 'not_returned' })}>
                          Não voltou
                        </Button>
                      </>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
        </Card>
      )}
      <Card title="Peças prontas (estampadas que retornaram)" count={finished.data?.length}>
        {finished.data?.length ? (
          <Table head={['Camiseta', 'Estampa', 'Situação', 'Desde']}>
            {finished.data.map((f) => (
              <tr key={f.id}>
                <Td>{f.garment_label}</Td>
                <Td>{f.print_code ?? f.custom_print_note}</Td>
                <Td>{f.available > 0 ? <Badge tone="green">Disponível</Badge> : <Badge>Usada em pedido</Badge>}</Td>
                <Td>{fmtDateTime(f.created_at)}</Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>Nenhuma peça pronta.</Empty>
        )}
      </Card>
    </div>
  );
}
