import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { normalizeTracking } from '../domain/tracking';

let prepared = false;

/** O WASM é servido pelo próprio site (CSP restrita; sem CDN externo). */
function ensureModule() {
  if (prepared) return;
  prepared = true;
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
    fireImmediately: false,
  });
}

export type FrameResult =
  | { kind: 'none' }
  | { kind: 'one'; code: string }
  | { kind: 'conflict'; codes: string[] };

/**
 * Analisa TODOS os códigos do quadro (QR Code preferencial e Code 128).
 * Ignora, sem erro, o que não for rastreio (ex.: QR Code da declaração de
 * conteúdo com URL). Dois rastreios válidos e diferentes: não escolhe.
 */
export async function scanFrame(image: ImageData): Promise<FrameResult> {
  ensureModule();
  const results = await readBarcodes(image, {
    formats: ['QRCode', 'Code128'],
    tryHarder: true,
    maxNumberOfSymbols: 8,
  });
  const codes = new Set<string>();
  for (const r of results) {
    if (!r.isValid || !r.text) continue;
    const { code, valid } = normalizeTracking(r.text);
    if (valid) codes.add(code);
  }
  if (codes.size === 0) return { kind: 'none' };
  if (codes.size === 1) return { kind: 'one', code: [...codes][0] };
  return { kind: 'conflict', codes: [...codes] };
}

export function feedback(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 80 : [60, 60, 60]);
  } catch {
    /* sem vibração */
  }
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    osc.frequency.value = ok ? 880 : 220;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => void ctx.close();
  } catch {
    /* sem áudio */
  }
}
