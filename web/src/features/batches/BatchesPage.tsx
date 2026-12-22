import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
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
                <Td>
                  <Link to={`/lotes/${b.id}`} className="font-medium text-brand-700 hover:underline">
                    {b.name}
                  </Link>
                </Td>
                <Td>{fmtDateTime(b.created_at)}</Td>
                <Td>
                  <Badge tone={b.packed === b.total ? 'green' : 'amber'}>
                    {b.packed} de {b.total}
                  </Badge>
                </Td>
                <Td className="space-x-2 whitespace-nowrap text-right">
                  <ButtonLink to={`/lotes/${b.id}`} variant="secondary">
                    Separar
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
