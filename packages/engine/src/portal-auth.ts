import { z } from 'zod';

export const PortalAccount = z.object({
  id: z.string().min(1),
  clientId: z.string().min(1),
  name: z.string().min(1),
  email: z.string().email(),
  passwordSalt: z.string().optional(),
  passwordHash: z.string().optional(),
  status: z.enum(['invited', 'active', 'suspended', 'disabled']),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastSignInAt: z.string().optional(),
});
export type PortalAccount = z.infer<typeof PortalAccount>;

export const PortalInvitation = z.object({
  digest: z.string().length(64),
  accountId: z.string().min(1),
  purpose: z.enum(['setup', 'reset']),
  createdAt: z.string(),
  expiresAt: z.string(),
  usedAt: z.string().optional(),
});
export type PortalInvitation = z.infer<typeof PortalInvitation>;

export const AuditEvent = z.object({
  id: z.string().min(1),
  actorId: z.string().min(1),
  actorKind: z.enum(['owner', 'client', 'system']),
  action: z.string().min(1),
  subjectId: z.string().min(1),
  clientId: z.string().optional(),
  createdAt: z.string(),
  details: z.record(z.string()).default({}),
});
export type AuditEvent = z.infer<typeof AuditEvent>;
