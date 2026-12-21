import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui';
import { feedback, scanFrame } from '../../lib/scanner';

/**
 * Leitura contínua pela câmera traseira. Pausa (fecha) após cada leitura
 * válida, com vibração/som. Dois rastreios diferentes no quadro: pede para
 * aproximar uma etiqueta, sem abrir nenhum pedido.
 */
export function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState('Aponte para o QR Code ou o código de barras da etiqueta.');

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let busy = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Câmera indisponível. O site precisa estar em HTTPS.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
      } catch {
        setError('Não foi possível abrir a câmera. Verifique a permissão do navegador.');
        return;
      }
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      tick();
    }

    async function tick() {
      if (stopped) return;
      const video = videoRef.current;
      if (video && ctx && video.videoWidth > 0 && !busy) {
        busy = true;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        try {
          const r = await scanFrame(ctx.getImageData(0, 0, canvas.width, canvas.height));
          if (!stopped && r.kind === 'one') {
            feedback(true);
            stopped = true;
            onCode(r.code);
            return;
          }
          if (r.kind === 'conflict') setHint('Dois rastreios diferentes no quadro: aproxime UMA etiqueta.');
          else if (r.kind === 'none') setHint('Aponte para o QR Code ou o código de barras da etiqueta.');
        } catch {
          // Quadro ilegível: continua lendo sem mostrar erro.
        } finally {
          busy = false;
        }
      }
      setTimeout(tick, 200);
    }

    void start();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <video ref={videoRef} playsInline muted className="h-full w-full flex-1 object-cover" />
      <div className="space-y-2 bg-black/80 p-4 text-center text-white">
        <p className={error ? 'text-red-300' : ''}>{error ?? hint}</p>
        <Button variant="secondary" onClick={onClose}>
          Fechar câmera
        </Button>
      </div>
    </div>
  );
}
