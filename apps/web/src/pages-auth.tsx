import { useState } from 'react';
import { AcceptInvitationNewUser, LoginRequest, RegisterOrganizationRequest } from '@sme/contracts';
import { api } from './api';
import { useSession } from './session';
import { Field, Form, Notice, apiErrors, zodErrors } from './ui';
import type { FieldErrors } from './ui';

export function LoginPage() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const parsed = zodErrors(LoginRequest, { email, password });
    setErrors(parsed.errors);
    if (!parsed.data) return;
    setBusy(true);
    setMessage('');
    try {
      await signIn(email, password);
    } catch (error) {
      setMessage(apiErrors(error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="card narrow">
      <h1>Sign in</h1>
      {message && <Notice kind="error">{message}</Notice>}
      <Form onSubmit={() => void submit()} busy={busy} submit="Sign in">
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={setEmail}
          error={errors.email}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          error={errors.password}
        />
      </Form>
      <p>
        New business? <a href="#/register">Register your organisation</a>
      </p>
    </main>
  );
}

export function RegisterPage() {
  const [f, setF] = useState({
    name: '',
    legalName: '',
    country: '',
    email: '',
    password: '',
    terms: false,
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof f) => (value: string) => setF((s) => ({ ...s, [key]: value }));
  const fieldOf = (path: string) =>
    ({
      'organization.name': 'name',
      'organization.legalName': 'legalName',
      'organization.countryCode': 'country',
      'owner.email': 'email',
      'owner.password': 'password',
      acceptTerms: 'terms',
    })[path] ?? path;

  const submit = async () => {
    const body = {
      organization: {
        name: f.name,
        legalName: f.legalName || f.name,
        countryCode: f.country.toUpperCase(),
      },
      owner: { email: f.email, password: f.password },
      acceptTerms: f.terms,
    };
    const parsed = zodErrors(RegisterOrganizationRequest, body, fieldOf);
    setErrors(parsed.errors);
    if (!parsed.data) return;
    setBusy(true);
    setMessage('');
    try {
      await api('POST', '/api/v1/public/organizations', { body, idempotent: true });
      setDone(true);
    } catch (error) {
      const e = apiErrors(error, fieldOf);
      setErrors(e.fields);
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <main className="card narrow">
        <h1>Registration received</h1>
        <Notice kind="ok">Sign in with the email and password you just used.</Notice>
        <p>
          <a href="#/login">Go to sign in</a>
        </p>
        <p className="hint">
          If this email already had an account, nothing new was created; sign in to see your
          organisations.
        </p>
      </main>
    );
  }
  return (
    <main className="card narrow">
      <h1>Register your organisation</h1>
      {message && <Notice kind="error">{message}</Notice>}
      <Form onSubmit={() => void submit()} busy={busy} submit="Create organisation">
        <Field
          label="Business name"
          name="name"
          value={f.name}
          onChange={set('name')}
          error={errors.name}
        />
        <Field
          label="Legal name (optional)"
          name="legalName"
          value={f.legalName}
          onChange={set('legalName')}
          error={errors.legalName}
        />
        <Field
          label="Country code"
          name="country"
          value={f.country}
          onChange={set('country')}
          error={errors.country}
          hint="Two-letter ISO country code. Currency and time zone follow the country."
        />
        <Field
          label="Your email"
          name="email"
          type="email"
          autoComplete="username"
          value={f.email}
          onChange={set('email')}
          error={errors.email}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={f.password}
          onChange={set('password')}
          error={errors.password}
          hint="At least 12 characters; a few random words work well."
        />
        <div className="field">
          <label>
            <input
              type="checkbox"
              checked={f.terms}
              onChange={(e) => setF((s) => ({ ...s, terms: e.target.checked }))}
            />{' '}
            I accept the terms of use
          </label>
          {errors.terms && <small className="error">{errors.terms}</small>}
        </div>
      </Form>
      <p>
        Already registered? <a href="#/login">Sign in</a>
      </p>
    </main>
  );
}

export function AcceptInvitationPage({ token }: { token: string }) {
  const session = useSession();
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const acceptExisting = async () => {
    setBusy(true);
    try {
      await api('POST', '/api/v1/invitations/accept', { body: { token } });
      await session.refresh();
      location.hash = '#/';
    } catch (error) {
      setMessage(apiErrors(error).message);
    } finally {
      setBusy(false);
    }
  };
  const acceptNew = async () => {
    const parsed = zodErrors(AcceptInvitationNewUser, { token, password });
    setErrors(parsed.errors);
    if (!parsed.data) return;
    setBusy(true);
    try {
      await api('POST', '/api/v1/invitations/accept-new', { body: { token, password } });
      setDone(true);
    } catch (error) {
      const e = apiErrors(error);
      setErrors(e.fields);
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <main className="card narrow">
        <h1>Welcome aboard</h1>
        <Notice kind="ok">
          Your account is ready. Sign in with the invited email and your new password.
        </Notice>
        <a href="#/login">Go to sign in</a>
      </main>
    );
  }
  return (
    <main className="card narrow">
      <h1>Accept invitation</h1>
      {message && <Notice kind="error">{message}</Notice>}
      {session.status === 'in' ? (
        <>
          <p>Join as {session.user?.email}.</p>
          <button onClick={() => void acceptExisting()} disabled={busy}>
            Accept invitation
          </button>
        </>
      ) : (
        <>
          <p>Choose a password for the invited email address.</p>
          <Form onSubmit={() => void acceptNew()} busy={busy} submit="Create my account">
            <Field
              label="Password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={setPassword}
              error={errors.password}
              hint="At least 12 characters."
            />
          </Form>
          <p>
            Already have an account? <a href="#/login">Sign in</a> first, then open this link again.
          </p>
        </>
      )}
    </main>
  );
}
