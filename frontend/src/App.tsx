import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { TelemetryProvider } from './contexts/TelemetryContext';
import { StatusProvider } from './contexts/StatusContext';
import { TerminalProvider } from './contexts/TerminalContext';
import { FileManagerProvider } from './contexts/FileManagerContext';
import { ConfirmProvider } from './components/Confirm';
import { ToastProvider } from './components/Toast';
import { Layout } from './components/Layout';
import { Logo } from './components/Logo';
import { Button, Spinner } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { ContainersPage } from './pages/ContainersPage';
import { AppStorePage } from './pages/AppStorePage';
import { UpdatesPage } from './pages/UpdatesPage';
import { TailscalePage } from './pages/TailscalePage';
import { UsersPage } from './pages/UsersPage';
import { InfrastructurePage } from './pages/InfrastructurePage';
import { TerminalPage } from './pages/TerminalPage';
import { FilesPage } from './pages/FilesPage';
import { AlertsPage } from './pages/AlertsPage';
import { SettingsPage } from './pages/SettingsPage';

function BootScreen() {
  return (
    <div className="flex h-dvh w-full flex-col items-center justify-center gap-4 px-4">
      <Logo className="size-14" />
      <div className="flex items-center gap-2 text-sm text-[#b3b3b3]">
        <Spinner className="size-4" />
        Loading DSD…
      </div>
    </div>
  );
}

function BootError({ message, onRetry }: { message: string; onRetry: () => Promise<void> }) {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center px-4">
      <div className="card w-full max-w-md p-6 text-center">
        <Logo className="mx-auto size-12" />
        <h1 className="mt-4 text-lg font-medium text-white">Cannot reach the DSD backend</h1>
        <p className="mt-2 break-words text-sm leading-relaxed text-[#b3b3b3]">{message}</p>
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
      <BrowserRouter>
        <StatusProvider>
          <TerminalProvider>
            <FileManagerProvider>
              <Routes>
                <Route element={<Layout />}>
                  <Route index element={<OverviewPage />} />
                  <Route path="containers" element={<ContainersPage />} />
                  <Route path="appstore" element={<AppStorePage />} />
                  <Route path="updates" element={<UpdatesPage />} />
                  <Route path="tailscale" element={<TailscalePage />} />
                  <Route path="infrastructure" element={<InfrastructurePage />} />
                  <Route path="terminal" element={<TerminalPage />} />
                  <Route path="files" element={<FilesPage />} />
                  <Route path="users" element={<UsersPage />} />
                  <Route path="alerts" element={<AlertsPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </FileManagerProvider>
          </TerminalProvider>
        </StatusProvider>
      </BrowserRouter>
    </TelemetryProvider>
  );
}

function AuthGate() {
  const { loading, error, user, refresh } = useAuth();

  if (loading) return <BootScreen />;
  if (error && !user) return <BootError message={error} onRetry={refresh} />;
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
