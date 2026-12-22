import { createBrowserRouter, RouterProvider } from 'react-router';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { useAuth } from './lib/auth';
import { LoginPage } from './features/auth/LoginPage';
import { ReportPage } from './features/report/ReportPage';
import { ImportPage } from './features/imports/ImportPage';
import { CompositionPage } from './features/compositions/CompositionPage';
import { CatalogPage } from './features/catalog/CatalogPage';
import { StockPage } from './features/stock/StockPage';
import { MovementsPage } from './features/stock/MovementsPage';
import { PurchasesPage } from './features/purchases/PurchasesPage';
import { PurchaseDetailPage } from './features/purchases/PurchaseDetailPage';
import { OrdersPage } from './features/orders/OrdersPage';
import { OrderDetailPage } from './features/orders/OrderDetailPage';
import { BatchesPage } from './features/batches/BatchesPage';
import { BatchSheetPage } from './features/batches/BatchSheetPage';
import { BatchPage } from './features/batches/BatchPage';
import { ZplLabelsPage } from './features/labels/ZplLabelsPage';
import { PackingPage } from './features/packing/PackingPage';
import { ReturnsPage } from './features/returns/ReturnsPage';
import { ShopeePage } from './features/shopee/ShopeePage';
import { SettingsPage } from './features/settings/SettingsPage';

const router = createBrowserRouter([
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: <ReportPage />, handle: { title: 'Início' } },
      { path: 'importar', element: <ImportPage />, handle: { title: 'Importar' } },
      { path: 'composicao', element: <CompositionPage />, handle: { title: 'Composição' } },
      { path: 'cadastros', element: <CatalogPage />, handle: { title: 'Cadastros' } },
      { path: 'estoque', element: <StockPage />, handle: { title: 'Estoque' } },
      { path: 'estoque/movimentacoes', element: <MovementsPage />, handle: { title: 'Movimentações' } },
      { path: 'compras', element: <PurchasesPage />, handle: { title: 'Compras' } },
      { path: 'compras/:id', element: <PurchaseDetailPage />, handle: { title: 'Compra' } },
      { path: 'pedidos', element: <OrdersPage />, handle: { title: 'Pedidos' } },
      { path: 'pedidos/:id', element: <OrderDetailPage />, handle: { title: 'Pedido' } },
      { path: 'lotes', element: <BatchesPage />, handle: { title: 'Lotes' } },
      { path: 'lotes/:id', element: <BatchPage />, handle: { title: 'Lote' } },
      { path: 'etiquetas', element: <ZplLabelsPage />, handle: { title: 'Etiquetas ZPL' } },
      { path: 'lotes/:id/folha', element: <BatchSheetPage />, handle: { title: 'Folha do lote' } },
      { path: 'conferencia', element: <PackingPage />, handle: { title: 'Conferência' } },
      { path: 'lotes/:batchId/conferencia', element: <PackingPage />, handle: { title: 'Conferência do lote' } },
      { path: 'devolucoes', element: <ReturnsPage />, handle: { title: 'Devoluções' } },
      { path: 'shopee', element: <ShopeePage />, handle: { title: 'Ajustes Shopee' } },
      { path: 'configuracoes', element: <SettingsPage />, handle: { title: 'Configurações' } },
    ],
  },
]);

export function App() {
  const { user, loading } = useAuth();
  if (loading) return <div className="p-6"><Loading /></div>;
  if (!user) return <LoginPage />;
  return <RouterProvider router={router} />;
}
