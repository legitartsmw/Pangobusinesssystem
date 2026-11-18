import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { SessionInfo, UserOrganizationDto } from '@sme/contracts';
import { api, setCsrfToken } from './api';

interface SessionState {
  status: 'loading' | 'out' | 'in';
  user: SessionInfo['user'] | null;
  organizationId: string | null;
  organizations: UserOrganizationDto[];
  permissions: ReadonlySet<string>;
}
interface SessionApi extends SessionState {
  can: (permission: string) => boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  switchOrganization: (organizationId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const OUT: SessionState = {
  status: 'out',
  user: null,
  organizationId: null,
  organizations: [],
  permissions: new Set(),
};
const Ctx = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ ...OUT, status: 'loading' });

  const load = useCallback(async () => {
    try {
      const info = await api<SessionInfo>('GET', '/api/v1/auth/me');
      setCsrfToken(info.csrfToken);
      const organizations = await api<UserOrganizationDto[]>('GET', '/api/v1/auth/organizations');
      const permissions = info.activeOrganizationId
        ? new Set(
            (await api<Array<{ code: string }>>('GET', '/api/v1/permissions/mine')).map(
              (p) => p.code,
            ),
          )
        : new Set<string>();
      setState({
        status: 'in',
        user: info.user,
        organizationId: info.activeOrganizationId,
        organizations,
        permissions,
      });
    } catch {
      setCsrfToken(null);
      setState(OUT);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const value = useMemo<SessionApi>(
    () => ({
      ...state,
      can: (permission) => state.permissions.has(permission),
      signIn: async (email, password) => {
        const info = await api<SessionInfo>('POST', '/api/v1/auth/login', {
          body: { email, password },
        });
        setCsrfToken(info.csrfToken);
        await load();
      },
      signOut: async () => {
        try {
          await api('POST', '/api/v1/auth/logout');
        } finally {
          setCsrfToken(null);
          setState(OUT);
          // A shared device must not keep the previous user's cached pages.
          if ('caches' in window)
            await caches.keys().then((k) => Promise.all(k.map((n) => caches.delete(n))));
        }
      },
      switchOrganization: async (organizationId) => {
        const info = await api<SessionInfo>('POST', '/api/v1/auth/switch-organization', {
          body: { organizationId },
        });
        setCsrfToken(info.csrfToken);
        await load();
      },
      refresh: load,
    }),
    [state, load],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionApi {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}

/** UI hint only: hides what the user cannot use. The API enforces every permission itself. */
export function usePermission(code: string): boolean {
  return useSession().can(code);
}
