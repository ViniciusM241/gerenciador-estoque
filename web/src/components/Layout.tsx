import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatches } from 'react-router';
import { useIsFetching, useIsMutating } from '@tanstack/react-query';
import { formatTitle, TitleContext, type RouteTitle, type TitleOverride } from '../lib/title';
import { useAuth } from '../lib/auth';
import { useLastImport } from '../lib/queries';
import { Icon, type IconName } from './icons';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
}

const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Dia a dia',
    items: [
      { to: '/', label: 'Início', icon: 'home', end: true },
      { to: '/importar', label: 'Importar', icon: 'upload' },
      { to: '/conferencia', label: 'Conferência', icon: 'scan' },
      { to: '/lotes', label: 'Lotes', icon: 'stack' },
      { to: '/etiquetas', label: 'Etiquetas ZPL', icon: 'printer' },
      { to: '/pedidos', label: 'Pedidos', icon: 'receipt' },
    ],
  },
  {
    title: 'Estoque',
    items: [
      { to: '/estoque', label: 'Estoque', icon: 'box' },
      { to: '/compras', label: 'Compras', icon: 'cart' },
      { to: '/devolucoes', label: 'Devoluções', icon: 'undo' },
    ],
  },
  {
    title: 'Configurar',
    items: [
      { to: '/composicao', label: 'Composição', icon: 'layers' },
      { to: '/cadastros', label: 'Cadastros', icon: 'tag' },
      { to: '/shopee', label: 'Ajustes Shopee', icon: 'store' },
      { to: '/configuracoes', label: 'Configurações', icon: 'settings' },
    ],
  },
];

/** Atalhos da barra inferior no celular. */
const MOBILE: NavItem[] = [GROUPS[0].items[0], GROUPS[0].items[1], GROUPS[0].items[2], GROUPS[1].items[0]];

/**
 * Barra de progresso no topo enquanto o sistema carrega ou salva algo.
 * Aparece após um instante, para não piscar em respostas rápidas.
 */
function ActivityBar() {
  const active = useIsFetching() + useIsMutating() > 0;
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!active) {
      setShow(false);
      return;
    }
    const t = setTimeout(() => setShow(true), 200);
    return () => clearTimeout(t);
  }, [active]);
  if (!show) return null;
  return (
    <div className="no-print fixed inset-x-0 top-0 z-[60] h-1 overflow-hidden bg-brand-100" role="progressbar" aria-label="Carregando">
      <div className="animate-progress h-full w-1/3 rounded-full bg-brand-600" />
    </div>
  );
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** A importação é diária: avisa quando ainda não foi feita hoje. */
function ImportStatus({ compact = false }: { compact?: boolean }) {
  const last = useLastImport();
  if (last.isLoading) return null;
  const at = last.data ? new Date(last.data.created_at) : null;
  const today = at && sameDay(at, new Date());
  const time = at?.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const date = at?.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  if (today) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 ring-1 ring-inset ring-emerald-600/20">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        {compact ? `Importado ${time}` : `Importado hoje às ${time}`}
      </span>
    );
  }
  return (
    <Link
      to="/importar"
      className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 ring-1 ring-inset ring-amber-600/25 hover:bg-amber-100"
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
      {at ? (compact ? `Última: ${date}` : `Última importação ${date} · importar hoje`) : 'Nenhuma importação ainda'}
    </Link>
  );
}

function NavItems({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="space-y-6">
      {GROUPS.map((g) => (
        <div key={g.title}>
          <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g.title}</p>
          <ul className="space-y-0.5">
            {g.items.map((n) => (
              <li key={n.to}>
                <NavLink
                  to={n.to}
                  end={n.end}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`
                  }
                >
                  <Icon name={n.icon} className="h-[18px] w-[18px]" />
                  {n.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2.5">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-600 text-white shadow-sm">
        <Icon name="box" className="h-[18px] w-[18px]" />
      </span>
      <span className="text-base font-bold tracking-tight">Estoque</span>
    </Link>
  );
}

function UserBox() {
  const { user, logout } = useAuth();
  const name = user?.name ?? user?.email ?? '';
  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-2">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-slate-200 text-xs font-semibold uppercase text-slate-700">{name.slice(0, 2)}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-slate-700" title={name}>
        {name}
      </span>
      <button type="button" onClick={logout} title="Sair" aria-label="Sair" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900">
        <Icon name="logout" />
      </button>
    </div>
  );
}

export function Layout() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const matches = useMatches();
  const [override, setOverride] = useState<TitleOverride | null>(null);
  const routeTitle = (matches.at(-1)?.handle as RouteTitle | undefined)?.title;
  const title = override?.path === location.pathname ? override.title : routeTitle;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    document.title = formatTitle(title);
  }, [title]);

  return (
    <div className="min-h-screen">
      <ActivityBar />
      {/* Menu lateral (computador) */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center px-5">
          <Brand />
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-2">
          <NavItems />
        </div>
        <div className="border-t border-slate-100 p-3">
          <UserBox />
        </div>
      </aside>

      <div className="print-reset lg:pl-60">
      {/* Barra superior */}
      <header className="no-print sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6">
          <button type="button" className="-ml-1 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Menu" onClick={() => setOpen(true)}>
            <Icon name="menu" className="h-5 w-5" />
          </button>
          <div className="lg:hidden">
            <Brand />
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="hidden sm:inline">
              <ImportStatus />
            </span>
            <span className="sm:hidden">
              <ImportStatus compact />
            </span>
          </div>
        </div>
      </header>

      {/* Gaveta (celular) */}
      {open && (
        <div className="no-print fixed inset-0 z-50 lg:hidden" onClick={() => setOpen(false)}>
          <div className="animate-fade-in absolute inset-0 bg-slate-900/40" />
          <aside className="animate-pop-in absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex h-14 items-center justify-between px-4">
              <Brand />
              <button type="button" aria-label="Fechar menu" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" onClick={() => setOpen(false)}>
                <Icon name="x" className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-2">
              <NavItems onNavigate={() => setOpen(false)} />
            </div>
            <div className="border-t border-slate-100 p-3">
              <UserBox />
            </div>
          </aside>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-4 pb-24 pt-6 sm:px-6 lg:pb-10">
        <TitleContext.Provider value={setOverride}>
          <Outlet />
        </TitleContext.Provider>
      </main>
      </div>

      {/* Atalhos (celular) */}
      <nav className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        <ul className="grid grid-cols-5">
          {MOBILE.map((n) => (
            <li key={n.to}>
              <NavLink
                to={n.to}
                end={n.end}
                className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${isActive ? 'text-brand-600' : 'text-slate-500'}`}
              >
                <Icon name={n.icon} className="h-5 w-5" />
                {n.label}
              </NavLink>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => setOpen(true)} className="flex w-full flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-slate-500">
              <Icon name="dots" className="h-5 w-5" />
              Mais
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}
