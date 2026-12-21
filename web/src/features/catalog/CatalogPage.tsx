import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, ColorDot, ErrorBox, Field, Input, Loading, PageTitle, PrintImage, Select, Table, Tabs, Td } from '../../components/ui';
import { patch, post, upload } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import type { Catalog, CatalogAlias, CatalogKind } from '../../lib/types';
import { ManageModal, type ManageEntry } from './ManageModal';

type Managing = { kind: CatalogKind; entry: ManageEntry; targets: { id: string; name: string }[] };

/** Itens de estoque e físico total de um cadastro. */
function stockOf(c: Catalog, col: 'color_id' | 'size_id' | 'garment_type_id' | 'print_id', id: string) {
  const items = c.items.filter((i) => i[col] === id);
  return (
    <span className="text-slate-600">
      {items.length} item(ns) · físico {items.reduce((n, i) => n + i.on_hand, 0)}
    </span>
  );
}

function Aliases({ list, names }: { list: CatalogAlias[]; names: Map<string, string> }) {
  if (list.length === 0) return null;
  return (
    <p className="mt-3 text-xs text-slate-500">
      Outras grafias e cadastros migrados (lidos como o cadastro na importação): {list.map((a) => `${a.alias} → ${names.get(a.targetId) ?? '?'}`).join(' · ')}
    </p>
  );
}

function ManageButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" onClick={onClick}>
      Gerenciar
    </Button>
  );
}

const TABS = ['Itens (grade)', 'Cores', 'Tamanhos', 'Tipos de peça', 'Estampas'] as const;

export function CatalogPage() {
  const catalog = useCatalog();
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0]);
  if (catalog.isLoading) return <Loading />;
  if (catalog.error) return <ErrorBox error={catalog.error} />;
  const c = catalog.data!;
  return (
    <div className="space-y-4">
      <PageTitle subtitle="Cores, tamanhos, tipos de peça e estampas">Cadastros</PageTitle>
      <Tabs tabs={TABS} value={tab} onChange={setTab} />
      {tab === 'Itens (grade)' && <GridTab c={c} />}
      {tab === 'Cores' && <ColorsTab c={c} />}
      {tab === 'Tamanhos' && <SizesTab c={c} />}
      {tab === 'Tipos de peça' && <TypesTab c={c} />}
      {tab === 'Estampas' && <PrintsTab c={c} />}
    </div>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['catalog'] }), qc.invalidateQueries({ queryKey: ['stock'] })]);
}

function GridTab({ c }: { c: Catalog }) {
  const refresh = useRefresh();
  const [typeId, setTypeId] = useState(c.garmentTypes.find((t) => t.isDefault)?.id ?? '');
  const [colors, setColors] = useState<Set<string>>(new Set());
  const [sizes, setSizes] = useState<Set<string>>(new Set());
  const [minQty, setMinQty] = useState('');
  const [result, setResult] = useState<{ created: number; existing: number } | null>(null);
  const create = useMutation({
    mutationFn: () =>
      post<{ created: number; existing: number }>('/stock-items/grid', {
        garmentTypeId: typeId,
        colorIds: [...colors],
        sizeIds: [...sizes],
        minQty: minQty === '' ? null : Number(minQty),
      }),
    onSuccess: async (r) => {
      setResult(r);
      await refresh();
    },
  });
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setter(n);
  };
  const exists = (colorId: string, sizeId: string) =>
    c.items.some((i) => i.kind === 'garment' && i.garment_type_id === typeId && i.color_id === colorId && i.size_id === sizeId);

  return (
    <Card title="Criar combinações cor × tamanho">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Tipo de peça">
          <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            {c.garmentTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Estoque mínimo (opcional)">
          <Input type="number" min={0} value={minQty} onChange={(e) => setMinQty(e.target.value)} />
        </Field>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="text-sm">
          <thead>
            <tr>
              <th className="p-1 text-left">
                <span className="text-xs text-slate-500">Cor \ Tamanho</span>
              </th>
              {c.sizes.map((s) => (
                <th key={s.id} className="p-1">
                  <label className="flex flex-col items-center gap-1">
                    {s.code}
                    <input type="checkbox" checked={sizes.has(s.id)} onChange={() => toggle(sizes, setSizes, s.id)} />
                  </label>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.colors
              .filter((x) => x.active)
              .map((col) => (
                <tr key={col.id}>
                  <td className="p-1">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={colors.has(col.id)} onChange={() => toggle(colors, setColors, col.id)} />
                      <ColorDot hex={col.hex} /> {col.name}
                    </label>
                  </td>
                  {c.sizes.map((s) => (
                    <td key={s.id} className="p-1 text-center">
                      {exists(col.id, s.id) ? <span title="Já existe">●</span> : colors.has(col.id) && sizes.has(s.id) ? <span title="Será criado">＋</span> : <span className="text-slate-300">·</span>}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">● já existe · ＋ será criado com estoque zero</p>
      <ErrorBox error={create.error} />
      {result && (
        <p className="mt-2 text-sm text-green-800">
          {result.created} item(ns) criado(s); {result.existing} já existia(m).
        </p>
      )}
      <div className="mt-3">
        <Button disabled={!typeId || colors.size === 0 || sizes.size === 0 || create.isPending} onClick={() => create.mutate()}>
          Criar {colors.size * sizes.size} combinação(ões)
        </Button>
      </div>
    </Card>
  );
}

function ColorsTab({ c }: { c: Catalog }) {
  const refresh = useRefresh();
  const [name, setName] = useState('');
  const [hex, setHex] = useState('#000000');
  const [managing, setManaging] = useState<Managing | null>(null);
  const create = useMutation({ mutationFn: () => post('/colors', { name, hex }), onSuccess: () => { setName(''); return refresh(); } });
  const toggle = useMutation({ mutationFn: (x: { id: string; active: boolean }) => patch(`/colors/${x.id}`, { active: x.active }), onSuccess: refresh });
  const targets = c.colors.map((x) => ({ id: x.id, name: x.name }));
  return (
    <Card title="Cores" count={c.colors.length}>
      <p className="mb-3 text-xs text-slate-500">Acentos e grafia contam: “azul”, “azul royal” e “marinho” são cores distintas, assim como “branco” e “branca”. Cor duplicada? Use Gerenciar → Migrar.</p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input placeholder="Nome (ex.: Verde escuro)" value={name} onChange={(e) => setName(e.target.value)} />
        <input type="color" aria-label="Cor" value={hex} onChange={(e) => setHex(e.target.value)} className="h-9 w-12" />
        <Button disabled={!name.trim()} onClick={() => create.mutate()}>
          Adicionar
        </Button>
      </div>
      <ErrorBox error={create.error || toggle.error} />
      <Table head={['Cor', 'Estoque', 'Situação', '']}>
        {c.colors.map((x) => (
          <tr key={x.id}>
            <Td>
              <ColorDot hex={x.hex} /> {x.name}
            </Td>
            <Td>{stockOf(c, 'color_id', x.id)}</Td>
            <Td>{x.active ? <Badge tone="green">Ativa</Badge> : <Badge>Inativa</Badge>}</Td>
            <Td className="whitespace-nowrap text-right">
              <Button variant="ghost" onClick={() => toggle.mutate({ id: x.id, active: !x.active })}>
                {x.active ? 'Desativar' : 'Ativar'}
              </Button>
              <ManageButton
                onClick={() =>
                  setManaging({
                    kind: 'colors',
                    targets,
                    entry: {
                      id: x.id,
                      name: x.name,
                      fields: [
                        { key: 'name', label: 'Nome', value: x.name },
                        { key: 'hex', label: 'Cor', value: x.hex ?? '#000000', type: 'color' },
                      ],
                    },
                  })
                }
              />
            </Td>
          </tr>
        ))}
      </Table>
      <Aliases list={c.aliases.colors} names={new Map(targets.map((t) => [t.id, t.name]))} />
      {managing && <ManageModal {...managing} onClose={() => setManaging(null)} />}
    </Card>
  );
}

function SizesTab({ c }: { c: Catalog }) {
  const refresh = useRefresh();
  const [code, setCode] = useState('');
  const [order, setOrder] = useState(() => Math.max(0, ...c.sizes.map((s) => s.sortOrder)) + 10);
  const [managing, setManaging] = useState<Managing | null>(null);
  const create = useMutation({ mutationFn: () => post('/sizes', { code, sortOrder: order }), onSuccess: () => { setCode(''); setOrder(order + 10); return refresh(); } });
  const targets = c.sizes.map((x) => ({ id: x.id, name: x.code }));
  return (
    <Card title="Tamanhos" count={c.sizes.length}>
      <p className="mb-3 text-xs text-slate-500">A ordem define a sequência das colunas (P, M, G, GG…). Tamanho duplicado, como “ADULTO G” e “G”? Use Gerenciar → Migrar.</p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input placeholder="Código (ex.: G4)" value={code} onChange={(e) => setCode(e.target.value)} />
        <Input type="number" aria-label="Ordem" title="Ordem" value={order} onChange={(e) => setOrder(Number(e.target.value))} className="w-24" />
        <Button disabled={!code.trim()} onClick={() => create.mutate()}>
          Adicionar
        </Button>
      </div>
      <ErrorBox error={create.error} />
      <Table head={['Tamanho', 'Ordem', 'Estoque', '']}>
        {c.sizes.map((x) => (
          <tr key={x.id}>
            <Td className="font-mono">{x.code}</Td>
            <Td>{x.sortOrder}</Td>
            <Td>{stockOf(c, 'size_id', x.id)}</Td>
            <Td className="text-right">
              <ManageButton
                onClick={() =>
                  setManaging({
                    kind: 'sizes',
                    targets,
                    entry: {
                      id: x.id,
                      name: x.code,
                      fields: [
                        { key: 'code', label: 'Código', value: x.code },
                        { key: 'sortOrder', label: 'Ordem', value: x.sortOrder, type: 'number' },
                      ],
                    },
                  })
                }
              />
            </Td>
          </tr>
        ))}
      </Table>
      <Aliases list={c.aliases.sizes} names={new Map(targets.map((t) => [t.id, t.name]))} />
      {managing && <ManageModal {...managing} onClose={() => setManaging(null)} />}
    </Card>
  );
}

function TypesTab({ c }: { c: Catalog }) {
  const refresh = useRefresh();
  const [name, setName] = useState('');
  const [managing, setManaging] = useState<Managing | null>(null);
  const create = useMutation({ mutationFn: () => post('/garment-types', { name }), onSuccess: () => { setName(''); return refresh(); } });
  const setDefault = useMutation({ mutationFn: (id: string) => patch(`/garment-types/${id}`, { isDefault: true }), onSuccess: refresh });
  const targets = c.garmentTypes.map((x) => ({ id: x.id, name: x.name }));
  return (
    <Card title="Tipos de peça" count={c.garmentTypes.length}>
      <p className="mb-3 text-xs text-slate-500">Cada tipo tem estoque separado (ex.: camiseta adulto, infantil, dry fit, bermuda).</p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input placeholder="Nome" value={name} onChange={(e) => setName(e.target.value)} />
        <Button disabled={!name.trim()} onClick={() => create.mutate()}>
          Adicionar
        </Button>
      </div>
      <ErrorBox error={create.error || setDefault.error} />
      <Table head={['Tipo', 'Estoque', '']}>
        {c.garmentTypes.map((t) => (
          <tr key={t.id}>
            <Td>
              {t.name} {t.isDefault && <Badge tone="blue">Padrão</Badge>}
            </Td>
            <Td>{stockOf(c, 'garment_type_id', t.id)}</Td>
            <Td className="whitespace-nowrap text-right">
              {!t.isDefault && (
                <Button variant="ghost" onClick={() => setDefault.mutate(t.id)}>
                  Tornar padrão
                </Button>
              )}
              <ManageButton
                onClick={() => setManaging({ kind: 'garment-types', targets, entry: { id: t.id, name: t.name, fields: [{ key: 'name', label: 'Nome', value: t.name }] } })}
              />
            </Td>
          </tr>
        ))}
      </Table>
      {managing && <ManageModal {...managing} onClose={() => setManaging(null)} />}
    </Card>
  );
}

function PrintsTab({ c }: { c: Catalog }) {
  const refresh = useRefresh();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const create = useMutation({
    mutationFn: async () => {
      const p = await post<{ id: string }>('/prints', { name, code });
      await post('/stock-items/print', { printId: p.id });
    },
    onSuccess: () => {
      setName('');
      setCode('');
      return refresh();
    },
  });
  const img = useMutation({ mutationFn: (x: { id: string; file: File }) => upload(`/prints/${x.id}/image`, x.file), onSuccess: refresh });
  const toggle = useMutation({ mutationFn: (x: { id: string; active: boolean }) => patch(`/prints/${x.id}`, { active: x.active }), onSuccess: refresh });
  const hasItem = (printId: string) => c.items.some((i) => i.kind === 'print' && i.print_id === printId);
  const createItem = useMutation({ mutationFn: (printId: string) => post('/stock-items/print', { printId }), onSuccess: refresh });
  const [managing, setManaging] = useState<Managing | null>(null);
  const targets = c.prints.map((x) => ({ id: x.id, name: `${x.code} · ${x.name}` }));

  return (
    <Card title="Estampas" count={c.prints.length}>
      <p className="mb-3 text-xs text-slate-500">Estampa de frente e verso é cadastrada como um único item (o conjunto).</p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input placeholder="Nome (ex.: Caveira)" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder="Sigla (ex.: CR)" value={code} onChange={(e) => setCode(e.target.value)} className="w-32" />
        <Button disabled={!name.trim() || !code.trim()} onClick={() => create.mutate()}>
          Adicionar
        </Button>
      </div>
      <ErrorBox error={create.error || img.error || toggle.error || createItem.error} />
      <Table head={['Imagem', 'Sigla', 'Nome', 'Estoque', 'Situação', '']}>
        {c.prints.map((p) => (
          <tr key={p.id}>
            <Td>{p.imagePath ? <PrintImage printId={p.id} className="h-12 w-12" /> : <span className="text-xs text-slate-400">sem imagem</span>}</Td>
            <Td className="font-mono">{p.code}</Td>
            <Td>{p.name}</Td>
            <Td>{stockOf(c, 'print_id', p.id)}</Td>
            <Td>
              {p.active ? <Badge tone="green">Ativa</Badge> : <Badge>Inativa</Badge>}{' '}
              {!hasItem(p.id) && (
                <Button variant="secondary" className="!py-0.5" onClick={() => createItem.mutate(p.id)}>
                  Criar item de estoque
                </Button>
              )}
            </Td>
            <Td className="space-x-1 whitespace-nowrap text-right">
              <label className="cursor-pointer rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">
                Imagem
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) img.mutate({ id: p.id, file: f });
                    e.target.value = '';
                  }}
                />
              </label>
              <Button variant="ghost" onClick={() => toggle.mutate({ id: p.id, active: !p.active })}>
                {p.active ? 'Desativar' : 'Ativar'}
              </Button>
              <ManageButton
                onClick={() =>
                  setManaging({
                    kind: 'prints',
                    targets,
                    entry: {
                      id: p.id,
                      name: `${p.code} · ${p.name}`,
                      fields: [
                        { key: 'code', label: 'Sigla', value: p.code },
                        { key: 'name', label: 'Nome', value: p.name },
                      ],
                    },
                  })
                }
              />
            </Td>
          </tr>
        ))}
      </Table>
      <Aliases list={c.aliases.prints} names={new Map(targets.map((t) => [t.id, t.name]))} />
      {managing && <ManageModal {...managing} onClose={() => setManaging(null)} />}
    </Card>
  );
}
