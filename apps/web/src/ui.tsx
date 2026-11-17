import { Component } from 'react';
import type { ErrorInfo, FormEvent, ReactNode } from 'react';
import type { ZodType } from 'zod';
import { ApiError } from './api';

export function Field(props: {
  label: string;
  name: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  autoComplete?: string;
  hint?: string;
}) {
  const id = `f-${props.name}`;
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        name={props.name}
        type={props.type ?? 'text'}
        value={props.value}
        autoComplete={props.autoComplete}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.error ? `${id}-e` : props.hint ? `${id}-h` : undefined}
        onChange={(e) => props.onChange(e.target.value)}
      />
      {props.hint && !props.error && (
        <small id={`${id}-h`} className="hint">
          {props.hint}
        </small>
      )}
      {props.error && (
        <small id={`${id}-e`} className="error">
          {props.error}
        </small>
      )}
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok'; children: ReactNode }) {
  return (
    <p className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

/** Field errors keyed by form field name, from a Zod parse or an API error's details. */
export type FieldErrors = Record<string, string>;

export function zodErrors(
  schema: ZodType,
  value: unknown,
  map: (path: string) => string = (p) => p,
) {
  const result = schema.safeParse(value);
  if (result.success) return { data: result.data, errors: {} as FieldErrors };
  const errors: FieldErrors = {};
  for (const issue of result.error.issues) errors[map(issue.path.join('.'))] ??= issue.message;
  return { data: undefined, errors };
}

export function apiErrors(error: unknown, map: (path: string) => string = (p) => p) {
  if (!(error instanceof ApiError))
    return { message: 'Something went wrong.', fields: {} as FieldErrors };
  const fields: FieldErrors = {};
  for (const d of error.details) if (d.path) fields[map(d.path)] ??= d.message;
  return { message: error.message, fields };
}

export function Form(props: {
  onSubmit: () => void;
  children: ReactNode;
  busy?: boolean;
  submit: string;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onSubmit();
  };
  return (
    <form onSubmit={submit} noValidate>
      {props.children}
      <button type="submit" disabled={props.busy}>
        {props.busy ? 'Please wait…' : props.submit}
      </button>
    </form>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="card">
        <h1>Something went wrong</h1>
        <p>Reload the page. If it keeps happening, tell your administrator.</p>
        <button onClick={() => location.reload()}>Reload</button>
      </main>
    );
  }
}
