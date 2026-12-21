/**
 * Câmera compartilhada pela conferência. O navegador pede permissão a cada
 * getUserMedia novo (o Safari do iPhone, sobretudo): por isso a mesma
 * transmissão é reaproveitada entre as leituras. Ao fechar o leitor ela só é
 * pausada; para de vez após alguns minutos sem uso, ao sair da conferência ou
 * quando a aba fica em segundo plano.
 */
const IDLE_MS = 5 * 60 * 1000;

let stream: MediaStream | null = null;
let pending: Promise<MediaStream> | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;

const live = (s: MediaStream | null) => !!s && s.getVideoTracks().some((t) => t.readyState === 'live');

export async function acquireCamera(): Promise<MediaStream> {
  clearTimeout(idle);
  if (live(stream)) {
    stream!.getVideoTracks().forEach((t) => (t.enabled = true));
    return stream!;
  }
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Câmera indisponível. O site precisa estar em HTTPS.');
  pending ??= navigator.mediaDevices
    .getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false })
    .then((s) => (stream = s))
    .finally(() => (pending = null));
  return pending;
}

/** Fecha o leitor mantendo a transmissão (sem nova pergunta de permissão na próxima leitura). */
export function pauseCamera() {
  stream?.getVideoTracks().forEach((t) => (t.enabled = false));
  clearTimeout(idle);
  idle = setTimeout(stopCamera, IDLE_MS);
}

export function stopCamera() {
  clearTimeout(idle);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stopCamera();
  });
}
