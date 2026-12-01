import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { requestConfirmation } from './ConfirmDialog.js';
import { ErrorPanel } from './ErrorPanel.js';

export function PortalAccountsPanel({ clientId }: { clientId: string }): ReactElement {
  const cache = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: api.session });
  const principal = session.data?.principal;
  const isOwner = principal?.kind === 'studio' && principal.role === 'owner';
  const accounts = useQuery({ queryKey: ['client-accounts', clientId], queryFn: () => api.clientAccounts(clientId), enabled: isOwner });
  const events = useQuery({ queryKey: ['audit-events', clientId], queryFn: () => api.auditEvents(clientId), enabled: isOwner });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState<{ path: string; expiresAt: string; deliveredByEmail: boolean } | undefined>();
  const refresh = (): void => {
    void cache.invalidateQueries({ queryKey: ['client-accounts', clientId] });
    void cache.invalidateQueries({ queryKey: ['audit-events', clientId] });
  };
  const create = useMutation({
    mutationFn: () => api.createClientAccount(clientId, { name, email }),
    onSuccess: (result) => {
      setName(''); setEmail(''); setInvite(result.invitation); refresh();
    },
  });
  const issue = useMutation({
    mutationFn: (accountId: string) => api.issueClientAccountInvitation(accountId),
    onSuccess: (result) => { setInvite(result.invitation); refresh(); },
  });
  const change = useMutation({
    mutationFn: (input: { id: string; status: 'active' | 'suspended' | 'disabled' }) =>
      api.updateClientAccount(input.id, input.status),
    onSuccess: refresh,
  });
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeClientSessions(id), onSuccess: refresh });

  if (!isOwner) return <></>;
  return <section className="card stack">
    <div className="row"><h3 className="card-title">Client accounts</h3>
      <span className="muted">Project access follows the client workspace.</span></div>
    {accounts.error && <ErrorPanel title="Could not load client accounts" error={accounts.error} />}
    {invite && <div className="access-invitation" role="status">
      <strong>One time {invite.deliveredByEmail ? 'email delivered' : 'invitation link'}</strong>
      <p>{invite.deliveredByEmail ? 'The invitation was sent to the account email.' : 'Share this link with the client.'}
        {' '}Expires {new Date(invite.expiresAt).toLocaleString()}.</p>
      <a href={`${location.origin}${invite.path}`}><code>{location.origin}{invite.path}</code></a>
      <button type="button" className="quiet" onClick={() => void navigator.clipboard?.writeText(`${location.origin}${invite.path}`)}>Copy link</button>
      <button type="button" className="quiet" onClick={() => setInvite(undefined)}>Dismiss</button>
    </div>}
    {accounts.data?.accounts.length === 0 && <p className="muted">No portal accounts yet.</p>}
    {accounts.data?.accounts.map((account) => <article className="row" key={account.id}
      style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
      <div style={{ flex: 1, minWidth: 180 }}><strong>{account.name}</strong>
        <div className="muted">{account.email} · {account.lastSignInAt
          ? `Last sign in ${new Date(account.lastSignInAt).toLocaleDateString()}` : 'No sign in yet'}</div>
      </div>
      <span className={`pill ${account.status === 'active' ? 'pass' : 'minor'}`}>{account.status}</span>
      {account.status === 'invited' && <button type="button" disabled={issue.isPending}
        onClick={() => issue.mutate(account.id)}>Resend setup link</button>}
      {account.status === 'active' && <button type="button" disabled={issue.isPending}
        onClick={() => issue.mutate(account.id)}>Reset password</button>}
      {account.status === 'active' && <button type="button" className="quiet" disabled={revoke.isPending}
        onClick={async () => {
          if (await requestConfirmation({ title: `Sign out ${account.name} everywhere?`,
            message: 'All active sessions for this account will be revoked.', confirmLabel: 'Revoke sessions' })) {
            revoke.mutate(account.id);
          }
        }}>Revoke sessions</button>}
      {(account.status === 'active' || account.status === 'suspended') && <button type="button"
        className={account.status === 'active' ? 'quiet' : 'primary'} disabled={change.isPending}
        onClick={async () => {
          const next = account.status === 'active' ? 'suspended' : 'active';
          if (await requestConfirmation({ title: `${next === 'active' ? 'Reactivate' : 'Suspend'} ${account.name}?`,
            message: next === 'active' ? 'This account can sign in again.' : 'Current sessions will stop working immediately.',
            confirmLabel: next === 'active' ? 'Reactivate account' : 'Suspend account' })) {
            change.mutate({ id: account.id, status: next });
          }
        }}>{account.status === 'active' ? 'Suspend' : 'Reactivate'}</button>}
    </article>)}
    {(create.error || issue.error || change.error || revoke.error) &&
      <p className="err" role="alert">{((create.error || issue.error || change.error || revoke.error) as Error).message}</p>}
    <form className="row" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
      <label className="field"><span className="label">Name</span>
        <input value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={120} /></label>
      <label className="field"><span className="label">Email</span>
        <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} /></label>
      <button className="primary" type="submit" disabled={create.isPending || !name.trim() || !email.trim()}>
        {create.isPending ? 'Creating…' : 'Create account'}
      </button>
    </form>
    <h4>Recent activity</h4>
    {events.isPending ? <p className="muted">Loading activity…</p> : events.error
      ? <ErrorPanel title="Could not load account activity" error={events.error} />
      : !events.data?.events.length ? <p className="muted">No security activity recorded yet.</p>
        : <ul className="stack">{events.data.events.slice(0, 8).map((event) => <li key={event.id}>
          <span>{event.action.replaceAll('.', ' ')}</span> · <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time>
        </li>)}</ul>}
  </section>;
}
