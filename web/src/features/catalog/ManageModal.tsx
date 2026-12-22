import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Button, ErrorBox, Field, Input, Loading, Modal, Notice, Select, useInvalidateStock } from '../../components/ui';
import { useCatalog } from '../../lib/queries';
import { del, get, patch, post } from '../../lib/api';
import type { CatalogKind, CatalogUsage, MergeResult } from '../../lib/types';

const LABELS: Record<CatalogKind, { one: string; path: string; article: 'o' | 'a' }> = {
  colors: { one: 'cor', path: '/colors', article: 'a' },
  sizes: { one: 'tamanho', path: '/sizes', article: 'o' },
  'garment-types': { one: 'tipo de peça', path: '/garment-types', article: 'o' },
  prints: { one: 'estampa', path: '/prints', article: 'a' },
};

export interface ManageEntry {
  id: string;
  name: string;
  /** Campos editáveis e seus valores atuais (chave = campo da API). */
  fields: { key: string; label: string; value: string | number; type?: 'text' | 'number' | 'color' }[];
}

/** Editar, migrar para outro cadastro ou excluir. */
export function ManageModal({ kind, entry, targets, onClose }: { kind: CatalogKind; entry: ManageEntry; targets: { id: string; name: string }[]; onClose: () => void }) {
  const L = LABELS[kind];
  const invalidate = useInvalidateStock();
  const usage = useQuery({ queryKey: ['catalog-usage', kind, entry.id], queryFn: () => get<CatalogUsage>(`/catalog/${kind}/${entry.id}/usage`), gcTime: 0 });
  const [values, setValues] = useState<Record<string, string | number>>(() => Object.fromEntries(entry.fields.map((f) => [f.key, f.value])));
  const [targetId, setTargetId] = useState('');
  const [confirm, setConfirm] = useState<'merge' | 'delete' | null>(null);
  const [merged, setMerged] = useState<MergeResult | null>(null);
  const target = targets.find((t) => t.id === targetId);

  const done = async () => {
    await invalidate();
    onClose();
  };
  const save = useMutation({
    mutationFn: () => patch(`${L.path}/${entry.id}`, Object.fromEntries(entry.fields.filter((f) => String(values[f.key]) !== String(f.value)).map((f) => [f.key, values[f.key]]))),
    onSuccess: done,
  });
  const merge = useMutation({
    mutationFn: () => post<MergeResult>(`/catalog/${kind}/${entry.id}/merge`, { targetId }),
    onSuccess: async (r) => {
      setMerged(r);
      await invalidate();
    },
  });
  const remove = useMutation({ mutationFn: () => del(`/catalog/${kind}/${entry.id}`), onSuccess: done });
  const changed = entry.fields.some((f) => String(values[f.key]) !== String(f.value));
  const busy = save.isPending || merge.isPending || remove.isPending;

  if (merged) {
    return (
      <Modal title={`Migrado: ${merged.source} → ${merged.target}`} onClose={onClose}>
        <div className="space-y-3 text-sm">
          <Notice tone="green">
            {merged.items} item(ns) de estoque migrado(s): físico {merged.onHand}, reservado {merged.reserved}, a caminho {merged.incoming} ({merged.movements} movimentação(ões) registradas).
          </Notice>
          <p>
            “{merged.source}” não aparece mais nos cadastros. Nas próximas importações, “{merged.source}” será lido como “{merged.target}”.
          </p>
          <div className="flex justify-end">
            <Button onClick={onClose}>Fechar</Button>
          </div>
        </div>
      </Modal>
    );
  }

  const u = usage.data;
  return (
    <Modal title={`Gerenciar ${L.one}: ${entry.name}`} onClose={onClose}>
      <div className="space-y-5 text-sm">
        {/* Editar */}
        <section className="space-y-2">
          <h3 className="font-semibold">Editar</h3>
          <div className="flex flex-wrap items-end gap-2">
            {entry.fields.map((f) => (
              <Field key={f.key} label={f.label}>
                {f.type === 'color' ? (
                  <input type="color" aria-label={f.label} value={String(values[f.key] || '#000000')} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} className="h-9 w-12" />
                ) : (
                  <Input
                    type={f.type ?? 'text'}
                    value={values[f.key]}
                    onChange={(e) => setValues({ ...values, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value })}
                    className={f.type === 'number' ? 'w-24' : ''}
                  />
                )}
              </Field>
            ))}
            <Button disabled={!changed || busy} onClick={() => save.mutate()}>
              Salvar
            </Button>
          </div>
          <ErrorBox error={save.error} />
        </section>

        {kind !== 'garment-types' && <AliasSection kind={kind} entry={entry} />}

        {/* Uso */}
        <section className="space-y-1">
          <h3 className="font-semibold">Em uso</h3>
          {usage.isLoading ? (
            <Loading />
          ) : u ? (
            <ul className="list-inside list-disc text-slate-700">
              <li>
                {u.items} item(ns) de estoque · físico {u.onHand} · reservado {u.reserved} · a caminho {u.incoming}
              </li>
              {u.blockers.length > 0 && u.blockers.map((b) => <li key={b}>{b}</li>)}
            </ul>
          ) : (
            <ErrorBox error={usage.error} />
          )}
        </section>

        {/* Migrar */}
        {!u?.isDefault && (
          <section className="space-y-2 rounded-md border border-slate-200 p-3">
            <h3 className="font-semibold">Migrar para outr{L.article} {L.one} e excluir</h3>
            <p className="text-slate-600">
              Tudo de “{entry.name}” passa para o destino: saldos, reservas dos pedidos, composições, compras{kind === 'garment-types' || kind === 'prints' ? ' e anúncios' : ''}. O histórico de
              movimentações e compras passa a contar como do destino; se uma mesma compra tiver os dois, as linhas são somadas. Depois, “{entry.name}” some dos cadastros e passa a ser lido como o destino nas importações.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Destino">
                <Select
                  value={targetId}
                  onChange={(e) => {
                    setTargetId(e.target.value);
                    setConfirm(null);
                  }}
                >
                  <option value="">Escolha…</option>
                  {targets
                    .filter((t) => t.id !== entry.id)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </Select>
              </Field>
              {confirm === 'merge' ? (
                <>
                  <Button disabled={busy} onClick={() => merge.mutate()}>
                    Confirmar: {entry.name} → {target?.name}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirm(null)}>
                    Cancelar
                  </Button>
                </>
              ) : (
                <Button variant="secondary" disabled={!target || busy} onClick={() => setConfirm('merge')}>
                  Migrar
                </Button>
              )}
            </div>
            {confirm === 'merge' && u && (
              <Notice>
                {u.items} item(ns) de “{entry.name}” vão para “{target?.name}” (físico {u.onHand}, reservado {u.reserved}, a caminho {u.incoming}). Itens que ainda não existem no
                destino são criados. Não dá para desfazer.
              </Notice>
            )}
            <ErrorBox error={merge.error} />
          </section>
        )}

        {/* Excluir */}
        <section className="space-y-2 rounded-md border border-red-100 p-3">
          <h3 className="font-semibold">Excluir</h3>
          {u && !u.deletable ? (
            <p className="text-slate-600">
              Só dá para excluir cadastro sem histórico. {u.isDefault ? 'Este é o tipo padrão.' : `Use “Migrar” acima para passar tudo a outr${L.article} ${L.one}.`}
            </p>
          ) : (
            <>
              <p className="text-slate-600">
                Sem histórico{u && u.items > 0 ? `; ${u.items} item(ns) de estoque com saldo zero serão apagados junto` : ''}. Se a planilha da Shopee ainda usar “{entry.name}”, a próxima
                importação vai sugerir criá-l{L.article} de novo — nesse caso, prefira migrar.
              </p>
              {confirm === 'delete' ? (
                <div className="flex gap-2">
                  <Button variant="danger" disabled={busy} onClick={() => remove.mutate()}>
                    Confirmar exclusão
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirm(null)}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <Button variant="secondary" disabled={!u?.deletable || busy} onClick={() => setConfirm('delete')}>
                  Excluir
                </Button>
              )}
            </>
          )}
          <ErrorBox error={remove.error} />
        </section>
      </div>
    </Modal>
  );
}

/** Outras grafias: "Off-white" na planilha passa a ser lido como este cadastro. */
function AliasSection({ kind, entry }: { kind: Exclude<CatalogKind, 'garment-types'>; entry: ManageEntry }) {
  const invalidate = useInvalidateStock();
  const catalog = useCatalog().data;
  const [text, setText] = useState('');
  const list = (catalog?.aliases[kind] ?? []).filter((a) => a.targetId === entry.id);
  const add = useMutation({
    mutationFn: () => post(`/catalog/${kind}/${entry.id}/aliases`, { text }),
    onSuccess: async () => {
      setText('');
      await invalidate();
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/catalog/${kind}/aliases/${id}`), onSuccess: () => invalidate() });
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">Outras grafias</h3>
      <p className="text-slate-600">
        Formas diferentes de escrever “{entry.name}” na planilha da Shopee. Ao importar, elas são lidas como “{entry.name}” e não viram cadastro novo.
      </p>
      {list.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {list.map((a) => (
            <li key={a.id} className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-0.5 pl-3 pr-1">
              <code>{a.alias}</code>
              {a.removable ? (
                <button
                  type="button"
                  className="rounded-full px-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-40"
                  aria-label={`Desvincular ${a.alias}`}
                  title="Desvincular"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(a.id)}
                >
                  ✕
                </button>
              ) : (
                <Badge>migrado</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add.mutate();
        }}
      >
        <Field label="Nova grafia">
          <Input value={text} placeholder={kind === 'colors' ? 'Ex.: Off-white' : kind === 'sizes' ? 'Ex.: ADULTO G' : 'Ex.: NY2'} onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button type="submit" variant="secondary" disabled={!text.trim() || add.isPending}>
          Vincular
        </Button>
      </form>
      <ErrorBox error={add.error || remove.error} />
    </section>
  );
}
