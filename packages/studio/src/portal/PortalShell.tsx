import { useEffect, useId, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Menu, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { api, type Client } from '../api.js';
import BrandHubSection from './sections/BrandHub.js';
import DocumentsSection from './sections/Documents.js';
import DeliverablesSection from './sections/Deliverables.js';
import TimelineSection from './sections/Timeline.js';
import MilestonesSection from './sections/Milestones.js';
import FeedbackSection from './sections/Feedback.js';
import FilesSection from './sections/Files.js';
import InvoicesSection from './sections/Invoices.js';
import MessagesSection from './sections/Messages.js';
import ClientOverview from './Overview.js';
import ProjectsSection from './sections/Projects.js';
import MeetingsSection from './sections/Meetings.js';
import AccountSection from './sections/Account.js';

/**
 * The portal's own shell — a numbered rail, eight sections, one client.
 *
 * Deliberately not routed through the studio's hash router: a client's
 * session is one visit at a time, not something worth deep-linking into a
 * specific tab, and keeping the active section as local state is the whole
 * mechanism this needs.
 */

interface Section { id: string; label: string; render: (props: {
  client: Client; canWrite: boolean; user?: { name: string; email: string } | undefined; open: (section: string) => void;
}) => ReactElement }

const SECTIONS: Section[] = [
  { id: 'overview', label: 'Overview', render: (p) => <ClientOverview {...p} /> },
  { id: 'projects', label: 'Projects', render: (p) => <ProjectsSection {...p} /> },
  { id: 'documents', label: 'Documents', render: (p) => <DocumentsSection {...p} /> },
  { id: 'deliverables', label: 'Deliverables', render: (p) => <DeliverablesSection {...p} /> },
  { id: 'timeline', label: 'Timeline', render: (p) => <TimelineSection {...p} /> },
  { id: 'milestones', label: 'Milestones', render: (p) => <MilestonesSection {...p} /> },
  { id: 'feedback', label: 'Feedback', render: (p) => <FeedbackSection {...p} /> },
  { id: 'files', label: 'Files & Assets', render: (p) => <FilesSection {...p} /> },
  { id: 'invoices', label: 'Invoices', render: (p) => <InvoicesSection {...p} /> },
  { id: 'messages', label: 'Messages', render: (p) => <MessagesSection {...p} /> },
  { id: 'meetings', label: 'Meetings', render: (p) => <MeetingsSection {...p} /> },
  { id: 'account', label: 'Profile & Security', render: (p) => <AccountSection user={p.user} /> },
];

/** The one section that exists only for a client who has it. */
const BRAND_HUB: Section = {
  id: 'brand-hub', label: 'Brand Hub', render: (p) => <BrandHubSection key={p.client.id} {...p} />,
};

export function PortalShell({ client, role }: { client: Client; role: string }): ReactElement {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: api.session, retry: false });
  const [active, setActive] = useState(SECTIONS[0]?.id ?? 'overview');
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const menuId = useId();
  // Asked once, here: the server says `enabled: false` unless the hub is
  // active, so a client without one never sees the room at all.
  const hub = useQuery({ queryKey: ['brand-hub', client.id], queryFn: () => api.brandHub(client.id) });
  const sections = hub.data?.enabled ? [...SECTIONS, BRAND_HUB] : SECTIONS;
  const index = sections.findIndex((s) => s.id === active);
  const section = sections[index] ?? sections[0];
  useEffect(() => {
    document.title = `${client.name} · ${section?.label ?? 'Client Portal'}`;
  }, [client.name, section?.label]);
  // `limited` never reaches this shell in practice (its links open the file
  // library directly), but the check costs nothing and keeps every section's
  // write controls honest about what the session in front of it can do.
  const canWrite = role === 'editor' || role === 'brand_manager' || role === 'owner';
  const signOut = useMutation({
    mutationFn: api.signOut,
    onSuccess: async () => { await queryClient.clear(); location.hash = '#/'; },
  });

  return (
    <div className={`portal${section?.id === 'brand-hub' ? ' portal-brand-workspace' : ''}${collapsed ? ' portal-collapsed' : ''}`}>
      <a className="skip-link" href="#portal-main">Skip to main content</a>
      <aside className="portal-sidebar">
        <div className="portal-sidebar-head">
          <div className="portal-identity">
            <p className="wordmark" style={{ marginBottom: 4 }}>Client Portal</p>
            <p className="muted portal-tagline" style={{ fontSize: 13, margin: 0 }}>
              Your project. Our process.<br />Always in sync.
            </p>
          </div>
          <button type="button" className="portal-collapse" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!collapsed} onClick={() => setCollapsed((value) => !value)}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
          <button
            type="button"
            className="portal-nav-toggle"
            aria-expanded={navOpen}
            aria-controls={menuId}
            onClick={() => setNavOpen((value) => !value)}
          >
            <Menu size={16} aria-hidden="true" />
            {section?.label ?? 'Menu'}
            <ChevronDown className={navOpen ? 'open' : undefined} size={15} aria-hidden="true" />
          </button>
        </div>

        <div id={menuId} className={`portal-sidebar-menu${navOpen ? ' open' : ''}`}>
          <nav className="portal-nav" aria-label="Portal sections">
            {sections.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className="portal-nav-item"
                title={s.label}
                aria-label={s.label}
                aria-current={s.id === active ? 'page' : undefined}
                onClick={() => { setActive(s.id); setNavOpen(false); }}
              >
                <span className="portal-nav-index">{String(i + 1).padStart(2, '0')}</span>
                <span className="portal-nav-label">{s.label}</span>
              </button>
            ))}
          </nav>

          <div className="portal-help">
            <strong>Need help?</strong>
            <p className="muted" style={{ margin: '4px 0 0' }}>Contact your project manager anytime.</p>
            <button type="button" className="quiet" style={{ marginTop: 12 }} disabled={signOut.isPending}
              onClick={() => signOut.mutate()}>{signOut.isPending ? 'Signing out…' : 'Sign out'}</button>
          </div>
        </div>
      </aside>

      <main id="portal-main" className="portal-main" tabIndex={-1}>
        <div className="portal-topline muted">
          <span>{client.name}</span>
          <span aria-hidden="true">·</span>
          <span>CLIENT PORTAL</span>
          <span aria-hidden="true">·</span>
          <span className="mono">{String(index + 1).padStart(2, '0')}</span>
        </div>

        {section?.render({ client, canWrite, ...(session.data?.user ? { user: session.data.user } : {}),
          open: (id) => { setActive(id); setNavOpen(false); } })}
      </main>
    </div>
  );
}
