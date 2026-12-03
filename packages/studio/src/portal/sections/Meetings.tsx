import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { api, type Client } from '../../api.js';
import { ErrorPanel } from '../../components/ErrorPanel.js';

export default function MeetingsSection({ client }: { client: Client }): ReactElement {
  const schedule = useQuery({ queryKey: ['client-events', client.id], queryFn: () => api.clientEvents(client.id) });
  const meetings = (schedule.data ?? []).filter((event) => event.kind === 'meeting' || event.kind === 'review')
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''));
  if (schedule.isPending) return <p className="muted" role="status">Loading your schedule…</p>;
  if (schedule.error) return <section className="portal-page"><header className="portal-page-heading"><p className="portal-eyebrow">COMMUNICATION</p><h1>Meetings</h1></header>
    <ErrorPanel title="Could not load your schedule" error={schedule.error} onRetry={() => { void schedule.refetch(); }} /></section>;
  return <section className="portal-page"><header className="portal-page-heading">
    <p className="portal-eyebrow">COMMUNICATION</p><h1>Meetings</h1>
    <p>Reviews and meetings your studio team has scheduled with you.</p></header>
    {meetings.length ? meetings.map((event) => <article className="portal-overview-panel" key={event.id}>
      <div className="portal-upcoming"><time dateTime={event.date}>{new Date(`${event.date}T12:00:00`).toLocaleDateString(undefined,
        { weekday: 'short', month: 'long', day: 'numeric' })}</time>
        <div><strong>{event.title}</strong><span>{event.startTime ?? ''}{event.endTime ? `–${event.endTime}` : ''}
          {event.location ? ` · ${event.location}` : ''}</span></div></div>
      {event.notes && <p>{event.notes}</p>}
      {event.url && <a href={event.url} target="_blank" rel="noreferrer">Join meeting ↗</a>}
    </article>) : <div className="portal-overview-panel"><p>No meetings are scheduled yet.</p></div>}
  </section>;
}
