import { useState, type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Client } from '../../api.js';

export default function ProjectsSection({ client }: { client: Client }): ReactElement {
  const [selected, setSelected] = useState<string>();
  const projects = useQuery({ queryKey: ['portal-projects', client.id], queryFn: api.projects });
  const milestones = useQuery({ queryKey: ['milestones', client.id], queryFn: () => api.milestones(client.id) });
  const deliverables = useQuery({ queryKey: ['deliverables', client.id], queryFn: () => api.deliverables(client.id) });
  const ownProjects = (projects.data ?? []).filter((project) => project.clientId === client.id);
  const project = ownProjects.find((item) => item.id === selected);
  const projectMilestones = (milestones.data ?? []).filter((item) => item.projectId === selected);
  const projectDeliverables = (deliverables.data ?? []).filter((item) => item.projectId === selected);
  if (projects.isPending) return <p className="muted">Loading projects…</p>;
  if (projects.error) return <p className="err" role="alert">Could not load your projects.</p>;
  if (project) return <section className="portal-page">
    <button type="button" className="quiet" onClick={() => setSelected(undefined)}>← All projects</button>
    <header className="portal-page-heading"><p className="portal-eyebrow">PROJECT WORKSPACE</p>
      <h1>{project.name}</h1><p>{project.kind.replaceAll('-', ' ')} · {project.phase.replaceAll('-', ' ')}</p></header>
    <section className="portal-overview-panel"><h2>Progress</h2>
      <progress max={6} value={['discovery', 'strategy', 'identity', 'applications', 'guidelines', 'handoff', 'complete'].indexOf(project.phase)} />
      <p>{project.notes || 'Your studio team will share project notes and milestones here.'}</p>
      {project.deadline && <p><strong>Target date:</strong> {new Date(`${project.deadline}T12:00:00`).toLocaleDateString()}</p>}
      {project.figmaUrl && <a href={project.figmaUrl} target="_blank" rel="noreferrer">Open shared Figma file ↗</a>}
    </section>
    <section className="portal-overview-panel"><h2>Milestones</h2>
      {projectMilestones.length ? projectMilestones.map((item) => <article className="portal-upcoming" key={item.id}>
        <span className={`pill ${item.status === 'completed' ? 'pass' : 'minor'}`}>{item.status}</span>
        <div><strong>{item.title}</strong><span>{item.dueDate ? new Date(`${item.dueDate}T12:00:00`).toLocaleDateString() : 'Date to be confirmed'}</span></div>
      </article>) : <p className="muted">No project milestones have been added yet.</p>}
    </section>
    <section className="portal-overview-panel"><h2>Deliverables</h2>
      {projectDeliverables.length ? projectDeliverables.map((item) => <article className="portal-update" key={item.id}>
        <strong>{item.title}</strong><p>{item.description ?? item.kind}</p><span className="pill minor">{item.status}</span>
      </article>) : <p className="muted">No deliverables have been shared for this project yet.</p>}
    </section>
  </section>;
  return <section className="portal-page">
    <header className="portal-page-heading"><p className="portal-eyebrow">WORKSPACE</p><h1>Projects</h1>
      <p>Project scope, progress, milestones, and shared outcomes.</p></header>
    {ownProjects.length ? ownProjects.map((item) => {
      const index = ['discovery', 'strategy', 'identity', 'applications', 'guidelines', 'handoff', 'complete'].indexOf(item.phase);
      return <button type="button" className="portal-project-card" key={item.id} onClick={() => setSelected(item.id)}>
        <div><span className="portal-eyebrow">{item.kind.replaceAll('-', ' ')}</span><h2>{item.name}</h2>
          <p>{item.phase.replaceAll('-', ' ')}{item.deadline ? ` · target ${new Date(`${item.deadline}T12:00:00`).toLocaleDateString()}` : ''}</p></div>
        <progress max={6} value={index} />
      </button>;
    }) : <div className="portal-overview-panel"><p>Your studio team will add projects here when work begins.</p></div>}
  </section>;
}
