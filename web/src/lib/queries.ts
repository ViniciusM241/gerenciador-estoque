import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import type { Catalog, StockRow } from './types';

export const useCatalog = () => useQuery({ queryKey: ['catalog'], queryFn: () => get<Catalog>('/catalog') });
export const useStock = () => useQuery({ queryKey: ['stock'], queryFn: () => get<StockRow[]>('/stock/balances') });
export const useLastImport = () =>
  useQuery({
    queryKey: ['imports', 'last'],
    queryFn: () => get<{ id: string; file_name: string; created_at: string } | null>('/imports/last'),
    refetchInterval: 60_000,
  });

/** Chaves invalidadas após qualquer operação que mexe em estoque ou pedidos. */
export const STOCK_KEYS = [['stock'], ['catalog'], ['report'], ['orders'], ['skus'], ['listings'], ['batches'], ['returns'], ['shopee'], ['purchases'], ['movements']];
