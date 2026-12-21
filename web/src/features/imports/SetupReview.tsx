import type { ReactNode } from 'react';
import { Badge, Button, Input, Select, Table, Td } from '../../components/ui';
import { useCatalog } from '../../lib/queries';
import { PRINT_MODE_LABELS, type Catalog, type ImportOptions, type ImportSetup, type LinkSection, type SetupSection } from '../../lib/types';

type ListingChoice = NonNullable<ImportOptions['listings']>[number];
type Choosable = ListingChoice['printMode'];
const CHOOSABLE: Choosable[] = ['none', 'in_variation', 'custom'];

/**
 * Exclusões vindas da resposta: o que veio desmarcado. Combinações e itens de
 * estampa desmarcados só por dependência não entram (o servidor recalcula).
 */
export function exclusionsFrom(setup: ImportSetup): Record<SetupSection, string[]> {
  const c = setup.catalog;
  return {
    // Vinculados também vêm desmarcados, mas não são exclusões.
    colors: c.colors.filter((x) => !x.selected && !x.linkedTo).map((x) => x.key),
    sizes: c.sizes.filter((x) => !x.selected && !x.linkedTo).map((x) => x.code),
    prints: c.prints.filter((x) => !x.selected && !x.linkedTo).map((x) => x.code),
    garments: [],
    printItems: [],
  };
}

/**
 * Revisão, na prévia da importação, do que a própria importação vai fazer:
 * configurar anúncios novos, criar cadastros e confirmar composições.
 */
export function SetupReview({
  setup,
  exclude,
  choices,
  disabled,
  onToggle,
  onToggleAll,
  onChoose,
  onLink,
}: {
  setup: ImportSetup;
  exclude: Record<SetupSection, string[]> | null;
  choices: Record<string, { pieces: number; mode: Choosable | null }>;
  disabled: boolean;
  onToggle: (section: SetupSection, key: string) => void;
  onToggleAll: (section: SetupSection, keys: string[], checked: boolean) => void;
  onChoose: (productRef: string, choice: { pieces: number; mode: Choosable | null }) => void;
  onLink: (section: LinkSection, key: string, targetId: string | null) => void;
}) {
  const c = setup.catalog;
  const catalog = useCatalog().data;
  const targets = linkTargets(catalog);
  const linkCell = (section: LinkSection, key: string, text: string, linkedTo: string | null) => (
    <LinkCell
      key="link"
      value={linkedTo}
      options={targets[section]}
      suggestion={linkedTo ? null : similar(text, targets[section])}
      disabled={disabled}
      onChange={(id) => onLink(section, key, id)}
    />
  );
  const linkedName = (section: LinkSection, id: string | null) => targets[section].find((t) => t.id === id)?.name;
  const colorTarget = new Map(c.colors.filter((x) => x.linkedTo).map((x) => [x.key, linkedName('colors', x.linkedTo)]));
  const sizeTarget = new Map(c.sizes.filter((x) => x.linkedTo).map((x) => [x.code, linkedName('sizes', x.linkedTo)]));
  const printTarget = new Map(c.prints.filter((x) => x.linkedTo).map((x) => [x.code, linkedName('prints', x.linkedTo)]));
  // Desmarcado só por dependência (cor/tamanho/estampa nova desmarcada): não dá para marcar.
  const blocked = (section: SetupSection, key: string, selected: boolean) =>
    !selected && (section === 'garments' || section === 'printItems') && !(exclude?.[section] ?? []).includes(key);
  const total = c.colors.length + c.sizes.length + c.prints.length + c.garments.length + c.printItems.length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Box label="Anúncios novos" value={setup.listings.length} />
        <Box label="Cadastros a criar" value={count(c)} />
        <Box label="Composições confirmadas" value={setup.compositions.confirmed} />
        <Box label="SKUs para montar à mão" value={setup.compositions.pending} />
      </div>

      {setup.listings.length > 0 && (
        <Section title="Anúncios novos" open={setup.listings.some((l) => !l.printMode)}>
          <p className="mb-2 text-sm text-slate-600">
            Quando não há sigla nas variações nem “lisa/básica” no título, o modo de estampa não é deduzido: escolha aqui ou deixe para a tela
            de Composição (estampa fixa também é configurada lá).
          </p>
          <Table head={['Anúncio', 'SKUs', 'Peças por unidade', 'Estampa', 'Por quê']}>
            {setup.listings.map((l) => {
              const ch = choices[l.productRef] ?? { pieces: l.piecesPerUnit, mode: (l.printMode ?? null) as Choosable | null };
              return (
                <tr key={l.productRef}>
                  <Td className="max-w-xs">{l.title}</Td>
                  <Td>{l.skus}</Td>
                  <Td>
                    <Input
                      type="number"
                      min={1}
                      max={50}
                      className="w-20"
                      disabled={disabled}
                      value={ch.pieces}
                      onChange={(e) => onChoose(l.productRef, { ...ch, pieces: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })}
                    />
                  </Td>
                  <Td>
                    <Select
                      disabled={disabled}
                      value={ch.mode ?? ''}
                      onChange={(e) => onChoose(l.productRef, { ...ch, mode: (e.target.value || null) as Choosable | null })}
                    >
                      <option value="">Configurar depois</option>
                      {CHOOSABLE.map((m) => (
                        <option key={m} value={m}>
                          {PRINT_MODE_LABELS[m]}
                        </option>
                      ))}
                    </Select>
                  </Td>
                  <Td className="text-slate-600">{l.chosen ? 'Escolhido por você' : l.reason}</Td>
                </tr>
              );
            })}
          </Table>
        </Section>
      )}

      {total > 0 && (
        <p className="text-sm text-slate-600">
          Os cadastros abaixo vêm do nome das variações. Se for outra forma de escrever um cadastro que já existe (“Off-white” e “Off white”),
          escolha <strong>É o mesmo que</strong>: o sistema guarda o vínculo e as próximas importações já leem essa grafia como o cadastro
          existente. Desmarque o que for leitura errada; o que ficar marcado é criado com saldo zero ao confirmar. Uma sigla é reconhecida quando o último termo da peça está em maiúsculas com até 4 caracteres (
          <code>Azul NY</code>); <code>Azul royal</code> é uma cor.
        </p>
      )}

      <Pick
        title="Cores"
        section="colors"
        head={['Nome', 'SKUs', 'Peças', 'Vincular']}
        items={c.colors.map((x) => ({ key: x.key, selected: x.selected, linked: !!x.linkedTo, cells: [x.name, x.skus, x.units, linkCell('colors', x.key, x.name, x.linkedTo)] }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />
      <Pick
        title="Tamanhos"
        section="sizes"
        head={['Código', 'SKUs', 'Unidades', 'Vincular']}
        items={c.sizes.map((x) => ({
          key: x.code,
          selected: x.selected,
          linked: !!x.linkedTo,
          cells: [<code key="c">{x.code}</code>, x.skus, x.units, linkCell('sizes', x.code, x.code, x.linkedTo)],
        }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />
      <Pick
        title="Estampas"
        section="prints"
        head={['Sigla', 'SKUs', 'Peças', 'Vincular', '']}
        items={c.prints.map((x) => ({
          key: x.code,
          selected: x.selected,
          linked: !!x.linkedTo,
          cells: [
            <code key="c">{x.code}</code>,
            x.skus,
            x.units,
            linkCell('prints', x.code, x.code, x.linkedTo),
            x.numeric ? (
              <Badge key="b" tone="amber">
                Provável sigla própria do anúncio: prefira Composição › Siglas do anúncio
              </Badge>
            ) : null,
          ],
        }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />
      <Pick
        title="Camisetas (tipo × cor × tamanho)"
        section="garments"
        head={['Tipo', 'Cor', 'Tamanho', 'SKUs', 'Peças']}
        items={c.garments.map((x) => ({
          key: x.key,
          selected: x.selected,
          cells: [
            x.garmentTypeName,
            <span key="c">
              {colorTarget.get(x.colorKey) ? (
                <>{x.colorName} → {colorTarget.get(x.colorKey)}</>
              ) : (
                <>
                  {x.colorName} {x.needsColor && <Badge tone="blue">nova</Badge>}
                </>
              )}
            </span>,
            <span key="s">
              {sizeTarget.get(x.sizeCode) ? (
                <>{x.sizeCode} → {sizeTarget.get(x.sizeCode)}</>
              ) : (
                <>
                  {x.sizeCode} {x.needsSize && <Badge tone="blue">novo</Badge>}
                </>
              )}
            </span>,
            x.skus,
            x.units,
          ],
        }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />
      <Pick
        title="Itens de estampa"
        section="printItems"
        head={['Sigla', 'SKUs', 'Peças']}
        items={c.printItems.map((x) => ({
          key: x.code,
          selected: x.selected,
          cells: [
            <span key="c">
              <code>{x.code}</code>{' '}
              {printTarget.get(x.code) ? <>→ {printTarget.get(x.code)}</> : x.needsPrint && <Badge tone="blue">nova</Badge>}
            </span>,
            x.skus,
            x.units,
          ],
        }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />

      {c.unread.length > 0 && (
        <Section title={`SKUs não lidos (${c.unread.length})`}>
          <p className="mb-2 text-sm text-slate-600">Não geram cadastro nem composição automática; ficam pendentes na tela de Composição.</p>
          <Table head={['Variação', 'Motivo', 'Unidades']}>
            {c.unread.map((u) => (
              <tr key={u.skuId}>
                <Td>
                  <code className="rounded bg-slate-100 px-1">{u.variationName || '(vazio)'}</code>
                </Td>
                <Td>{u.reason}</Td>
                <Td>{u.units}</Td>
              </tr>
            ))}
          </Table>
        </Section>
      )}
    </div>
  );
}

/** Resumo depois de importar: o que a importação criou e confirmou. */
export function SetupDone({ setup }: { setup: ImportSetup }) {
  const k = setup.created;
  const configured = setup.listings.filter((l) => l.printMode).length;
  return (
    <p className="text-sm text-slate-600">
      Anúncios configurados: {configured} de {setup.listings.length} novos · criados: {k.colors} cor(es), {k.sizes} tamanho(s), {k.prints}{' '}
      estampa(s), {k.garments} camiseta(s), {k.printItems} item(ns) de estampa
      {setup.linked ? ` · ${setup.linked} grafia(s) vinculada(s) a cadastros existentes` : ''} · composições confirmadas: {setup.compositions.confirmed} · para
      montar à mão: {setup.compositions.pending}
    </p>
  );
}

function count(c: ImportSetup['catalog']): number {
  return [c.colors, c.sizes, c.prints, c.garments, c.printItems].reduce((s, list) => s + list.filter((x) => x.selected).length, 0);
}

function Box({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md bg-slate-50 p-2">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function Section({ title, open = false, actions, children }: { title: string; open?: boolean; actions?: ReactNode; children: ReactNode }) {
  return (
    <details open={open} className="rounded-md border border-slate-200">
      <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm font-medium">
        <span>{title}</span>
        {actions}
      </summary>
      <div className="max-h-96 overflow-y-auto border-t border-slate-100 p-3">{children}</div>
    </details>
  );
}

function Pick({
  title,
  section,
  head,
  items,
  disabled,
  onToggle,
  onToggleAll,
  blocked,
}: {
  title: string;
  section: SetupSection;
  head: string[];
  items: { key: string; selected: boolean; linked?: boolean; cells: ReactNode[] }[];
  disabled: boolean;
  onToggle: (section: SetupSection, key: string) => void;
  onToggleAll: (section: SetupSection, keys: string[], checked: boolean) => void;
  blocked: (section: SetupSection, key: string, selected: boolean) => boolean;
}) {
  if (items.length === 0) return null;
  const selected = items.filter((i) => i.selected).length;
  const linked = items.filter((i) => i.linked).length;
  const keys = items.map((i) => i.key);
  return (
    <Section
      title={`${title}: ${selected} de ${items.length}${linked ? ` · ${linked} vinculado(s)` : ''}`}
      actions={
        <span className="flex gap-3 text-xs font-normal">
          <button type="button" className="underline disabled:opacity-40" disabled={disabled} onClick={(e) => (e.preventDefault(), onToggleAll(section, keys, true))}>
            marcar todos
          </button>
          <button type="button" className="underline disabled:opacity-40" disabled={disabled} onClick={(e) => (e.preventDefault(), onToggleAll(section, keys, false))}>
            desmarcar todos
          </button>
        </span>
      }
    >
      <Table head={['', ...head]}>
        {items.map((i) => {
          const isBlocked = blocked(section, i.key, i.selected);
          return (
            <tr key={i.key} className={isBlocked ? 'opacity-40' : i.linked ? 'bg-emerald-50/60' : ''}>
              <Td className="w-8">
                <input
                  type="checkbox"
                  aria-label={`Criar ${i.key}`}
                  title={i.linked ? 'Vinculado a um cadastro existente: não será criado' : undefined}
                  checked={i.selected}
                  disabled={disabled || isBlocked || i.linked}
                  onChange={() => onToggle(section, i.key)}
                />
              </Td>
              {i.cells.map((cell, n) => (
                <Td key={n}>{cell}</Td>
              ))}
            </tr>
          );
        })}
      </Table>
    </Section>
  );
}

type Target = { id: string; name: string; loose: string[] };

/** Ignora maiúsculas, acentos, espaços, hífens e pontuação: "Off-white" ≈ "Off white". */
export function loose(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]/g, '');
}

/** Cadastros existentes que podem receber o vínculo, com as grafias já vinculadas. */
function linkTargets(catalog: Catalog | undefined): Record<LinkSection, Target[]> {
  if (!catalog) return { colors: [], sizes: [], prints: [] };
  const withAliases = (id: string, names: string[], aliases: { alias: string; targetId: string }[]) => [
    ...names,
    ...aliases.filter((a) => a.targetId === id).map((a) => a.alias),
  ];
  const byName = (a: Target, b: Target) => a.name.localeCompare(b.name, 'pt-BR');
  return {
    colors: catalog.colors
      .map((c) => ({ id: c.id, name: c.name, loose: withAliases(c.id, [c.name], catalog.aliases.colors).map(loose) }))
      .sort(byName),
    sizes: catalog.sizes.map((s) => ({ id: s.id, name: s.code, loose: withAliases(s.id, [s.code], catalog.aliases.sizes).map(loose) })),
    prints: catalog.prints
      .map((p) => ({ id: p.id, name: `${p.code} — ${p.name}`, loose: withAliases(p.id, [p.code], catalog.aliases.prints).map(loose) }))
      .sort(byName),
  };
}

function similar(text: string, targets: Target[]): Target | null {
  const l = loose(text);
  return (l && targets.find((t) => t.loose.includes(l))) || null;
}

function LinkCell({
  value,
  options,
  suggestion,
  disabled,
  onChange,
}: {
  value: string | null;
  options: Target[];
  suggestion: Target | null;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Vincular a um cadastro existente"
        className="!h-8 max-w-56 text-xs"
        disabled={disabled}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">Criar novo</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            É o mesmo que: {o.name}
          </option>
        ))}
      </Select>
      {suggestion && (
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onChange(suggestion.id)}>
          Parece “{suggestion.name}”: vincular
        </Button>
      )}
    </div>
  );
}
