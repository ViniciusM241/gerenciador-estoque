import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, Empty, ErrorBox, Loading, Notice, PageTitle, Table, Td, useInvalidateStock } from '../../components/ui';
import { get, patch } from '../../lib/api';

interface Adjustment {
  id: string;
  sku_raw: string;
  variation_name: string;
  last_published_qty: number | null;
  capacity: number;
  listing_title: string;
}

/** Seção 11: capacidade por SKU que difere da quantidade publicada na Shopee. */
export function ShopeePage() {
  const list = useQuery({ queryKey: ['shopee'], queryFn: () => get<Adjustment[]>('/shopee-adjustments') });
  const invalidate = useInvalidateStock();
  const mark = useMutation({ mutationFn: (a: Adjustment) => patch(`/skus/${a.id}/published`, { qty: a.capacity }), onSuccess: invalidate });

  return (
    <div className="space-y-4">
      <PageTitle subtitle="Quantidades a publicar nos anúncios">Ajustes na Shopee</PageTitle>
      <Notice>
        As capacidades <strong>não se somam</strong>: vários kits disputam as mesmas camisetas. Altere o estoque na Shopee e marque “Atualizado”.
      </Notice>
      <ErrorBox error={mark.error} />
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : list.data!.length === 0 ? (
        <Empty>Todas as quantidades publicadas conferem com a capacidade atual.</Empty>
      ) : (
        <Card count={list.data!.length} title="SKUs a atualizar">
          <Table head={['Anúncio', 'Variação', 'Publicado', 'Capacidade', '']}>
            {list.data!.map((a) => (
              <tr key={a.id}>
                <Td>{a.listing_title}</Td>
                <Td>
                  <code>{a.variation_name}</code> <span className="text-xs text-slate-500">{a.sku_raw}</span>
                </Td>
                <Td>{a.last_published_qty ?? '—'}</Td>
                <Td>{a.capacity === 0 ? <Badge tone="red">0 — esgotado</Badge> : <strong>{a.capacity}</strong>}</Td>
                <Td className="text-right">
                  <Button variant="secondary" disabled={mark.isPending} onClick={() => mark.mutate(a)}>
                    Atualizado
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}
