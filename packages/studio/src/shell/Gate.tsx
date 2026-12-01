import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { LoadingOverlay } from '../components/LoadingOverlay.js';

/**
 * Sign-in, and the studio's own first run.
 *
 * Two screens rather than one, decided by the server: `/api/health` reports
 * whether any user exists, and that boolean is the whole answer — it never says
 * who, because a public endpoint that enumerates accounts is an account
 * enumeration endpoint whatever it is called.
 *
 * The session itself is an HttpOnly cookie this code cannot read. That is the
 * point: nothing here holds a credential, so an injected script has nothing to
 * steal from the page.
 */
export function Gate({ children }: { children: ReactElement }): ReactElement {
  const client = useQueryClient();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, retry: false });
  const session = useQuery({
    queryKey: ['session'], queryFn: api.session, retry: false,
    enabled: health.data !== undefined && !health.data.needsSetup,
  });

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [requestMode, setRequestMode] = useState(false);
  const [clientMode, setClientMode] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [company, setCompany] = useState('');
  const [phone, setPhone] = useState('');
  const [requestSent, setRequestSent] = useState(false);

  const enter = useMutation({
    mutationFn: async (): Promise<unknown> => {
      if (health.data?.needsSetup) return api.setup(name, email, password);
      return clientMode ? api.signInClient(email, password) : api.signIn(email, password);
    },
    onSuccess: () => {
      if (clientMode) location.hash = '#/client-workspace';
      void client.invalidateQueries();
    },
  });
  const requestAccess = useMutation({
    mutationFn: () => api.requestClientAccess({ name, email, company, ...(phone.trim() ? { phone } : {}) }),
    onSuccess: () => setRequestSent(true),
  });
  const resetPassword = useMutation({ mutationFn: () => api.requestClientPasswordReset(email) });

  if (health.isPending || (health.data?.needsSetup === false && session.isPending)) {
    return <LoadingOverlay label="Connecting to the studio…" />;
  }

  if (health.error) {
    return (
      <div className="content">
        <div className="card">
          <h2>The studio API is not reachable</h2>
          <p className="muted">{(health.error as Error).message}</p>
          <p className="muted">
            Start it with <span className="mono">edsai serve</span>. This page recovers on its own.
          </p>
        </div>
      </div>
    );
  }

  if (session.data?.principal) return children;

  const setup = health.data?.needsSetup === true;

  if (requestSent || resetPassword.isSuccess) return (
    <div className="gate-screen"><section className="gate-card" aria-live="polite">
      <p className="label">{requestSent ? 'Request received' : 'Check your email'}</p>
      <p className="editorial">{requestSent ? 'Thanks. Your access request is under review.'
        : 'If the account is eligible, reset instructions will arrive shortly.'}</p>
      {requestSent && <p className="muted">If access is approved, the studio will share next steps with you.</p>}
      <button className="quiet" type="button" onClick={() => {
        setRequestSent(false); setRequestMode(false); setClientMode(false); setForgotMode(false); resetPassword.reset();
      }}>
        Return to sign in
      </button>
    </section></div>
  );

  return (
    <div className="gate-screen">
      <form
        className="gate-card"
        onSubmit={(event) => {
          event.preventDefault();
          if (requestMode) requestAccess.mutate();
          else if (forgotMode) resetPassword.mutate();
          else enter.mutate();
        }}
      >
        <p className="label">{setup ? 'First run' : requestMode ? 'Client access'
          : clientMode ? 'Client workspace' : 'EDS AI Studio'}</p>
        <p className="editorial">
          {setup ? 'Let’s set up your studio.' : requestMode ? 'Request a private brand workspace.' : 'Sign in to the studio.'}
        </p>

        {clientMode && <p className="muted">Use the email address and password for your client portal.</p>}
        {forgotMode && <p className="muted">Reset links expire after one hour and can be used once.</p>}
        {clientMode && <p className="muted">Sign in with the email and password for your client workspace.</p>}
        {forgotMode && <p className="muted">If email delivery is enabled, reset instructions arrive shortly.</p>}
        {requestMode && !setup && <>
          <label className="field"><span className="label">Full name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required /></label>
          <label className="field"><span className="label">Company or brand</span>
            <input value={company} onChange={(e) => setCompany(e.target.value)} required minLength={2} maxLength={160} /></label>
          <label className="field"><span className="label">Phone <span className="muted">Optional</span></span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" maxLength={40} /></label>
        </>}

        {setup && (
          <label className="field">
            <span className="label">Your name</span>
            <input value={name} onChange={(e) => setName(e.target.value)}
                   autoComplete="name" required />
          </label>
        )}

        <label className="field">
          <span className="label">Email</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                 autoComplete={clientMode || forgotMode ? 'email' : 'username'} required />
        </label>

        {!requestMode && !forgotMode && <label className="field">
          <span className="label">Password</span>
          <div className="password-field">
            <input type={showPassword ? 'text' : 'password'} value={password}
                   onChange={(e) => setPassword(e.target.value)}
                   autoComplete={setup ? 'new-password' : 'current-password'} required
                   minLength={setup ? 12 : undefined} />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          {setup && <span className="muted" style={{ fontSize: 13 }}>
            At least 12 characters. It is hashed with scrypt and never stored.
          </span>}
        </label>}

        {enter.error && <p className="err" role="alert">{(enter.error as Error).message}</p>}
        {requestAccess.error && <p className="err" role="alert">{(requestAccess.error as Error).message}</p>}
        {resetPassword.error && <p className="err" role="alert">{(resetPassword.error as Error).message}</p>}

        <button hidden={requestMode || clientMode || forgotMode} className="primary" type="submit" disabled={enter.isPending || requestAccess.isPending || resetPassword.isPending}>
          {requestMode ? requestAccess.isPending ? 'Sending…' : 'Request access'
            : enter.isPending ? 'Working…' : setup ? 'Create the studio' : 'Sign in'}
        </button>
        {requestMode && <button className="primary" type="button" disabled={requestAccess.isPending}
          onClick={() => requestAccess.mutate()}>{requestAccess.isPending ? 'Sending…' : 'Request access'}</button>}
        {clientMode && !forgotMode && <button className="primary" type="button" disabled={enter.isPending}
          onClick={() => enter.mutate()}>{enter.isPending ? 'Signing in…' : 'Sign in to workspace'}</button>}
        {forgotMode && <button className="primary" type="button" disabled={resetPassword.isPending}
          onClick={() => resetPassword.mutate()}>{resetPassword.isPending ? 'Sending…' : 'Send reset instructions'}</button>}
        {!setup && !clientMode && !forgotMode && <button className="quiet" type="button" onClick={() => {
          setRequestMode((mode) => !mode); enter.reset(); requestAccess.reset();
        }}>
          {requestMode ? 'Already have access? Sign in' : 'Request client access'}
        </button>}
        {!setup && !requestMode && !clientMode && <button className="quiet" type="button" onClick={() => setClientMode(true)}>
          Client sign in
        </button>}
        {!setup && clientMode && !forgotMode && <button className="quiet" type="button" onClick={() => setForgotMode(true)}>
          Forgot password?
        </button>}
        {!setup && (clientMode || forgotMode) && <button className="quiet" type="button" onClick={() => {
          setClientMode(false); setForgotMode(false); enter.reset(); resetPassword.reset();
        }}>Back to studio sign in</button>}
      </form>
    </div>
  );
}
