import { useEffect, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, fetchImage } from '../lib/api';
import { STOCK_KEYS } from '../lib/queries';
import { Icon, type IconName } from './icons';

export { Icon, type IconName };

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-600 text-white shadow-sm hover:bg-brand-700 disabled:bg-slate-300 disabled:shadow-none',
  secondary: 'bg-white text-slate-800 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50 disabled:text-slate-400',
  danger: 'bg-red-600 text-white shadow-sm hover:bg-red-700 disabled:bg-red-300',
  ghost: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-300 disabled:hover:bg-transparent',
};

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; icon?: IconName }) {
  const sizes = { sm: 'h-7 px-2 text-xs', md: 'h-9 px-3 text-sm', lg: 'h-11 px-5 text-base' };
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors disabled:cursor-not-allowed ${sizes[size]} ${VARIANTS[variant]} ${className}`}
    >
      {icon && <Icon name={icon} className={size === 'lg' ? 'h-5 w-5' : 'h-4 w-4'} />}
      {children}
    </button>
  );
}

/** Link com aparência de botão (evita <Link><Button/></Link>). */
export function ButtonLink({ to, variant = 'primary', icon, children, className = '' }: { to: string; variant?: Variant; icon?: IconName; children: ReactNode; className?: string }) {
  return (
    <Link to={to} className={`inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors ${VARIANTS[variant]} ${className}`}>
      {icon && <Icon name={icon} />}
      {children}
    </Link>
  );
}

const FIELD = 'h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-sm shadow-xs transition placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50';

export function Input({ className = '', ...props }: ComponentProps<'input'>) {
  return <input {...props} className={`${FIELD} ${className}`} />;
}

/** Campo de busca com lupa. */
export function SearchInput({ className = '', ...props }: ComponentProps<'input'>) {
  return (
    <div className={`relative ${className}`}>
      <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input type="search" {...props} className={`${FIELD} w-full pl-8`} />
    </div>
  );
}

export function Select({ className = '', children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={`${FIELD} pr-8 ${className}`}>
      {children}
    </select>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function Card({
  title,
  subtitle,
  count,
  icon,
  actions,
  children,
  className = '',
  flush = false,
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  count?: number;
  icon?: IconName;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Sem espaçamento interno (tabelas encostadas na borda). */
  flush?: boolean;
  id?: string;
}) {
  return (
    <section id={id} className={`scroll-mt-20 overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-sm ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            {icon && (
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-50 text-brand-600">
                <Icon name={icon} />
              </span>
            )}
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 font-semibold text-slate-900">
                {title}
                {count !== undefined && (
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${count > 0 ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-500'}`}>{count}</span>
                )}
              </h2>
              {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={flush ? '' : 'p-4 sm:p-5'}>{children}</div>
    </section>
  );
}

export function PageTitle({ children, actions, subtitle }: { children: ReactNode; actions?: ReactNode; subtitle?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{children}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type Tone = 'slate' | 'green' | 'amber' | 'red' | 'blue';
const BADGE: Record<Tone, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-500/10',
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-600/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  red: 'bg-red-50 text-red-800 ring-red-600/20',
  blue: 'bg-brand-50 text-brand-700 ring-brand-600/20',
};

export function Badge({ tone = 'slate', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE[tone]}`}>{children}</span>;
}

export function Empty({ children, icon = 'checkCircle' }: { children: ReactNode; icon?: IconName }) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-3 text-sm text-slate-500">
      <Icon name={icon} className="h-4 w-4 text-slate-400" />
      {children}
    </div>
  );
}

export function Loading() {
  return (
    <div className="flex items-center gap-2 py-6 text-sm text-slate-500" role="status">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-brand-600" />
      Carregando…
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  const blockers = error instanceof ApiError ? error.body.blockers : undefined;
  return (
    <div role="alert" className="flex gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
      <Icon name="alert" className="mt-0.5 h-4 w-4 text-red-600" />
      <div>
        <p className="font-medium">{message}</p>
        {blockers && (
          <ul className="mt-1 list-disc pl-5">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function Notice({ tone = 'amber', children }: { tone?: 'amber' | 'blue' | 'green' | 'red'; children: ReactNode }) {
  const tones = {
    amber: ['border-amber-200 bg-amber-50 text-amber-950', 'text-amber-600', 'alert'],
    blue: ['border-brand-200 bg-brand-50 text-slate-800', 'text-brand-600', 'info'],
    green: ['border-emerald-200 bg-emerald-50 text-emerald-950', 'text-emerald-600', 'checkCircle'],
    red: ['border-red-200 bg-red-50 text-red-950', 'text-red-600', 'alert'],
  } as const;
  const [box, iconColor, icon] = tones[tone];
  return (
    <div className={`flex gap-2.5 rounded-lg border p-3 text-sm ${box}`}>
      <Icon name={icon} className={`mt-0.5 h-4 w-4 ${iconColor}`} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function ColorDot({ hex }: { hex: string | null }) {
  if (!hex) return <span aria-hidden className="inline-block h-3 w-3 rounded-full border border-dashed border-slate-300 align-middle" />;
  return <span aria-hidden className="inline-block h-3 w-3 rounded-full align-middle ring-1 ring-black/15" style={{ backgroundColor: hex }} />;
}

export function CopyButton({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={done ? 'check' : 'copy'}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copiado!' : label}
    </Button>
  );
}

/** Ação destrutiva em dois cliques, sem janela do navegador. */
export function ConfirmButton({
  children,
  confirmLabel = 'Confirmar',
  question,
  onConfirm,
  variant = 'secondary',
  disabled,
  size,
}: {
  children: ReactNode;
  confirmLabel?: string;
  question?: string;
  onConfirm: () => void;
  variant?: Variant;
  disabled?: boolean;
  size?: 'sm' | 'md';
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button variant={variant} size={size} disabled={disabled} onClick={() => setAsking(true)}>
        {children}
      </Button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-amber-200">
      {question && <span>{question}</span>}
      <Button
        variant="danger"
        size="sm"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
        Cancelar
      </Button>
    </span>
  );
}

/** Indicador clicável do painel. */
export function StatTile({ label, value, hint, tone = 'slate', icon, href }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; icon: IconName; href?: string }) {
  const tones: Record<Tone, string> = {
    slate: 'bg-slate-100 text-slate-600',
    green: 'bg-emerald-100 text-emerald-700',
    amber: 'bg-amber-100 text-amber-700',
    red: 'bg-red-100 text-red-700',
    blue: 'bg-brand-100 text-brand-700',
  };
  const body = (
    <>
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${tones[tone]}`}>
        <Icon name={icon} className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-2xl font-bold leading-tight tabular">{value}</span>
        <span className="block truncate text-sm text-slate-600">{label}</span>
        {hint && <span className="block truncate text-xs text-slate-400">{hint}</span>}
      </span>
    </>
  );
  const cls = 'flex items-center gap-3 rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm transition';
  return href ? (
    <a href={href} className={`${cls} hover:border-brand-200 hover:shadow-md`}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** Abas em formato de controle segmentado. */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: readonly (T | { value: T; label: ReactNode })[]; value: T; onChange: (v: T) => void }) {
  const items = tabs.map((t) => (typeof t === 'string' ? { value: t, label: t as ReactNode } : t));
  return (
    <div role="tablist" className="inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-200/60 p-1">
      {items.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition ${value === t.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Imagem de estampa (bucket privado): carregada com o token. */
export function PrintImage({ printId, className = 'h-16 w-16' }: { printId: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let revoked = false;
    let current: string | null = null;
    fetchImage(`/prints/${printId}/image`)
      .then((u) => {
        current = u;
        if (!revoked) setUrl(u);
      })
      .catch(() => setUrl(null));
    return () => {
      revoked = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [printId]);
  if (!url) return null;
  return <img src={url} alt="Estampa" className={`rounded-lg border border-slate-200 bg-white object-contain ${className}`} />;
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200/80">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="whitespace-nowrap px-3 py-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white [&>tr:hover]:bg-slate-50/70">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, className = '', title }: { children?: ReactNode; className?: string; title?: string }) {
  return (
    <td title={title} className={`px-3 py-2 align-middle ${className}`}>
      {children}
    </td>
  );
}

/** Invalida todas as consultas afetadas por mudanças de estoque/pedidos. */
export function useInvalidateStock() {
  const qc = useQueryClient();
  return () => Promise.all(STOCK_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })));
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);
  return (
    <div className="animate-fade-in fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 backdrop-blur-[2px] sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal
        aria-label={title}
        className={`animate-pop-in flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl ${wide ? 'sm:max-w-5xl' : 'sm:max-w-2xl'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <h2 className="truncate text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Fechar" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900">
            <Icon name="x" />
          </button>
        </header>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}
