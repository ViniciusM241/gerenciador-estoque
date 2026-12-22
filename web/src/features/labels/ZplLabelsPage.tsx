import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Button, Card, ErrorBox, Field, Notice, PageTitle, Select } from '../../components/ui';
import { detectSize, labelsToPdf, renderLabels, splitLabels, type LabelSize, type RenderResult } from '../../lib/zpl';

const PRESETS = [
  { value: '100x150', label: '10 × 15 cm (Shopee / térmica)', widthMm: 100, heightMm: 150 },
  { value: '101.6x152.4', label: '4 × 6 polegadas', widthMm: 101.6, heightMm: 152.4 },
  { value: '100x100', label: '10 × 10 cm', widthMm: 100, heightMm: 100 },
  { value: 'auto', label: 'Ler do ZPL (^PW / ^LL)', widthMm: 0, heightMm: 0 },
] as const;
type Preset = (typeof PRESETS)[number]['value'];

interface Result {
  url: string;
  pages: number;
  previews: string[];
  size: { widthMm: number; heightMm: number };
  failed: RenderResult['failed'];
  incomplete: boolean;
}

function fileName() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `etiquetas-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.pdf`;
}

/**
 * Cola o ZPL das etiquetas (ou abre o .txt) e gera um PDF para imprimir.
 * O conteúdo tem dados do comprador: fica só na memória desta página.
 */
export function ZplLabelsPage() {
  const [zpl, setZpl] = useState('');
  const [preset, setPreset] = useState<Preset>('100x150');
  const [dpmm, setDpmm] = useState(8);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<Result | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const split = useMemo(() => splitLabels(zpl), [zpl]);
  const count = split.labels.length;
  const detected = useMemo(() => detectSize(zpl, dpmm), [zpl, dpmm]);

  // Libera o PDF da memória ao trocar ou sair da página.
  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url);
  }, [result]);

  function reset(next = '') {
    setZpl(next);
    setResult(null);
    setError(null);
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) {
      setError(new Error('Arquivo grande demais (máximo 30 MB).'));
      return;
    }
    reset(await file.text());
  }

  function size(): LabelSize {
    if (preset === 'auto') {
      if (!detected) throw new Error('O ZPL não informa o tamanho (^PW e ^LL). Escolha um tamanho na lista.');
      return { ...detected, dpmm };
    }
    const p = PRESETS.find((x) => x.value === preset)!;
    return { widthMm: p.widthMm, heightMm: p.heightMm, dpmm };
  }

  async function generate() {
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const s = size();
      const { pngs, failed, incomplete } = await renderLabels(zpl, s);
      if (pngs.length === 0) {
        if (failed.length) throw new Error(`Nenhuma etiqueta pôde ser lida (${failed.map((f) => `etiqueta ${f.label}: ${f.message}`).join('; ')}). Copie o ZPL de novo, completo.`);
        if (incomplete) throw new Error('O texto termina no meio de uma etiqueta e não há nenhuma completa. Copie o ZPL de novo, completo.');
        throw new Error('Nenhuma etiqueta encontrada no texto. O ZPL começa com ^XA e termina com ^XZ.');
      }
      const pdf = await labelsToPdf(pngs, s);
      setResult({ url: URL.createObjectURL(pdf), pages: pngs.length, previews: pngs.slice(0, 12), size: s, failed, incomplete });
    } catch (e) {
      setError(e instanceof Error ? e : new Error('Não foi possível ler o ZPL.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageTitle subtitle="Cole o ZPL das etiquetas e gere um PDF para imprimir">Etiquetas ZPL</PageTitle>
      <Notice>O conteúdo das etiquetas (nome e endereço do comprador) não sai deste aparelho: o PDF é gerado aqui mesmo, no navegador, e nada é salvo.</Notice>

      <Card>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" icon="upload" onClick={() => fileRef.current?.click()}>
              Abrir arquivo .txt
            </Button>
            <input ref={fileRef} type="file" accept=".txt,.zpl,.prn,text/plain" className="hidden" onChange={(e) => void onFile(e)} />
            {zpl && (
              <Button variant="ghost" onClick={() => reset()}>
                Limpar
              </Button>
            )}
            <span className="ml-auto text-sm text-slate-600">
              {count > 0 ? `${count} etiqueta(s) no texto` : zpl ? 'Nenhum bloco ^XA … ^XZ encontrado' : ''}
              {split.incomplete && <span className="ml-1 font-medium text-amber-700">+ 1 incompleta (texto cortado)</span>}
            </span>
          </div>
          <textarea
            value={zpl}
            onChange={(e) => reset(e.target.value)}
            placeholder={'Cole aqui o conteúdo do arquivo ZPL\n^XA\n...\n^XZ'}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            className="h-48 w-full resize-y rounded-lg border border-slate-300 p-3 font-mono text-xs shadow-xs focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            aria-label="Conteúdo ZPL"
          />
          <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
            <Field label="Tamanho da etiqueta">
              <Select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
                {PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                    {p.value === 'auto' && detected ? ` — ${detected.widthMm} × ${detected.heightMm} mm` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Resolução">
              <Select value={dpmm} onChange={(e) => setDpmm(Number(e.target.value))}>
                <option value={8}>203 dpi (8 pontos/mm)</option>
                <option value={12}>300 dpi (12 pontos/mm)</option>
                <option value={24}>600 dpi (24 pontos/mm)</option>
              </Select>
            </Field>
            <Button size="lg" disabled={!zpl.trim() || busy} onClick={() => void generate()}>
              {busy ? (
                <span className="inline-flex items-center gap-2">
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  Gerando…
                </span>
              ) : (
                'Gerar PDF'
              )}
            </Button>
          </div>
          {detected && preset !== 'auto' && (
            <p className="text-xs text-slate-500">
              O ZPL indica {detected.widthMm} × {detected.heightMm} mm. Se a etiqueta sair cortada ou com sobra, escolha “Ler do ZPL”.
            </p>
          )}
          <ErrorBox error={error} />
        </div>
      </Card>

      {result && (
        <Card title="PDF pronto" count={result.pages}>
          {(result.incomplete || result.failed.length > 0) && (
            <div className="mb-3">
              <Notice>
                {result.incomplete && <p>A última etiqueta do texto está incompleta (o ZPL foi cortado ao copiar) e ficou fora do PDF. Copie de novo o arquivo completo, ou só essa etiqueta.</p>}
                {result.failed.length > 0 && (
                  <p>
                    Ficaram fora do PDF: {result.failed.map((f) => `etiqueta ${f.label} (${f.message})`).join(', ')}.
                  </p>
                )}
              </Notice>
            </div>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            <a
              href={result.url}
              target="_blank"
              rel="noopener"
              className="inline-flex h-11 items-center justify-center rounded-lg bg-brand-600 px-5 font-medium text-white shadow-sm hover:bg-brand-700"
            >
              Abrir para imprimir
            </a>
            <a
              href={result.url}
              download={fileName()}
              className="inline-flex h-11 items-center justify-center rounded-lg bg-white px-5 font-medium text-slate-800 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50"
            >
              Baixar PDF
            </a>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Uma etiqueta por página, {result.size.widthMm} × {result.size.heightMm} mm. Na impressão, use “tamanho real” (100%), sem ajustar à página.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {result.previews.map((png, i) => (
              <img key={i} src={`data:image/png;base64,${png}`} alt={`Etiqueta ${i + 1}`} className="w-full rounded border border-slate-200 bg-white" />
            ))}
          </div>
          {result.pages > result.previews.length && <p className="mt-2 text-xs text-slate-500">Mostrando {result.previews.length} de {result.pages}; o PDF tem todas.</p>}
        </Card>
      )}
    </div>
  );
}
