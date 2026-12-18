import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, LogIn, ShieldCheck, User } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getErrorMessage } from '../lib/api';
import { APP_VERSION } from '../lib/format';
import { Logo } from '../components/Logo';
import { Button, Field, Notice } from '../components/ui';

export function LoginPage() {
  const { login, tailscaleAuth } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setSubmitting(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(getErrorMessage(err));
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-grid flex h-screen w-full items-center justify-center overflow-y-auto px-4 py-10">
      <div className="w-full max-w-sm animate-slide-up">
        <div className="mb-6 flex flex-col items-center text-center">
          <Logo className="size-14" />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-white">Sign in to DSD</h1>
          <p className="mt-1.5 text-sm text-zinc-400">Dank Server Dashboard</p>
        </div>

        <div className="card p-6 sm:p-7">
          {tailscaleAuth && (
            <div className="mb-5 flex items-start gap-2.5 rounded-xl border border-cyan-500/20 bg-cyan-500/[0.07] px-3.5 py-2.5 text-xs text-cyan-200/90">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-cyan-300" />
              Tailscale identity header detected. Sign in with your DSD credentials to continue.
            </div>
          )}

          <form onSubmit={onSubmit} className="space-y-4">
            <Field label="Username" htmlFor="login-username">
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
                <input
                  id="login-username"
                  className="input pl-9"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoFocus
                  placeholder="admin"
                  disabled={submitting}
                />
              </div>
            </Field>

            <Field label="Password" htmlFor="login-password">
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input pl-9 pr-10"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  disabled={submitting}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-zinc-500 hover:text-zinc-200"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </Field>

            {error && (
              <Notice tone="rose" icon={Lock}>
                {error}
              </Notice>
            )}

            <Button type="submit" variant="primary" loading={submitting} className="w-full" icon={submitting ? undefined : LogIn}>
              {submitting ? 'Signing in…' : 'Sign In'}
            </Button>
          </form>
        </div>

        <p className="mt-5 text-center text-[11px] text-zinc-600">
          DSD — Dank Server Dashboard <span className="font-mono">v{APP_VERSION}</span>
        </p>
      </div>
    </div>
  );
}
