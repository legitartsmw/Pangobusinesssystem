import { useEffect, useState } from 'react';
import { ReadyResponse } from '@sme/contracts';

type State = { kind: 'loading' } | { kind: 'ready' } | { kind: 'not_ready' } | { kind: 'error' };

// Placeholder page for P1-LN00. The real application shell arrives in P1-LN15.
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    fetch('/ready', { signal: controller.signal })
      .then(async (response) => ReadyResponse.parse(await response.json()))
      .then((body) => setState({ kind: body.status === 'ready' ? 'ready' : 'not_ready' }))
      .catch((error: unknown) => {
        if ((error as Error).name !== 'AbortError') setState({ kind: 'error' });
      });
    return () => controller.abort();
  }, []);

  const label = {
    loading: 'Checking API…',
    ready: 'API is ready',
    not_ready: 'API is up but the database is not ready',
    error: 'API is unreachable',
  }[state.kind];

  return (
    <main
      style={{
        fontFamily: 'system-ui, sans-serif',
        maxWidth: 560,
        margin: '4rem auto',
        padding: '0 1rem',
      }}
    >
      <h1>SME OS</h1>
      <p role="status">{label}</p>
    </main>
  );
}
