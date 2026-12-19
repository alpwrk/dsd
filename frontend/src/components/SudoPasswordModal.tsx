import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { getErrorMessage } from '../lib/api';
import { Button, Field, Modal, Notice } from './ui';

interface SudoPasswordModalProps {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  onClose: () => void;
  onSubmit: (sudoPassword: string) => Promise<void>;
}

export function SudoPasswordModal({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  onClose,
  onSubmit,
}: SudoPasswordModalProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPassword('');
      setShowPassword(false);
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleClose = () => {
    setPassword('');
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const sudoPassword = password;
    setPassword('');
    setShowPassword(false);
    if (!sudoPassword) {
      setError('Enter the sudo password');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(sudoPassword);
      setPassword('');
      onClose();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="sudo-password-form" loading={submitting}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id="sudo-password-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {description && <p className="text-xs text-[#b3b3b3]">{description}</p>}
        <Field label="Sudo password" htmlFor="sudo-password">
          <div className="relative">
            <input
              id="sudo-password"
              type={showPassword ? 'text' : 'password'}
              className="input pr-10"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError(null);
              }}
              autoFocus
              autoComplete="current-password"
              placeholder="Sudo password"
              disabled={submitting}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#8c8c8c] transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-[#ffffff]"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>
        {error && <Notice tone="rose">{error}</Notice>}
      </form>
    </Modal>
  );
}
