import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, ConfirmButton, ErrorBox, Field, Input, Loading, Notice, PageTitle, Select, Table, Td, useInvalidateStock } from '../../components/ui';
import { fmtDateTime, isoToLocalInput, localInputToIso } from '../../domain/dates';
import { del, get, patch, post } from '../../lib/api';
import { STATUS_LABELS } from '../../lib/types';

interface Settings {
  stock_cutoff_at: string | null;
  customer_message: string;
}
interface StatusRule {
  id: string;
  pattern: string;
  match: 'exact' | 'prefix';
  internal_status: string;
}

export function SettingsPage() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const [cutoff, setCutoff] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (settings.data) {
      setCutoff(isoToLocalInput(settings.data.stock_cutoff_at));
      setMessage(settings.data.customer_message);
    }
  }, [settings.data]);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch('/settings', body),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['settings'] }), qc.invalidateQueries({ queryKey: ['report'] })]),
  });

  if (settings.isLoading) return <Loading />;
  if (settings.error) return <ErrorBox error={settings.error} />;

  return (
    <div className="space-y-4">
      <PageTitle subtitle="Data de corte, mensagens e status da Shopee">Configurações</PageTitle>
      <ErrorBox error={save.error} />
      <Card title="Data de corte do estoque">
        <Notice tone="blue">
          Na implantação: conte o estoque, grave a data de corte e importe em seguida. Pedidos criados antes do corte e já enviados, concluídos ou
          cancelados são históricos (sem efeito no estoque).
        </Notice>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Data e hora (horário de Brasília)">
            <Input type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} />
          </Field>
          {settings.data!.stock_cutoff_at ? (
            <ConfirmButton
              variant="primary"
              question="Alterar a data de corte não muda pedidos já importados."
              confirmLabel="Gravar mesmo assim"
              disabled={!cutoff || save.isPending}
              onConfirm={() => save.mutate({ stockCutoffAt: localInputToIso(cutoff) })}
            >
              Gravar
            </ConfirmButton>
          ) : (
          <Button disabled={!cutoff || save.isPending} onClick={() => save.mutate({ stockCutoffAt: localInputToIso(cutoff) })}>
            Gravar
          </Button>
          )}
        </div>
        <p className="mt-2 text-sm text-slate-600">Atual: {fmtDateTime(settings.data!.stock_cutoff_at)}</p>
      </Card>

      <Card title="Mensagem para o cliente (estampa personalizada)">
        <textarea className="w-full rounded-md border border-slate-300 p-2 text-sm" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
        <Button className="mt-2" disabled={!message.trim() || save.isPending} onClick={() => save.mutate({ customerMessage: message })}>
          Salvar mensagem
        </Button>
      </Card>

      <StatusMapCard />
    </div>
  );
}

function StatusMapCard() {
  const invalidate = useInvalidateStock();
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ['status-map'], queryFn: () => get<StatusRule[]>('/status-map') });
  const [pattern, setPattern] = useState('');
  const [match, setMatch] = useState<'exact' | 'prefix'>('exact');
  const [applied, setApplied] = useState(0);
  const [status, setStatus] = useState('to_ship');
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['status-map'] }), invalidate()]);
  const add = useMutation({
    mutationFn: () => post<{ applied: number }>('/status-map', { pattern, match, internalStatus: status }),
    onSuccess: async (r) => {
      setPattern('');
      await refresh();
      setApplied(r.applied);
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/status-map/${id}`), onSuccess: refresh });

  return (
    <Card title="Status da Shopee">
      <p className="mb-3 text-sm text-slate-600">Status desconhecidos geram alerta e não alteram o estoque até serem associados aqui.</p>
      <ErrorBox error={add.error || remove.error} />
      {applied > 0 && (
        <div className="mb-3">
          <Notice tone="green">{applied} pedido(s) com status desconhecido foram atualizados.</Notice>
        </div>
      )}
      {rules.data && (
        <Table head={['Texto na planilha', 'Comparação', 'Status interno', '']}>
          {rules.data.map((r) => (
            <tr key={r.id}>
              <Td>{r.pattern}</Td>
              <Td>{r.match === 'exact' ? 'Exato' : 'Começa com'}</Td>
              <Td>{STATUS_LABELS[r.internal_status]}</Td>
              <Td className="text-right">
                <ConfirmButton variant="ghost" size="sm" confirmLabel="Remover" onConfirm={() => remove.mutate(r.id)}>
                  Remover
                </ConfirmButton>
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Input placeholder="Texto exato do status" value={pattern} onChange={(e) => setPattern(e.target.value)} className="min-w-64 flex-1" />
        <Select value={match} onChange={(e) => setMatch(e.target.value as 'exact' | 'prefix')} aria-label="Comparação">
          <option value="exact">Exato</option>
          <option value="prefix">Começa com</option>
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status interno">
          {Object.entries(STATUS_LABELS)
            .filter(([k]) => k !== 'unknown')
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </Select>
        <Button disabled={!pattern.trim() || add.isPending} onClick={() => add.mutate()}>
          Associar
        </Button>
      </div>
    </Card>
  );
}
