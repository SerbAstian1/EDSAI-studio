import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';

export function ClientSetup({ token }: { token: string }): ReactElement {
  const queryClient = useQueryClient();
  const invitation = useQuery({ queryKey: ['client-invitation', token], queryFn: () => api.clientInvitation(token), retry: false });
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const setup = useMutation({
    mutationFn: () => api.acceptClientInvitation(token, password),
    onSuccess: () => {
      location.hash = '#/client-workspace';
      void queryClient.invalidateQueries();
    },
  });
  if (invitation.isPending) return <div className="portal-entry"><p className="muted">Checking your invitation…</p></div>;
  if (invitation.error || !invitation.data) return <div className="portal-entry"><section className="portal-entry-card">
    <h1 className="editorial">This invitation is not available.</h1>
    <p className="muted">It may have expired or already been used. Ask your studio contact for a new link.</p>
    <a href="#/">Return to sign in</a>
  </section></div>;
  return <div className="gate-screen">
    <form className="gate-card" onSubmit={(event) => { event.preventDefault(); setup.mutate(); }}>
      <p className="label">EDS AI · CLIENT ACCESS</p>
      <h1 className="editorial">{invitation.data.purpose === 'setup' ? 'Set up your workspace' : 'Reset your password'}</h1>
      <p className="muted">{invitation.data.email} · Choose a password to protect your client portal.</p>
      <label className="field"><span className="label">Password</span>
        <input type="password" autoComplete="new-password" minLength={12} maxLength={256}
          value={password} onChange={(event) => setPassword(event.target.value)} required />
      </label>
      <label className="field"><span className="label">Confirm password</span>
        <input type="password" autoComplete="new-password" minLength={12} maxLength={256}
          value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required />
      </label>
      {password && confirmation && password !== confirmation &&
        <p className="err" role="alert">The passwords do not match.</p>}
      {setup.error && <p className="err" role="alert">{(setup.error as Error).message}</p>}
      <button className="primary" type="submit" disabled={setup.isPending || password.length < 12 || password !== confirmation}>
        {setup.isPending ? 'Securing workspace…' : 'Create password and continue'}
      </button>
    </form>
  </div>;
}
