import { z } from 'zod';

/** A piece of assigned work linked to the project and client it belongs to. */
export const Task = z.object({
  id: z.string().min(1),
  clientId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1).max(240),
  description: z.string().max(5000).optional(),
  status: z.enum(['todo', 'in-progress', 'done']).default('todo'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  assignee: z.string().max(160).optional(),
  dueDate: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof Task>;

export function orderTasks(tasks: readonly Task[]): Task[] {
  const rank = { urgent: 0, high: 1, normal: 2, low: 3 };
  return [...tasks].sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')
    || rank[a.priority] - rank[b.priority] || b.updatedAt.localeCompare(a.updatedAt));
}
