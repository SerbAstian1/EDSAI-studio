import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { ErrorPanel } from '../components/ErrorPanel.js';
import ProjectMenu from '../components/ProjectMenu.js';

/**
 * Every project, across every client.
 *
 * A project already exists as a record — created from a client's own page,
 * where it belongs to someone — this is just the studio-wide list of them,
 * for the moment a person wants to see what is in flight without opening each
 * client in turn.
 */

const PHASE_TONE: Record<string, string> = {
  discovery: 'minor', strategy: 'minor', identity: 'minor',
  handoff: 'pass', complete: 'pass',
};

export default function Projects(): ReactElement {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const clients = useQuery({ queryKey: ['clients'], queryFn: api.clients });
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: api.tasks });

  if (projects.isPending || clients.isPending || tasks.isPending) return <p className="muted">Loading projects…</p>;
  if (projects.error || clients.error || tasks.error) {
    return (
      <ErrorPanel
        title={projects.error ? 'Could not load projects' : clients.error ? 'Could not load clients' : 'Could not load tasks'}
        error={projects.error ?? clients.error ?? tasks.error}
        onRetry={() => {
          void projects.refetch();
          void clients.refetch();
          void tasks.refetch();
        }}
      />
    );
  }

  const clientName = new Map(clients.data.map((client) => [client.id, client.name]));
  const taskCount = new Map<string, { open: number; total: number }>();
  for (const task of tasks.data) {
    const count = taskCount.get(task.projectId) ?? { open: 0, total: 0 };
    count.total += 1;
    if (task.status !== 'done') count.open += 1;
    taskCount.set(task.projectId, count);
  }

  return (
    <section className="stack">
      <div className="row">
        <h2>Projects</h2>
        <span className="muted mono">{projects.data.length}</span>
      </div>

      {projects.data.length === 0 ? (
        <div className="empty">
          <p className="editorial">No project yet.</p>
          <p>
            A project belongs to a client — open one from <a href="#/clients">Clients</a> and
            add its first project there.
          </p>
        </div>
      ) : (
        <table className="stacky">
          <thead>
            <tr><th>Project</th><th>Client</th><th>Kind</th><th>Phase</th><th>Deadline</th><th>Tasks</th><th>Figma</th><th /></tr>
          </thead>
          <tbody>
            {projects.data.map((project) => (
              <tr key={project.id}>
                <td data-label="Project"><strong>{project.name}</strong></td>
                <td data-label="Client">
                  <a href={`#/clients/${project.clientId}`}>
                    {clientName.get(project.clientId) ?? project.clientId}
                  </a>
                </td>
                <td className="muted" data-label="Kind">{project.kind}</td>
                <td data-label="Phase"><span className={`pill ${PHASE_TONE[project.phase] ?? 'minor'}`}>{project.phase}</span></td>
                <td className="muted" data-label="Deadline">{project.deadline ?? '—'}</td>
                <td data-label="Tasks"><a href="#/tasks">{taskCount.get(project.id)?.open ?? 0} open</a><span className="muted"> · {taskCount.get(project.id)?.total ?? 0} total</span></td>
                <td data-label="Figma">
                  {project.figmaUrl
                    ? <a href={project.figmaUrl} target="_blank" rel="noreferrer">Open ↗</a>
                    : <span className="muted">—</span>}
                </td>
                <td className="actions"><ProjectMenu project={project} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
