import { useEffect, useState, type FormEvent } from 'react';
import { formatTitle } from '../../lib/title';
import { Button, ErrorBox, Field, Icon, Input } from '../../components/ui';
import { useAuth } from '../../lib/auth';

export function LoginPage() {
  useEffect(() => {
    document.title = formatTitle('Entrar');
  }, []);
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-50 via-slate-50 to-slate-100 p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <span className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-brand-600 text-white shadow-lg shadow-brand-600/30">
            <Icon name="box" className="h-6 w-6" />
          </span>
          <h1 className="text-2xl font-bold tracking-tight">Gerenciador de Estoque</h1>
          <p className="mt-1 text-sm text-slate-500">Entre para continuar</p>
        </div>
        <form onSubmit={submit} className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xl shadow-slate-200/50">
          <Field label="E-mail">
            <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </Field>
          <Field label="Senha">
            <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          <ErrorBox error={error} />
          <Button type="submit" size="lg" disabled={busy} className="w-full">
            {busy ? 'Entrando…' : 'Entrar'}
          </Button>
        </form>
        <p className="mt-4 text-center text-xs text-slate-500">Não há cadastro público. Peça acesso ao administrador.</p>
      </div>
    </div>
  );
}
