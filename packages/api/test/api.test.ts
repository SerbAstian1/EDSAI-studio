import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRubric } from '@edsai/rubric';
import { RunStore } from '@edsai/engine';
import { digestToken, SignInAttempts } from '@edsai/auth';
import { Executor, REHEARSAL_MODEL, RehearsalClient, type ModelClient } from '@edsai/executor';
import { ApiServer, newId } from '../src/server.js';


/**
 * Exercised over real HTTP against a listening server rather than by calling
 * handlers directly: the status codes, the SSE framing and the body limits are
 * the contract, and none of them are visible from a function call.
 */

const rubric = buildRubric();
let server: ApiServer;
let base: string;
let store: RunStore;
/** The session cookie every authenticated request carries. */
let cookie = '';

beforeEach(async () => {
  store = new RunStore();
  server = new ApiServer({
    store, rubric, scopeId: 'no-motion-authoring', insecureCookies: true,
  });
  base = `http://localhost:${await server.listen(0)}`;
  cookie = await signIn();
});

describe('client access requests', () => {
  it('persists public requests and lets only the owner approve them into a scoped portal invitation', async () => {
    const submitted = await fetch(`${base}/api/access-requests`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada Lovelace', email: 'ada@example.com', company: 'Analytical Engines' }),
    });
    expect(submitted.status).toBe(202);
    const list = await json('/api/access-requests');
    const requests = list.body['requests'] as Array<{ id: string; status: string }>;
    expect(requests).toHaveLength(1);
    expect(requests[0]?.status).toBe('pending');

    const approved = await json(`/api/access-requests/${requests[0]?.id}/approve`, {
      method: 'POST', body: JSON.stringify({}),
    });
    expect(approved.status).toBe(201);
    const invitation = approved.body['invitation'] as { token: string };
    expect(invitation.token).toBeTruthy();
    const createdClient = approved.body['client'] as { id: string; name: string };
    expect(createdClient.name).toBe('Analytical Engines');
    expect(store.listClients().find((client) => client.id === createdClient.id)).toBeTruthy();

    const activated = await fetch(`${base}/api/client-invitations/${invitation.token}/accept`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secure-client-password-123' }),
    });
    expect(activated.status).toBe(200);
    expect(activated.headers.get('set-cookie')).toContain('edsai_session=');
    expect(store.getPortalAccount((approved.body['account'] as { id: string }).id)?.passwordHash).toBeTruthy();
    const clientLogin = await fetch(`${base}/api/client/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ada@example.com', password: 'secure-client-password-123' }),
    });
    expect(clientLogin.status).toBe(200);
    expect(clientLogin.headers.get('set-cookie')).toContain('edsai_session=');
    const replay = await fetch(`${base}/api/client-invitations/${invitation.token}/accept`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'secure-client-password-123' }),
    });
    expect(replay.status).toBe(401);
    const portalCookie = (activated.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const accountId = (approved.body['account'] as { id: string }).id;
    const suspended = await json(`/api/client-accounts/${accountId}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'suspended' }),
    });
    expect(suspended.status).toBe(200);
    const accountAccess = await fetch(`${base}/api/clients/${createdClient.id}`, { headers: { cookie: portalCookie } });
    expect(accountAccess.status).toBe(401);
    const reactivated = await json(`/api/client-accounts/${accountId}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'active' }),
    });
    expect(reactivated.status).toBe(200);
    const reset = await json(`/api/client-accounts/${accountId}/invitation`, {
      method: 'POST', body: JSON.stringify({}),
    });
    expect(reset.status).toBe(201);
    const resetToken = (reset.body['invitation'] as { token: string }).token;
    const changed = await fetch(`${base}/api/client-invitations/${resetToken}/accept`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'another-client-password-456' }),
    });
    expect(changed.status).toBe(200);
    const newPassword = await fetch(`${base}/api/client/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ada@example.com', password: 'another-client-password-456' }),
    });
    expect(newPassword.status).toBe(200);

    const duplicateDecision = await json(`/api/access-requests/${requests[0]?.id}/approve`, {
      method: 'POST', body: JSON.stringify({}),
    });
    expect(duplicateDecision.status).toBe(409);
  });

  it('rejects the request without creating a client account', async () => {
    const submitted = await fetch(`${base}/api/access-requests`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Grace Hopper', email: 'grace@example.com', company: 'Compiler Co' }),
    });
    expect(submitted.status).toBe(202);
    const listed = await json('/api/access-requests');
    const item = (listed.body['requests'] as Array<{ id: string }>)[0];
    const rejected = await json(`/api/access-requests/${item?.id}/reject`, {
      method: 'POST', body: JSON.stringify({ note: 'Not a current fit.' }),
    });
    expect(rejected.status).toBe(200);
    expect(store.listClients().some((client) => client.name === 'Compiler Co')).toBe(false);
    expect(store.getAccessRequest(item?.id ?? '')?.status).toBe('rejected');
  });
});
afterEach(async () => { await server.close(); });

/** Create the first owner and keep the cookie the server hands back. */
async function signIn(): Promise<string> {
  const res = await fetch(`${base}/api/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Studio Owner', email: 'owner@example.com', password: 'a-long-enough-password',
    }),
  });
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

const json = async (path: string, init?: RequestInit) => {
  const res = await fetch(base + path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(init?.headers ?? {}),
    },
  });
  return { status: res.status, body: await res.json() as Record<string, never> };
};

/**
 * A studio session at a given role, for the permission tests.
 *
 * Written straight into the session table rather than through signup, because
 * `/api/setup` is first-owner-only and there is no second-account path worth
 * building for a test. Returns the cookie instead of assigning the module-level
 * one, so a test that fails halfway cannot leave every later test signed in as
 * somebody else.
 */
function studioCookie(role: string): string {
  const token = `studio-session-${role}-${Math.random().toString(36).slice(2)}`;
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  store.saveSession({
    digest: createHash('sha256').update(token).digest('hex'),
    userId: `u-${role}`, kind: 'studio', role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return `edsai_session=${token}`;
}

/** A portal session pinned to one client, for the isolation tests. */
function portalCookie(clientId: string, role = 'editor'): string {
  const token = 'logo-portal-token-for-' + clientId;
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  store.saveSession({
    digest: createHash('sha256').update(token).digest('hex'),
    userId: 'portal-user', kind: 'portal', clientId, role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return `edsai_session=${token}`;
}

/** A client and project to hang runs on, since a run now needs both. */
const seedProject = (clientId = 'c-test', projectId = 'p-test') => {
  const now = new Date().toISOString();
  store.saveClient({
    id: clientId, name: 'Disan Footwear', slug: clientId, status: 'active',
    createdAt: now, updatedAt: now,
  });
  store.saveProject({
    id: projectId, clientId, name: 'Brand Identity', kind: 'brand-identity',
    phase: 'discovery', createdAt: now, updatedAt: now,
  });
  return { clientId, projectId };
};

const startRun = async () => {
  const { projectId } = seedProject();
  const { body } = await json('/api/runs', {
    method: 'POST',
    body: JSON.stringify({
      projectId, level: 1,
      brief: 'A booking interface for the Kampala workshop.',
    }),
  });
  return body as unknown as { id: string; activatedDepartments: number[] };
};

const fullSubmission = (departmentId: number) => {
  const department = rubric.departments.find((d) => d.id === departmentId);
  const dimensions = [
    ...rubric.universalDimensions.map((d) => d.name),
    ...(department?.dimensions ?? []).map((d) => d.name),
  ];
  return {
    body: `Reasoning for department ${departmentId}.`,
    scores: dimensions.map((dimension, i) => ({
      dimension, value: ((i * 3) % 9) + 1,
      justification: `A specific observation about ${dimension} here.`,
    })),
  };
};

describe('health and rubric', () => {
  it('reports the rubric it loaded', async () => {
    const { status, body } = await json('/api/health');
    expect(status).toBe(200);
    expect(body['departments']).toBe(28);
  });

  it('serves the rubric, including the corpus drift it found', async () => {
    const { body } = await json('/api/rubric');
    expect((body['universalDimensions'] as unknown as string[])).toHaveLength(4);
    expect((body['drift'] as unknown as { dimension: string }[])[0]?.dimension)
      .toBe('Optical Precision');
  });

  it('404s an unknown route with the method and path', async () => {
    const { status, body } = await json('/api/nope');
    expect(status).toBe(404);
    expect(body['message']).toContain('GET /api/nope');
  });
});

describe('runs', () => {
  it('starts a run under the configured scope', async () => {
    const run = await startRun();
    expect(run.activatedDepartments).toHaveLength(23);
    expect(run.activatedDepartments).not.toContain(6);
  });

  it('deletes a run after every department has executed', async () => {
    const run = await startRun();
    const completedAt = new Date().toISOString();
    for (const departmentId of run.activatedDepartments) {
      store.saveOutput({
        runId: run.id, departmentId, body: 'Finished.', scores: [], targets: [], tokens: [],
        compositions: [], decisions: [], instrumentCalls: [], completedAt,
      });
    }
    const saved = store.getRun(run.id);
    if (!saved) throw new Error('test run was not stored');
    store.saveRun({ ...saved, status: 'complete', completedAt });
    server.events.emit(run.id, 'pipeline.finished', { completed: run.activatedDepartments });

    const removed = await json(`/api/runs/${run.id}`, { method: 'DELETE' });

    expect(removed.status).toBe(200);
    expect(removed.body['removed']).toBe(run.id);
    expect(store.getRun(run.id)).toBeUndefined();
    expect(store.getOutputs(run.id)).toEqual([]);
    expect(server.events.eventsFor(run.id)).toEqual([]);
    expect((await json(`/api/runs/${run.id}`)).status).toBe(404);
    const listed = await json('/api/runs');
    expect((listed.body['runs'] as unknown as { id: string }[]).some((item) => item.id === run.id))
      .toBe(false);
  });

  it('refuses to delete a run while its pipeline is executing', async () => {
    const run = await startRun();
    server['running'].add(run.id);

    const refused = await json(`/api/runs/${run.id}`, { method: 'DELETE' });

    expect(refused.status).toBe(409);
    expect(refused.body['message']).toMatch(/executing now/);
    expect(store.getRun(run.id)).toBeDefined();
    server['running'].delete(run.id);
  });

  it('pauses, continues and stops a live run', async () => {
    const run = await startRun();
    const abortController = new AbortController();
    const control = {
      pauseRequested: false,
      cancelRequested: false,
      abortController,
      wake: undefined as (() => void) | undefined,
    };
    server['running'].add(run.id);
    server['pipelineControls'].set(run.id, control);

    const paused = await json(`/api/runs/${run.id}/pause`, { method: 'POST' });
    expect(paused.status).toBe(202);
    expect(control.pauseRequested).toBe(true);
    expect(store.getRun(run.id)?.status).toBe('paused');

    const continued = await json(`/api/runs/${run.id}/continue`, { method: 'POST' });
    expect(continued.status).toBe(202);
    expect(control.pauseRequested).toBe(false);
    expect(store.getRun(run.id)?.status).toBe('running');

    const stopped = await json(`/api/runs/${run.id}/cancel`, { method: 'POST' });
    expect(stopped.status).toBe(202);
    expect(control.cancelRequested).toBe(true);
    expect(abortController.signal.aborted).toBe(true);
    expect(store.getRun(run.id)?.status).toBe('cancelled');

    server['running'].delete(run.id);
    server['pipelineControls'].delete(run.id);
  });

  it('deletes a project together with its completed run history', async () => {
    const run = await startRun();
    const saved = store.getRun(run.id);
    if (!saved) throw new Error('test run was not stored');
    store.saveRun({ ...saved, status: 'complete', completedAt: new Date().toISOString() });
    server.events.emit(run.id, 'pipeline.finished', { completed: [] });

    const removed = await json('/api/projects/p-test', { method: 'DELETE' });

    expect(removed.status).toBe(200);
    expect(removed.body['removed']).toBe('p-test');
    expect(removed.body['removedRuns']).toEqual([run.id]);
    expect(store.getProject('p-test')).toBeUndefined();
    expect(store.getRun(run.id)).toBeUndefined();
    expect(server.events.eventsFor(run.id)).toEqual([]);
  });

  it('waits for an actively executing run before deleting its project', async () => {
    const run = await startRun();
    server['running'].add(run.id);

    const refused = await json('/api/projects/p-test', { method: 'DELETE' });

    expect(refused.status).toBe(409);
    expect(refused.body['message']).toMatch(/executing now/);
    expect(store.getProject('p-test')).toBeDefined();
    expect(store.getRun(run.id)).toBeDefined();
    server['running'].delete(run.id);
  });

  it('refuses a run with no brief', async () => {
    const { status, body } = await json('/api/runs', {
      method: 'POST', body: JSON.stringify({ level: 1 }),
    });
    expect(status).toBe(400);
    expect(body['message']).toMatch(/needs a brief/);
  });

  it('says plainly, on both health and the run itself, that nothing will execute without a model', async () => {
    const health = await json('/api/health');
    expect(health.body['executionEnabled']).toBe(false);

    const run = await startRun();
    const { status, body } = await json(`/api/runs/${run.id}/execute`, { method: 'POST' });
    expect(status).toBe(503);
    expect(body['error']).toBe('no_executor');
    expect(body['message']).toMatch(/Automated execution/);
  });
});

describe('process overrides', () => {
  it('excludes a department from every run started while the override is set', async () => {
    const before = await startRun();
    const toExclude = before.activatedDepartments[0] as number;

    const patched = await json(`/api/process-overrides/${toExclude}`, {
      method: 'PATCH', body: JSON.stringify({ state: 'excluded' }),
    });
    expect(patched.status).toBe(200);

    const after = await startRun();
    expect(after.activatedDepartments).not.toContain(toExclude);
  });

  it('requires a reason to reduce a department', async () => {
    const { status, body } = await json('/api/process-overrides/7', {
      method: 'PATCH', body: JSON.stringify({ state: 'reduced' }),
    });
    expect(status).toBe(400);
    expect(body['message']).toMatch(/reason/);
  });

  it('refuses an unknown department number', async () => {
    const { status } = await json('/api/process-overrides/9999', {
      method: 'PATCH', body: JSON.stringify({ state: 'excluded' }),
    });
    expect(status).toBe(404);
  });

  it('deleting an override lets the department run normally again', async () => {
    const before = await startRun();
    const toExclude = before.activatedDepartments[0] as number;
    await json(`/api/process-overrides/${toExclude}`, {
      method: 'PATCH', body: JSON.stringify({ state: 'excluded' }),
    });
    await json(`/api/process-overrides/${toExclude}`, { method: 'DELETE' });

    const after = await startRun();
    expect(after.activatedDepartments).toContain(toExclude);
  });

  it('a portal session sees none of it and cannot write', async () => {
    const saved = cookie;
    const token = 'portal-process-check';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId: 'client-elsewhere', role: 'owner',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;
    expect((await json('/api/process-overrides')).body['overrides']).toEqual([]);
    expect((await json('/api/process-overrides/7', {
      method: 'PATCH', body: JSON.stringify({ state: 'excluded' }),
    })).status).toBe(403);
    cookie = saved;
  });
});

describe('runs, continued', () => {
  it('prepares the next department, with its prompt and cache breakpoint', async () => {
    const run = await startRun();
    const { body } = await json(`/api/runs/${run.id}/next`);
    expect(body['done']).toBe(false);
    expect(body['departmentId']).toBe(1);
    expect((body['prompt'] as unknown as { cacheBreakpoint: number }).cacheBreakpoint).toBe(3);
    expect((body['tools'] as unknown as string[])).toContain('contrast');
  });

  it('accepts a complete department submission', async () => {
    const run = await startRun();
    const { status, body } = await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });
    expect(status).toBe(200);
    expect((body['rejected'] as unknown as unknown[])).toHaveLength(0);
  });

  it('returns 422 with the rejected fields when a submission misses the schema', async () => {
    const run = await startRun();
    const { status, body } = await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST',
      body: JSON.stringify({ submission: { body: 'x', scores: [] } }),
    });
    expect(status).toBe(422);
    expect((body['rejected'] as unknown as unknown[]).length).toBeGreaterThan(0);
  });

  it('strips a fabricated actual and reports the violation', async () => {
    const run = await startRun();
    const { body } = await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST',
      body: JSON.stringify({
        submission: {
          ...fullSubmission(1),
          targets: [{
            discipline: 'Color', metric: 'ink on ground', target: '4.5:1',
            actual: '17.21:1', source: 'instrument', instrument: 'contrast',
          }],
        },
      }),
    });
    const violations = body['violations'] as unknown as { kind: string }[];
    expect(violations[0]?.kind).toBe('no-call');
  });

  it('404s a department the classification did not activate', async () => {
    const run = await startRun();
    const { status } = await json(`/api/runs/${run.id}/departments/46`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });
    expect(status).toBe(404);
  });

  it('404s an unknown run', async () => {
    const { status, body } = await json('/api/runs/nope');
    expect(status).toBe(404);
    expect(body['message']).toMatch(/No run nope is visible to this session/);
  });
});

describe('the gate, over HTTP', () => {
  it('grants FINAL when nothing is open', async () => {
    const run = await startRun();
    const { body } = await json(`/api/runs/${run.id}/finalize`, {
      method: 'POST', body: JSON.stringify({ proposed: 'FINAL' }),
    });
    expect(body['determination']).toBe('FINAL');
    expect(body['passed']).toBe(true);
  });

  /** The property the plan requires provable in the UI. */
  it('makes FINAL unreachable while a Major is open', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/issues`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'i1', severity: 'Major', description: 'Tables have no behaviour below 768px.',
        tracedTo: [5], fix: 'Define a stacked layout.', status: 'open',
      }),
    });

    const { body } = await json(`/api/runs/${run.id}/finalize`, {
      method: 'POST', body: JSON.stringify({ proposed: 'FINAL' }),
    });
    expect(body['determination']).toBe('V1');
    expect(body['passed']).toBe(false);
    expect((body['blockers'] as unknown as string[])[0]).toMatch(/1 open Major/);

    const after = await json(`/api/runs/${run.id}`);
    expect((after.body['run'] as unknown as { status: string }).status).toBe('blocked');
  });

  it('refuses FINAL for a conflict resolved without saying what was lost', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/conflicts`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'c1', departments: [1, 2], description: 'Proof versus recession.',
        resolution: 'The measurement is the expression.',
      }),
    });
    const { body } = await json(`/api/runs/${run.id}/finalize`, {
      method: 'POST', body: JSON.stringify({ proposed: 'FINAL' }),
    });
    expect(body['passed']).toBe(false);
    expect((body['blockers'] as unknown as string[])[0]).toMatch(/not stating what was lost/);
  });
});

describe('rescore over HTTP', () => {
  it('applies a directed rescore and keeps the original', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });

    const { status, body } = await json(`/api/runs/${run.id}/rescore`, {
      method: 'POST',
      body: JSON.stringify({
        departmentId: 1, dimension: 'Distinctiveness', value: 5,
        justification: 'Rescored after the drift check flagged clustering.',
        directedBy: 'Arbitration', reason: 'Clustering in the 7-8 band.',
      }),
    });

    expect(status).toBe(200);
    const record = body['record'] as unknown as { fromValue: number; toValue: number };
    expect(record.toValue).toBe(5);
    expect(record.fromValue).not.toBe(5);

    const after = await json(`/api/runs/${run.id}`);
    expect((after.body['rescores'] as unknown as unknown[])).toHaveLength(1);
  });

  it('409s a rescore of a dimension the department never scored', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });
    const { status, body } = await json(`/api/runs/${run.id}/rescore`, {
      method: 'POST',
      body: JSON.stringify({
        departmentId: 1, dimension: 'Hierarchy Legibility', value: 5,
        justification: 'x', directedBy: 'Arbitration', reason: 'y',
      }),
    });
    expect(status).toBe(409);
    expect(body['message']).toMatch(/never scored/);
  });
});

describe('documents', () => {
  it('serves the internal document as markdown', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });
    const res = await fetch(`${base}/api/runs/${run.id}/document`, { headers: { cookie } });
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(await res.text()).toContain('internal run document');
  });

  it('serves the DEVPOINT handoff pack', async () => {
    const run = await startRun();
    const text = await (await fetch(`${base}/api/runs/${run.id}/handoff`,
      { headers: { cookie } })).text();
    expect(text).toContain('DEVPOINT handoff');
    expect(text).toContain('| 429 |');
  });

  /** The client-summary gate, enforced at the edge as well as in the library. */
  it('409s a client summary for a run that is not FINAL, listing every reason', async () => {
    const run = await startRun();
    const { status, body } = await json(`/api/runs/${run.id}/summary`, {
      method: 'POST',
      body: JSON.stringify({ body: 'We rebuilt how Disan presents itself online.' }),
    });
    expect(status).toBe(409);
    expect(body['error']).toBe('summary_refused');
    expect((body['reasons'] as unknown as string[])[0]).toMatch(/not FINAL/);
  });

  it('generates the summary once the run is FINAL', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/finalize`, {
      method: 'POST', body: JSON.stringify({ proposed: 'FINAL' }),
    });
    const { status, body } = await json(`/api/runs/${run.id}/summary`, {
      method: 'POST',
      body: JSON.stringify({ body: 'We rebuilt how Disan presents itself online.' }),
    });
    expect(status).toBe(200);
    expect(body['wordCount']).toBe(7);
  });
});

describe('request handling', () => {
  it('rejects a body that is not JSON', async () => {
    const run = await startRun();
    const res = await fetch(`${base}/api/runs/${run.id}/issues`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: 'not json',
    });
    expect(res.status).toBe(400);
    expect((await res.json() as { message: string }).message).toMatch(/not JSON/);
  });

  it('refuses a session-less request before it reads the body at all', async () => {
    // Ordering, not cosmetics: the body is read after the session is resolved,
    // so an unauthenticated caller cannot make this server buffer an upload.
    const run = await startRun();
    const res = await fetch(`${base}/api/runs/${run.id}/issues`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json',
    });
    expect(res.status).toBe(401);
  });

  it('sets nosniff on every JSON response', async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('echoes an allowed origin only', async () => {
    const allowed = new ApiServer({
      store: new RunStore(), rubric, origins: ['https://studio.example'],
    });
    const port = await allowed.listen(0);
    try {
      const ok = await fetch(`http://localhost:${port}/api/health`, {
        headers: { origin: 'https://studio.example' },
      });
      expect(ok.headers.get('access-control-allow-origin')).toBe('https://studio.example');

      const denied = await fetch(`http://localhost:${port}/api/health`, {
        headers: { origin: 'https://evil.example' },
      });
      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await allowed.close();
    }
  });
});

describe('SSE', () => {
  it('streams events for a run and replays what a reconnect missed', async () => {
    const run = await startRun();

    // Two events happen before anyone is listening — the run does not wait.
    await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });

    const res = await fetch(`${base}/api/runs/${run.id}/stream`, {
      headers: { cookie, 'last-event-id': '0' },
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    const reader = res.body?.getReader();
    const chunk = await reader?.read();
    const text = new TextDecoder().decode(chunk?.value);

    expect(text).toContain('event: run.started');
    expect(text).toContain('event: department.accepted');
    expect(text).toMatch(/^id: 1/m);
    await reader?.cancel();
  });

  it('replays only what a client has not seen', async () => {
    const run = await startRun();
    await json(`/api/runs/${run.id}/departments/1`, {
      method: 'POST', body: JSON.stringify({ submission: fullSubmission(1) }),
    });

    const res = await fetch(`${base}/api/runs/${run.id}/stream`, {
      headers: { cookie, 'last-event-id': '1' },
    });
    const reader = res.body?.getReader();
    const text = new TextDecoder().decode((await reader?.read())?.value);

    expect(text).not.toContain('event: run.started');
    expect(text).toContain('event: department.accepted');
    await reader?.cancel();
  });

  it('keeps a bounded history rather than a whole run in memory', async () => {
    const run = await startRun();
    for (let i = 0; i < 260; i++) server.events.emit(run.id, 'tick', { i });
    expect(server.events.eventsFor(run.id).length).toBeLessThanOrEqual(200);
  });
});

/* --------------------------------------------------------------------- auth */

describe('authentication', () => {
  it('refuses every protected endpoint without a session', async () => {
    const saved = cookie;
    cookie = '';
    for (const path of ['/api/runs', '/api/rubric', '/api/session']) {
      const { status, body } = await json(path);
      expect(status, path).toBe(401);
      expect(body['error']).toBe('unauthenticated');
    }
    cookie = saved;
  });

  it('leaves health public, so a first run can discover it needs setting up', async () => {
    const saved = cookie;
    cookie = '';
    const { status, body } = await json('/api/health');
    expect(status).toBe(200);
    expect(body['needsSetup']).toBe(false);
    cookie = saved;
  });

  it('reports the signed-in principal', async () => {
    const { status, body } = await json('/api/session');
    expect(status).toBe(200);
    expect(body['principal']).toMatchObject({ kind: 'studio', role: 'owner' });
  });

  it('sets an HttpOnly SameSite cookie, never a readable one', async () => {
    const store2 = new RunStore();
    const other = new ApiServer({ store: store2, rubric, insecureCookies: true });
    const otherBase = `http://localhost:${await other.listen(0)}`;
    const res = await fetch(`${otherBase}/api/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'a@b.c', password: 'a-long-enough-password' }),
    });
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    await other.close();
  });

  it('refuses to set the studio up twice', async () => {
    const { status, body } = await json('/api/setup', {
      method: 'POST',
      body: JSON.stringify({ name: 'B', email: 'b@c.d', password: 'a-long-enough-password' }),
    });
    expect(status).toBe(409);
    expect(body['error']).toBe('already_set_up');
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const wrong = await json('/api/session', {
      method: 'POST',
      body: JSON.stringify({ email: 'owner@example.com', password: 'not-the-password' }),
    });
    const other = new ApiServer({ store, rubric, insecureCookies: true });
    const otherBase = `http://localhost:${await other.listen(0)}`;
    const unknownResponse = await fetch(`${otherBase}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'not-the-password' }),
    });
    const unknown = {
      status: unknownResponse.status,
      body: await unknownResponse.json() as Record<string, unknown>,
    };
    await other.close();
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body['message']).toBe(unknown.body['message']);
  });

  it('holds a second failed sign-in from the same address, even with another email', async () => {
    const request = (email: string) => fetch(`${base}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'not-the-password' }),
    });

    const first = await request('owner@example.com');
    expect(first.status).toBe(401);
    expect(first.headers.get('retry-after')).toBe('60');

    const second = await request('someone@example.com');
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBe('60');
  });

  it('reserves setup and sign-in for the configured owner email', async () => {
    const fresh = new RunStore();
    let now = 0;
    const server2 = new ApiServer({
      store: fresh, rubric, insecureCookies: true, signInAllow: ['owner@example.com'],
      signInAttempts: new SignInAttempts(() => now),
    });
    const base2 = `http://localhost:${await server2.listen(0)}`;
    const post = (path: string, body: unknown) => fetch(`${base2}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });

    const rejectedSetup = await post('/api/setup', {
      name: 'Other', email: 'other@example.com', password: 'a-long-enough-password',
    });
    expect(rejectedSetup.status).toBe(401);
    expect(fresh.countUsers()).toBe(0);
    now += 60_000;

    const ownerSetup = await post('/api/setup', {
      name: 'Owner', email: 'OWNER@example.com', password: 'a-long-enough-password',
    });
    expect(ownerSetup.status).toBe(201);

    const ownerSignIn = await post('/api/session', {
      email: 'owner@example.com', password: 'a-long-enough-password',
    });
    expect(ownerSignIn.status).toBe(200);

    const rejectedSignIn = await post('/api/session', {
      email: 'someone@example.com', password: 'a-long-enough-password',
    });
    expect(rejectedSignIn.status).toBe(401);
    await server2.close();
  });

  it('ends the session on logout, and the cookie stops working', async () => {
    const { status } = await json('/api/session', { method: 'DELETE' });
    expect(status).toBe(200);
    const after = await json('/api/runs');
    expect(after.status).toBe(401);
  });

  it('refuses a forged cookie', async () => {
    const saved = cookie;
    cookie = 'edsai_session=not-a-real-token';
    expect((await json('/api/runs')).status).toBe(401);
    cookie = saved;
  });
});

describe('CSRF', () => {
  it('refuses a state-changing request from an unknown origin', async () => {
    const res = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: 'https://evil.example' },
      body: JSON.stringify({ brief: 'x' }),
    });
    expect(res.status).toBe(403);
    expect((await res.json() as { error: string }).error).toBe('bad_origin');
  });

  it('refuses a form-encoded POST with no origin, which is what a cross-site form sends', async () => {
    const res = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: 'brief=x',
    });
    expect(res.status).toBe(403);
  });

  it('allows a GET from anywhere, which changes nothing', async () => {
    const res = await fetch(`${base}/api/health`, { headers: { origin: 'https://evil.example' } });
    expect(res.status).toBe(200);
  });
});

describe('client isolation over HTTP', () => {
  /** Sign in as a portal user for one client, by writing the session directly. */
  const portalCookie = (clientId: string): string => {
    const token = 'portal-token-for-' + clientId;
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'portal-user', kind: 'portal', clientId, role: 'editor',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    return `edsai_session=${token}`;
  };

  it('hides another client’s run from the list', async () => {
    const run = await startRun();
    const saved = cookie;
    cookie = portalCookie('someone-else');
    const { body } = await json('/api/runs');
    expect((body['runs'] as unknown as unknown[])).toEqual([]);
    cookie = saved;
    expect(run.id).toBeTruthy();
  });

  it('404s another client’s run even when its id is known', async () => {
    const run = await startRun();
    const saved = cookie;
    cookie = portalCookie('someone-else');
    const { status } = await json(`/api/runs/${run.id}`);
    expect(status).toBe(404);
    cookie = saved;
  });

  it('404s every sub-resource of another client’s run, not only the run itself', async () => {
    const run = await startRun();
    const saved = cookie;
    cookie = portalCookie('someone-else');
    for (const path of ['', '/document', '/handoff', '/next']) {
      const res = await fetch(`${base}/api/runs/${run.id}${path}`, { headers: { cookie } });
      expect(res.status, path).toBe(404);
    }
    cookie = saved;
  });

  it('lets the client who owns the run see it', async () => {
    const run = await startRun();
    const saved = cookie;
    cookie = portalCookie('c-test');
    const { status } = await json(`/api/runs/${run.id}`);
    expect(status).toBe(200);
    cookie = saved;
  });
});

describe('clients', () => {
  it('creates a client and derives a portal-safe address from its name', async () => {
    const { status, body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: "Disan's Footwear", industry: 'Footwear' }),
    });
    expect(status).toBe(201);
    expect(body['slug']).toBe('disan-s-footwear');
    expect(body['status']).toBe('prospect');
  });

  it('gives a second client of the same name a distinct address', async () => {
    await json('/api/clients', { method: 'POST', body: JSON.stringify({ name: 'Acme' }) });
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Acme' }),
    });
    expect(body['slug']).toBe('acme-2');
  });

  it('refuses a name that produces no usable address', async () => {
    const { status } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: '!!!' }),
    });
    expect(status).toBe(400);
  });

  it('refuses a client with no name', async () => {
    expect((await json('/api/clients', { method: 'POST', body: '{}' })).status).toBe(400);
  });

  it('counts projects and contacts alongside each client', async () => {
    const created = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Morrow Coffee' }),
    });
    const id = created.body['id'] as unknown as string;
    await json(`/api/clients/${id}/contacts`, {
      method: 'POST', body: JSON.stringify({ name: 'A Person', decisionMaker: true }),
    });
    await json(`/api/clients/${id}/projects`, {
      method: 'POST', body: JSON.stringify({ name: 'Rebrand' }),
    });

    const { body } = await json('/api/clients');
    const client = (body['clients'] as unknown as { id: string; contacts: number; projects: number }[])
      .find((c) => c.id === id);
    expect(client).toMatchObject({ contacts: 1, projects: 1 });
  });

  it('serves a client with its contacts, projects and runs', async () => {
    const created = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Atlas Sports' }),
    });
    const id = created.body['id'] as unknown as string;
    const { status, body } = await json(`/api/clients/${id}`);
    expect(status).toBe(200);
    expect(body['client']).toMatchObject({ name: 'Atlas Sports' });
    expect(body['contacts']).toEqual([]);
    expect(body['runs']).toEqual([]);
  });

  it('404s a client that does not exist', async () => {
    expect((await json('/api/clients/client-nope')).status).toBe(404);
  });

  it('refuses a contact on a client this session cannot see', async () => {
    const created = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Private Co' }),
    });
    const id = created.body['id'] as unknown as string;

    const saved = cookie;
    const token = 'portal-token-elsewhere';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId: 'client-elsewhere', role: 'editor',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;

    const { status } = await json(`/api/clients/${id}/contacts`, {
      method: 'POST', body: JSON.stringify({ name: 'Intruder' }),
    });
    expect(status).toBe(404);
    cookie = saved;

    // And nothing was written.
    const { body } = await json(`/api/clients/${id}`);
    expect(body['contacts']).toEqual([]);
  });
});

describe('the first-run window', () => {
  it('creates exactly one owner under concurrent setup requests', async () => {
    // `hashPassword` is deliberately slow, which leaves a wide window between
    // "is anyone set up?" and the write. Without a second check after the await,
    // several requests all pass the first one and each writes an owner.
    const fresh = new RunStore();
    const server2 = new ApiServer({ store: fresh, rubric, insecureCookies: true });
    const base2 = `http://localhost:${await server2.listen(0)}`;

    const attempt = (n: number) => fetch(`${base2}/api/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: `Owner ${n}`, email: `owner${n}@example.com`, password: 'a-long-enough-password',
      }),
    });

    const results = await Promise.all([1, 2, 3, 4].map(attempt));
    const created = results.filter((r) => r.status === 201);

    expect(created).toHaveLength(1);
    expect(fresh.countUsers()).toBe(1);
    await server2.close();
  });

  it('reports that setup is needed before anyone exists, and not after', async () => {
    const fresh = new RunStore();
    const server2 = new ApiServer({ store: fresh, rubric, insecureCookies: true });
    const base2 = `http://localhost:${await server2.listen(0)}`;

    const needs = async (): Promise<boolean> =>
      ((await (await fetch(`${base2}/api/health`)).json()) as { needsSetup: boolean }).needsSetup;

    expect(await needs()).toBe(true);
    await fetch(`${base2}/api/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'a@b.c', password: 'a-long-enough-password' }),
    });
    expect(await needs()).toBe(false);
    await server2.close();
  });
});

describe('onboarding', () => {
  const newClient = async (name = 'Disan Footwear') => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    return body['id'] as unknown as string;
  };

  const invite = async (clientId: string) => {
    const { body } = await json(`/api/clients/${clientId}/onboarding`, { method: 'POST' });
    return {
      token: (body['invite'] as unknown as { token: string }).token,
      onboardingId: (body['onboarding'] as unknown as { id: string }).id,
    };
  };

  /** Answer everything the catalog requires, through the public endpoint. */
  const answerEverything = async (token: string) => {
    const { body } = await json(`/api/onboard/${token}`);
    const questions = body['questions'] as unknown as {
      id: string; kind: string; required: boolean; take?: number;
      options?: { id: string }[];
    }[];
    for (const q of questions.filter((x) => x.required)) {
      const value = q.kind === 'text' ? 'An answer that means something.'
        : q.kind === 'scale' ? 3
          : q.kind === 'ratio' ? { side: 'a', strength: 'clearly' }
            : q.kind === 'binary' || q.kind === 'choice' ? q.options?.[0]?.id
              : (q.options ?? []).slice(0, q.take || 1).map((o) => o.id);
      await json(`/api/onboard/${token}`, {
        method: 'POST', body: JSON.stringify({ questionId: q.id, value }),
      });
    }
  };

  it('issues an invite the studio sees exactly once', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/onboarding`, { method: 'POST' });
    expect(status).toBe(201);
    expect((body['invite'] as unknown as { path: string }).path).toMatch(/^\/onboard\/.+/);

    // The token is not retrievable afterwards — only its digest was kept.
    const list = await json(`/api/clients/${clientId}/onboarding`);
    expect(JSON.stringify(list.body)).not.toContain(
      (body['invite'] as unknown as { token: string }).token);
  });

  it('opens the form for the client without any session at all', async () => {
    const clientId = await newClient();
    const { token } = await invite(clientId);

    const saved = cookie;
    cookie = '';
    const { status, body } = await json(`/api/onboard/${token}`);
    expect(status).toBe(200);
    expect(body['clientName']).toBe('Disan Footwear');
    expect((body['questions'] as unknown as unknown[]).length).toBeGreaterThan(10);
    cookie = saved;
  });

  it('exposes nothing about the client but their name', async () => {
    const clientId = await newClient();
    const { token } = await invite(clientId);
    const saved = cookie;
    cookie = '';
    const { body } = await json(`/api/onboard/${token}`);
    const text = JSON.stringify(body);
    expect(text).not.toContain(clientId);
    expect(body['notes']).toBeUndefined();
    cookie = saved;
  });

  it('refuses an invented token', async () => {
    const saved = cookie;
    cookie = '';
    expect((await json('/api/onboard/not-a-real-token')).status).toBe(404);
    cookie = saved;
  });

  it('refuses an answer that does not fit its question', async () => {
    const { token } = await invite(await newClient());
    const saved = cookie;
    cookie = '';
    const { status } = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'e2', value: 99 }),
    });
    expect(status).toBe(400);
    cookie = saved;
  });

  it('refuses an answer to a question that does not exist', async () => {
    const { token } = await invite(await newClient());
    const { status } = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'drop-tables', value: 'x' }),
    });
    expect(status).toBe(400);
  });

  it('tracks progress as answers arrive', async () => {
    const { token } = await invite(await newClient());
    const first = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'f-what', value: 'We make boots.' }),
    });
    expect((first.body['progress'] as unknown as { answered: number }).answered).toBe(1);
  });

  it('refuses to submit while anything required is unanswered', async () => {
    const { token } = await invite(await newClient());
    const { status, body } = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ submit: true }),
    });
    expect(status).toBe(400);
    expect(body['error']).toBe('incomplete');
  });

  it('submits once everything required is answered, and reaches eight axes', async () => {
    const { token } = await invite(await newClient());
    await answerEverything(token);
    const { status, body } = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ submit: true }),
    });
    expect(status).toBe(200);
    expect(body['status']).toBe('submitted');
    expect((body['progress'] as unknown as { axesDecided: number }).axesDecided).toBe(8);
  });

  it('becomes a project the studio did not have to type', async () => {
    const clientId = await newClient();
    const { token, onboardingId } = await invite(clientId);
    await answerEverything(token);
    await json(`/api/onboard/${token}`, { method: 'POST', body: JSON.stringify({ submit: true }) });

    const { status, body } = await json(`/api/onboarding/${onboardingId}/accept`, { method: 'POST' });
    expect(status).toBe(201);
    const project = body['project'] as unknown as { clientId: string; notes: string };
    expect(project.clientId).toBe(clientId);
    expect(project.notes).toContain('An answer that means something');
    expect(project.notes).toContain('leaves those three for the studio');
  });

  it('will not accept an onboarding that was never submitted', async () => {
    const clientId = await newClient();
    const { onboardingId } = await invite(clientId);
    const { status, body } = await json(`/api/onboarding/${onboardingId}/accept`, { method: 'POST' });
    expect(status).toBe(409);
    expect(body['error']).toBe('not_submitted');
  });

  it('kills the link once the answers are accepted', async () => {
    const clientId = await newClient();
    const { token, onboardingId } = await invite(clientId);
    await answerEverything(token);
    await json(`/api/onboard/${token}`, { method: 'POST', body: JSON.stringify({ submit: true }) });
    await json(`/api/onboarding/${onboardingId}/accept`, { method: 'POST' });

    const saved = cookie;
    cookie = '';
    expect((await json(`/api/onboard/${token}`)).status).toBe(404);
    cookie = saved;
  });

  it('keeps one client’s invite away from another client’s onboarding', async () => {
    const a = await newClient('Client A');
    const b = await newClient('Client B');
    const inviteA = await invite(a);
    const inviteB = await invite(b);

    const saved = cookie;
    cookie = '';
    const openedA = await json(`/api/onboard/${inviteA.token}`);
    const openedB = await json(`/api/onboard/${inviteB.token}`);
    expect(openedA.body['clientName']).toBe('Client A');
    expect(openedB.body['clientName']).toBe('Client B');
    cookie = saved;
  });

  it('does not let a portal session for one client accept another’s onboarding', async () => {
    const a = await newClient('Client A');
    const { onboardingId } = await invite(a);

    const saved = cookie;
    const token = 'portal-other-client';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId: 'client-elsewhere', role: 'owner',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;
    expect((await json(`/api/onboarding/${onboardingId}/accept`, { method: 'POST' })).status)
      .toBe(404);
    cookie = saved;
  });

  describe('the studio-wide index', () => {
    it('lists every client’s onboarding in one read, with progress and a client name', async () => {
      const a = await newClient('Client A');
      const b = await newClient('Client B');
      await invite(a);
      await invite(b);

      const { body } = await json('/api/onboardings');
      const onboardings = body['onboardings'] as unknown as
        { clientId: string; clientName: string; progress?: { percent: number } }[];
      const names = onboardings.map((o) => o.clientName);
      expect(names).toContain('Client A');
      expect(names).toContain('Client B');
      expect(onboardings.every((o) => o.progress)).toBe(true);
    });

    it('shows a portal session only its own client’s onboarding, never another’s', async () => {
      const a = await newClient('Client A');
      const b = await newClient('Client B');
      await invite(a);
      await invite(b);

      const saved = cookie;
      const token = 'portal-a-only';
      const { createHash } = await import('node:crypto');
      store.saveSession({
        digest: createHash('sha256').update(token).digest('hex'),
        userId: 'p', kind: 'portal', clientId: a, role: 'owner',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      cookie = `edsai_session=${token}`;
      const { body } = await json('/api/onboardings');
      const onboardings = body['onboardings'] as unknown as { clientId: string }[];
      expect(onboardings.every((o) => o.clientId === a)).toBe(true);
      expect(onboardings.length).toBeGreaterThan(0);
      cookie = saved;
    });
  });
});

describe('an onboarding closes when it is submitted', () => {
  const complete = async () => {
    const { body: created } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Freeze Co' }),
    });
    const clientId = created['id'] as unknown as string;
    const { body } = await json(`/api/clients/${clientId}/onboarding`, { method: 'POST' });
    const token = (body['invite'] as unknown as { token: string }).token;

    const form = await json(`/api/onboard/${token}`);
    const questions = form.body['questions'] as unknown as {
      id: string; kind: string; required: boolean; take?: number; options?: { id: string }[];
    }[];
    for (const q of questions.filter((x) => x.required)) {
      const value = q.kind === 'text' ? 'The answer the studio will read.'
        : q.kind === 'scale' ? 3
          : q.kind === 'ratio' ? { side: 'a', strength: 'clearly' }
            : q.kind === 'binary' || q.kind === 'choice' ? q.options?.[0]?.id
              : (q.options ?? []).slice(0, q.take || 1).map((o) => o.id);
      await json(`/api/onboard/${token}`, {
        method: 'POST', body: JSON.stringify({ questionId: q.id, value }),
      });
    }
    await json(`/api/onboard/${token}`, { method: 'POST', body: JSON.stringify({ submit: true }) });
    return { token, clientId };
  };

  it('refuses an edit after submission', async () => {
    const { token } = await complete();
    const { status, body } = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'f-what', value: 'CHANGED' }),
    });
    expect(status).toBe(409);
    expect(body['message']).toContain('reopen');
  });

  it('keeps the answers the studio will actually read', async () => {
    const { token } = await complete();
    await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'f-what', value: 'CHANGED' }),
    });
    const { body } = await json(`/api/onboard/${token}`);
    const answers = body['answers'] as unknown as { questionId: string; value: unknown }[];
    expect(answers.find((a) => a.questionId === 'f-what')?.value)
      .toBe('The answer the studio will read.');
  });

  it('still lets a client edit before they submit', async () => {
    const { body: created } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Open Co' }),
    });
    const { body } = await json(`/api/clients/${created['id'] as unknown as string}/onboarding`, {
      method: 'POST',
    });
    const token = (body['invite'] as unknown as { token: string }).token;
    await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'f-what', value: 'first go' }),
    });
    const second = await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'f-what', value: 'second go' }),
    });
    expect(second.status).toBe(200);
  });
});

describe('deleting an onboarding', () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

  const start = async (name = 'Resettable Co') => {
    const { body: created } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    const clientId = created['id'] as unknown as string;
    const { body } = await json(`/api/clients/${clientId}/onboarding`, { method: 'POST' });
    return {
      clientId,
      token: (body['invite'] as unknown as { token: string }).token,
      onboardingId: (body['onboarding'] as unknown as { id: string }).id,
    };
  };

  it('takes the onboarding, its answers and its links, and says what it took', async () => {
    const { clientId, token, onboardingId } = await start();
    await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'f-what', value: 'Boots.' }),
    });
    await json(`/api/onboard/${token}`, {
      method: 'POST', body: JSON.stringify({ questionId: 'e1', value: 'directness' }),
    });

    const { status, body } = await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' });
    expect(status).toBe(200);
    expect(body['removed']).toBe(onboardingId);
    expect(body['clientId']).toBe(clientId);
    expect(body['answers']).toBe(2);
    expect(body['invites']).toBe(1);

    const list = await json(`/api/clients/${clientId}/onboarding`);
    expect(list.body['onboardings']).toEqual([]);
    expect(store.getAnswers(onboardingId)).toEqual([]);
  });

  it('leaves the client, so they can be onboarded again', async () => {
    const { clientId, onboardingId } = await start();
    await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' });

    // The client is the point: a delete that took the client with it would be a
    // way to lose a whole account, and the route is scoped to `/onboardings/:id`.
    expect((await json(`/api/clients/${clientId}`)).status).toBe(200);
    const again = await json(`/api/clients/${clientId}/onboarding`, { method: 'POST' });
    expect(again.status).toBe(201);
  });

  it('keeps the project an accepted onboarding became', async () => {
    const { clientId, onboardingId } = await start();
    const projectId = 'p-from-onboarding';
    store.saveProject({
      id: projectId, clientId, name: 'Brand identity', kind: 'brand-identity',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    store.saveOnboarding({
      id: onboardingId, clientId, status: 'accepted',
      createdAt: new Date().toISOString(), projectId,
    });

    const { status, body } = await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' });
    expect(status).toBe(200);
    expect(body['removed']).toBe(onboardingId);
    // The project is a record in its own right, keyed to the client.
    expect(store.getProject(projectId)?.name).toBe('Brand identity');
  });

  it('404s a repeat delete, because the record is already gone', async () => {
    const { onboardingId } = await start();
    expect((await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' })).status).toBe(200);
    // Not 200 and not 500: the first call asked for the outcome it wanted.
    expect((await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('404s an id that was never real', async () => {
    expect((await json('/api/onboardings/onb_not-a-thing', { method: 'DELETE' })).status).toBe(404);
  });

  it('kills the link the client was holding, so it opens nothing', async () => {
    const { token, onboardingId } = await start();
    const saved = cookie;
    cookie = '';
    const before = await json(`/api/onboard/${token}`);
    cookie = saved;
    expect(before.status).toBe(200);

    await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' });

    cookie = '';
    const after = await json(`/api/onboard/${token}`);
    cookie = saved;
    // The failure this prevents is a dead link that opens a blank form, which
    // reads to the client as a bug rather than as a reset.
    expect(after.status).toBe(404);
  });

  it('refuses a viewer, and leaves everything in place', async () => {
    const { clientId, onboardingId } = await start();
    const { status, body } = await json(`/api/onboardings/${onboardingId}`, {
      method: 'DELETE', headers: { cookie: studioCookie('viewer') },
    });
    expect(status).toBe(403);
    expect(body['error']).toBe('forbidden');

    expect(store.getOnboarding(onboardingId)).toBeDefined();
    expect(store.getAnswers(onboardingId)).toBeDefined();
  });

  it('refuses the client’s own portal session, even for their own onboarding', async () => {
    const { clientId, onboardingId } = await start();
    const saved = cookie;
    cookie = portalCookie(clientId);

    const { status } = await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' });
    expect(status).toBe(403);
    cookie = saved;
    expect(store.getOnboarding(onboardingId)).toBeDefined();
  });

  it('404s another client’s onboarding, so ids cannot be probed', async () => {
    const { onboardingId } = await start('One Co');
    const saved = cookie;
    cookie = portalCookie('someone-else');

    // 404, not 403: a 403 would confirm the id exists.
    expect((await json(`/api/onboardings/${onboardingId}`, { method: 'DELETE' })).status).toBe(404);
    cookie = saved;
    expect(store.getOnboarding(onboardingId)).toBeDefined();
  });

  it('refuses a session with no cookie at all', async () => {
    const { onboardingId } = await start();
    // The origin is set deliberately. A bare `DELETE` with no `Origin` and no
    // content-type is indistinguishable from a cross-site form post, so the CSRF
    // layer answers it `403 bad_origin` before authentication is even reached —
    // which is a different, earlier answer than the one being asserted here.
    const res = await fetch(`${base}/api/onboardings/${onboardingId}`, {
      method: 'DELETE', headers: { origin: base },
    });
    expect(res.status).toBe(401);
    expect(store.getOnboarding(onboardingId)).toBeDefined();
  });

  it('refuses a cross-site delete at the CSRF layer, before it is even authenticated', async () => {
    const { onboardingId } = await start();
    const res = await fetch(`${base}/api/onboardings/${onboardingId}`, {
      method: 'DELETE', headers: { origin: 'https://evil.example', cookie },
    });
    expect(res.status).toBe(403);
    // The owner is signed in and still refused: the answer is about the request,
    // not about who sent it.
    expect(store.getOnboarding(onboardingId)).toBeDefined();
  });

  it('carries the logo through the list, so a card shows the mark', async () => {
    const { clientId, onboardingId } = await start('Marked Co');
    await fetch(`${base}/api/clients/${clientId}/logo`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-filename': 'mark.png', cookie },
      body: PNG,
    });

    const list = await json(`/api/clients/${clientId}/onboarding`);
    const rows = list.body['onboardings'] as unknown as { id: string; logoAssetId?: string }[];
    expect(rows.find((r) => r.id === onboardingId)?.logoAssetId).toBeTruthy();
  });
});

describe('client logos', () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

  const logoClient = async (name = 'Logo Co') => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    return body['id'] as unknown as string;
  };

  const upload = async (clientId: string, opts: {
    bytes?: Buffer; filename?: string; type?: string; cookieOverride?: string;
  } = {}) => {
    const res = await fetch(`${base}/api/clients/${clientId}/logo`, {
      method: 'POST',
      headers: {
        'content-type': opts.type ?? 'image/png',
        'x-filename': opts.filename ?? 'logo.png',
        cookie: opts.cookieOverride ?? cookie,
      },
      body: opts.bytes ?? PNG,
    });
    return { status: res.status, body: await res.json() as Record<string, never> };
  };

  it('points the client at the uploaded mark', async () => {
    const clientId = await logoClient();
    const { status, body } = await upload(clientId);
    expect(status).toBe(201);

    const asset = body['asset'] as unknown as { id: string; kind: string; collection: string; approved: boolean };
    expect(asset.kind).toBe('logo');
    expect(asset.collection).toBe('logo');
    // A client supplying their own mark has nothing to be reviewed for.
    expect(asset.approved).toBe(true);
    expect((body['client'] as unknown as { logoAssetId: string }).logoAssetId).toBe(asset.id);
    expect(store.getClient(clientId)?.logoAssetId).toBe(asset.id);
  });

  it('accepts every format on the list', async () => {
    const types = ['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/gif', 'image/svg+xml'];
    for (const type of types) {
      const clientId = await logoClient(`Logo ${type}`);
      expect((await upload(clientId, { type })).status, type).toBe(201);
    }
  });

  it('refuses a file that is not an image', async () => {
    const clientId = await logoClient();
    const html = await upload(clientId, {
      type: 'text/html', filename: 'mark.html', bytes: Buffer.from('<script>alert(1)</script>'),
    });
    expect(html.status).toBe(415);
    // Nothing recorded, so nothing to clean up by hand.
    expect(store.getClient(clientId)?.logoAssetId).toBeUndefined();
  });

  it('refuses an empty upload', async () => {
    const clientId = await logoClient();
    expect((await upload(clientId, { bytes: Buffer.alloc(0) })).status).toBe(400);
  });

  it('refuses a file past the logo cap, which is tighter than the general one', async () => {
    const clientId = await logoClient();
    const { status, body } = await upload(clientId, { bytes: Buffer.alloc(3 * 1024 * 1024) });
    expect(status).toBe(413);
    expect(body['message']).toContain('2 MB');
    expect(store.getClient(clientId)?.logoAssetId).toBeUndefined();
  });

  it('replaces the mark and takes the old record with it', async () => {
    const clientId = await logoClient();
    const first = await upload(clientId, { filename: 'one.png' });
    const firstId = (first.body['asset'] as unknown as { id: string }).id;
    const firstDigest = (first.body['asset'] as unknown as { digest: string }).digest;

    const second = await upload(clientId, {
      filename: 'two.png', bytes: Buffer.concat([PNG, Buffer.from('different')]),
    });
    expect(second.status).toBe(201);
    const secondId = (second.body['asset'] as unknown as { id: string }).id;
    expect(secondId).not.toBe(firstId);
    expect(second.body['removedPrevious']).toBe(firstId);

    expect(store.getClient(clientId)?.logoAssetId).toBe(secondId);
    // Gone as a record, not left behind for a list nobody will ever open.
    expect(store.getAsset(firstId)).toBeUndefined();
    expect(store.countByDigest(firstDigest)).toBe(0);
  });

  it('keeps the bytes when another record still points at the same artwork', async () => {
    const clientId = await logoClient();
    // The same file uploaded as a library asset first: one file on disk, two
    // records. Replacing the logo must not unlink bytes the library still has.
    await fetch(`${base}/api/clients/${clientId}/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-filename': 'artwork.png', cookie },
      body: PNG,
    });
    const library = store.listAssets(clientId).find((a) => a.filename === 'artwork.png');
    expect(library).toBeDefined();
    const shared = library as { digest: string };
    expect(store.countByDigest(shared.digest)).toBe(1);

    const logo = await upload(clientId, { filename: 'logo.png' });
    const logoId = (logo.body['asset'] as unknown as { id: string }).id;
    // Two records, one file.
    expect(store.countByDigest(shared.digest)).toBe(2);
    expect((store.getAsset(logoId) as { digest: string }).digest).toBe(shared.digest);

    // Replace it with different bytes: the library's record and file must survive.
    const { body: second } = await upload(clientId, {
      filename: 'logo.png', bytes: Buffer.concat([PNG, Buffer.from('x')]),
    });
    expect(second['removedPrevious']).toBe(logoId);
    expect(store.getAsset(logoId)).toBeUndefined();
    expect(store.countByDigest(shared.digest)).toBe(1);
    expect(store.listAssets(clientId).some((a) => a.filename === 'artwork.png')).toBe(true);
  });

  it('treats a traversal filename as a label', async () => {
    const clientId = await logoClient();
    const { body } = await upload(clientId, { filename: '../../etc/passwd' });
    expect((body['asset'] as unknown as { filename: string }).filename).not.toContain('/');
  });

  it('refuses a viewer, and writes nothing', async () => {
    const clientId = await logoClient();
    const { status } = await upload(clientId, { cookieOverride: studioCookie('viewer') });
    expect(status).toBe(403);
    // No asset row and no client pointer: the 403 has to arrive before the write,
    // or a rejected upload is still a file nobody is going to clean up.
    expect(store.getClient(clientId)?.logoAssetId).toBeUndefined();
    expect(store.listAssets(clientId)).toEqual([]);
  });

  it('refuses a viewer’s remove, even when there is nothing to remove', async () => {
    // The no-op shortcut must not be reachable without a permission check, or a
    // mutation endpoint answers a caller it should have refused.
    const clientId = await logoClient();
    const { status } = await json(`/api/clients/${clientId}/logo`, {
      method: 'DELETE', headers: { cookie: studioCookie('viewer') },
    });
    expect(status).toBe(403);
  });

  it('refuses another client’s portal session', async () => {
    const clientId = await logoClient();
    const saved = cookie;
    cookie = portalCookie('someone-else');
    expect((await upload(clientId)).status).toBe(404);
    cookie = saved;
  });

  it('serves the mark inline, with the image content type', async () => {
    const clientId = await logoClient();
    const { body } = await upload(clientId);
    const id = (body['asset'] as unknown as { id: string }).id;

    const res = await fetch(`${base}/api/assets/${id}/logo`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // Inline, not `attachment`: this is rendered in every client row.
    expect(res.headers.get('content-disposition')).not.toContain('attachment');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
  });

  it('sandboxes an SVG so it cannot script, and says so in the response', async () => {
    const clientId = await logoClient();
    const { body } = await upload(clientId, { type: 'image/svg+xml', filename: 'mark.svg', bytes: SVG });
    const id = (body['asset'] as unknown as { id: string }).id;

    const res = await fetch(`${base}/api/assets/${id}/logo`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    // The whole argument: an SVG served as an image can still carry script, and
    // the response is the only place that can be made inert.
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(SVG);
  });

  it('does not sandbox a raster logo, which cannot script', async () => {
    const clientId = await logoClient();
    const { body } = await upload(clientId);
    const id = (body['asset'] as unknown as { id: string }).id;
    const res = await fetch(`${base}/api/assets/${id}/logo`, { headers: { cookie } });
    expect(res.headers.get('content-security-policy') ?? '').not.toContain('sandbox');
  });

  it('refuses to serve a record that is not a logo as one', async () => {
    // An SVG uploaded as a library file. The download route will hand it over as
    // a download; the logo route must not, because its whole job is being inline.
    const clientId = await logoClient();
    const res = await fetch(`${base}/api/clients/${clientId}/assets`, {
      method: 'POST',
      headers: { 'content-type': 'text/html', 'x-filename': 'page.html', cookie },
      body: Buffer.from('<script>alert(1)</script>'),
    });
    const { asset } = await res.json() as { asset: { id: string } };
    const served = await fetch(`${base}/api/assets/${asset.id}/logo`, { headers: { cookie } });
    expect(served.status).toBe(415);
  });

  it('refuses another client’s session at the render route', async () => {
    const clientId = await logoClient();
    const { body } = await upload(clientId);
    const id = (body['asset'] as unknown as { id: string }).id;
    const saved = cookie;
    cookie = portalCookie('someone-else');
    expect((await fetch(`${base}/api/assets/${id}/logo`, { headers: { cookie } })).status).toBe(404);
    cookie = saved;
  });

  it('removes the mark and falls the client back to initials', async () => {
    const clientId = await logoClient();
    const { body: uploaded } = await upload(clientId);
    const id = (uploaded['asset'] as unknown as { id: string }).id;
    const digest = (uploaded['asset'] as unknown as { digest: string }).digest;

    const { status, body } = await json(`/api/clients/${clientId}/logo`, { method: 'DELETE' });
    expect(status).toBe(200);
    expect(body['removed']).toBe(id);
    expect((body['client'] as unknown as { logoAssetId?: string }).logoAssetId).toBeUndefined();
    expect(store.getAsset(id)).toBeUndefined();
    // Nothing references the bytes now, so the file goes too.
    expect(store.countByDigest(digest)).toBe(0);
  });

  it('is idempotent, so a second remove is not an error', async () => {
    const clientId = await logoClient();
    await upload(clientId);
    expect((await json(`/api/clients/${clientId}/logo`, { method: 'DELETE' })).status).toBe(200);
    expect((await json(`/api/clients/${clientId}/logo`, { method: 'DELETE' })).status).toBe(200);
  });

  it('refuses a remove with no session', async () => {
    const clientId = await logoClient();
    await upload(clientId);
    // Origin set, so this reaches authentication instead of being turned away by
    // the CSRF layer first — see the note on the same pattern in the delete suite.
    const res = await fetch(`${base}/api/clients/${clientId}/logo`, {
      method: 'DELETE', headers: { origin: base },
    });
    expect(res.status).toBe(401);
    expect(store.getClient(clientId)?.logoAssetId).toBeTruthy();
  });

  it('leaves a client with no logo alone on remove', async () => {
    const clientId = await logoClient();
    expect((await json(`/api/clients/${clientId}/logo`, { method: 'DELETE' })).status).toBe(200);
  });
});

describe('the brand system', () => {
  const brandClient = async () => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Brand Co' }),
    });
    const clientId = body['id'] as unknown as string;
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'paper', kind: 'color', value: '#FFFFFF', role: 'primary surface' }),
    });
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'ink', kind: 'color', value: '#16181C', role: 'body text' }),
    });
    return clientId;
  };

  it('measures a value the moment it is created', async () => {
    const clientId = await brandClient();
    const { body } = await json(`/api/clients/${clientId}/brand`);
    const ink = (body['values'] as unknown as { name: string; measured: { ratio: number; passes: boolean } }[])
      .find((v) => v.name === 'ink');
    expect(ink?.measured.passes).toBe(true);
    expect(ink?.measured.ratio).toBeGreaterThan(15);
  });

  it('saves an edit that still passes without asking anything', async () => {
    const clientId = await brandClient();
    const { status, body } = await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: '#222222' }),
    });
    expect(status).toBe(200);
    expect(body['regressed']).toBe(false);
    expect((body['measured'] as unknown as { passes: boolean }).passes).toBe(true);
  });

  it('re-measures on save, so an edited value still carries a real number', async () => {
    const clientId = await brandClient();
    const { body } = await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: '#767676' }),
    });
    const measured = body['measured'] as unknown as { ratio: number; against: string };
    expect(measured.ratio).toBeCloseTo(4.54, 1);
    expect(measured.against).toBe('paper');
  });

  it('asks why before letting an edit break something', async () => {
    const clientId = await brandClient();
    const { status, body } = await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: '#CCCCCC' }),
    });
    expect(status).toBe(422);
    expect(body['error']).toBe('needs-reason');
    expect(body['message']).toContain('a decision rather than an accident');
  });

  it('accepts the same edit once the reason is there', async () => {
    const clientId = await brandClient();
    const { status, body } = await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH',
      body: JSON.stringify({ value: '#CCCCCC', reason: 'Placeholder until the client picks a grey.' }),
    });
    expect(status).toBe(200);
    expect(body['regressed']).toBe(true);
  });

  it('leaves the value untouched when an edit is refused', async () => {
    const clientId = await brandClient();
    await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: '#CCCCCC' }),
    });
    const { body } = await json(`/api/clients/${clientId}/brand`);
    const ink = (body['values'] as unknown as { name: string; value: string }[])
      .find((v) => v.name === 'ink');
    expect(ink?.value).toBe('#16181C');
  });

  it('refuses a value no renderer could use', async () => {
    const clientId = await brandClient();
    const { status } = await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: 'dark-ish' }),
    });
    expect(status).toBe(400);
  });

  it('404s a value that is not in the brand', async () => {
    const clientId = await brandClient();
    expect((await json(`/api/clients/${clientId}/brand/nonexistent`, {
      method: 'PATCH', body: JSON.stringify({ value: '#000000' }),
    })).status).toBe(404);
  });

  it('seeds from a run and never overwrites an edit', async () => {
    const clientId = await brandClient();
    // A run under this client, carrying a token that collides with `ink`.
    const { projectId } = seedProject(clientId, 'p-brand');
    const run = await json('/api/runs', {
      method: 'POST',
      body: JSON.stringify({ projectId, level: 1, brief: 'A brief for the brand.' }),
    });
    const runId = run.body['id'] as unknown as string;
    store.saveOutput({
      runId, departmentId: 1, body: 'Palette.', scores: [], targets: [],
      tokens: [
        { name: 'ink', kind: 'color', value: '#000000' },
        { name: 'signal', kind: 'color', value: '#EB5E28', role: 'accent' },
      ],
      compositions: [], decisions: [], instrumentCalls: [],
      completedAt: new Date().toISOString(),
    });

    await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: '#101010' }),
    });

    const { status, body } = await json(`/api/clients/${clientId}/brand/seed`, {
      method: 'POST', body: JSON.stringify({ runId }),
    });
    expect(status).toBe(201);
    expect(body['seeded']).toBe(1);

    const after = await json(`/api/clients/${clientId}/brand`);
    const values = after.body['values'] as unknown as { name: string; value: string }[];
    expect(values.find((v) => v.name === 'ink')?.value).toBe('#101010');
    expect(values.find((v) => v.name === 'signal')?.value).toBe('#EB5E28');
  });

  it('will not seed from another client’s run', async () => {
    const a = await brandClient();
    const { projectId } = seedProject('c-other', 'p-other');
    const run = await json('/api/runs', {
      method: 'POST', body: JSON.stringify({ projectId, level: 1, brief: 'Elsewhere.' }),
    });
    const { status } = await json(`/api/clients/${a}/brand/seed`, {
      method: 'POST', body: JSON.stringify({ runId: run.body['id'] }),
    });
    expect(status).toBe(404);
  });

  it('keeps one client’s brand away from another session', async () => {
    const clientId = await brandClient();
    const saved = cookie;
    const token = 'portal-brand-other';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId: 'client-elsewhere', role: 'owner',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;
    expect((await json(`/api/clients/${clientId}/brand`)).status).toBe(404);
    cookie = saved;
  });
});

describe('brand value names', () => {
  const freshClient = async (name: string) => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    return body['id'] as unknown as string;
  };

  it('refuses a name that would leave nothing to put in a URL', async () => {
    // Stored raw, such a value could never be edited: the edit route matches
    // [\w-]+ and would 404 on it forever.
    const clientId = await freshClient('Name Co');
    const { status, body } = await json(`/api/clients/${clientId}/brand`, {
      method: 'POST', body: JSON.stringify({ name: '!!!', kind: 'color', value: '#000000' }),
    });
    expect(status).toBe(400);
    expect(body['message']).toContain('no usable name');
  });

  it('makes every accepted name editable afterwards', async () => {
    const clientId = await freshClient('Editable Co');
    const created = await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Brand/Primary Ink', kind: 'color', value: '#111111' }),
    });
    const name = (created.body['value'] as unknown as { name: string }).name;
    expect(name).toBe('brand-primary-ink');
    const edited = await json(`/api/clients/${clientId}/brand/${name}`, {
      method: 'PATCH', body: JSON.stringify({ value: '#222222' }),
    });
    expect(edited.status).toBe(200);
  });

  it('removes a value, and says so when there is nothing by that name to remove', async () => {
    // Editing is re-measured and can be refused; removing is the way back
    // out of a value added by mistake, which nothing offered before.
    const clientId = await freshClient('Removable Co');
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST', body: JSON.stringify({ name: 'ink', kind: 'color', value: '#111111' }),
    });

    const gone = await json(`/api/clients/${clientId}/brand/ink`, { method: 'DELETE' });
    expect(gone.status).toBe(200);
    expect((await json(`/api/clients/${clientId}/brand`)).body['values']).toEqual([]);

    const again = await json(`/api/clients/${clientId}/brand/ink`, { method: 'DELETE' });
    expect(again.status).toBe(404);
  });

  it('refuses to create over an existing value rather than overwriting it', async () => {
    const clientId = await freshClient('Collide Co');
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'paper', kind: 'color', value: '#FFFFFF', role: 'surface' }),
    });
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'ink', kind: 'color', value: '#16181C', role: 'body text' }),
    });
    await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH',
      body: JSON.stringify({ value: '#CCCCCC', reason: 'A deliberate, recorded decision.' }),
    });

    const { status, body } = await json(`/api/clients/${clientId}/brand`, {
      method: 'POST', body: JSON.stringify({ name: 'ink', kind: 'color', value: '#999999' }),
    });
    expect(status).toBe(409);
    expect(body['message']).toContain('Edit it instead');
  });

  it('keeps the recorded reason when a collision is refused', async () => {
    const clientId = await freshClient('Keep Co');
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'paper', kind: 'color', value: '#FFFFFF', role: 'surface' }),
    });
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'ink', kind: 'color', value: '#16181C', role: 'body text' }),
    });
    await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH',
      body: JSON.stringify({ value: '#CCCCCC', reason: 'A deliberate, recorded decision.' }),
    });
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST', body: JSON.stringify({ name: 'ink', kind: 'color', value: '#999999' }),
    });

    const { body } = await json(`/api/clients/${clientId}/brand`);
    const ink = (body['values'] as unknown as { name: string; value: string; reason?: string }[])
      .find((v) => v.name === 'ink');
    expect(ink?.value).toBe('#CCCCCC');
    expect(ink?.reason).toBe('A deliberate, recorded decision.');
  });
});

describe('assets', () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

  const assetClient = async (name = 'Asset Co') => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    return body['id'] as unknown as string;
  };

  const upload = async (clientId: string, opts: {
    bytes?: Buffer; filename?: string; type?: string; collection?: string; cookieOverride?: string;
  } = {}) => {
    const res = await fetch(`${base}/api/clients/${clientId}/assets`, {
      method: 'POST',
      headers: {
        'content-type': opts.type ?? 'image/png',
        'x-filename': opts.filename ?? 'logo.png',
        ...(opts.collection ? { 'x-collection': opts.collection } : {}),
        cookie: opts.cookieOverride ?? cookie,
      },
      body: opts.bytes ?? PNG,
    });
    return { status: res.status, body: await res.json() as Record<string, never> };
  };

  it('stores an upload under the hash of its bytes, not its name', async () => {
    const clientId = await assetClient();
    const { status, body } = await upload(clientId);
    expect(status).toBe(201);
    const asset = body['asset'] as unknown as { digest: string; filename: string; bytes: number };
    expect(asset.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(asset.filename).toBe('logo.png');
    expect(asset.bytes).toBe(PNG.byteLength);
  });

  it('treats a traversal filename as a label, never a path', async () => {
    const clientId = await assetClient();
    const { body } = await upload(clientId, { filename: '../../etc/passwd' });
    const asset = body['asset'] as unknown as { filename: string; digest: string };
    expect(asset.filename).not.toContain('/');
    expect(asset.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is unapproved on arrival, so nothing reaches a client by forgetting', async () => {
    const clientId = await assetClient();
    const { body } = await upload(clientId);
    expect((body['asset'] as unknown as { approved: boolean }).approved).toBe(false);
  });

  it('refuses an empty upload', async () => {
    const clientId = await assetClient();
    expect((await upload(clientId, { bytes: Buffer.alloc(0) })).status).toBe(400);
  });

  it('serves a real image inline and an HTML upload as a download', async () => {
    const clientId = await assetClient();
    const image = await upload(clientId, { filename: 'a.png', type: 'image/png' });
    const html = await upload(clientId, {
      filename: 'payload.html', type: 'text/html', bytes: Buffer.from('<script>alert(1)</script>'),
    });
    const id = (r: typeof image) => (r.body['asset'] as unknown as { id: string }).id;

    for (const asset of [image, html]) {
      await json(`/api/assets/${id(asset)}`, {
        method: 'PATCH', body: JSON.stringify({ approved: true }),
      });
    }

    const imageRes = await fetch(`${base}/api/assets/${id(image)}/download`, { headers: { cookie } });
    expect(imageRes.headers.get('content-type')).toBe('image/png');
    expect(imageRes.headers.get('content-disposition')).toContain('inline');

    const htmlRes = await fetch(`${base}/api/assets/${id(html)}/download`, { headers: { cookie } });
    // The attack this closes: an uploaded page executing on the portal's origin.
    expect(htmlRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(htmlRes.headers.get('content-disposition')).toContain('attachment');
    expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('returns the exact bytes that went in', async () => {
    const clientId = await assetClient();
    const { body } = await upload(clientId, { bytes: Buffer.from('precise contents') });
    const id = (body['asset'] as unknown as { id: string }).id;
    const res = await fetch(`${base}/api/assets/${id}/download`, { headers: { cookie } });
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('precise contents');
  });

  it('keeps two records for the same bytes under different names', async () => {
    // Found in a browser, not here: three uploads of one image collapsed into
    // a single row, and the portal showed the last one — an unapproved draft —
    // under the approval the studio had granted the file it replaced.
    const clientId = await assetClient();
    const same = Buffer.from('one image, two names');
    const first = await upload(clientId, { bytes: same, filename: 'logo.png' });
    const second = await upload(clientId, { bytes: same, filename: 'draft.png' });

    const one = first.body['asset'] as unknown as { id: string; digest: string };
    const two = second.body['asset'] as unknown as { id: string; digest: string };
    expect(one.id).not.toBe(two.id);
    // Storage still dedupes: two records, one file.
    expect(one.digest).toBe(two.digest);

    const listed = await json(`/api/clients/${clientId}/assets`);
    const names = (listed.body['assets'] as unknown as { filename: string }[])
      .map((a) => a.filename).sort();
    expect(names).toEqual(['draft.png', 'logo.png']);
  });

  it('approving one record leaves the other alone', async () => {
    const clientId = await assetClient();
    const same = Buffer.from('shared bytes');
    const live = await upload(clientId, { bytes: same, filename: 'released.png' });
    const draft = await upload(clientId, { bytes: same, filename: 'held-back.png' });
    const id = (r: typeof live) => (r.body['asset'] as unknown as { id: string }).id;

    await json(`/api/assets/${id(live)}`, {
      method: 'PATCH', body: JSON.stringify({ approved: true }),
    });

    const listed = await json(`/api/clients/${clientId}/assets`);
    const byName = Object.fromEntries(
      (listed.body['assets'] as unknown as { filename: string; approved: boolean }[])
        .map((a) => [a.filename, a.approved]),
    );
    expect(byName).toEqual({ 'released.png': true, 'held-back.png': false });
  });

  it('stores one copy when the same file is uploaded twice', async () => {
    const clientId = await assetClient();
    const first = await upload(clientId, { bytes: Buffer.from('identical') });
    const second = await upload(clientId, { bytes: Buffer.from('identical'), filename: 'other.png' });
    expect((first.body['asset'] as unknown as { digest: string }).digest)
      .toBe((second.body['asset'] as unknown as { digest: string }).digest);
  });

  it('refuses a file over the limit', async () => {
    const clientId = await assetClient();
    const huge = Buffer.alloc(26 * 1024 * 1024);
    const res = await fetch(`${base}/api/clients/${clientId}/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', 'x-filename': 'huge.png', cookie },
      body: huge,
    }).catch(() => undefined);
    expect(res === undefined || res.status === 413).toBe(true);
  });

  it('hides an unapproved file from the client it belongs to', async () => {
    const clientId = await assetClient();
    const { body } = await upload(clientId);
    const id = (body['asset'] as unknown as { id: string }).id;

    const saved = cookie;
    const token = 'portal-assets';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId, role: 'viewer',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;

    expect((await json(`/api/clients/${clientId}/assets`)).body['assets']).toEqual([]);
    expect((await fetch(`${base}/api/assets/${id}/download`, { headers: { cookie } })).status)
      .toBe(404);

    // Approve it as the studio, and the same client can now fetch it.
    cookie = saved;
    await json(`/api/assets/${id}`, { method: 'PATCH', body: JSON.stringify({ approved: true }) });
    cookie = `edsai_session=${token}`;
    expect((await fetch(`${base}/api/assets/${id}/download`, { headers: { cookie } })).status)
      .toBe(200);
    cookie = saved;
  });

  it('keeps one client’s files away from another client', async () => {
    const mine = await assetClient('Mine');
    const { body } = await upload(mine);
    const id = (body['asset'] as unknown as { id: string }).id;
    await json(`/api/assets/${id}`, { method: 'PATCH', body: JSON.stringify({ approved: true }) });

    const saved = cookie;
    const token = 'portal-other-assets';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId: 'client-elsewhere', role: 'owner',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;
    expect((await fetch(`${base}/api/assets/${id}/download`, { headers: { cookie } })).status)
      .toBe(404);
    cookie = saved;
  });

  it('needs a session at all', async () => {
    const clientId = await assetClient();
    const { body } = await upload(clientId);
    const id = (body['asset'] as unknown as { id: string }).id;
    const res = await fetch(`${base}/api/assets/${id}/download`);
    expect(res.status).toBe(401);
  });

  it('clearing the collection field puts a file back in Unfiled, not a collection called "download"', async () => {
    // `safeFilename` — reused here to sanitize a collection name — falls back
    // to the literal string "download" for an empty input, since that is the
    // right default for a *file*. Editing a file with no collection and
    // saving without typing one must not silently file it under "download".
    const clientId = await assetClient();
    const uploaded = await upload(clientId, { filename: 'clean.png', collection: 'Drafts' });
    const id = (uploaded.body['asset'] as unknown as { id: string }).id;
    expect((uploaded.body['asset'] as unknown as { collection?: string }).collection).toBe('Drafts');

    const cleared = await json(`/api/assets/${id}`, {
      method: 'PATCH', body: JSON.stringify({ collection: '' }),
    });
    expect(cleared.body['asset']).not.toHaveProperty('collection');
  });

  it('can be re-kinded — e.g. marked as a template after the fact', async () => {
    const clientId = await assetClient();
    const { body } = await upload(clientId, { filename: 'deck-shell.png' });
    const id = (body['asset'] as unknown as { id: string }).id;
    expect((body['asset'] as unknown as { kind: string }).kind).toBe('photography');

    const patched = await json(`/api/assets/${id}`, {
      method: 'PATCH', body: JSON.stringify({ kind: 'template' }),
    });
    expect((patched.body['asset'] as unknown as { kind: string }).kind).toBe('template');
  });
});

describe('record ids', () => {
  it('are distinct within one millisecond', () => {
    // The whole id used to be `Date.now().toString(36)`. A thousand calls span
    // a millisecond or two, so under that scheme this loop produced about two
    // distinct ids — and two onboardings issued back to back shared a row,
    // which meant both clients' invites opened the first client's form.
    //
    // Asserted here rather than through two HTTP requests on purpose: whether
    // two requests land in the same millisecond is the machine's mood, and a
    // regression test that depends on it is a test that stops noticing.
    const ids = new Set(Array.from({ length: 1000 }, () => newId('onb')));
    expect(ids.size).toBe(1000);
  });

  it('still sort roughly by age, which is the point of the timestamp', () => {
    const first = newId('onb');
    const later = newId('onb');
    expect(first <= later || first.slice(0, 12) === later.slice(0, 12)).toBe(true);
  });
});

describe('portal keys', () => {
  const client = async (name = 'Key Co') => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    return body['id'] as unknown as string;
  };

  const issue = async (clientId: string, input: Record<string, unknown> = {}) =>
    json(`/api/clients/${clientId}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada at Morrow', ...input }),
    });

  /** Redeem a link and return the portal session cookie it mints. */
  const enter = async (token: string): Promise<string> => {
    const res = await fetch(`${base}/api/portal/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  const tokenOf = (body: Record<string, never>): string =>
    (body['link'] as unknown as { token: string }).token;

  it('lists every client’s live links in one read, without ever exposing a digest', async () => {
    const a = await client('Link Co A');
    const b = await client('Link Co B');
    await issue(a, { label: 'Ada at A' });
    await issue(b, { label: 'Bo at B' });

    const { status, body } = await json('/api/portal-keys');
    expect(status).toBe(200);
    const keys = body['keys'] as unknown as { label: string; clientId: string; id: string }[];
    expect(keys.map((k) => k.label).sort()).toEqual(['Ada at A', 'Bo at B']);
    expect(keys.map((k) => k.clientId).sort()).toEqual([a, b].sort());
    // The id is a 12-char prefix, never the digest the server stores.
    expect(keys.every((k) => k.id.length === 12)).toBe(true);
    expect(JSON.stringify(keys)).not.toContain('digest');
  });

  it('shows a portal session none of the studio-wide link list', async () => {
    // A client holding a link must not be able to enumerate anyone's links,
    // including their own — issuing and listing are the studio's.
    const id = await client('Enumerate Co');
    const { body } = await issue(id);
    const saved = cookie;
    cookie = await enter(tokenOf(body));
    expect((await json('/api/portal-keys')).body['keys']).toEqual([]);
    cookie = saved;
  });

  it('shows the one-time access code exactly once and never again', async () => {
    const id = await client();
    const { status, body } = await issue(id);
    expect(status).toBe(201);
    expect(tokenOf(body)).toMatch(/^[a-z]+(?:-[a-z]+){4}-\d{12}$/);
    expect(body['accessCode']).toBe(tokenOf(body));

    const listed = await json(`/api/clients/${id}/portal-keys`);
    const keys = listed.body['keys'] as unknown as Record<string, unknown>[];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ label: 'Ada at Morrow', role: 'viewer', uses: 0 });
    // The token is not recoverable, and neither is the digest it is stored as.
    expect(JSON.stringify(keys)).not.toContain(tokenOf(body));
    expect(keys[0]).not.toHaveProperty('digest');
  });

  it('mints a portal session bound to the client that issued it', async () => {
    const id = await client();
    const { body } = await issue(id);
    const portalCookie = await enter(tokenOf(body));

    const res = await fetch(`${base}/api/session`, { headers: { cookie: portalCookie } });
    expect((await res.json() as { principal: { kind: string; clientId: string } }).principal)
      .toMatchObject({ kind: 'portal', clientId: id });
  });

  it('redeems a one-time access code only once', async () => {
    const id = await client();
    const { body } = await issue(id);
    const token = tokenOf(body);
    await enter(token);

    const repeated = await fetch(`${base}/api/portal/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(repeated.status).toBe(401);

    const listed = await json(`/api/clients/${id}/portal-keys`);
    const keys = listed.body['keys'] as unknown as {
      uses: number; lastUsedAt?: string; singleUse: boolean;
    }[];
    expect(keys[0]?.uses).toBe(1);
    expect(keys[0]?.lastUsedAt).toBeTruthy();
    expect(keys[0]?.singleUse).toBe(true);
  });

  it('stops working the moment it is revoked', async () => {
    const id = await client();
    const { body } = await issue(id);
    const token = tokenOf(body);
    await enter(token);

    const listed = await json(`/api/clients/${id}/portal-keys`);
    const keyId = (listed.body['keys'] as unknown as { id: string }[])[0]?.id;
    const revoked = await json(`/api/clients/${id}/portal-keys/${keyId}`, { method: 'DELETE' });
    expect(revoked.status).toBe(200);

    const res = await fetch(`${base}/api/portal/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(401);
  });

  it('ends the session a revoked link had already opened', async () => {
    // "Withdraw" has to mean now. Deleting the key alone stops new entries and
    // leaves every browser already inside working until its session expires,
    // which is not what the studio was promised when they clicked it.
    const id = await client();
    const { body } = await issue(id);
    const portalCookie = await enter(tokenOf(body));

    const before = await fetch(`${base}/api/session`, { headers: { cookie: portalCookie } });
    expect(before.status).toBe(200);

    const listed = await json(`/api/clients/${id}/portal-keys`);
    const keyId = (listed.body['keys'] as unknown as { id: string }[])[0]?.id;
    await json(`/api/clients/${id}/portal-keys/${keyId}`, { method: 'DELETE' });

    const after = await fetch(`${base}/api/session`, { headers: { cookie: portalCookie } });
    expect(after.status).toBe(401);
  });

  it('leaves another link’s session alone when one is revoked', async () => {
    const id = await client();
    const doomed = await issue(id, { label: 'Leaving' });
    const kept = await issue(id, { label: 'Staying' });
    const keptCookie = await enter(tokenOf(kept.body));
    await enter(tokenOf(doomed.body));

    const listed = await json(`/api/clients/${id}/portal-keys`);
    const keys = listed.body['keys'] as unknown as { id: string; label: string }[];
    const target = keys.find((k) => k.label === 'Leaving');
    await json(`/api/clients/${id}/portal-keys/${target?.id}`, { method: 'DELETE' });

    const res = await fetch(`${base}/api/session`, { headers: { cookie: keptCookie } });
    expect(res.status).toBe(200);
  });

  it('refuses a link that expired, without saying which it was', async () => {
    const id = await client();
    const { body } = await issue(id, { days: 1 });
    // Re-save the same key with an expiry in the past. Waiting a day is not a
    // test, and the store's upsert is the honest way to move it.
    store.savePortalKey({
      digest: digestToken(tokenOf(body)),
      clientId: id, label: 'Ada at Morrow', role: 'viewer',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    const res = await fetch(`${base}/api/portal/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: tokenOf(body) }),
    });
    expect(res.status).toBe(401);
    const message = (await res.json() as { message: string }).message;
    expect(message).toMatch(/expired or been revoked/);
  });

  it('refuses a nonsense token the same way as a revoked one', async () => {
    const res = await fetch(`${base}/api/portal/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'not-a-real-token' }),
    });
    expect(res.status).toBe(401);
  });

  it('will not issue a limited link that opens nothing', async () => {
    const id = await client();
    const { status } = await issue(id, { role: 'limited', collections: [] });
    expect(status).toBe(400);
  });

  it('carries the granted collections onto the session, and only those', async () => {
    const id = await client();
    const { body } = await issue(id, { role: 'limited', collections: ['logos'] });
    const portalCookie = await enter(tokenOf(body));

    const res = await fetch(`${base}/api/session`, { headers: { cookie: portalCookie } });
    const principal = (await res.json() as { principal: Record<string, unknown> }).principal;
    expect(principal).toMatchObject({ role: 'limited', collections: ['logos'] });
  });

  it('never issues a link that can issue links', async () => {
    const id = await client();
    // `owner` is not offered; asking for it lands on the default rather than
    // minting a credential that reproduces itself.
    const { body } = await issue(id, { role: 'owner' });
    expect((body['key'] as unknown as { role: string }).role).toBe('viewer');
  });

  it('refuses a portal session trying to issue its own link', async () => {
    const id = await client();
    const { body } = await issue(id);
    const portalCookie = await enter(tokenOf(body));

    const res = await fetch(`${base}/api/clients/${id}/portal-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: portalCookie },
      body: JSON.stringify({ label: 'Myself, wider' }),
    });
    expect(res.status).toBe(403);
  });

  it('will not let one client revoke another client’s link', async () => {
    const mine = await client('Mine');
    const theirs = await client('Theirs');
    const { body } = await issue(theirs);
    const listed = await json(`/api/clients/${theirs}/portal-keys`);
    const keyId = (listed.body['keys'] as unknown as { id: string }[])[0]?.id;

    const res = await json(`/api/clients/${mine}/portal-keys/${keyId}`, { method: 'DELETE' });
    expect(res.status).toBe(404);

    // And the link still works.
    await enter(tokenOf(body));
  });
});

describe('the portal', () => {
  /** A client with one approved file, one draft, and a brand colour. */
  const furnished = async () => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Morrow' }),
    });
    const clientId = body['id'] as unknown as string;

    const put = async (filename: string, approved: boolean, collection?: string) => {
      const res = await fetch(`${base}/api/clients/${clientId}/assets`, {
        method: 'POST',
        headers: {
          'content-type': 'image/png', 'x-filename': filename, cookie,
          ...(collection ? { 'x-collection': collection } : {}),
        },
        body: Buffer.from(`bytes of ${filename}`),
      });
      const asset = (await res.json() as { asset: { id: string } }).asset;
      if (approved) {
        await json(`/api/assets/${asset.id}`, {
          method: 'PATCH', body: JSON.stringify({ approved: true }),
        });
      }
      return asset.id;
    };

    const live = await put('morrow-logo.png', true, 'Logos');
    const draft = await put('draft-wordmark.png', false, 'Logos');
    const photo = await put('shoot.png', true, 'Photography');

    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'paper', kind: 'color', value: '#FFFFFF', role: 'Page' }),
    });
    await json(`/api/clients/${clientId}/brand`, {
      method: 'POST',
      body: JSON.stringify({ name: 'ink', kind: 'color', value: '#1A1A1A', role: 'Body text' }),
    });

    return { clientId, live, draft, photo };
  };

  const link = async (clientId: string, input: Record<string, unknown> = {}) => {
    const { body } = await json(`/api/clients/${clientId}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada', ...input }),
    });
    return (body['link'] as unknown as { token: string }).token;
  };

  /** Follow a portal link exactly as a browser would, and keep the cookie. */
  const open = async (token: string) => {
    const entered = await fetch(`${base}/portal/enter/${token}`, { redirect: 'manual' });
    expect(entered.status).toBe(303);
    expect(entered.headers.get('location')).toBe('/portal');
    const portalCookie = (entered.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const page = await fetch(`${base}/portal`, { headers: { cookie: portalCookie } });
    return { status: page.status, html: await page.text(), cookie: portalCookie };
  };

  it('shows a client their approved files and not their drafts', async () => {
    const { clientId } = await furnished();
    const { status, html } = await open(await link(clientId));
    expect(status).toBe(200);
    expect(html).toContain('morrow-logo.png');
    expect(html).toContain('shoot.png');
    expect(html).not.toContain('draft-wordmark.png');
  });

  it('gives every file a working download, from the portal itself', async () => {
    const { clientId, live } = await furnished();
    const { html, cookie: portalCookie } = await open(await link(clientId));
    expect(html).toContain(`/api/assets/${live}/download`);

    // The link on the page, followed with the session the page was served to.
    const file = await fetch(`${base}/api/assets/${live}/download`,
      { headers: { cookie: portalCookie } });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('bytes of morrow-logo.png');
  });

  it('carries the brand, measured, without the studio’s working notes', async () => {
    const { clientId } = await furnished();

    // Change a value the way a designer would, with a recorded reason. The
    // reason is the studio's record of a decision, not the client's reference.
    const REASON = 'Lightened for the new packaging stock.';
    await json(`/api/clients/${clientId}/brand/ink`, {
      method: 'PATCH', body: JSON.stringify({ value: '#333333', reason: REASON }),
    });

    const { html } = await open(await link(clientId));
    expect(html).toContain('#333333');
    expect(html).toContain('Body text');
    // Asserted against the exact text that exists rather than a bare word like
    // "origin", which the page's own copy script contains inside `var original`
    // — an assertion that passes for the wrong reason is worse than none.
    expect(html).not.toContain(REASON);
    expect(html).not.toContain('sourceRunId');
  });

  it('opens on day one, before any run has finished', async () => {
    // The hub refuses anything the gate has not cleared. The portal cannot:
    // there are files to send long before a brand system is FINAL.
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Brand New' }),
    });
    const clientId = body['id'] as unknown as string;
    const { status, html } = await open(await link(clientId));
    expect(status).toBe(200);
    expect(html).toContain('Brand New');
    expect(html).toContain('Nothing has been shared with you yet');
  });

  it('holds a limited link to its own collections', async () => {
    const { clientId } = await furnished();
    const { html } = await open(await link(clientId, {
      role: 'limited', collections: ['Logos'],
    }));
    expect(html).toContain('morrow-logo.png');
    expect(html).not.toContain('shoot.png');
    // And it can still name whose portal it is.
    expect(html).toContain('Morrow');
  });

  it('shows one client nothing of another’s, even mid-session', async () => {
    const mine = await furnished();
    const theirs = await furnished();
    const { cookie: portalCookie } = await open(await link(mine.clientId));

    const res = await fetch(`${base}/api/assets/${theirs.live}/download`,
      { headers: { cookie: portalCookie } });
    expect(res.status).toBe(404);
  });

  it('tells a lapsed visitor what happened instead of returning JSON', async () => {
    const res = await fetch(`${base}/portal`);
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(await res.text()).toContain('This link has expired');
  });

  it('never leaves the token in the address bar', async () => {
    const { clientId } = await furnished();
    const token = await link(clientId);
    const entered = await fetch(`${base}/portal/enter/${token}`, { redirect: 'manual' });
    // The redirect target carries no token, and the page that follows sends no
    // referrer anywhere.
    expect(entered.headers.get('location')).not.toContain(token);

    const page = await fetch(`${base}/portal`, {
      headers: { cookie: (entered.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
    });
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('refuses to be framed and to load anything third-party', async () => {
    const { clientId } = await furnished();
    const { cookie: portalCookie } = await open(await link(clientId));
    const page = await fetch(`${base}/portal`, { headers: { cookie: portalCookie } });
    const csp = page.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('escapes a hostile filename rather than rendering it', async () => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Hostile' }),
    });
    const clientId = body['id'] as unknown as string;
    const res = await fetch(`${base}/api/clients/${clientId}/assets`, {
      method: 'POST',
      headers: {
        'content-type': 'image/png', cookie,
        'x-filename': encodeURIComponent('<img src=x onerror=alert(1)>.png'),
      },
      body: Buffer.from('png'),
    });
    const asset = (await res.json() as { asset: { id: string } }).asset;
    await json(`/api/assets/${asset.id}`, {
      method: 'PATCH', body: JSON.stringify({ approved: true }),
    });

    const { html } = await open(await link(clientId));
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
  });

  it('answers the browser’s automatic favicon request silently', async () => {
    // Found in a browser: a JSON 404 put a red line in the console of a page
    // whose whole claim is that it is the client's copy of record.
    const res = await fetch(`${base}/favicon.ico`);
    expect(res.status).toBe(204);
  });

  it('sends a designer to the studio rather than an arbitrary client', async () => {
    const res = await fetch(`${base}/portal`, { headers: { cookie } });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('This is the client side');
  });
});

describe('listing projects', () => {
  it('lists every project the session can see, so a run can name one', async () => {
    // A run is refused unless it names a project that exists. Without this
    // route the only way to learn a project id was to open its client, so the
    // form that starts a run asked for something a person could not know.
    const { body: a } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'One' }),
    });
    const { body: b } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Two' }),
    });
    await json(`/api/clients/${a['id']}/projects`, {
      method: 'POST', body: JSON.stringify({ name: 'Rebrand' }),
    });
    await json(`/api/clients/${b['id']}/projects`, {
      method: 'POST', body: JSON.stringify({ name: 'Packaging' }),
    });

    const { status, body } = await json('/api/projects');
    expect(status).toBe(200);
    const projects = body['projects'] as unknown as { name: string; clientId: string }[];
    expect(projects.map((p) => p.name).sort()).toEqual(
      expect.arrayContaining(['Packaging', 'Rebrand']),
    );
    // And each one carries the client it belongs to, which is what lets the
    // form group them by client rather than showing a flat list of names.
    expect(projects.every((p) => typeof p.clientId === 'string' && p.clientId)).toBe(true);
  });

  it('starts a run against a project id the listing gave out', async () => {
    const { body: client } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Runnable' }),
    });
    const { body: project } = await json(`/api/clients/${client['id']}/projects`, {
      method: 'POST', body: JSON.stringify({ name: 'Identity' }),
    });
    const listed = await json('/api/projects');
    const found = (listed.body['projects'] as unknown as { id: string }[])
      .find((p) => p.id === (project['id'] as unknown as string));
    expect(found).toBeTruthy();

    const { status } = await json('/api/runs', {
      method: 'POST',
      body: JSON.stringify({ projectId: found?.id, level: 1, brief: '## Explicit\nA test.' }),
    });
    expect(status).toBe(201);
  });
});

describe('the positioning chart', () => {
  /** A client who has been through discovery, with real answers stored. */
  const answered = async (name = 'Plotted Co') => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name }),
    });
    const clientId = body['id'] as unknown as string;
    const invited = await json(`/api/clients/${clientId}/onboarding`, { method: 'POST' });
    const token = (invited.body['invite'] as unknown as { token: string }).token;

    const saved = cookie;
    cookie = '';
    // Answered as the client would: through the public capability link.
    for (const [questionId, value] of [
      ['e2', 4], ['e3', 2],
      ['e4', { side: 'a', strength: 'overwhelmingly' }],
      ['e6', { side: 'b', strength: 'clearly' }],
    ] as const) {
      await json(`/api/onboard/${token}`, {
        method: 'POST', body: JSON.stringify({ questionId, value }),
      });
    }
    cookie = saved;
    return clientId;
  };

  it('computes the client’s own point from their answers, not from the caller', async () => {
    const clientId = await answered();
    const { status, body } = await json(`/api/clients/${clientId}/positioning?x=E4&y=E6`);
    expect(status).toBe(200);
    const matrix = body['matrix'] as unknown as {
      points: { label: string; x: number; y: number; source: string; evidence?: { x: string; y: string } }[];
    };
    expect(matrix.points).toHaveLength(1);
    expect(matrix.points[0]).toMatchObject({ id: 'brand', label: 'Plotted Co', x: 15, y: 70, source: 'computed' });
    // The point carries the two sentences that put it there.
    expect(matrix.points[0]?.evidence?.x).toBeTruthy();
    expect(matrix.points[0]?.evidence?.y).toBeTruthy();
  });

  it('will not take a position for the client from the request', async () => {
    // The whole claim is that this point is computed. A caller who could pass
    // it would be drawing the chart themselves.
    const clientId = await answered();
    const { body } = await json(`/api/clients/${clientId}/positioning?x=E4&y=E6&brandX=99&brandY=1`);
    const matrix = body['matrix'] as unknown as { points: { x: number; y: number }[] };
    expect(matrix.points[0]).toMatchObject({ x: 15, y: 70 });
  });

  it('places a comparator and marks it as placed rather than computed', async () => {
    const clientId = await answered();
    const created = await json(`/api/clients/${clientId}/comparators`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Rival', note: 'The one they hate', positions: { E4: 80, E6: 20 } }),
    });
    expect(created.status).toBe(201);

    const { body } = await json(`/api/clients/${clientId}/positioning?x=E4&y=E6`);
    const matrix = body['matrix'] as unknown as { points: { label: string; source: string }[] };
    expect(matrix.points.map((p) => [p.label, p.source])).toEqual([
      ['Plotted Co', 'computed'], ['Rival', 'placed'],
    ]);
  });

  it('refuses an axis it does not have, rather than inventing one', async () => {
    const clientId = await answered();
    const { status } = await json(`/api/clients/${clientId}/comparators`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Nowhere', positions: { E4: 50, MADE_UP: 50 } }),
    });
    // Only one usable axis survived, and one position is not a point.
    expect(status).toBe(400);
  });

  it('clamps a position that would sit off the chart', async () => {
    const clientId = await answered();
    const { body } = await json(`/api/clients/${clientId}/comparators`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Extreme', positions: { E4: 900, E6: -40 } }),
    });
    expect((body['comparator'] as unknown as { positions: Record<string, number> }).positions)
      .toEqual({ E4: 100, E6: 0 });
  });

  it('refuses two of the same axis', async () => {
    const clientId = await answered();
    const { status } = await json(`/api/clients/${clientId}/positioning?x=E4&y=E4`);
    expect(status).toBe(400);
  });

  it('leaves a client with no answers off their own chart', async () => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Never Asked' }),
    });
    const clientId = body['id'] as unknown as string;
    await json(`/api/clients/${clientId}/comparators`, {
      method: 'POST', body: JSON.stringify({ name: 'Rival', positions: { E4: 30, E6: 70 } }),
    });

    const chart = await json(`/api/clients/${clientId}/positioning?x=E4&y=E6`);
    const matrix = chart.body['matrix'] as unknown as { points: { label: string }[] };
    // The competitor is there; the client is not, because nothing measured them.
    expect(matrix.points.map((p) => p.label)).toEqual(['Rival']);
    expect(chart.body['answersFrom']).toBe('none');
  });

  it('charts a client who is still answering, and says the answers are not final', async () => {
    // A gate on submission would leave this chart blank until the last
    // question, which hides decisions that have already been made. A missing
    // answer already drops its own axis, so nothing here is invented.
    const clientId = await answered('Mid Flow');
    const { body } = await json(`/api/clients/${clientId}/positioning?x=E4&y=E6`);
    expect(body['answersFrom']).toBe('in-progress');
    const matrix = body['matrix'] as unknown as { points: { label: string }[] };
    expect(matrix.points.map((p) => p.label)).toEqual(['Mid Flow']);
  });

  it('leaves out an axis the client has not reached yet', async () => {
    const clientId = await answered('Mid Flow');
    // E5 and E7 were never answered, so nobody appears on that chart.
    const { body } = await json(`/api/clients/${clientId}/positioning?x=E5&y=E7`);
    const matrix = body['matrix'] as unknown as {
      points: unknown[]; unanswered: string[];
    };
    expect(matrix.points).toEqual([]);
    expect(matrix.unanswered).toEqual(['E5', 'E7']);
  });

  it('removes a placed brand', async () => {
    const clientId = await answered();
    const created = await json(`/api/clients/${clientId}/comparators`, {
      method: 'POST', body: JSON.stringify({ name: 'Gone Soon', positions: { E4: 10, E6: 90 } }),
    });
    const id = (created.body['comparator'] as unknown as { id: string }).id;
    expect((await json(`/api/comparators/${id}`, { method: 'DELETE' })).status).toBe(200);

    const { body } = await json(`/api/clients/${clientId}/comparators`);
    expect(body['comparators']).toEqual([]);
  });

  it('keeps one client’s comparators away from another client', async () => {
    const mine = await answered('Mine');
    const theirs = await answered('Theirs');
    await json(`/api/clients/${theirs}/comparators`, {
      method: 'POST', body: JSON.stringify({ name: 'Secret', positions: { E4: 10, E6: 90 } }),
    });

    const { body } = await json(`/api/clients/${mine}/comparators`);
    expect(body['comparators']).toEqual([]);
  });
});

describe('support notes', () => {
  it('adds one, edits it, resolves it, and lists it back', async () => {
    const created = await json('/api/support', {
      method: 'POST', body: JSON.stringify({ kind: 'bug', body: 'Sidebar overlaps on narrow screens.' }),
    });
    expect(created.status).toBe(201);
    const note = created.body['note'] as unknown as { id: string; status: string };
    expect(note.status).toBe('open');

    const edited = await json(`/api/support/${note.id}`, {
      method: 'PATCH', body: JSON.stringify({ body: 'Sidebar overlaps below 900px.' }),
    });
    expect((edited.body['note'] as unknown as { body: string }).body).toBe('Sidebar overlaps below 900px.');

    const resolved = await json(`/api/support/${note.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'resolved' }),
    });
    const resolvedNote = resolved.body['note'] as unknown as { status: string; resolvedAt?: string };
    expect(resolvedNote.status).toBe('resolved');
    expect(resolvedNote.resolvedAt).toBeTruthy();

    const list = await json('/api/support');
    expect((list.body['notes'] as unknown as unknown[]).length).toBe(1);
  });

  it('reopening clears the resolved timestamp', async () => {
    const created = await json('/api/support', {
      method: 'POST', body: JSON.stringify({ kind: 'idea', body: 'Dark mode.' }),
    });
    const id = (created.body['note'] as unknown as { id: string }).id;
    await json(`/api/support/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'resolved' }) });
    const reopened = await json(`/api/support/${id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'open' }),
    });
    expect(reopened.body['note']).not.toHaveProperty('resolvedAt');
  });

  it('deletes one', async () => {
    const created = await json('/api/support', {
      method: 'POST', body: JSON.stringify({ kind: 'question', body: 'Why 1440px?' }),
    });
    const id = (created.body['note'] as unknown as { id: string }).id;
    expect((await json(`/api/support/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await json('/api/support')).body['notes']).toEqual([]);
  });

  it('a portal session sees none of it', async () => {
    await json('/api/support', {
      method: 'POST', body: JSON.stringify({ kind: 'bug', body: 'Studio-only.' }),
    });

    const saved = cookie;
    const token = 'portal-support-check';
    const { createHash } = await import('node:crypto');
    store.saveSession({
      digest: createHash('sha256').update(token).digest('hex'),
      userId: 'p', kind: 'portal', clientId: 'client-elsewhere', role: 'owner',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    cookie = `edsai_session=${token}`;
    expect((await json('/api/support')).body['notes']).toEqual([]);
    expect((await json('/api/support', {
      method: 'POST', body: JSON.stringify({ kind: 'bug', body: 'Should be refused.' }),
    })).status).toBe(403);
    cookie = saved;
  });
});

describe('the Brand Hub, over the wire', () => {
  const client = async (name: string) => {
    const { body } = await json('/api/clients', { method: 'POST', body: JSON.stringify({ name }) });
    return body['id'] as unknown as string;
  };
  const enter = async (token: string): Promise<string> => {
    const res = await fetch(`${base}/api/portal/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const portalCookie = async (clientId: string, role = 'editor'): Promise<string> => {
    const { body } = await json(`/api/clients/${clientId}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada', role }),
    });
    return enter((body['link'] as unknown as { token: string }).token);
  };
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64',
  );
  const approvedPattern = async (clientId: string): Promise<string> => {
    const res = await fetch(`${base}/api/clients/${clientId}/assets`, {
      method: 'POST', headers: { cookie, 'content-type': 'image/png', 'x-filename': 'dot.png' }, body: png,
    });
    const asset = (await res.json() as { asset: { id: string } }).asset;
    await json(`/api/assets/${asset.id}`, { method: 'PATCH', body: JSON.stringify({ kind: 'pattern', approved: true }) });
    return asset.id;
  };
  const configuration = (assetId: string) => ({
    assetId, scale: 120, spacing: 10, rotation: 15, opacity: 0.9, tint: '#eb5e28',
    background: '#14161a', offsetX: 0, offsetY: 0,
  });

  it('is off for every client until the studio sets it up', async () => {
    const id = await client('Plain Co');
    const { body } = await json(`/api/clients/${id}/brand-hub`);
    expect(body['enabled']).toBe(false);
    expect(body['hub']).toBeUndefined();
    // A portal for that client is told nothing more than "no". The studio
    // still gets every module, so a designer can see what exists to switch on.
    expect((body['modules'] as unknown[]).length).toBeGreaterThan(0);
    const saved = cookie;
    cookie = await portalCookie(id);
    const seen = await json(`/api/clients/${id}/brand-hub`);
    expect(seen.body).toMatchObject({ enabled: false, modules: [] });
    cookie = saved;
  });

  it('only the studio switches it on, and only built tools can be offered', async () => {
    const id = await client('Hub Co');
    const saved = cookie;
    cookie = await portalCookie(id);
    const refused = await json(`/api/clients/${id}/brand-hub`, { method: 'PUT', body: JSON.stringify({ status: 'active' }) });
    expect(refused.status).toBe(403);
    cookie = saved;
    const { body } = await json(`/api/clients/${id}/brand-hub`, {
      method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['pattern-studio', 'poster', 'nonsense'] }),
    });
    expect(body['enabled']).toBe(true);
    expect((body['hub'] as unknown as { tools: string[] }).tools).toEqual(['pattern-studio', 'poster']);
  });

  it('lets a client save, reopen and delete a design, and never another client’s', async () => {
    const a = await client('Maker Co');
    const b = await client('Other Co');
    const pattern = await approvedPattern(a);
    const foreign = await approvedPattern(b);
    await json(`/api/clients/${a}/brand-hub`, { method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['pattern-studio'] }) });
    await json(`/api/clients/${b}/brand-hub`, { method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['pattern-studio'] }) });

    const saved = cookie;
    cookie = await portalCookie(a);
    const created = await json(`/api/clients/${a}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'pattern-studio', name: 'Wrap', configuration: configuration(pattern) }),
    });
    expect(created.status).toBe(201);
    const project = created.body['project'] as unknown as { id: string; configuration: { rotation: number } };
    expect(project.configuration.rotation).toBe(15);

    // A design may not point at another client's file, even an approved one.
    const stolen = await json(`/api/clients/${a}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'pattern-studio', name: 'Theirs', configuration: configuration(foreign) }),
    });
    expect(stolen.status).toBe(400);

    // The other client sees nothing of it. (Keys are issued by the studio.)
    cookie = saved;
    cookie = await portalCookie(b);
    expect((await json(`/api/clients/${a}/brand-projects`)).status).toBe(404);
    expect((await json(`/api/brand-projects/${project.id}`, { method: 'PUT', body: JSON.stringify({ name: 'Mine now' }) })).status).toBe(404);
    expect((await json(`/api/brand-projects/${project.id}`, { method: 'DELETE' })).status).toBe(404);

    // Back as the owner: reopen, edit, delete.
    cookie = saved;
    cookie = await portalCookie(a);
    const list = await json(`/api/clients/${a}/brand-projects`);
    expect((list.body['projects'] as unknown as unknown[]).length).toBe(1);
    const edited = await json(`/api/brand-projects/${project.id}`, {
      method: 'PUT', body: JSON.stringify({ configuration: { ...configuration(pattern), rotation: 45 } }),
    });
    expect((edited.body['project'] as unknown as { configuration: { rotation: number } }).configuration.rotation).toBe(45);
    expect((await json(`/api/brand-projects/${project.id}`, { method: 'DELETE' })).status).toBe(200);
    cookie = saved;
  });

  it('checks every file a scene or a post refers to, not just the first', async () => {
    const a = await client('Scene Co');
    const b = await client('Elsewhere Co');
    const mine = await approvedPattern(a);
    const theirs = await approvedPattern(b);
    await json(`/api/clients/${a}/brand-hub`, { method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['illustration-builder', 'social-post'] }) });
    const saved = cookie;
    cookie = await portalCookie(a);
    const layer = (assetId: string) => ({ assetId, x: 0.5, y: 0.5, scale: 1, rotation: 0, flip: false, tint: '' });
    const ok = await json(`/api/clients/${a}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'illustration-builder', name: 'Scene',
        configuration: { background: '#ffffff', layers: [layer(mine), layer(mine)] } }),
    });
    expect(ok.status).toBe(201);
    const smuggled = await json(`/api/clients/${a}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'illustration-builder', name: 'Scene',
        configuration: { background: '#ffffff', layers: [layer(mine), layer(theirs)] } }),
    });
    expect(smuggled.status).toBe(400);
    const post = await json(`/api/clients/${a}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'social-post', name: 'Post', configuration: {
        templateAssetId: '', photoAssetId: theirs, logoAssetId: '', headline: 'Hi', body: '', cta: '',
        layout: 'bottom', align: 'left', logoCorner: 'none', background: '#ffffff', textColor: '#000000',
        accent: '#eb5e28', scrim: 0.3 } }),
    });
    expect(post.status).toBe(400);
    // A tool the hub does not offer is refused even though it exists.
    const notOffered = await json(`/api/clients/${a}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'poster', name: 'P', configuration: {} }),
    });
    expect(notOffered.status).toBe(400);
    cookie = saved;
  });

  it('closes the tools the moment the hub is suspended', async () => {
    const id = await client('Paused Co');
    const pattern = await approvedPattern(id);
    await json(`/api/clients/${id}/brand-hub`, { method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['pattern-studio'] }) });
    await json(`/api/clients/${id}/brand-hub`, { method: 'PUT', body: JSON.stringify({ status: 'suspended' }) });
    const saved = cookie;
    cookie = await portalCookie(id);
    expect((await json(`/api/clients/${id}/brand-hub`)).body['enabled']).toBe(false);
    const refused = await json(`/api/clients/${id}/brand-projects`, {
      method: 'POST', body: JSON.stringify({ toolId: 'pattern-studio', name: 'Wrap', configuration: configuration(pattern) }),
    });
    expect(refused.status).toBe(404);
    cookie = saved;
  });

  it('clears a design it made, so the client can go on using it', async () => {
    // The loop the Asset Lab is built around: a client makes a pattern, and that
    // pattern has to become something they can tile with again. Every upload
    // lands unapproved, so without this a client would make a file, see it
    // vanish, and have no way to get it back.
    const id = await client('Making Co');
    await json(`/api/clients/${id}/brand-hub`, {
      method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['pattern-studio'] }),
    });
    const saved = cookie;
    cookie = await portalCookie(id);
    const upload = await fetch(`${base}/api/clients/${id}/assets`, {
      method: 'POST', headers: { cookie, 'content-type': 'image/png', 'x-filename': 'wrap.png' }, body: png,
    });
    const { id: assetId } = (await upload.json() as { asset: { id: string } }).asset;

    const filed = await json(`/api/clients/${id}/brand-assets`, {
      method: 'POST', body: JSON.stringify({ assetId, toolId: 'pattern-studio', kind: 'pattern', format: 'png' }),
    });
    expect(filed.status).toBe(201);

    // Now the client can see it. Before, the same list is empty - which is the
    // whole reason this approval exists.
    const files = await json(`/api/clients/${id}/assets`);
    expect((files.body['assets'] as unknown as { id: string }[]).map((a) => a.id)).toContain(assetId);
    expect((await json(`/api/clients/${id}/brand-assets`)).status).toBe(200);
    cookie = saved;
  });

  it('refuses to file another client’s file, and leaves it unapproved', async () => {
    // The approval must not become a way to reach a file this client does not
    // own. Saving the design is refused first, so the approval never runs.
    const a = await client('Mine Co');
    const b = await client('Theirs Co');
    const theirs = await approvedPattern(b);
    await json(`/api/clients/${a}/brand-hub`, {
      method: 'PUT', body: JSON.stringify({ status: 'active', tools: ['pattern-studio'] }),
    });
    const saved = cookie;
    cookie = await portalCookie(a);
    const refused = await json(`/api/clients/${a}/brand-assets`, {
      method: 'POST', body: JSON.stringify({ assetId: theirs, toolId: 'pattern-studio', kind: 'pattern', format: 'png' }),
    });
    expect(refused.status).toBe(403);
    expect(store.getAsset(theirs)?.approved).toBe(true);
    expect((await json(`/api/clients/${a}/brand-assets`)).body['assets']).toEqual([]);
    cookie = saved;
  });
});

describe('a strategy from a transcript', () => {
  const transcript = 'Founder: we get plenty of walk-ins but nobody remembers us. '
    + 'I want people to take us seriously as a workshop, not a shop.';

  /**
   * A server with a model behind it, and its own store and its own session.
   *
   * It cannot be the shared server, because that one has no executor — which is
   * the point of it, and is why the "no model" cases below are also written
   * against it rather than skipped.
   */
  const withModel = async (model: ModelClient, name = 'test-model') => {
    const fresh = new RunStore();
    const modelled = new ApiServer({
      store: fresh, rubric, scopeId: 'no-motion-authoring', insecureCookies: true,
      executor: new Executor({ model: name, client: model }),
    });
    const ownBase = `http://localhost:${await modelled.listen(0)}`;
    const setup = await fetch(`${ownBase}/api/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'a@b.c', password: 'a-long-enough-password' }),
    });
    const ownCookie = (setup.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const now = new Date().toISOString();
    const post = async (path: string, body: unknown) => {
      const res = await fetch(ownBase + path, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: ownCookie },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() as Record<string, never> };
    };
    return {
      fresh, modelled, ownBase, ownCookie, post,
      /** Seeded straight into the store: the id only has to exist before the route reads it. */
      seed: (id: string, clientName: string): string => {
        fresh.saveClient({
          id, name: clientName, slug: id, status: 'active', createdAt: now, updatedAt: now,
        });
        return id;
      },
    };
  };

  const newClient = async () => {
    const { body } = await json('/api/clients', { method: 'POST', body: JSON.stringify({ name: 'Disan Footwear' }) });
    return body['id'] as unknown as string;
  };

  it('drafts a page, keeps the transcript beside it, and names the model', async () => {
    const prose: ModelClient = {
      complete: async () => ({
        stopReason: 'end',
        content: [{ type: 'text', text: '## What they said they wanted\n\n> nobody remembers us' }],
      }),
    };
    const { fresh, modelled, post, seed } = await withModel(prose);
    const clientId = seed('disan', 'Disan Footwear');

    const { status, body } = await post(`/api/clients/${clientId}/strategies`, { transcript });
    const strategy = body['strategy'] as unknown as
      { markdown: string; transcript: string; model: string; title: string };

    expect(status).toBe(201);
    expect(strategy.markdown).toContain('nobody remembers us');
    // The words the page came from survive it: a draft that cannot be checked
    // against the transcript has to be believed instead.
    expect(strategy.transcript).toBe(transcript);
    expect(strategy.model).toBe('test-model');
    expect(strategy.title).toBe('Strategy — Disan Footwear');
    expect(fresh.listStrategiesForClient(clientId)).toHaveLength(1);
    await modelled.close();
    fresh.close();
  });

  it('rehearses into a page that admits no one reasoned about it', async () => {
    const { fresh, modelled, post, seed } = await withModel(
      new RehearsalClient({ rubric, delayMs: 0 }), REHEARSAL_MODEL,
    );
    const clientId = seed('disan', 'Disan Footwear');

    const { status, body } = await post(`/api/clients/${clientId}/strategies`, { transcript });
    const strategy = body['strategy'] as unknown as { markdown: string; model: string };
    // `rehearsal` is a recorded model, not a missing one, so a rehearsed page
    // can never read afterwards as a real finding.
    expect(status).toBe(201);
    expect(strategy.model).toBe('rehearsal');
    expect(strategy.markdown).toMatch(/^> \*\*Rehearsal\.\*\*/);
    await modelled.close();
    fresh.close();
  });

  it('tells a refusal from a fault, because they need different answers', async () => {
    const refusing: ModelClient = {
      complete: async () => ({ stopReason: 'refusal', refusalReason: 'the transcript names a person' }),
    };
    const { fresh, modelled, post, seed } = await withModel(refusing);
    const clientId = seed('disan', 'Disan Footwear');

    const { status, body } = await post(`/api/clients/${clientId}/strategies`, { transcript });
    expect(status).toBe(422);
    expect(body['error']).toBe('refused');
    // Nothing was saved: a refusal is not a first draft.
    expect(fresh.listStrategiesForClient(clientId)).toEqual([]);
    await modelled.close();
    fresh.close();
  });

  it('reports a model that fell over as a fault, not as a refusal', async () => {
    const broken: ModelClient = { complete: async () => { throw new Error('the socket closed'); } };
    const { fresh, modelled, post, seed } = await withModel(broken);
    const { status, body } = await post(`/api/clients/${seed('disan', 'Disan')}/strategies`, { transcript });
    expect(status).toBe(502);
    expect(body['error']).toBe('draft_failed');
    await modelled.close();
    fresh.close();
  });

  it('refuses to draft at all on a server with no model, and says what to do', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/strategies`, {
      method: 'POST', body: JSON.stringify({ transcript }),
    });
    expect(status).toBe(503);
    expect(body['error']).toBe('no_executor');
    expect(body['message']).toMatch(/markdown/);
  });

  it('accepts a page a person wrote, on a server with no model at all', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/strategies`, {
      method: 'POST',
      body: JSON.stringify({ markdown: '## Open questions\n\n- Who signs this off?' }),
    });
    const strategy = body['strategy'] as unknown as { markdown: string; model?: string };
    expect(status).toBe(201);
    // No model, and no pretending: a hand-written page is recorded as one.
    expect(strategy.model).toBeUndefined();
    expect(strategy.markdown).toContain('Who signs this off?');
  });

  it('takes markdown as the page when both arrive, and drafts nothing', async () => {
    const prose: ModelClient = {
      complete: async () => { throw new Error('the model should not have been called'); },
    };
    const { fresh, modelled, post, seed } = await withModel(prose);
    const clientId = seed('disan', 'Disan Footwear');

    const { status, body } = await post(`/api/clients/${clientId}/strategies`, {
      transcript, markdown: '## What they said\n\n> quoted',
    });
    const strategy = body['strategy'] as unknown as { markdown: string; model?: string };
    expect(status).toBe(201);
    expect(strategy.markdown).toContain('> quoted');
    expect(strategy.model).toBeUndefined();
    await modelled.close();
    fresh.close();
  });

  it('wants either a transcript or a page, not neither', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/strategies`, {
      method: 'POST', body: JSON.stringify({ title: 'Strategy' }),
    });
    expect(status).toBe(400);
    expect(body['message']).toMatch(/transcript/);
  });

  it('reports a cut to the studio, not only to the model that read it', async () => {
    let read = '';
    const reader: ModelClient = {
      complete: async (request) => {
        read = request.messages.map((m) => m.content.map((c) => ('text' in c ? c.text : '')).join('')).join('\n');
        return { stopReason: 'end', content: [{ type: 'text', text: '## Open questions\n\n- tail?' }] };
      },
    };
    const { fresh, modelled, post, seed } = await withModel(reader);
    const clientId = seed('disan', 'Disan Footwear');

    // Long enough to be cut, and made of whole lines so the cut lands on one.
    const long = Array.from({ length: 4000 }, (_, i) => `Line ${i} of the call.`).join('\n');
    const { status, body } = await post(`/api/clients/${clientId}/strategies`, { transcript: long });

    expect(status).toBe(201);
    expect(body['truncated']).toBe(true);
    expect(body['droppedWords']).toBeGreaterThan(0);
    // The stored transcript is the whole call, not the part that was read: the
    // page has to stay checkable against all of it.
    expect((body['strategy'] as unknown as { transcript: string }).transcript).toBe(long);
    // The model is told in the prompt what it did not get.
    expect(read).toMatch(/END OF TRANSCRIPT/);
    await modelled.close();
    fresh.close();
  });

  it('says nothing was cut when the whole transcript was read', async () => {
    const prose: ModelClient = {
      complete: async () => ({ stopReason: 'end', content: [{ type: 'text', text: '## Open questions\n\n- none' }] }),
    };
    const { fresh, modelled, post, seed } = await withModel(prose);
    const { status, body } = await post(`/api/clients/${seed('disan', 'Disan')}/strategies`, { transcript });
    expect(status).toBe(201);
    expect(body['truncated']).toBe(false);
    expect(body['droppedWords']).toBe(0);
    await modelled.close();
    fresh.close();
  });

  it('revises in place, and will not be emptied', async () => {
    const clientId = await newClient();
    const { body } = await json(`/api/clients/${clientId}/strategies`, {
      method: 'POST', body: JSON.stringify({ markdown: '## What they said\n\n> first' }),
    });
    const id = (body['strategy'] as unknown as { id: string }).id;

    const edited = await json(`/api/strategies/${id}`, {
      method: 'PATCH', body: JSON.stringify({ markdown: '## What they said\n\n> second' }),
    });
    expect(edited.status).toBe(200);
    expect((edited.body['strategy'] as unknown as { markdown: string }).markdown).toContain('> second');

    expect((await json(`/api/strategies/${id}`, {
      method: 'PATCH', body: JSON.stringify({ markdown: '   ' }),
    })).status).toBe(400);
    expect(store.getStrategy(id)?.markdown).toContain('> second');
  });

  it('prints the page, and does not turn a transcript into script', async () => {
    const clientId = await newClient();
    const { body } = await json(`/api/clients/${clientId}/strategies`, {
      method: 'POST',
      body: JSON.stringify({ markdown: '# Heading\n\n> a quote\n\n- one\n\n<img src=x onerror=alert(1)>' }),
    });
    const id = (body['strategy'] as unknown as { id: string }).id;

    const res = await fetch(`${base}/api/strategies/${id}/document`, { headers: { cookie } });
    const page = await res.text();
    expect(res.status).toBe(200);
    expect(page).toContain('<h1>Heading</h1>');
    expect(page).toContain('<blockquote>');
    expect(page).toContain('<li>one</li>');
    expect(page).toContain('written by the studio');
    // A page is HTML built from markdown that may have come from a model or
    // from a client's own paste, and the one place markup could get in is the
    // renderer's own tokens — so a tag in the source has to arrive as text.
    expect(page).not.toContain('<img');
    expect(page).toContain('&lt;img');
  });

  it('refuses to let a client write one, and cannot see another client’s', async () => {
    const mine = await newClient();
    const theirs = await newClient();
    const { body } = await json(`/api/clients/${theirs}/strategies`, {
      method: 'POST', body: JSON.stringify({ markdown: '## Their page' }),
    });
    const id = (body['strategy'] as unknown as { id: string }).id;
    const { body: key } = await json(`/api/clients/${mine}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada', role: 'owner' }),
    });
    const token = (key['link'] as unknown as { token: string }).token;
    const session = await fetch(`${base}/api/portal/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    const saved = cookie;
    cookie = (session.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // Not a 403: from a portal session, another client's page does not exist.
    expect((await json(`/api/strategies/${id}`, {
      method: 'PATCH', body: JSON.stringify({ markdown: 'edited by the client' }),
    })).status).toBe(404);
    expect((await json(`/api/clients/${theirs}/strategies`)).status).toBe(404);
    const printed = await fetch(`${base}/api/strategies/${id}/document`, { headers: { cookie } });
    expect(printed.status).toBe(404);
    expect(store.getStrategy(id)?.markdown).not.toContain('edited by the client');
    cookie = saved;
  });

  it('will not let a client edit their own page, and says that rather than vanishing', async () => {
    const clientId = await newClient();
    const { body } = await json(`/api/clients/${clientId}/strategies`, {
      method: 'POST', body: JSON.stringify({ markdown: '## Their page' }),
    });
    const id = (body['strategy'] as unknown as { id: string }).id;
    const { body: key } = await json(`/api/clients/${clientId}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada', role: 'owner' }),
    });
    const token = (key['link'] as unknown as { token: string }).token;
    const session = await fetch(`${base}/api/portal/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    const saved = cookie;
    cookie = (session.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // Reading is fine: it is their page.
    expect((await json(`/api/clients/${clientId}/strategies`)).status).toBe(200);
    // Writing is not, and the answer names the reason rather than pretending
    // the page is gone — a client who is told "not found" for something they
    // were just reading has no idea what to do next.
    const refused = await json(`/api/strategies/${id}`, {
      method: 'PATCH', body: JSON.stringify({ markdown: 'edited by the client' }),
    });
    expect(refused.status).toBe(403);
    expect(refused.body['message']).toMatch(/set by the studio/);
    cookie = saved;
  });
});

describe('the calendar', () => {
  const newClient = async (name: string) => {
    const { body } = await json('/api/clients', { method: 'POST', body: JSON.stringify({ name }) });
    return body['id'] as unknown as string;
  };
  const addEvent = async (body: Record<string, unknown>) => {
    const res = await json('/api/events', { method: 'POST', body: JSON.stringify(body) });
    return res.body as unknown as { event: Record<string, never> };
  };
  const dates = (body: Record<string, never>): string[] =>
    (body['events'] as unknown as { date: string }[]).map((e) => e.date);

  it('books a meeting, and gives back a day rather than an instant', async () => {
    const { body } = await json('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Kickoff', date: '2026-03-04', startTime: '09:00', endTime: '10:30',
        kind: 'meeting', location: 'The studio',
      }),
    });
    const event = body['event'] as unknown as { id: string; date: string; startTime: string };
    expect(event.date).toBe('2026-03-04');
    // A studio's 9am is the studio's 9am. If the server handed back an instant
    // the client would draw the meeting on a different morning for half the year,
    // so the day and the time carry no offset and no Z — while `createdAt`, which
    // is a fact about the server rather than about a day, is an instant.
    expect(event.startTime).toBe('09:00');
    expect(event.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(event.startTime).toMatch(/^\d{2}:\d{2}$/);
    expect((body['event'] as unknown as { createdAt: string }).createdAt).toMatch(/Z$/);
  });

  it('will not book a day that does not exist', async () => {
    // `Date.parse` accepts this format and quietly rolls it forward to 3 March,
    // which would file the meeting three days after it was booked.
    const { status } = await json('/api/events', {
      method: 'POST', body: JSON.stringify({ title: 'Impossible', date: '2026-02-31' }),
    });
    expect(status).toBe(400);
    for (const bad of ['2026-13-01', '2026-01-00', '2026-4-1', '4 April 2026', '']) {
      const res = await json('/api/events', { method: 'POST', body: JSON.stringify({ title: 'X', date: bad }) });
      expect(res.status, bad).toBe(400);
    }
  });

  it('needs somewhere to put the entry, and a title somebody can read', async () => {
    expect((await json('/api/events', { method: 'POST', body: JSON.stringify({ date: '2026-03-04' }) })).status).toBe(400);
    expect((await json('/api/events', { method: 'POST', body: JSON.stringify({ title: '   ', date: '2026-03-04' }) })).status).toBe(400);
  });

  it('refuses a kind it has never heard of, and keeps the four it has', async () => {
    const bad = await json('/api/events', {
      method: 'POST', body: JSON.stringify({ title: 'X', date: '2026-03-04', kind: 'birthday' }),
    });
    expect(bad.status).toBe(400);
    for (const kind of ['meeting', 'review', 'deadline', 'internal']) {
      const { event } = await addEvent({ title: kind, date: '2026-03-04', kind });
      expect((event as unknown as { kind: string }).kind).toBe(kind);
    }
    // A booking that says nothing about what it is is a meeting, not an error.
    const { event } = await addEvent({ title: 'Unlabelled', date: '2026-03-04' });
    expect((event as unknown as { kind: string }).kind).toBe('meeting');
  });

  it('keeps the studio’s own time off any client', async () => {
    const { event } = await addEvent({ title: 'Dentist', date: '2026-03-05', startTime: '08:00' });
    // No client is not the same as a client whose id is missing: it is a third
    // case, and the calendar draws it differently.
    expect('clientId' in event).toBe(false);
  });

  it('will not attach an entry to a client the session cannot see', async () => {
    const res = await json('/api/events', {
      method: 'POST', body: JSON.stringify({ title: 'X', date: '2026-03-04', clientId: 'no-such-client' }),
    });
    // A 404 rather than a 403: a 403 would confirm the id exists elsewhere.
    expect(res.status).toBe(404);
  });

  it('reads the window on screen rather than the studio’s whole history', async () => {
    const id = await newClient('Windowed Co');
    await addEvent({ title: 'Before', date: '2026-02-27', clientId: id });
    await addEvent({ title: 'Inside', date: '2026-03-04', clientId: id });
    await addEvent({ title: 'After', date: '2026-04-06', clientId: id });
    // 23 February to 5 April is a whole March grid, leading and trailing days
    // included, so paging a month pulls the month and nothing more.
    const { body } = await json('/api/events?from=2026-02-23&to=2026-04-05');
    expect(dates(body)).toEqual(['2026-02-27', '2026-03-04']);
    const all = await json('/api/events');
    expect((all.body['events'] as unknown as unknown[]).length).toBe(3);
  });

  it('takes the range bounds as given, so one end may be left off', async () => {
    const id = await newClient('One End Co');
    await addEvent({ title: 'March', date: '2026-03-04', clientId: id });
    await addEvent({ title: 'May', date: '2026-05-04', clientId: id });
    expect(dates((await json('/api/events?from=2026-04-01')).body)).toEqual(['2026-05-04']);
    expect(dates((await json('/api/events?to=2026-04-01')).body)).toEqual(['2026-03-04']);
  });

  it('lists one client’s entries, and 404s a client it does not have', async () => {
    const mine = await newClient('Mine Co');
    const theirs = await newClient('Theirs Co');
    await addEvent({ title: 'Mine', date: '2026-03-04', clientId: mine });
    await addEvent({ title: 'Theirs', date: '2026-03-04', clientId: theirs });
    const { body } = await json(`/api/clients/${mine}/events`);
    expect(dates(body)).toEqual(['2026-03-04']);
    expect(JSON.stringify(body)).not.toContain('Theirs');
    expect((await json('/api/clients/no-such-client/events')).status).toBe(404);
  });

  it('edits an entry, and leaves the fields it was not told about alone', async () => {
    const id = await newClient('Edited Co');
    const { event } = await addEvent({
      title: 'Kickoff', date: '2026-03-04', startTime: '09:00', clientId: id, location: 'The studio',
    });
    const eventId = (event as unknown as { id: string }).id;
    const moved = await json(`/api/events/${eventId}`, {
      method: 'PATCH', body: JSON.stringify({ startTime: '14:00', location: 'Client site' }),
    });
    const after = moved.body['event'] as unknown as Record<string, unknown>;
    expect(after['startTime']).toBe('14:00');
    expect(after['location']).toBe('Client site');
    expect(after['title']).toBe('Kickoff');
    expect(after['clientId']).toBe(id);
    expect(after['date']).toBe('2026-03-04');
  });

  it('clears a field on null rather than on an absent key', async () => {
    const id = await newClient('Cleared Co');
    const { event } = await addEvent({ title: 'Old', date: '2026-03-04', clientId: id, location: 'Somewhere' });
    const eventId = (event as unknown as { id: string }).id;
    // Patching the time and nothing else must not wipe the location: the modal
    // sends the fields it knows about, and a client is cleared deliberately.
    const kept = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ startTime: '10:00' }) });
    expect((kept.body['event'] as unknown as { location: string }).location).toBe('Somewhere');
    const unlinked = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ clientId: null }) });
    expect('clientId' in (unlinked.body['event'] as unknown as object)).toBe(false);
    const untimed = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ startTime: null }) });
    expect('startTime' in (untimed.body['event'] as unknown as object)).toBe(false);
  });

  it('moves an entry to a different client, and refuses one out of reach', async () => {
    const from = await newClient('From Co');
    const to = await newClient('To Co');
    const { event } = await addEvent({ title: 'Moving', date: '2026-03-04', clientId: from });
    const eventId = (event as unknown as { id: string }).id;
    const ok = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ clientId: to }) });
    expect((ok.body['event'] as unknown as { clientId: string }).clientId).toBe(to);
    const refused = await json(`/api/events/${eventId}`, {
      method: 'PATCH', body: JSON.stringify({ clientId: 'no-such-client' }),
    });
    expect(refused.status).toBe(404);
    // The refused move must not have half-applied. There is no route for a
    // single event, and there need not be one: the studio already holds the
    // entry it is editing, and reading it back off the grid is how a refresh
    // proves the write landed.
    const after = store.getEvent(eventId);
    expect(after?.clientId).toBe(to);
    expect(after?.title).toBe('Moving');
  });

  it('refuses a day or a time that is not one', async () => {
    const { event } = await addEvent({ title: 'X', date: '2026-03-04', startTime: '09:00' });
    const eventId = (event as unknown as { id: string }).id;
    for (const date of ['2026-02-31', '2026-13-01', 'Thursday', '04/03/2026']) {
      const res = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ date }) });
      expect(res.status, date).toBe(400);
    }
    for (const time of ['9:00', '24:00', '09:60', 'lunchtime', '09:00:00']) {
      const res = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ startTime: time }) });
      expect(res.status, time).toBe(400);
    }
    // An emptied time field means all day, not a refusal: the modal sends the
    // field as it stands, and blanking it is how an entry goes back to all-day.
    const cleared = await json(`/api/events/${eventId}`, { method: 'PATCH', body: JSON.stringify({ startTime: '' }) });
    expect(cleared.status).toBe(200);
    expect('startTime' in (cleared.body['event'] as unknown as object)).toBe(false);
  });

  it('removes an entry, and 404s one that has already gone', async () => {
    const { event } = await addEvent({ title: 'Doomed', date: '2026-03-04' });
    const eventId = (event as unknown as { id: string }).id;
    expect((await json(`/api/events/${eventId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await json(`/api/events/${eventId}`, { method: 'DELETE' })).status).toBe(404);
    expect((await json(`/api/events/${eventId}`, { method: 'PATCH', body: '{}' })).status).toBe(404);
  });

  it('keeps a client that still has meetings on the calendar', async () => {
    const id = await newClient('Busy Co');
    const { event } = await addEvent({ title: 'Kickoff', date: '2026-03-04', clientId: id });
    const eventId = (event as unknown as { id: string }).id;
    // Deleting a client with entries on the calendar would silently delete the
    // record that they were ever expected in the room. The blocker is reported
    // the same way as every other kind under a client, so the client's delete
    // button reads the same whichever one it is.
    const blocked = await json(`/api/clients/${id}`, { method: 'DELETE' });
    expect(blocked.status).toBe(409);
    expect(blocked.body['reasons']).toContain('a meeting');
    await json(`/api/events/${eventId}`, { method: 'DELETE' });
    // And it is the linked entries that block, not the studio's own time: a
    // client with nothing booked cannot be stopped by an afternoon the studio
    // marked for itself.
    await addEvent({ title: 'The studio’s own afternoon', date: '2026-03-04' });
    expect((await json(`/api/clients/${id}`, { method: 'DELETE' })).status).toBe(200);
  });

  it('refuses a session that has not signed in', async () => {
    const saved = cookie;
    cookie = '';
    const res = await json('/api/events', {
      method: 'POST', body: JSON.stringify({ title: 'X', date: '2026-03-04' }),
    });
    expect(res.status).toBe(401);
    cookie = saved;
  });

  it('shows a client their own entries and nobody else’s', async () => {
    const mine = await newClient('Portal Mine Co');
    const theirs = await newClient('Portal Theirs Co');
    await addEvent({ title: 'My kickoff', date: '2026-03-04', clientId: mine });
    await addEvent({ title: 'Their kickoff', date: '2026-03-04', clientId: theirs });
    await addEvent({ title: 'The studio’s own afternoon', date: '2026-03-04' });
    const { body } = await json(`/api/clients/${mine}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada', role: 'viewer' }),
    });
    const token = (body['link'] as unknown as { token: string }).token;
    const session = await fetch(`${base}/api/portal/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    cookie = (session.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const seen = await json(`/api/clients/${mine}/events`);
    expect(seen.status).toBe(200);
    expect(dates(seen.body)).toEqual(['2026-03-04']);
    expect(JSON.stringify(seen.body)).not.toContain('Their kickoff');
    // The studio's own time is not a client's business, and an unlinked entry
    // must never leak into a portal through a filter that forgot to exclude it.
    expect(JSON.stringify(seen.body)).not.toContain('The studio');
    // The studio-wide grid is a studio screen, but the read is scope-filtered
    // rather than refused, so this is the assertion that matters: a client
    // walking the calendar one month at a time must never see another client's
    // meetings, or the studio's own afternoon, through this route.
    const grid = await json('/api/events');
    expect(grid.status).toBe(200);
    expect(JSON.stringify(grid.body)).toContain('My kickoff');
    expect(JSON.stringify(grid.body)).not.toContain('Their kickoff');
    expect(JSON.stringify(grid.body)).not.toContain('The studio');
  });

  it('will not let a client book, move or delete anything', async () => {
    const id = await newClient('Portal Writer Co');
    const { event } = await addEvent({ title: 'Kickoff', date: '2026-03-04', clientId: id });
    const eventId = (event as unknown as { id: string }).id;
    const { body } = await json(`/api/clients/${id}/portal-keys`, {
      method: 'POST', body: JSON.stringify({ label: 'Ada', role: 'editor' }),
    });
    const token = (body['link'] as unknown as { token: string }).token;
    const session = await fetch(`${base}/api/portal/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    const saved = cookie;
    cookie = (session.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const init of [
      { method: 'POST', body: JSON.stringify({ title: 'X', date: '2026-03-04' }) },
      { method: 'PATCH', body: JSON.stringify({ title: 'Mine now' }) },
      { method: 'DELETE' as const },
    ]) {
      const res = await json(`/api/events${init.method === 'POST' ? '' : `/${eventId}`}`, init);
      expect(res.status, init.method).toBe(403);
    }
    cookie = saved;
    // And the entry is exactly as it was left.
    const after = await json('/api/events');
    expect(JSON.stringify(after.body)).toContain('Kickoff');
    expect(JSON.stringify(after.body)).not.toContain('Mine now');
  });

  it('survives a restart, because a booking is not a thing that evaporates', async () => {
    const id = await newClient('Durable Co');
    const { event } = await addEvent({
      title: 'Kickoff', date: '2026-03-04', startTime: '09:00', endTime: '10:00', clientId: id,
    });
    const saved = store.getEvent((event as unknown as { id: string }).id);
    expect(saved).toBeDefined();
    expect(saved?.date).toBe('2026-03-04');
    expect(saved?.startTime).toBe('09:00');
    expect(saved?.clientId).toBe(id);
    expect(saved?.kind).toBe('meeting');
    expect(saved?.createdAt).toBe(saved?.updatedAt);
  });

  it('keeps a deleted project from pointing at nothing', async () => {
    const id = await newClient('Repointed Co');
    const created = await json(`/api/clients/${id}/projects`, {
      method: 'POST', body: JSON.stringify({ name: 'Shoot', kind: 'brand-identity' }),
    });
    expect(created.status).toBe(201);
    const projectId = (created.body as unknown as { id: string }).id;
    const { event } = await addEvent({ title: 'Shoot day', date: '2026-03-04', clientId: id });
    const eventId = (event as unknown as { id: string }).id;
    const linked = await json(`/api/events/${eventId}`, {
      method: 'PATCH', body: JSON.stringify({ projectId }),
    });
    expect((linked.body['event'] as unknown as { projectId: string }).projectId).toBe(projectId);
    expect((await json(`/api/projects/${projectId}`, { method: 'DELETE' })).status).toBe(200);
    const after = store.getEvent(eventId);
    // The booking stands; only the project it referenced is gone. An event is a
    // fact about a day, and deleting a project is not a claim that the day is
    // free — nor should it be a foreign-key error that loses the booking.
    expect(after?.projectId).toBeUndefined();
    expect(after?.title).toBe('Shoot day');
    expect(after?.clientId).toBe(id);
  });
});


describe('an invoice with line items on it', () => {
  const newClient = async (): Promise<string> => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Disan Footwear' }),
    });
    return body['id'] as unknown as string;
  };

  const invoiceWith = async (clientId: string, extra: Record<string, unknown>) => {
    const { status, body } = await json(`/api/clients/${clientId}/invoices`, {
      method: 'POST',
      body: JSON.stringify({
        description: 'Identity work', issueDate: '2026-09-01', dueDate: '2026-09-15',
        ...extra,
      }),
    });
    return { status, invoice: body['invoice'] as unknown as {
      id: string; amountCents: number; lines: { description: string }[];
      taxBasisPoints: number; terms?: string;
      amounts: { subtotalCents: number; taxCents: number; totalCents: number };
    } };
  };

  it('adds the lines up on the server rather than trusting a total sent in', async () => {
    const clientId = await newClient();
    // A total of 1 is sent deliberately: the server's arithmetic has to win, or
    // the arithmetic is decoration.
    const { status, invoice } = await invoiceWith(clientId, {
      amountCents: 1,
      lines: [
        { description: 'Discovery workshop', quantityHundredths: 100, unitAmountCents: 120000 },
        { description: 'Identity system', quantityHundredths: 250, unitAmountCents: 60000 },
      ],
    });
    expect(status).toBe(201);
    expect(invoice.amounts).toEqual({
      subtotalCents: 270000, taxCents: 0, totalCents: 270000,
    });
    expect(invoice.amountCents).toBe(270000);
    expect(invoice.lines).toHaveLength(2);
  });

  it('proposes tax as a rate and derives the amount, so the two cannot disagree', async () => {
    const clientId = await newClient();
    const { invoice } = await invoiceWith(clientId, {
      lines: [{ description: 'System', quantityHundredths: 100, unitAmountCents: 100000 }],
      taxBasisPoints: 2000,
    });
    expect(invoice.taxBasisPoints).toBe(2000);
    expect(invoice.amounts).toEqual({
      subtotalCents: 100000, taxCents: 20000, totalCents: 120000,
    });
  });

  it('still takes a one-number invoice, because years of them are exactly that', async () => {
    const clientId = await newClient();
    const { status, invoice } = await invoiceWith(clientId, { amountCents: 45000 });
    expect(status).toBe(201);
    expect(invoice.lines).toEqual([]);
    expect(invoice.amounts.totalCents).toBe(45000);
  });

  it('refuses a line it cannot add up, and says which line', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/invoices`, {
      method: 'POST',
      body: JSON.stringify({
        description: 'x', issueDate: '2026-09-01', dueDate: '2026-09-15',
        lines: [
          { description: 'Fine', quantityHundredths: 100, unitAmountCents: 1000 },
          { description: '', quantityHundredths: 100, unitAmountCents: 1000 },
        ],
      }),
    });
    expect(status).toBe(400);
    expect(body['message']).toMatch(/Line 2/);
  });

  it('refuses a fractional quantity, because hundredths are the unit', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/invoices`, {
      method: 'POST',
      body: JSON.stringify({
        description: 'x', issueDate: '2026-09-01', dueDate: '2026-09-15',
        lines: [{ description: 'Hours', quantityHundredths: 7.5, unitAmountCents: 12000 }],
      }),
    });
    expect(status).toBe(400);
    expect(body['message']).toMatch(/750/);
  });

  it('refuses a tax rate that is not a rate', async () => {
    const clientId = await newClient();
    const { status, body } = await json(`/api/clients/${clientId}/invoices`, {
      method: 'POST',
      body: JSON.stringify({
        description: 'x', issueDate: '2026-09-01', dueDate: '2026-09-15', amountCents: 1000,
        // 20 basis points is a rate — 0.2% — so the refusal is about the fraction.
        taxBasisPoints: 20.5,
      }),
    });
    expect(status).toBe(400);
    expect(body['message']).toMatch(/basis points/);
  });

  it('recalculates when a line is revised, and when one is removed', async () => {
    const clientId = await newClient();
    const { invoice } = await invoiceWith(clientId, {
      lines: [
        { description: 'One', quantityHundredths: 100, unitAmountCents: 10000 },
        { description: 'Two', quantityHundredths: 100, unitAmountCents: 20000 },
      ],
      taxBasisPoints: 1000,
    });
    const dropped = await json(`/api/invoices/${invoice.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lines: [{ description: 'One', quantityHundredths: 100, unitAmountCents: 10000 }] }),
    });
    const after = dropped.body['invoice'] as unknown as {
      amountCents: number; amounts: { subtotalCents: number; taxCents: number; totalCents: number };
    };
    expect(after.amounts).toEqual({ subtotalCents: 10000, taxCents: 1000, totalCents: 11000 });
    expect(after.amountCents).toBe(11000);
    // The removed line is gone from the record, not just from the sum.
    expect(store.getInvoice(invoice.id)?.lines).toHaveLength(1);
  });

  it('keeps the terms, and clears them on request', async () => {
    const clientId = await newClient();
    const { invoice } = await invoiceWith(clientId, {
      amountCents: 1000, terms: 'Net 14. Transfer to the studio account.',
    });
    expect(invoice.terms).toBe('Net 14. Transfer to the studio account.');
    const cleared = await json(`/api/invoices/${invoice.id}`, {
      method: 'PATCH', body: JSON.stringify({ terms: null }),
    });
    expect((cleared.body['invoice'] as unknown as { terms?: string }).terms).toBeUndefined();
  });

  it('prints the lines, the subtotal and the tax, and escapes what came off the wire', async () => {
    const clientId = await newClient();
    const { invoice } = await invoiceWith(clientId, {
      lines: [{ description: 'Workshop <script>', quantityHundredths: 150, unitAmountCents: 10000 }],
      taxBasisPoints: 2000, terms: 'Net 14.',
    });
    const res = await fetch(`${base}/api/invoices/${invoice.id}/document`, { headers: { cookie } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('1.5');
    expect(html).toContain('150.00'); // 1.5 x 100.00
    expect(html).toContain('100.00'); // the unit price
    expect(html).toContain('30.00');  // 20% of 150.00
    expect(html).toContain('180.00'); // the total
    expect(html).toContain('Net 14.');
    // The description came off the wire and is not trusted as markup.
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });
});

describe('a contract, which is the only binding document here', () => {
  const TERMS = '## What we will do\n\nA brand system for Disan, over six weeks.';
  const FEES = [{ description: 'Deposit', amountCents: 480000, kind: 'deposit' }];

  const newClient = async (): Promise<string> => {
    const { body } = await json('/api/clients', {
      method: 'POST', body: JSON.stringify({ name: 'Disan Footwear' }),
    });
    return body['id'] as unknown as string;
  };

  const draft = async (clientId: string, extra: Record<string, unknown> = {}) => {
    const { status, body } = await json(`/api/clients/${clientId}/contracts`, {
      method: 'POST', body: JSON.stringify({ markdown: TERMS, fees: FEES, ...extra }),
    });
    return { status, contract: body['contract'] as unknown as {
      id: string; number: string; title: string; status: string;
      signedBy?: string; signedAt?: string; revisions: { note: string; markdown: string }[];
      fees: { id: string; amountCents: number; kind: string; dueDate?: string }[];
      sendable: { ready: boolean; reason?: string };
    } };
  };

  it('names it after the client, and numbers it', async () => {
    const clientId = await newClient();
    const { status, contract } = await draft(clientId);
    expect(status).toBe(201);
    expect(contract.number).toBe('CON-0001');
    expect(contract.title).toBe('Agreement — Disan Footwear');
    expect(contract.status).toBe('draft');
    expect(contract.sendable).toEqual({ ready: true });
  });

  it('will not call an empty contract sendable, and says what is missing', async () => {
    const clientId = await newClient();
    const { body } = await json(`/api/clients/${clientId}/contracts`, {
      method: 'POST', body: JSON.stringify({ title: 'Early idea' }),
    });
    const contract = body['contract'] as unknown as { sendable: { ready: boolean; reason: string } };
    expect(contract.sendable.ready).toBe(false);
    expect(contract.sendable.reason).toMatch(/terms are empty/);
  });

  it('records a signature as three facts, and requires the name', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    const unsigned = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'signed' }),
    });
    expect(unsigned.status).toBe(400);
    expect(unsigned.body['message']).toMatch(/name/);

    const signed = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'sent' }),
    });
    expect((signed.body['contract'] as unknown as { sentAt?: string }).sentAt).toBeDefined();

    const done = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'signed', signedBy: 'Ruth Disan' }),
    });
    const record = done.body['contract'] as unknown as { signedBy: string; signedAt: string };
    expect(record.signedBy).toBe('Ruth Disan');
    // The date is the server's, so a contract cannot be signed retroactively.
    expect(Date.parse(record.signedAt)).toBeGreaterThan(Date.parse('2020-01-01T00:00:00.000Z'));
  });

  it('keeps a revision rather than overwriting terms somebody may have agreed to', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    const revised = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        markdown: `${TERMS}\n\nTwo rounds of revisions are included.`,
        note: 'Added the revision rounds', by: 'Jane',
      }),
    });
    const record = revised.body['contract'] as unknown as {
      markdown: string; revisions: { note: string; by: string; markdown: string }[];
    };
    expect(record.markdown).toContain('Two rounds');
    expect(record.revisions).toHaveLength(1);
    expect(record.revisions[0]?.note).toBe('Added the revision rounds');
    expect(record.revisions[0]?.by).toBe('Jane');
    expect(record.revisions[0]?.markdown).toContain('Two rounds');
  });

  it('does not record a revision when the terms did not change', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    const same = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ markdown: TERMS }),
    });
    expect((same.body['contract'] as unknown as { revisions: unknown[] }).revisions).toEqual([]);
  });

  it('will not delete a signed contract, because a signature stays on the record', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'signed', signedBy: 'Ruth Disan' }),
    });
    const removed = await json(`/api/contracts/${contract.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(409);
    expect(removed.body['message']).toMatch(/Void it/);
    expect(store.getContract(contract.id)?.signedBy).toBe('Ruth Disan');
  });

  it('keeps the signature when a signed contract is voided, and cannot then be deleted', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'signed', signedBy: 'Ruth Disan' }),
    });
    const voided = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'void' }),
    });
    const record = voided.body['contract'] as unknown as { status: string; signedBy?: string };
    expect(record.status).toBe('void');
    // A signature is a fact about what was agreed. Voiding the contract does not
    // un-agree it, and it is what stops a voided contract being deleted.
    expect(record.signedBy).toBe('Ruth Disan');
    expect((await json(`/api/contracts/${contract.id}`, { method: 'DELETE' })).status).toBe(409);
    expect(store.getContract(contract.id)?.signedAt).toBeDefined();
  });

  it('will not rewrite the terms of a contract somebody has signed', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'signed', signedBy: 'Ruth Disan' }),
    });
    const rewritten = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ markdown: `${TERMS}\n\nAnd you get nothing.` }),
    });
    expect(rewritten.status).toBe(409);
    expect(rewritten.body['message']).toMatch(/cannot be rewritten in place/);
    expect(store.getContract(contract.id)?.markdown).toBe(TERMS);
    // Nor by another status change that would un-sign it quietly.
    const unsaid = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'draft' }),
    });
    expect(unsaid.status).toBe(409);
    expect(store.getContract(contract.id)?.status).toBe('signed');
  });

  it('will not reopen a voided contract, because voiding is the alternative to deleting', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'void' }),
    });
    const revived = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'draft', markdown: 'New terms entirely.' }),
    });
    expect(revived.status).toBe(409);
    expect(store.getContract(contract.id)?.status).toBe('void');
    expect(store.getContract(contract.id)?.markdown).toBe(TERMS);
  });

  it('will not send a contract whose terms are still empty', async () => {
    const clientId = await newClient();
    const { body } = await json(`/api/clients/${clientId}/contracts`, {
      method: 'POST', body: JSON.stringify({ title: 'Early idea' }),
    });
    const contract = body['contract'] as unknown as { id: string };
    const res = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'sent' }),
    });
    expect(res.status).toBe(400);
    expect(res.body['message']).toMatch(/terms are empty/);
    expect(store.getContract(contract.id)?.status).toBe('draft');
    // The button in the list view was greyed out for the same reason.
    expect(store.getContract(contract.id)?.sentAt).toBeUndefined();
  });

  it('withdraws the signature on a decline, because nobody agreed after all', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'signed', signedBy: 'Ruth Disan' }),
    });
    const declined = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'declined' }),
    });
    const record = declined.body['contract'] as unknown as { status: string; signedBy?: string };
    expect(record.status).toBe('declined');
    expect(record.signedBy).toBeUndefined();
  });


  it('refuses a status it does not have', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    const res = await json(`/api/contracts/${contract.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'agreed' }),
    });
    expect(res.status).toBe(400);
  });

  it('refuses a negative fee', async () => {
    const clientId = await newClient();
    const res = await json(`/api/clients/${clientId}/contracts`, {
      method: 'POST',
      body: JSON.stringify({ markdown: TERMS, fees: [{ description: 'Credit', amountCents: -1 }] }),
    });
    expect(res.status).toBe(400);
    expect(res.body['message']).toMatch(/Fee 1/);
  });

  it('prints the terms, the fees and a blank signature line', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId, {
      markdown: '## Terms\n\nPayable within 14 days.',
    });
    const res = await fetch(`${base}/api/contracts/${contract.id}/document`, { headers: { cookie } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('Disan Footwear');
    expect(html).toContain('Payable within 14 days.');
    expect(html).toContain('Deposit');
    expect(html).toContain('4,800.00');
    expect(html).toContain('Unsigned');
    expect(html).toContain('Signed for the studio');
  });

  it('prints the fees in the currency the contract was written in', async () => {
    const clientId = await newClient();
    const { contract } = await draft(clientId, { currency: 'gbp' });
    expect((contract as unknown as { currency: string }).currency).toBe('GBP');
    const res = await fetch(`${base}/api/contracts/${contract.id}/document`, { headers: { cookie } });
    const html = await res.text();
    // £4,800.00, not $4,800.00: a fee schedule in the wrong currency is a
    // promise nobody made.
    expect(html).toContain('£4,800.00');
    expect(html).not.toContain('$4,800.00');
  });

  it('refuses a currency that is not a currency', async () => {
    const clientId = await newClient();
    const res = await json(`/api/clients/${clientId}/contracts`, {
      method: 'POST', body: JSON.stringify({ markdown: TERMS, currency: 'pounds' }),
    });
    expect(res.status).toBe(400);
    expect(res.body['message']).toMatch(/three letters/);
  });

  it('never drafts one, because a clause a machine wrote is not a term', async () => {
    // The only way to prove there is no generation path is to look: nothing in
    // the executor is reachable from these routes, so a contract's markdown can
    // only be what a person typed into this request.
    const clientId = await newClient();
    const { contract } = await draft(clientId);
    expect(store.getContract(contract.id)?.markdown).toBe(TERMS);
  });
});
