import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, LogIn } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui';

export function LoginPage() {
  const { login } = useAuth();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [attempts, setAttempts] = useState(0);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setAttempts((n) => n + 1);
      return;
    }
    setSubmitting(true);
    try {
      await login(password);
    } catch {
      setPassword('');
      setAttempts((n) => n + 1);
      setSubmitting(false);
    }
  };

  const placeholder =
    attempts > 0 ? `wrong password! try again #${attempts}` : 'Password';

  return (
    <div className="flex h-screen w-full flex-col items-center justify-center overflow-y-auto px-4 py-10 font-semibold">
      <div className="w-full max-w-sm animate-slide-up">
        <div className="mb-7 flex items-center justify-center gap-2.5 text-center">
          <h1 className="text-lg font-semibold uppercase text-[#ffffff]">Log in to</h1>
          <img src="/logo.png" alt="dsd" className="h-5 w-auto translate-y-[0.5px]" />
        </div>

        <div className="card p-6 sm:p-7">
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#8c8c8c]" />
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                className={`input pl-9 pr-10 font-semibold ${
                  attempts > 0
                    ? 'placeholder:text-[#e5484d] placeholder:uppercase placeholder:text-xs'
                    : ''
                }`}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                autoFocus
                placeholder={placeholder}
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

            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              className="w-full font-semibold uppercase"
              icon={submitting ? undefined : LogIn}
            >
              {submitting ? 'Logging in…' : 'Log in'}
            </Button>
          </form>
        </div>

        <p className="mt-5 text-center text-[11px] font-semibold uppercase text-[#8c8c8c]">
          password is the one of the account dsd has been installed on.
        </p>
      </div>
    </div>
  );
}
