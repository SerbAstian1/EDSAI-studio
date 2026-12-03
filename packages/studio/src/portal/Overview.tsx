import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { api, type Client } from '../api.js';

export default function ClientOverview({ client, userName, open }: {
  client: Client; userName?: string; open: (section: string) => void;
}): ReactElement {
  const projects = useQuery({ queryKey: ['portal-projects', client.id], queryFn: api.projects });
  const events = useQuery({ queryKey: ['client-events', client.id], queryFn: () => api.clientEvents(client.id) });
  const milestones = useQuery({ queryKey: ['milestones', client.id], queryFn: () => api.milestones(client.id) });
  const deliverables = useQuery({ queryKey: ['deliverables', client.id], queryFn: () => api.deliverables(client.id) });
  const messages = useQuery({ queryKey: ['messages', client.id], queryFn: () => api.messages(client.id) });
  const clientProjects = (projects.data ?? []).filter((project) => project.clientId === client.id);
  const activeProjects = clientProjects.filter((project) => project.phase !== 'complete');
  const upcoming = (events.data ?? []).filter((event) => event.date >= new Date().toISOString().slice(0, 10)
    && event.kind !== 'internal').slice(0, 2);
  const recentMessages = (messages.data ?? []).slice(-3).reverse();
  const shared = (deliverables.data ?? []).filter((item) => item.status === 'delivered').slice(-3).reverse();
  const hasLoadError = [projects, events, milestones, deliverables, messages].some((query) => query.isError);
  const retryFailed = (): void => {
    if (projects.isError) void projects.refetch();
    if (events.isError) void events.refetch();
    if (milestones.isError) void milestones.refetch();
    if (deliverables.isError) void deliverables.refetch();
    if (messages.isError) void messages.refetch();
  };

  return <section className="portal-page portal-overview">
    <header className="portal-page-heading">
      <p className="portal-eyebrow">{client.name} · BRAND WORKSPACE</p>
      <h1>Welcome{userName ? `, ${userName.split(' ')[0]}` : ''}.</h1>
      <p>Your projects, shared work, and next milestones in one place.</p>
    </header>
    {hasLoadError && <div className="portal-load-warning" role="alert"><span>Some workspace details did not load. You can retry without leaving this page.</span><button type="button" onClick={retryFailed}>Retry failed sections</button></div>}
    <section className="portal-overview-grid" aria-label="Workspace summary">
      <article className="portal-overview-card"><span className="label">Active projects</span>
        <strong>{projects.data ? activeProjects.length : '—'}</strong><button type="button" onClick={() => open('projects')}>View projects</button></article>
      <article className="portal-overview-card"><span className="label">Open milestones</span>
        <strong>{milestones.data ? milestones.data.filter((item) => item.status !== 'completed').length : '—'}</strong>
        <button type="button" onClick={() => open('milestones')}>View timeline</button></article>
      <article className="portal-overview-card"><span className="label">Shared deliverables</span>
        <strong>{deliverables.data ? deliverables.data.filter((item) => item.status === 'delivered').length : '—'}</strong>
        <button type="button" onClick={() => open('deliverables')}>View deliverables</button></article>
    </section>
    <div className="portal-overview-columns">
      <section className="portal-overview-panel"><div className="row"><h2>Projects</h2>
        <button type="button" className="quiet" onClick={() => open('projects')}>All projects</button></div>
        {projects.isPending ? <p className="muted" role="status">Loading projects…</p> : projects.isError && !projects.data ? <p className="err">Projects could not be loaded.</p> : clientProjects.length === 0
          ? <p className="muted">Your studio team will add project details here.</p>
          : clientProjects.slice(0, 3).map((project) => <article key={project.id} className="portal-project-mini">
            <div><strong>{project.name}</strong><span>{project.phase.replaceAll('-', ' ')}</span></div>
            <progress max={6} value={['discovery', 'strategy', 'identity', 'applications', 'guidelines', 'handoff', 'complete'].indexOf(project.phase)} />
          </article>)}
      </section>
      <section className="portal-overview-panel"><div className="row"><h2>Coming up</h2>
        <button type="button" className="quiet" onClick={() => open('meetings')}>Meetings</button></div>
        {events.isPending ? <p className="muted" role="status">Loading schedule…</p> : events.isError && !events.data ? <p className="err">Your schedule could not be loaded.</p> : upcoming.length === 0
          ? <p className="muted">No upcoming meetings or reviews scheduled.</p>
          : upcoming.map((event) => <article className="portal-upcoming" key={event.id}>
            <time dateTime={event.date}>{new Date(`${event.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time>
            <div><strong>{event.title}</strong><span>{event.startTime ?? ''}{event.location ? ` · ${event.location}` : ''}</span></div>
          </article>)}
      </section>
      <section className="portal-overview-panel"><div className="row"><h2>Recent updates</h2>
        <button type="button" className="quiet" onClick={() => open('messages')}>Open messages</button></div>
        {messages.isPending ? <p className="muted" role="status">Loading updates…</p> : messages.isError && !messages.data ? <p className="err">Updates could not be loaded.</p> : recentMessages.length === 0
          ? <p className="muted">Updates from your studio team will appear here.</p>
          : recentMessages.map((message) => <article className="portal-update" key={message.id}>
            <strong>{message.authorName}</strong><p>{message.body}</p>
            <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleDateString()}</time>
          </article>)}
      </section>
      <section className="portal-overview-panel"><div className="row"><h2>Recently shared</h2>
        <button type="button" className="quiet" onClick={() => open('deliverables')}>All deliverables</button></div>
        {deliverables.isPending ? <p className="muted" role="status">Loading deliverables…</p> : deliverables.isError && !deliverables.data ? <p className="err">Shared files could not be loaded.</p> : shared.length === 0
          ? <p className="muted">Shared files and deliverables will appear here.</p>
          : shared.map((item) => <article className="portal-update" key={item.id}>
            <strong>{item.title}</strong><p>{item.description ?? item.kind}</p>
            {item.deliveredAt && <time dateTime={item.deliveredAt}>{new Date(item.deliveredAt).toLocaleDateString()}</time>}
          </article>)}
      </section>
    </div>
  </section>;
}
