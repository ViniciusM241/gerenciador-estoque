import type { ReactNode } from 'react';
import { Badge, Input, Select, Table, Td } from '../../components/ui';
import { PRINT_MODE_LABELS, type ImportOptions, type ImportSetup, type SetupSection } from '../../lib/types';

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
    colors: c.colors.filter((x) => !x.selected).map((x) => x.key),
    sizes: c.sizes.filter((x) => !x.selected).map((x) => x.code),
    prints: c.prints.filter((x) => !x.selected).map((x) => x.code),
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
}: {
  setup: ImportSetup;
  exclude: Record<SetupSection, string[]> | null;
  choices: Record<string, { pieces: number; mode: Choosable | null }>;
  disabled: boolean;
  onToggle: (section: SetupSection, key: string) => void;
  onToggleAll: (section: SetupSection, keys: string[], checked: boolean) => void;
  onChoose: (productRef: string, choice: { pieces: number; mode: Choosable | null }) => void;
}) {
  const c = setup.catalog;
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
          Os cadastros abaixo vêm do nome das variações. Desmarque o que for erro de digitação no anúncio ou leitura errada; o que ficar marcado é
          criado com saldo zero ao confirmar. Uma sigla é reconhecida quando o último termo da peça está em maiúsculas com até 4 caracteres (
          <code>Azul NY</code>); <code>Azul royal</code> é uma cor.
        </p>
      )}

      <Pick
        title="Cores"
        section="colors"
        head={['Nome', 'SKUs', 'Peças']}
        items={c.colors.map((x) => ({ key: x.key, selected: x.selected, cells: [x.name, x.skus, x.units] }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />
      <Pick
        title="Tamanhos"
        section="sizes"
        head={['Código', 'SKUs', 'Unidades']}
        items={c.sizes.map((x) => ({ key: x.code, selected: x.selected, cells: [<code key="c">{x.code}</code>, x.skus, x.units] }))}
        {...{ disabled, onToggle, onToggleAll, blocked }}
      />
      <Pick
        title="Estampas"
        section="prints"
        head={['Sigla', 'SKUs', 'Peças', '']}
        items={c.prints.map((x) => ({
          key: x.code,
          selected: x.selected,
          cells: [
            <code key="c">{x.code}</code>,
            x.skus,
            x.units,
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
              {x.colorName} {x.needsColor && <Badge tone="blue">nova</Badge>}
            </span>,
            <span key="s">
              {x.sizeCode} {x.needsSize && <Badge tone="blue">novo</Badge>}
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
              <code>{x.code}</code> {x.needsPrint && <Badge tone="blue">nova</Badge>}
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
      estampa(s), {k.garments} camiseta(s), {k.printItems} item(ns) de estampa · composições confirmadas: {setup.compositions.confirmed} · para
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
  items: { key: string; selected: boolean; cells: ReactNode[] }[];
  disabled: boolean;
  onToggle: (section: SetupSection, key: string) => void;
  onToggleAll: (section: SetupSection, keys: string[], checked: boolean) => void;
  blocked: (section: SetupSection, key: string, selected: boolean) => boolean;
}) {
  if (items.length === 0) return null;
  const selected = items.filter((i) => i.selected).length;
  const keys = items.map((i) => i.key);
  return (
    <Section
      title={`${title}: ${selected} de ${items.length}`}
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
            <tr key={i.key} className={isBlocked ? 'opacity-40' : ''}>
              <Td className="w-8">
                <input
                  type="checkbox"
                  aria-label={`Criar ${i.key}`}
                  checked={i.selected}
                  disabled={disabled || isBlocked}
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
