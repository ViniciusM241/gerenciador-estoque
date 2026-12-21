import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button, ErrorBox, Field, Input, Modal, Select, useInvalidateStock } from '../../components/ui';
import { post } from '../../lib/api';
import { useCatalog } from '../../lib/queries';

/**
 * define_piece_print: estampa do cadastro (reserva o item) ou estampa sob
 * medida com a imagem do cliente (sem item de estoque).
 */
export function DefinePrintModal({ pieceId, title, onClose }: { pieceId: string; title: string; onClose: () => void }) {
  const catalog = useCatalog();
  const invalidate = useInvalidateStock();
  const [mode, setMode] = useState<'catalog' | 'custom'>('catalog');
  const [printItemId, setPrintItemId] = useState('');
  const [note, setNote] = useState('');

  const options = useMemo(() => {
    if (!catalog.data) return [];
    const prints = new Map(catalog.data.prints.map((p) => [p.id, p]));
    return catalog.data.items
      .filter((i) => i.kind === 'print' && i.active)
      .map((i) => ({ id: i.id, print: prints.get(i.print_id!)!, free: i.on_hand - i.reserved }))
      .sort((a, b) => a.print.code.localeCompare(b.print.code));
  }, [catalog.data]);

  const save = useMutation({
    mutationFn: () => post(`/order-pieces/${pieceId}/print`, mode === 'catalog' ? { printItemId } : { customNote: note }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });

  return (
    <Modal title={`Definir estampa — ${title}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" checked={mode === 'catalog'} onChange={() => setMode('catalog')} /> Estampa do cadastro
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={mode === 'custom'} onChange={() => setMode('custom')} /> Sob medida (imagem do cliente)
          </label>
        </div>
        {mode === 'catalog' ? (
          <Field label="Estampa" hint="A estampa passa a ser reservada para este pedido.">
            <Select value={printItemId} onChange={(e) => setPrintItemId(e.target.value)}>
              <option value="">Selecione…</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.print.code} — {o.print.name} (livre: {o.free})
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <Field label="Descrição da arte" hint="Sem item de estoque. Marque como pronta quando a estampa for produzida.">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: logo enviado pelo chat" maxLength={300} />
          </Field>
        )}
        <ErrorBox error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={save.isPending || (mode === 'catalog' ? !printItemId : !note.trim())} onClick={() => save.mutate()}>
            Salvar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
