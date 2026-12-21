import { createContext, useContext, useEffect } from 'react';
import { useLocation } from 'react-router';

export const APP_NAME = 'Estoque';

/** Título fixo de cada rota (aba do navegador). */
export interface RouteTitle {
  title: string;
}

export function formatTitle(title?: string | null) {
  return title ? `${title} · ${APP_NAME}` : APP_NAME;
}

export interface TitleOverride {
  path: string;
  title: string;
}

export const TitleContext = createContext<(o: TitleOverride) => void>(() => {});

/** Troca o título da aba por um mais específico (ex.: "Pedido 2412..."), só nesta página. */
export function useDocumentTitle(title: string | null | undefined) {
  const set = useContext(TitleContext);
  const { pathname } = useLocation();
  useEffect(() => {
    if (title) set({ path: pathname, title });
  }, [set, title, pathname]);
}
