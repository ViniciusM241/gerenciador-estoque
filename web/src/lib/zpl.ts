import type { ZplApi } from 'zpl-renderer-js/external';
import wasmUrl from 'zpl-renderer-js/wasm?url';

/**
 * Etiquetas ZPL → imagens → PDF, tudo no navegador. O ZPL da Shopee traz nome
 * e endereço do comprador: nada aqui é enviado ao servidor, gravado ou
 * registrado em log (o WASM é servido pelo próprio site, sem serviço externo).
 */
let api: Promise<ZplApi> | null = null;

function loadApi() {
  api ??= import('zpl-renderer-js/external').then((m) => m.init({ wasmUrl }));
  api.catch(() => (api = null));
  return api;
}

export interface LabelSize {
  widthMm: number;
  heightMm: number;
  dpmm: number;
}

const ID_ONLY = /^\^XA\s*(\^ID[^^]*\^FS\s*)+\^XZ$/i;

/**
 * Quantidade de etiquetas (blocos ^XA … ^XZ). Blocos que só apagam um gráfico
 * da memória da impressora (^XA^IDR:...^XZ, comuns na Shopee) não contam.
 */
export function countLabels(zpl: string) {
  return splitLabels(zpl).labels.length;
}

/** Tamanho declarado no próprio ZPL (^PW largura e ^LL comprimento, em pontos). */
export function detectSize(zpl: string, dpmm: number): { widthMm: number; heightMm: number } | null {
  const pw = /\^PW\s*(\d+)/i.exec(zpl);
  const ll = /\^LL\s*(\d+)/i.exec(zpl);
  if (!pw || !ll) return null;
  const round = (dots: number) => Math.round((dots / dpmm) * 10) / 10;
  const widthMm = round(Number(pw[1]));
  const heightMm = round(Number(ll[1]));
  if (widthMm < 20 || heightMm < 20 || widthMm > 300 || heightMm > 400) return null;
  return { widthMm, heightMm };
}

/**
 * Gráficos compactados (`:Z64:`/`:B64:`) da Shopee vêm com o base64 sem o
 * `=` final, e o renderizador recusa ("unexpected EOF"). Completa o
 * preenchimento e descarta o CRC, que foi calculado sobre o texto sem ele.
 */
export function normalizeZpl(zpl: string): string {
  return zpl.replace(/:(Z64|B64):([A-Za-z0-9+/\s]+?)(=*)(?::[0-9A-Fa-f]{4})?(?=[\^~]|$)/g, (_, kind: string, data: string) => {
    const clean = data.replace(/\s+/g, '');
    return `:${kind}:${clean}${'='.repeat((4 - (clean.length % 4)) % 4)}`;
  });
}

/**
 * Separa o texto em etiquetas: cada trecho vai até o próximo ^XZ e leva junto
 * os gráficos (~DG) baixados antes dele. Blocos que só apagam gráficos da
 * memória são descartados. O que sobra depois do último ^XZ é uma etiqueta
 * incompleta (texto cortado ao copiar).
 */
export function splitLabels(zpl: string): { labels: string[]; incomplete: boolean } {
  const labels: string[] = [];
  const re = /[\s\S]*?\^XZ/gi;
  let m: RegExpExecArray | null;
  let end = 0;
  while ((m = re.exec(zpl))) {
    end = re.lastIndex;
    const chunk = m[0].trim();
    if (!/\^XA/i.test(chunk) || ID_ONLY.test(chunk)) continue;
    labels.push(chunk);
  }
  const rest = zpl.slice(end);
  return { labels, incomplete: rest.trim().length > 0 && /~DG|\^XA/i.test(rest) };
}

export interface RenderResult {
  pngs: string[];
  /** Números (1, 2, …) das etiquetas que o renderizador recusou. */
  failed: { label: number; message: string }[];
  /** O texto termina no meio de uma etiqueta. */
  incomplete: boolean;
}

/**
 * Renderiza etiqueta por etiqueta, para que uma com defeito não impeça as
 * outras de irem para o PDF.
 */
export async function renderLabels(zpl: string, size: LabelSize): Promise<RenderResult> {
  const z = await loadApi();
  const { labels, incomplete } = splitLabels(zpl);
  const pngs: string[] = [];
  const failed: RenderResult['failed'] = [];
  for (const [i, label] of labels.entries()) {
    try {
      pngs.push(...(await z.zplToBase64MultipleAsync(normalizeZpl(label), size.widthMm, size.heightMm, size.dpmm)));
    } catch (e) {
      // Só a mensagem curta: o erro do renderizador repete o ZPL (dados do comprador).
      const msg = e instanceof Error ? e.message : String(e);
      failed.push({ label: i + 1, message: /unexpected EOF/i.test(msg) ? 'gráfico incompleto' : 'não foi possível ler' });
    }
  }
  return { pngs, failed, incomplete };
}

const MM_TO_PT = 72 / 25.4;

/** Uma etiqueta por página, no tamanho exato da etiqueta (impressora térmica). */
export async function labelsToPdf(pngs: string[], size: Pick<LabelSize, 'widthMm' | 'heightMm'>): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle('Etiquetas');
  doc.setProducer('Estoque');
  doc.setCreator('Estoque');
  const w = size.widthMm * MM_TO_PT;
  const h = size.heightMm * MM_TO_PT;
  for (const png of pngs) {
    const img = await doc.embedPng(png);
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  const bytes = await doc.save();
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}
