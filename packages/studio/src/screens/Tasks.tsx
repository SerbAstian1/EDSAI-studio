import { useMemo, useState, type FormEvent, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, CircleDot, ListTodo, Plus, Search, Trash2 } from 'lucide-react';
import { api, type Task } from '../api.js';
import { ErrorPanel } from '../components/ErrorPanel.js';
import { requestConfirmation } from '../components/ConfirmDialog.js';
import { StudioOnly } from '../viewMode.js';

type Filter = 'open' | 'all' | 'done' | 'overdue';
const STATUS_LABEL: Record<Task['status'], string> = {
  todo: 'To do', 'in-progress': 'In progress', done: 'Done',
};
const PRIORITY_LABEL: Record<Task['priority'], string> = {
  low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent',
};

export default function Tasks(): ReactElement {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Task['priority']>('normal');
  const [assignee, setAssignee] = useState('');
  const [dueDate, setDueDate] = useState('');

  const tasks = useQuery({ queryKey: ['tasks'], queryFn: api.tasks });
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const clients = useQuery({ queryKey: ['clients'], queryFn: api.clients });
  const projectById = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p])), [projects.data]);
  const clientById = useMemo(() => new Map((clients.data ?? []).map((c) => [c.id, c.name])), [clients.data]);
  const today = new Date().toISOString().slice(0, 10);
  const visible = useMemo(() => (tasks.data ?? []).filter((task) => {
    const overdue = task.status !== 'done' && Boolean(task.dueDate && task.dueDate < today);
    const matchesFilter = filter === 'all' || (filter === 'open' && task.status !== 'done')
      || (filter === 'done' && task.status === 'done') || (filter === 'overdue' && overdue);
    const project = projectById.get(task.projectId);
    const needle = search.trim().toLowerCase();
    return matchesFilter && (!needle || [task.title, task.description, task.assignee,
      project?.name, clientById.get(task.clientId)].some((value) => value?.toLowerCase().includes(needle)));
  }), [tasks.data, filter, today, search, projectById, clientById]);

  const refresh = (): void => { void queryClient.invalidateQueries({ queryKey: ['tasks'] }); };
  const create = useMutation({
    mutationFn: () => api.createTask({ projectId, title: title.trim(), priority,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(assignee.trim() ? { assignee: assignee.trim() } : {}), ...(dueDate ? { dueDate } : {}) }),
    onSuccess: () => { setTitle(''); setDescription(''); setAssignee(''); setDueDate(''); setAdding(false); refresh(); },
  });
  const update = useMutation({ mutationFn: ({ id, data }: { id: string; data: Partial<Task> }) => api.updateTask(id, data), onSuccess: refresh });
  const remove = useMutation({ mutationFn: api.deleteTask, onSuccess: refresh });
  const submit = (event: FormEvent): void => { event.preventDefault(); create.mutate(); };

  const count = (which: Filter): number => (tasks.data ?? []).filter((task) => {
    if (which === 'all') return true;
    if (which === 'open') return task.status !== 'done';
    if (which === 'done') return task.status === 'done';
    return task.status !== 'done' && Boolean(task.dueDate && task.dueDate < today);
  }).length;

  return (
    <StudioOnly>
      <section className="stack tasks-screen">
        <div className="tasks-heading">
          <div><p className="eyebrow">WORKFLOW</p><h1 className="page-title">Tasks</h1>
            <p className="muted">Keep the next action clear across every project.</p></div>
          <button type="button" className="primary tasks-add" onClick={() => setAdding((value) => !value)}>
            <Plus size={16} aria-hidden="true" /> {adding ? 'Close' : 'New task'}
          </button>
        </div>

        <div className="tasks-summary">
          <article><span><ListTodo size={16} /> Open</span><strong>{count('open')}</strong></article>
          <article><span><CalendarClock size={16} /> Overdue</span><strong className={count('overdue') ? 'task-overdue' : ''}>{count('overdue')}</strong></article>
          <article><span><CheckCircle2 size={16} /> Completed</span><strong>{count('done')}</strong></article>
        </div>

        {adding && <form className="card task-form" onSubmit={submit}>
          <div className="task-form-heading"><strong>Create a task</strong><span className="muted">Every task belongs to a project.</span></div>
          <label className="field"><span className="label">Task name</span>
            <input autoFocus required maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Prepare first concept review" />
          </label>
          <label className="field"><span className="label">Project</span>
            <select required value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Select a project</option>
              {(projects.data ?? []).map((project) => <option key={project.id} value={project.id}>{project.name} · {clientById.get(project.clientId) ?? 'Client'}</option>)}
            </select>
          </label>
          <label className="field"><span className="label">Description</span>
            <textarea rows={2} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Add context or a handoff note" />
          </label>
          <div className="task-form-fields">
            <label className="field"><span className="label">Priority</span><select value={priority} onChange={(event) => setPriority(event.target.value as Task['priority'])}>
              {(['low', 'normal', 'high', 'urgent'] as const).map((value) => <option key={value} value={value}>{PRIORITY_LABEL[value]}</option>)}
            </select></label>
            <label className="field"><span className="label">Assignee</span><input maxLength={160} value={assignee} onChange={(event) => setAssignee(event.target.value)} placeholder="Name" /></label>
            <label className="field"><span className="label">Due date</span><input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></label>
          </div>
          {create.error && <p className="err">{(create.error as Error).message}</p>}
          <div className="row task-form-actions"><button type="button" onClick={() => setAdding(false)}>Cancel</button>
            <button className="primary" type="submit" disabled={!title.trim() || !projectId || create.isPending}>{create.isPending ? 'Creating…' : 'Create task'}</button></div>
        </form>}

        <div className="tasks-toolbar">
          <div className="tasks-tabs" role="tablist" aria-label="Filter tasks">
            {([['open', 'Open'], ['all', 'All'], ['overdue', 'Overdue'], ['done', 'Completed']] as const).map(([key, label]) =>
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'selected' : ''} onClick={() => setFilter(key)}>{label}<span>{count(key)}</span></button>)}
          </div>
          <label className="tasks-search"><Search size={15} aria-hidden="true" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tasks" aria-label="Search tasks" /></label>
        </div>

        {(tasks.isPending || projects.isPending || clients.isPending) && <p className="muted">Loading tasks…</p>}
        {(tasks.error || projects.error || clients.error) && <ErrorPanel title="Could not load tasks" error={tasks.error ?? projects.error ?? clients.error} onRetry={() => { void tasks.refetch(); void projects.refetch(); void clients.refetch(); }} />}
        {tasks.data && projects.data && clients.data && <>
          {visible.length === 0 ? <div className="empty tasks-empty"><CircleDot size={22} /><p className="editorial">{tasks.data.length ? 'No tasks match this view.' : 'A clear next step starts here.'}</p>
            <p>{tasks.data.length ? 'Try another filter or search term.' : 'Create a task and connect it to one of your projects.'}</p>
            {!tasks.data.length && <button type="button" className="button-link primary" onClick={() => setAdding(true)}>Create your first task</button>}</div>
            : <div className="tasks-table-wrap"><table className="stacky tasks-table"><thead><tr><th>Task</th><th>Project</th><th>Priority</th><th>Assignee</th><th>Due</th><th>Status</th><th /></tr></thead>
              <tbody>{visible.map((task) => {
                const project = projectById.get(task.projectId);
                const overdue = task.status !== 'done' && Boolean(task.dueDate && task.dueDate < today);
                return <tr key={task.id}>
                  <td data-label="Task"><div className="task-title-cell"><strong>{task.title}</strong>{task.description && <span className="muted">{task.description}</span>}</div></td>
                  <td data-label="Project">{project ? <><a href={`#/clients/${task.clientId}`}>{project.name}</a><span className="task-client muted">{clientById.get(task.clientId)}</span></> : '—'}</td>
                  <td data-label="Priority"><span className={`task-priority priority-${task.priority}`}>{PRIORITY_LABEL[task.priority]}</span></td>
                  <td className="muted" data-label="Assignee">{task.assignee || 'Unassigned'}</td>
                  <td className={overdue ? 'task-overdue' : 'muted'} data-label="Due">{task.dueDate || '—'}{overdue && <span className="task-overdue-label">Overdue</span>}</td>
                  <td data-label="Status"><select className={`task-status status-${task.status}`} aria-label={`Status for ${task.title}`} value={task.status} onChange={(event) => update.mutate({ id: task.id, data: { status: event.target.value as Task['status'] } })}>{(['todo', 'in-progress', 'done'] as const).map((value) => <option key={value} value={value}>{STATUS_LABEL[value]}</option>)}</select></td>
                  <td className="actions"><button type="button" className="task-delete" aria-label={`Delete ${task.title}`} title="Delete task" onClick={() => { void requestConfirmation({ title: `Delete ${task.title}?`, message: 'This task will be removed from the project.', confirmLabel: 'Delete task' }).then((confirmed) => { if (confirmed) remove.mutate(task.id); }); }}><Trash2 size={15} /></button></td>
                </tr>;
              })}</tbody></table></div>}
        </>}
      </section>
    </StudioOnly>
  );
}
