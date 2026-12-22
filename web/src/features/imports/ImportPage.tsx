import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { readSheet } from 'read-excel-file/browser';
import { Badge, Button, Card, ErrorBox, Icon, Loading, Notice, PageTitle, Table, Td, useInvalidateStock } from '../../components/ui';
import { extractRows, sha256Hex, type Cell, type ExtractResult } from '../../domain/spreadsheet';
import { post } from '../../lib/api';
import type { ImportOptions, ImportSummary, LinkSection, SetupSection } from '../../lib/types';
import { SetupDone, SetupReview, exclusionsFrom } from './SetupReview';

const NO_LINKS: Record<LinkSection, Record<string, string>> = { colors: {}, sizes: {}, prints: {} };

/** Leitura que não termina (ex.: worker bloqueado) vira erro em vez de "Lendo…" para sempre. */
const READ_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('A leitura da planilha não terminou. Recarregue a página e tente de novo; se persistir, veja o console do navegador.')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

interface Loaded {
  fileName: string;
  fileHash: string;
  result: ExtractResult;
}

/**
 * Fluxo da seção 6.2: o navegador lê, filtra e valida; mostra a prévia; o
 * usuário confirma; o servidor aplica tudo em uma transação.
 * As linhas ficam só no estado local desta tela e são descartadas ao sair.
 */
export function ImportPage() {
  const invalidate = useInvalidateStock();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [readError, setReadError] = useState<unknown>(null);
  const [reading, setReading] = useState(false);
  const [done, setDone] = useState<ImportSummary | null>(null);

  // Escolhas da prévia: cadastros desmarcados e configuração de anúncios novos.
  const [exclude, setExclude] = useState<Record<SetupSection, string[]> | null>(null);
  const [choices, setChoices] = useState<Record<string, { pieces: number; mode: 'none' | 'in_variation' | 'custom' | null }>>({});
  // Grafias novas vinculadas a um cadastro existente: seção → chave → id do cadastro.
  const [links, setLinks] = useState<Record<LinkSection, Record<string, string>>>(NO_LINKS);

  const options = useMemo<ImportOptions>(() => {
    const listings = Object.entries(choices)
      .filter(([, c]) => c.mode)
      .map(([productRef, c]) => ({ productRef, piecesPerUnit: c.pieces, printMode: c.mode! }));
    const linkList = (s: LinkSection) => Object.entries(links[s]).map(([key, targetId]) => ({ key, targetId }));
    const anyLink = Object.values(links).some((m) => Object.keys(m).length > 0);
    return {
      ...(exclude ? { exclude } : {}),
      ...(listings.length ? { listings } : {}),
      ...(anyLink ? { links: { colors: linkList('colors'), sizes: linkList('sizes'), prints: linkList('prints') } } : {}),
    };
  }, [exclude, choices, links]);
  const link = (section: LinkSection, key: string, targetId: string | null) => {
    const next = { ...links[section] };
    if (targetId) next[key] = targetId;
    else delete next[key];
    setLinks({ ...links, [section]: next });
  };

  const body = (l: Loaded) => ({ fileName: l.fileName, fileHash: l.fileHash, rows: l.result.rows, options });
  // A prévia é refeita a cada escolha; a chave usa só o hash do arquivo (as linhas não vão para o cache).
  const preview = useQuery({
    queryKey: ['import-preview', loaded?.fileHash, options],
    queryFn: () => post<ImportSummary>('/imports/preview', body(loaded!)),
    enabled: !!loaded && loaded.result.rows.length > 0 && !done,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const commit = useMutation({
    mutationFn: (l: Loaded) => post<ImportSummary>('/imports', body(l)),
    onSuccess: async (s) => {
      setDone(s);
      setLoaded(null); // descarta as linhas da memória da tela
      setExclude(null);
      setChoices({});
      setLinks(NO_LINKS);
      await invalidate();
    },
  });

  const toggle = (section: SetupSection, key: string) => {
    const base = exclude ?? exclusionsFrom(preview.data!.setup!);
    const list = base[section].includes(key) ? base[section].filter((k) => k !== key) : [...base[section], key];
    setExclude({ ...base, [section]: list });
  };
  const toggleAll = (section: SetupSection, keys: string[], checked: boolean) => {
    const base = exclude ?? exclusionsFrom(preview.data!.setup!);
    const rest = base[section].filter((k) => !keys.includes(k));
    setExclude({ ...base, [section]: checked ? rest : [...rest, ...keys] });
  };

  async function onFile(file: File | undefined) {
    if (!file) return;
    setReadError(null);
    setDone(null);
    setLoaded(null);
    setExclude(null);
    setChoices({});
    setLinks(NO_LINKS);
    commit.reset();
    setReading(true);
    try {
      const buffer = await file.arrayBuffer();
      const [fileHash, data] = await Promise.all([sha256Hex(buffer), withTimeout(readSheet(new Blob([buffer]), 'orders'), READ_TIMEOUT_MS)]);
      const result = extractRows(data as Cell[][]);
      const next = { fileName: file.name, fileHash, result };
      setLoaded(next);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setReadError(/sheet|aba/i.test(msg) && !/Coluna/.test(msg) ? new Error('Aba "orders" não encontrada. Use o relatório de pedidos exportado da Shopee.') : e);
    } finally {
      setReading(false);
    }
  }

  const s = loaded ? preview.data : undefined;
  const busy = preview.isFetching || commit.isPending;

  return (
    <div className="space-y-5">
      <PageTitle subtitle="Uma vez por dia: pedidos, cadastros e reservas numa só importação">Importar planilha da Shopee</PageTitle>
      <Steps current={done ? 3 : s ? 2 : 1} />

      <DropZone disabled={reading || commit.isPending} reading={reading} fileName={loaded?.fileName ?? null} onFile={(f) => void onFile(f)} />
      <ErrorBox error={readError} />

      <details className="group rounded-xl border border-slate-200/80 bg-white px-4 py-3 text-sm shadow-sm">
        <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-slate-700">
          <Icon name="info" className="text-brand-600" /> Como funciona
          <Icon name="chevronRight" className="ml-auto text-slate-400 transition group-open:rotate-90" />
        </summary>
        <div className="mt-2 space-y-1.5 text-slate-600">
          <p>
            Uma importação por dia: exporte o relatório <strong>Todos</strong> do mês (na virada do mês, reimporte também o mês anterior).
          </p>
          <p>Pedidos criados antes da data de corte (Configurações) são ignorados.</p>
          <p>
            Ela atualiza os pedidos, cadastra cores, tamanhos, estampas e combinações novas, configura os anúncios novos e confirma as composições sem ambiguidade, já
            reservando o estoque.
          </p>
          <p>A planilha é lida no navegador; nomes, telefones e endereços são descartados e nunca saem deste computador.</p>
        </div>
      </details>

      {loaded && (
        <Card title={loaded.fileName} icon="receipt" subtitle="Conteúdo lido da planilha">
          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4 lg:grid-cols-7">
            <Stat label="Relatório" value={loaded.result.report === 'all' ? 'Todos' : loaded.result.report === 'toship' ? 'A Enviar' : '?'} />
            <Stat label="Pedidos" value={loaded.result.stats.orders} />
            <Stat label="Linhas" value={loaded.result.stats.lines} />
            <Stat label="SKUs" value={loaded.result.stats.skus} />
            <Stat label="Unidades" value={loaded.result.stats.units} />
            <Stat label="Rastreios" value={loaded.result.stats.trackingDistinct} />
            <Stat label="Rastreios inválidos" value={loaded.result.stats.trackingInvalid} />
          </div>
          {loaded.result.warnings.map((w) => (
            <div key={w} className="mt-3">
              <Notice>{w}</Notice>
            </div>
          ))}
          {loaded.result.stats.trackingConflicts > 0 && (
            <div className="mt-3">
              <Notice tone="red">{loaded.result.stats.trackingConflicts} rastreio(s) aparecem em mais de um pedido.</Notice>
            </div>
          )}
          {loaded.result.errors.length > 0 && (
            <div className="mt-3">
              <Notice tone="red">
                <p className="font-medium">{loaded.result.errors.length} linha(s) ignoradas por erro:</p>
                <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5">
                  {loaded.result.errors.slice(0, 100).map((e) => (
                    <li key={e.line}>
                      Linha {e.line}: {e.message}
                    </li>
                  ))}
                </ul>
              </Notice>
            </div>
          )}
        </Card>
      )}

      {loaded && preview.isPending && <Loading />}
      <ErrorBox error={preview.error} />

      {s && loaded && (
        <Card
          title="Prévia"
          icon="checkCircle"
          subtitle="Nada foi gravado ainda. Confira e confirme."
          actions={
            <Button size="lg" icon="check" disabled={busy} onClick={() => commit.mutate(loaded)}>
              {commit.isPending ? 'Importando…' : preview.isFetching ? 'Atualizando prévia…' : 'Confirmar importação'}
            </Button>
          }
        >
          <ErrorBox error={commit.error} />
          <SummaryView s={s} />
          {s.setup && (
            <div className="mt-5 border-t border-slate-100 pt-4">
              <h3 className="mb-3 text-sm font-semibold">Cadastros e composições desta importação</h3>
              <SetupReview
                setup={s.setup}
                exclude={exclude}
                choices={choices}
                disabled={busy}
                onToggle={toggle}
                onToggleAll={toggleAll}
                onChoose={(ref, c) => setChoices({ ...choices, [ref]: c })}
                onLink={link}
              />
            </div>
          )}
        </Card>
      )}

      {done && (
        <Card title="Importação concluída">
          <SummaryView s={done} />
          {done.setup && (
            <div className="mt-3">
              <SetupDone setup={done.setup} />
            </div>
          )}
          <div className="mt-4 flex gap-2">
            <Link to="/">
              <Button>Ir para o Início</Button>
            </Link>
            {done.skus.pendingInEffect > 0 && (
              <Link to="/composicao">
                <Button variant="secondary">Resolver exceções na Composição ({done.skus.pendingInEffect})</Button>
              </Link>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-inset ring-slate-200/70">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-semibold tabular">{value}</div>
    </div>
  );
}

const STEPS = ['Escolher planilha', 'Conferir prévia', 'Concluído'];

function Steps({ current }: { current: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-2 text-sm">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const state = n < current ? 'done' : n === current ? 'now' : 'next';
        return (
          <li key={label} className="flex items-center gap-2">
            <span
              className={`grid h-6 w-6 place-items-center rounded-full text-xs font-semibold ${
                state === 'done' ? 'bg-emerald-500 text-white' : state === 'now' ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-500'
              }`}
            >
              {state === 'done' ? <Icon name="check" className="h-3.5 w-3.5" /> : n}
            </span>
            <span className={state === 'next' ? 'text-slate-400' : 'font-medium text-slate-700'}>{label}</span>
            {n < STEPS.length && <span className="mx-1 h-px w-6 bg-slate-300" />}
          </li>
        );
      })}
    </ol>
  );
}

/** Área para soltar ou escolher o arquivo .xlsx. */
function DropZone({ disabled, reading, fileName, onFile }: { disabled: boolean; reading: boolean; fileName: string | null; onFile: (f: File | undefined) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) onFile(e.dataTransfer.files[0]);
      }}
      className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center transition ${
        over ? 'border-brand-500 bg-brand-50' : 'border-slate-300 bg-white hover:border-brand-300 hover:bg-slate-50'
      } ${disabled ? 'pointer-events-none opacity-60' : ''}`}
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-brand-50 text-brand-600">
        <Icon name="upload" className="h-6 w-6" />
      </span>
      {reading ? (
        <span className="font-medium text-slate-700">Lendo planilha…</span>
      ) : (
        <>
          <span className="font-medium text-slate-800">{fileName ? 'Trocar planilha' : 'Arraste a planilha aqui ou clique para escolher'}</span>
          <span className="text-xs text-slate-500">{fileName ? `Atual: ${fileName}` : 'Arquivo .xlsx exportado da Shopee (relatório Todos)'}</span>
        </>
      )}
      <input
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={disabled}
        className="sr-only"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </label>
  );
}

function SummaryView({ s }: { s: ImportSummary }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
        <Stat label="Novos" value={s.orders.new} />
        <Stat label="Atualizados" value={s.orders.updated} />
        <Stat label="Sem mudança" value={s.orders.unchanged} />
        <Stat label="Cancelados" value={s.orders.cancelled} />
        <Stat label="Pendências (linhas)" value={s.pendingLines} />
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
        <Stat label="Ignorados (antes do corte)" value={s.orders.ignored ?? 0} />
        <Stat label="Peças reservadas" value={s.pieces.reserved} />
        <Stat label="Peças baixadas" value={s.pieces.consumed} />
        <Stat label="Peças liberadas" value={s.pieces.released} />
        <Stat label="Movimentações" value={s.movements} />
      </div>
      {(s.orders.ignored ?? 0) > 0 && (
        <Notice tone="blue">
          {s.orders.ignored} pedido(s) criados antes da data de corte foram ignorados: não entram no sistema nem mexem no estoque.
        </Notice>
      )}
      <p className="text-sm text-slate-600">
        Anúncios novos: {s.listings.new} · a configurar: {s.listings.unconfigured} · SKUs novos: {s.skus.new} · SKUs pendentes com efeito:{' '}
        {s.skus.pendingInEffect} · revisões de devolução abertas: {s.returnReviewsOpened}
      </p>
      {s.alerts.length > 0 && (
        <Table head={['Alerta', 'Detalhe', 'Ocorrências']}>
          {s.alerts.map((a) => (
            <tr key={a.kind + a.message}>
              <Td>
                <Badge tone={a.kind === 'unknown_status' || a.kind === 'tracking_conflict' ? 'red' : 'amber'}>{ALERT_LABELS[a.kind] ?? a.kind}</Badge>
              </Td>
              <Td>{a.message}</Td>
              <Td>{a.count}</Td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

const ALERT_LABELS: Record<string, string> = {
  unknown_status: 'Status desconhecido (sem efeito)',
  qty_changed: 'Quantidade alterada',
  tracking_invalid: 'Rastreio fora do formato',
  tracking_conflict: 'Rastreio em conflito',
  sku_listing_mismatch: 'SKU em outro anúncio',
  return_without_pieces: 'Devolução sem peças',
};
