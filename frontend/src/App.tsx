import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { TelemetryProvider } from './contexts/TelemetryContext';
import { StatusProvider } from './contexts/StatusContext';
import { TerminalProvider } from './contexts/TerminalContext';
import { ConfirmProvider } from './components/Confirm';
import { ToastProvider } from './components/Toast';
import { Layout } from './components/Layout';
import { Logo } from './components/Logo';
import { Button, Spinner } from './components/ui';
import { SetupPage } from './pages/SetupPage';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ContainersPage } from './pages/ContainersPage';
import { AppStorePage } from './pages/AppStorePage';
import { UpdatesPage } from './pages/UpdatesPage';
import { TailscalePage } from './pages/TailscalePage';
import { UsersPage } from './pages/UsersPage';
import { InfrastructurePage } from './pages/InfrastructurePage';
import { TerminalPage } from './pages/TerminalPage';
import { AlertsPage } from './pages/AlertsPage';

function BootScreen() {
  return (
    <div className="bg-grid flex h-screen w-full flex-col items-center justify-center gap-4 px-4">
      <Logo className="size-14 animate-pulse" />
      <div className="flex items-center gap-2 text-sm text-zinc-400">
        <Spinner className="size-4" />
        Loading DSD…
      </div>
    </div>
  );
}

function BootError({ message, onRetry }: { message: string; onRetry: () => Promise<void> }) {
  return (
    <div className="bg-grid flex h-screen w-full items-center justify-center px-4">
      <div className="card w-full max-w-md p-6 text-center">
        <Logo className="mx-auto size-12" />
        <h1 className="mt-4 text-lg font-semibold text-white">Cannot reach the DSD backend</h1>
        <p className="mt-2 break-words text-sm leading-relaxed text-zinc-400">{message}</p>
        <p className="mt-2 text-xs leading-relaxed text-zinc-500">
          Make sure the DSD server is running and that the frontend is served from it (or the dev proxy target is
          reachable on port 8440).
        </p>
        <Button
          variant="primary"
          icon={RefreshCw}
          className="mx-auto mt-5"
          onClick={() => void onRetry()}
        >
          Retry connection
        </Button>
      </div>
    </div>
  );
}

function AppRoutes() {
  return (
    <TelemetryProvider>
      <StatusProvider>
        <TerminalProvider>
          <BrowserRouter>
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<OverviewPage />} />
                <Route path="containers" element={<ContainersPage />} />
                <Route path="appstore" element={<AppStorePage />} />
                <Route path="updates" element={<UpdatesPage />} />
                <Route path="tailscale" element={<TailscalePage />} />
                <Route path="users" element={<UsersPage />} />
                <Route path="infrastructure" element={<InfrastructurePage />} />
                <Route path="terminal" element={<TerminalPage />} />
                <Route path="alerts" element={<AlertsPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </TerminalProvider>
      </StatusProvider>
    </TelemetryProvider>
  );
}

function AuthGate() {
  const { loading, error, user, needsSetup, refresh } = useAuth();

  if (loading) return <BootScreen />;
  if (error && !user) return <BootError message={error} onRetry={refresh} />;
  if (needsSetup) return <SetupPage />;
  if (!user) return <LoginPage />;
  return <AppRoutes />;
}

export default function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AuthProvider>
          <AuthGate />
        </AuthProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
