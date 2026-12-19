import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, LogIn } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getErrorMessage } from '../lib/api';
import { Button, Notice } from '../components/ui';

export function LoginPage() {
  const { login } = useAuth();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!password) {
      setError('Enter the password');
      return;
    }
    setSubmitting(true);
    try {
      await login(password);
    } catch (err) {
      setError(getErrorMessage(err));
      setSubmitting(false);
    }
  };

  return (
    <div
      className="flex h-screen w-full flex-col items-center justify-center overflow-y-auto px-4 py-10"
      style={{ fontVariantCaps: 'small-caps' }}
    >
      <div className="w-full max-w-sm animate-slide-up">
        <div className="mb-7 flex items-center justify-center gap-2.5 text-center">
          <h1 className="text-xl font-semibold text-[#ffffff]">Log in to</h1>
          <img src="/logo.png" alt="dsd" className="h-5 w-auto translate-y-[1px]" />
        </div>

        <div className="card p-6 sm:p-7">
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#8c8c8c]" />
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                className="input pl-9 pr-10"
                style={{ fontVariantCaps: 'normal' }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                autoFocus
                placeholder="Password"
                aria-label="Password"
                disabled={submitting}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8c8c8c] hover:text-[#ffffff]"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>

            {error && (
              <Notice tone="rose" icon={Lock}>
                {error}
              </Notice>
            )}

            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              className="w-full"
              icon={submitting ? undefined : LogIn}
            >
              {submitting ? 'Logging in…' : 'Log in'}
            </Button>
          </form>
        </div>

        <p className="mt-5 text-center text-[11px] text-[#8c8c8c]">
          password is the one of the account dsd has been installed on.
        </p>
      </div>
    </div>
  );
}
