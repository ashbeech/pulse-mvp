// Concept: the form sends credentials once. The server answers with an HttpOnly cookie,
// so there is no token for this code to store or leak.
import { useState, type FormEvent } from 'react';
import { useLogin } from '../../api/queries.ts';
import { PUBLIC_DEMO } from '../../public-demo.ts';
import { Poster } from '../../ui/Brand.tsx';

const DEMO_ACCOUNTS = ['admin@acme.example', 'viewer@acme.example', 'admin@globex.example', 'viewer@globex.example', 'consultant@pulse.example'];

export function LoginPage() {
  const login = useLogin();
  const [email, setEmail] = useState('admin@acme.example');
  const [password, setPassword] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    login.mutate({ email, password });
  };
  return (
    <main className="login">
      <Poster />
      <form className="card login-card" onSubmit={submit}>
        <h1>Sign in</h1>
        <label>
          Email
          <input type="email" autoComplete="username" list="demo-accounts" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <datalist id="demo-accounts">{DEMO_ACCOUNTS.map((account) => <option key={account} value={account} />)}</datalist>
        <label>
          Password
          <input type="password" autoComplete="current-password" autoFocus required value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        {login.error && <p className="form-error" role="alert">{login.error.message}</p>}
        <button type="submit" className="button-primary" disabled={login.isPending}>{login.isPending ? 'Signing in…' : 'Sign in'}</button>
        <p className="muted small">{PUBLIC_DEMO ? 'Use the demo password you were sent.' : 'The demo password is DEMO_PASSWORD in your .env file.'}</p>
      </form>
    </main>
  );
}
