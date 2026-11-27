import { useEffect, useState } from 'react';
import { AcceptInvitationPage, LoginPage, RegisterPage } from './pages-auth';
import {
  BranchesPage,
  CustomersPage,
  SuppliersPage,
  ProductsPage,
  Dashboard,
  OrgPicker,
  RolesPage,
  UsersPage,
} from './pages-app';
import { SessionProvider, useSession } from './session';
import { ErrorBoundary } from './ui';

function useRoute(): { path: string; params: URLSearchParams } {
  const read = () => {
    const hash = location.hash.replace(/^#/, '') || '/';
    const [path = '/', query = ''] = hash.split('?');
    return { path, params: new URLSearchParams(query) };
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

function Shell() {
  const session = useSession();
  const { path, params } = useRoute();

  if (session.status === 'loading')
    return (
      <main className="card narrow">
        <p>Loading…</p>
      </main>
    );
  if (path === '/accept') return <AcceptInvitationPage token={params.get('token') ?? ''} />;
  if (session.status === 'out') return path === '/register' ? <RegisterPage /> : <LoginPage />;
  if (!session.organizationId) return <OrgPicker />;

  const nav = [
    { to: '/', label: 'Home', show: true },
    { to: '/users', label: 'People', show: session.can('users.view') },
    { to: '/branches', label: 'Branches', show: session.can('branches.view') },
    { to: '/customers', label: 'Customers', show: session.can('customers.view') },
    { to: '/suppliers', label: 'Suppliers', show: session.can('suppliers.view') },
    { to: '/products', label: 'Products', show: session.can('products.view') },
    { to: '/roles', label: 'Roles', show: session.can('roles.view') },
  ].filter((item) => item.show);
  const current = session.organizations.find((o) => o.organizationId === session.organizationId);

  let page = <Dashboard />;
  if (path === '/users' && session.can('users.view')) page = <UsersPage />;
  else if (path === '/branches' && session.can('branches.view')) page = <BranchesPage />;
  else if (path === '/customers' && session.can('customers.view')) page = <CustomersPage />;
  else if (path === '/suppliers' && session.can('suppliers.view')) page = <SuppliersPage />;
  else if (path === '/products' && session.can('products.view')) page = <ProductsPage />;
  else if (path === '/roles' && session.can('roles.view')) page = <RolesPage />;

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="bar">
        <strong>{current?.name ?? 'SME OS'}</strong>
        {session.organizations.length > 1 && (
          <select
            aria-label="Switch organisation"
            value={session.organizationId}
            onChange={(e) => void session.switchOrganization(e.target.value)}
          >
            {session.organizations.map((o) => (
              <option key={o.organizationId} value={o.organizationId}>
                {o.name}
              </option>
            ))}
          </select>
        )}
        <span className="spacer" />
        <span className="who">{session.user?.email}</span>
        <button className="link" onClick={() => void session.signOut()}>
          Sign out
        </button>
      </header>
      <nav aria-label="Main" className="nav">
        {nav.map((item) => (
          <a
            key={item.to}
            href={`#${item.to}`}
            aria-current={path === item.to ? 'page' : undefined}
          >
            {item.label}
          </a>
        ))}
      </nav>
      <main id="main" className="content">
        {page}
      </main>
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <SessionProvider>
        <Shell />
      </SessionProvider>
    </ErrorBoundary>
  );
}
