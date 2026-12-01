import { useEffect, useState, type ReactElement } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api.js';

export default function AccountSection({ user }: { user?: { name: string; email: string } | undefined }): ReactElement {
  const cache = useQueryClient();
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [name, setName] = useState(user?.name ?? '');
  useEffect(() => { if (user) setName(user.name); }, [user?.name]);
  const profile = useMutation({
    mutationFn: () => api.updateClientProfile(name),
    onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['session'] }); },
  });
  const change = useMutation({
    mutationFn: () => api.changeClientPassword(currentPassword, password),
    onSuccess: () => { void cache.clear(); location.hash = '#/'; },
  });
  if (!user) return <section className="portal-page"><header className="portal-page-heading">
    <p className="portal-eyebrow">ACCOUNT</p><h1>Profile & security</h1></header>
    <div className="portal-overview-panel"><p>This access link does not have a password account attached.</p>
      <p className="muted">Ask your studio contact for a client account invitation to enable profile and password management.</p>
    </div></section>;
  return <section className="portal-page"><header className="portal-page-heading">
    <p className="portal-eyebrow">ACCOUNT</p><h1>Profile & security</h1>
    <p>Manage your account details and sign-in security.</p></header>
    <form className="portal-overview-panel stack" onSubmit={(event) => { event.preventDefault(); profile.mutate(); }}>
      <h2>Profile</h2>
      <label className="field"><span className="label">Name</span>
        <input value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={120} /></label>
      <label className="field"><span className="label">Email</span><input value={user?.email ?? ''} readOnly /></label>
      {profile.error && <p className="err" role="alert">{(profile.error as Error).message}</p>}
      <button className="primary" type="submit" disabled={profile.isPending || name.trim().length < 2}>
        {profile.isPending ? 'Saving…' : 'Save profile'}
      </button>
    </form>
    <form className="portal-overview-panel stack" onSubmit={(event) => { event.preventDefault(); change.mutate(); }}>
      <h2>Change password</h2>
      <label className="field"><span className="label">Current password</span>
        <input type="password" autoComplete="current-password" value={currentPassword}
          onChange={(event) => setCurrent(event.target.value)} required /></label>
      <label className="field"><span className="label">New password</span>
        <input type="password" autoComplete="new-password" minLength={12} maxLength={256}
          value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
      <label className="field"><span className="label">Confirm new password</span>
        <input type="password" autoComplete="new-password" minLength={12} maxLength={256}
          value={confirm} onChange={(event) => setConfirm(event.target.value)} required /></label>
      {password && confirm && password !== confirm && <p className="err" role="alert">Passwords do not match.</p>}
      {change.error && <p className="err" role="alert">{(change.error as Error).message}</p>}
      <button className="primary" type="submit" disabled={change.isPending || password.length < 12 || password !== confirm}>
        {change.isPending ? 'Updating…' : 'Change password'}
      </button>
      <p className="muted">Changing your password signs out all active sessions.</p>
    </form>
  </section>;
}
