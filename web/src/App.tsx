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
import { OrdersPage } from './features/orders/OrdersPage';
import { OrderDetailPage } from './features/orders/OrderDetailPage';
import { BatchesPage } from './features/batches/BatchesPage';
import { BatchSheetPage } from './features/batches/BatchSheetPage';
import { PackingPage } from './features/packing/PackingPage';
import { ReturnsPage } from './features/returns/ReturnsPage';
import { ShopeePage } from './features/shopee/ShopeePage';
import { SettingsPage } from './features/settings/SettingsPage';

const router = createBrowserRouter([
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: <ReportPage /> },
      { path: 'importar', element: <ImportPage /> },
      { path: 'composicao', element: <CompositionPage /> },
      { path: 'cadastros', element: <CatalogPage /> },
      { path: 'estoque', element: <StockPage /> },
      { path: 'estoque/movimentacoes', element: <MovementsPage /> },
      { path: 'compras', element: <PurchasesPage /> },
      { path: 'pedidos', element: <OrdersPage /> },
      { path: 'pedidos/:id', element: <OrderDetailPage /> },
      { path: 'lotes', element: <BatchesPage /> },
      { path: 'lotes/:id/folha', element: <BatchSheetPage /> },
      { path: 'conferencia', element: <PackingPage /> },
      { path: 'lotes/:batchId/conferencia', element: <PackingPage /> },
      { path: 'devolucoes', element: <ReturnsPage /> },
      { path: 'shopee', element: <ShopeePage /> },
      { path: 'configuracoes', element: <SettingsPage /> },
    ],
  },
]);

export function App() {
  const { user, loading } = useAuth();
  if (loading) return <div className="p-6"><Loading /></div>;
  if (!user) return <LoginPage />;
  return <RouterProvider router={router} />;
}
