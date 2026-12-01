import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ExternalLink, Trash2 } from 'lucide-react';
import { api, type ApiError, type Client } from '../api.js';
import { requestConfirmation } from '../components/ConfirmDialog.js';
import { ErrorPanel } from '../components/ErrorPanel.js';
import OverflowMenu from '../components/OverflowMenu.js';
import { ClientIdentity } from '../components/ClientIdentity.js';
import { go } from '../components/actions.js';

/**
 * Clients.
 *
 * The record everything else in the studio hangs from: a project belongs to a
 * client, a run belongs to a project, and a portal is published for a client.
 * Before this, a run carried a project id with nothing behind it.
 */

const STATUS_TONE: Record<Client['status'], string> = {
  prospect: 'minor', active: 'pass', dormant: 'minor', archived: 'minor',
};

export default function Clients(): ReactElement {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: api.session });
  const principal = session.data?.principal;
  const isOwner = principal?.kind === 'studio' && principal.role === 'owner';
  const requests = useQuery({ queryKey: ['access-requests'], queryFn: api.accessRequests, enabled: isOwner });
  const [invitation, setInvitation] = useState<{ email: string; token: string; path: string;
    expiresAt: string; deliveredByEmail: boolean } | undefined>();
  const decide = useMutation({
    mutationFn: (input: { id: string; decision: 'approve' | 'reject' }) =>
      api.decideAccessRequest(input.id, input.decision),
    onSuccess: (result, input) => {
      void queryClient.invalidateQueries({ queryKey: ['access-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['clients'] });
      if (result.invitation) {
        const request = requests.data?.requests.find((item) => item.id === input.id);
        setInvitation({ email: request?.email ?? '', ...result.invitation });
      }
    },
  });
  const { data: clients, isPending, error, refetch } = useQuery({
    queryKey: ['clients'], queryFn: api.clients,
  });

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');

  const create = useMutation({
    mutationFn: () => api.createClient({ name, ...(industry ? { industry } : {}) }),
    onSuccess: (client) => {
      void queryClient.invalidateQueries({ queryKey: ['clients'] });
      // Straight to the record just created, not back to the list it now
      // sits in — everything that makes it useful (a contact, a project, a
      // run) happens on its own page, not by finding the new row and
      // clicking in a second time.
      location.hash = `#/clients/${client.id}`;
    },
  });

  const invalidate = (): void => { void queryClient.invalidateQueries({ queryKey: ['clients'] }); };
  const setStatus = useMutation({
    mutationFn: (input: { id: string; status: Client['status'] }) =>
      api.updateClient(input.id, { status: input.status }),
    onSuccess: invalidate,
  });
  // A refusal is shown on the row it belongs to, not in a dialog: a client
  // with work under it stays, and the reasons say what is still there.
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteClient(id),
    onSuccess: invalidate,
  });
  const [refused, setRefused] = useState<{ id: string; message: string } | undefined>(undefined);

  if (isPending) return <p className="muted">Loading clients…</p>;
  if (error) {
    return <ErrorPanel title="Could not load clients" error={error} onRetry={() => { void refetch(); }} />;
  }

  const onDelete = (client: Client): void => {
    void requestConfirmation({
      title: `Delete ${client.name}?`,
      message: 'This cannot be undone. Remove the client’s contacts and projects first.',
      confirmLabel: 'Delete client',
    }).then((confirmed) => {
      if (!confirmed) return;
      setRefused(undefined);
      remove.mutate(client.id, {
        onError: (e) => setRefused({ id: client.id, message: (e as ApiError).message }),
      });
    });
  };

  return (
    <section className="stack">
      {isOwner && <section className="card stack" aria-labelledby="access-requests-title">
        <div className="row"><h3 id="access-requests-title">Client access requests</h3>
          <span className="pill minor">{requests.data?.requests.filter((item) => item.status === 'pending').length ?? 0} pending</span>
          <button className="quiet" style={{ marginLeft: 'auto' }} onClick={() => void requests.refetch()}>Refresh</button>
        </div>
        {requests.error && <ErrorPanel title="Could not load access requests" error={requests.error} onRetry={() => { void requests.refetch(); }} />}
        {invitation && <div className="access-invitation" role="status">
          <strong>Account setup invitation for {invitation.email}</strong>
          <p>{invitation.deliveredByEmail ? 'The client was emailed this setup link.' : 'Share this setup link directly.'}
            {' '}It expires {new Date(invitation.expiresAt).toLocaleDateString()} and can be used once.</p>
          <a href={`${location.origin}${invitation.path}`}><code>{`${location.origin}${invitation.path}`}</code></a>
          <button className="quiet" onClick={() => void navigator.clipboard?.writeText(`${location.origin}${invitation.path}`)}>Copy link</button>
          <button className="quiet" onClick={() => setInvitation(undefined)}>Dismiss</button>
        </div>}
        {requests.isPending ? <p className="muted">Loading requests…</p>
          : requests.data?.requests.filter((item) => item.status === 'pending').length === 0
            ? <p className="muted">No pending requests.</p>
            : requests.data?.requests.filter((item) => item.status === 'pending').map((item) => (
              <article className="row" key={item.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <div style={{ flex: 1 }}><strong>{item.name}</strong> · {item.company}
                  <div className="muted">{item.email}{item.phone ? ` · ${item.phone}` : ''} · {new Date(item.createdAt).toLocaleDateString()}</div>
                </div>
                <button className="primary" disabled={decide.isPending} onClick={async () => {
                  const confirmed = await requestConfirmation({ title: `Approve ${item.name}?`,
                    message: `This creates an active client workspace for ${item.company} and generates a single use invitation link.`,
                    confirmLabel: 'Approve and invite' });
                  if (confirmed) decide.mutate({ id: item.id, decision: 'approve' });
                }}>Approve</button>
                <button className="quiet" disabled={decide.isPending} onClick={async () => {
                  const confirmed = await requestConfirmation({ title: `Reject ${item.name}?`,
                    message: 'This request will be closed and no client account will be created.', confirmLabel: 'Reject request' });
                  if (confirmed) decide.mutate({ id: item.id, decision: 'reject' });
                }}>Reject</button>
              </article>
            ))}
        {decide.error && <p className="err" role="alert">{(decide.error as Error).message}</p>}
      </section>}
      <div className="row">
        <h2>Clients</h2>
        <span className="muted mono">{clients.length}</span>
        <button className="primary" style={{ marginLeft: 'auto' }}
                onClick={() => setAdding((open) => !open)}>
          {adding ? 'Cancel' : 'New client'}
        </button>
      </div>

      {adding && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="stack">
            <label className="field">
              <span className="label">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            </label>
            <label className="field">
              <span className="label">Industry</span>
              <input value={industry} onChange={(e) => setIndustry(e.target.value)} />
            </label>
            {create.error && <p className="err">{(create.error as Error).message}</p>}
            <div className="row">
              <button className="primary" type="submit" disabled={!name.trim() || create.isPending}>
                {create.isPending ? 'Creating…' : 'Create client'}
              </button>
            </div>
          </div>
        </form>
      )}

      {clients.length === 0 && !adding ? (
        <div className="empty">
          <p className="editorial">Your studio starts here.</p>
          <p>
            Create your first client and begin building their brand system. Everything else —
            projects, runs, brands, portals — hangs from this record.
          </p>
          <button className="primary" onClick={() => setAdding(true)}>New client</button>
        </div>
      ) : (
        <table className="stacky">
          <thead>
            <tr><th>Client</th><th>Industry</th><th>Projects</th><th>Contacts</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {clients.map((client) => (
              <tr key={client.id}>
                <td data-label="Client">
                  <a href={`#/clients/${client.id}`}>
                    <ClientIdentity size="sm" client={client} />
                  </a>
                  {refused?.id === client.id && (
                    <div className="err" style={{ fontSize: 13, marginTop: 4 }}>{refused.message}</div>
                  )}
                </td>
                <td className="muted" data-label="Industry">{client.industry ?? '—'}</td>
                <td className="mono" data-label="Projects">{client.projects ?? 0}</td>
                <td className="mono" data-label="Contacts">{client.contacts ?? 0}</td>
                <td data-label="Status"><span className={`pill ${STATUS_TONE[client.status]}`}>{client.status}</span></td>
                <td className="actions">
                  <OverflowMenu label={`Actions for ${client.name}`} items={[
                    { label: 'Open', icon: ExternalLink, onSelect: () => go(`#/clients/${client.id}`) },
                    client.status === 'archived'
                      ? { label: 'Reactivate', icon: ArchiveRestore, disabled: setStatus.isPending,
                          onSelect: () => setStatus.mutate({ id: client.id, status: 'active' }) }
                      : { label: 'Archive', icon: Archive, disabled: setStatus.isPending,
                          onSelect: () => setStatus.mutate({ id: client.id, status: 'archived' }) },
                    { label: 'Delete', icon: Trash2, danger: true, disabled: remove.isPending,
                      onSelect: () => onDelete(client) },
                  ]} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
