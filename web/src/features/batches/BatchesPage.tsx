import { useQuery } from '@tanstack/react-query';
import { Badge, ButtonLink, Card, Empty, ErrorBox, Loading, PageTitle, Table, Td } from '../../components/ui';
import { fmtDateTime } from '../../domain/dates';
import { get } from '../../lib/api';

interface BatchRow {
  id: string;
  name: string;
  created_at: string;
  total: number;
  packed: number;
}

export function BatchesPage() {
  const list = useQuery({ queryKey: ['batches'], queryFn: () => get<BatchRow[]>('/batches') });
  return (
    <div className="space-y-4">
      <PageTitle subtitle="Grupos de pedidos para separar, imprimir e conferir" actions={<ButtonLink to="/" variant="secondary" icon="plus">Preparar lote no Início</ButtonLink>}>Lotes</PageTitle>
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBox error={list.error} />
      ) : list.data!.length === 0 ? (
        <Empty>Nenhum lote. Selecione pedidos “prontos com rastreio” no relatório e clique em “Preparar lote”.</Empty>
      ) : (
        <Card>
          <Table head={['Lote', 'Criado', 'Embalados', '']}>
            {list.data!.map((b) => (
              <tr key={b.id}>
                <Td>{b.name}</Td>
                <Td>{fmtDateTime(b.created_at)}</Td>
                <Td>
                  <Badge tone={b.packed === b.total ? 'green' : 'amber'}>
                    {b.packed} de {b.total}
                  </Badge>
                </Td>
                <Td className="space-x-2 whitespace-nowrap text-right">
                  <ButtonLink to={`/lotes/${b.id}/folha`} variant="secondary">
                    Folha A4
                  </ButtonLink>
                  <ButtonLink to={`/lotes/${b.id}/conferencia`} icon="scan">
                    Conferir
                  </ButtonLink>
                </Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}
