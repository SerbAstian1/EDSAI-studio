import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { api } from '../api.js';
import { LoadingOverlay } from '../components/LoadingOverlay.js';
import { ErrorPanel } from '../components/ErrorPanel.js';
import { PortalShell } from './PortalShell.js';

export default function ClientWorkspaceApp(): ReactElement {
  const session = useQuery({ queryKey: ['session'], queryFn: api.session, retry: false });
  const principal = session.data?.principal;
  const clientId = principal?.kind === 'portal' ? principal.clientId : undefined;
  const workspace = useQuery({ queryKey: ['client', clientId], queryFn: () => api.client(clientId!), enabled: Boolean(clientId) });
  if (session.isPending) return <LoadingOverlay label="Opening your workspace…" />;
  if (session.error || !clientId) return <div className="portal-entry"><div className="portal-entry-card">
    <p className="editorial">Sign in to your client workspace.</p>
    <a href="#/">Return to sign in</a>
  </div></div>;
  if (workspace.isPending) return <LoadingOverlay label="Loading your workspace…" />;
  if (workspace.error || !workspace.data) return <div className="content">
    <ErrorPanel title="Could not load your workspace" error={workspace.error ?? new Error('Workspace unavailable')} />
  </div>;
  return <PortalShell client={workspace.data.client} role={principal?.kind === 'portal' ? principal.role : 'viewer'} />;
}
