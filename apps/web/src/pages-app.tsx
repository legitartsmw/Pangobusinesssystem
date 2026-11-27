import { useCallback, useEffect, useRef, useState } from 'react';
import { InviteUserRequest, NewBranch, NewRole } from '@sme/contracts';
import type {
  BranchDto,
  ProductDto,
  UnitDto,
  CustomerDto,
  SupplierDto,
  CreatedInvitationDto,
  MemberDto,
  OrganizationDto,
  PermissionDto,
  RoleDto,
} from '@sme/contracts';
import { api } from './api';
import { useSession } from './session';
import { Field, Form, Notice, apiErrors, zodErrors } from './ui';
import type { FieldErrors } from './ui';

function useLoad<T>(path: string, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      setData(await api<T>('GET', path));
      setError('');
    } catch (e) {
      setError(apiErrors(e).message);
    }
  }, [path]);
  useEffect(() => {
    if (enabled) void reload();
  }, [reload, enabled]);
  return { data, error, reload };
}

export function Dashboard() {
  const { data, error } = useLoad<OrganizationDto>('/api/v1/organization');
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <p>Loading…</p>;
  return (
    <section>
      <h1>{data.name}</h1>
      <dl className="facts">
        <dt>Legal name</dt>
        <dd>{data.legalName}</dd>
        <dt>Country</dt>
        <dd>{data.countryCode}</dd>
        <dt>Currency</dt>
        <dd>{data.functionalCurrency}</dd>
        <dt>Time zone</dt>
        <dd>{data.timezone}</dd>
      </dl>
    </section>
  );
}

export function OrgPicker() {
  const { organizations, switchOrganization, user } = useSession();
  const [message, setMessage] = useState('');
  const pick = async (id: string) => {
    try {
      await switchOrganization(id);
    } catch (e) {
      setMessage(apiErrors(e).message);
    }
  };
  // Switching rotates the session token, so the automatic pick must run exactly once.
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current) return;
    if (organizations.length === 1 && organizations[0]) {
      auto.current = true;
      void pick(organizations[0].organizationId);
    }
  }, [organizations]);
  return (
    <main className="card narrow">
      <h1>Choose an organisation</h1>
      {message && <Notice kind="error">{message}</Notice>}
      {organizations.length === 0 ? (
        <p>
          {user?.email} is not a member of any organisation yet. Ask an administrator for an
          invitation, or <a href="#/register">register one</a>.
        </p>
      ) : (
        <ul className="list">
          {organizations.map((o) => (
            <li key={o.organizationId}>
              <button onClick={() => void pick(o.organizationId)}>{o.name}</button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export function UsersPage() {
  const { can } = useSession();
  const users = useLoad<MemberDto[]>('/api/v1/users');
  const roles = useLoad<RoleDto[]>('/api/v1/roles', can('roles.view'));
  const [email, setEmail] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [editing, setEditing] = useState<{ id: string; roleIds: string[] } | null>(null);

  const invite = async () => {
    const body = { email, roleIds };
    const parsed = zodErrors(InviteUserRequest, body);
    setErrors(parsed.errors);
    if (!parsed.data) return;
    try {
      const created = await api<CreatedInvitationDto>('POST', '/api/v1/users', {
        body,
        idempotent: true,
      });
      setLink(`${location.origin}/#/accept?token=${created.token}`);
      setEmail('');
      setMessage('');
    } catch (e) {
      setMessage(apiErrors(e).message);
    }
  };
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setMessage('');
      setEditing(null);
      await users.reload();
    } catch (e) {
      setMessage(apiErrors(e).message);
    }
  };
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  return (
    <section>
      <h1>People</h1>
      {message && <Notice kind="error">{message}</Notice>}
      {users.error && <Notice kind="error">{users.error}</Notice>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Roles</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.data?.map((m) => (
              <tr key={m.id}>
                <td>{m.email}</td>
                <td>
                  {editing?.id === m.id ? (
                    <fieldset className="checks">
                      <legend className="sr-only">Roles for {m.email}</legend>
                      {roles.data?.map((r) => (
                        <label key={r.id}>
                          <input
                            type="checkbox"
                            checked={editing.roleIds.includes(r.id)}
                            onChange={() =>
                              setEditing({ id: m.id, roleIds: toggle(editing.roleIds, r.id) })
                            }
                          />{' '}
                          {r.name}
                        </label>
                      ))}
                      <button
                        onClick={() =>
                          void act(() =>
                            api('PUT', `/api/v1/users/${m.id}/roles`, {
                              body: { roleIds: editing.roleIds },
                            }),
                          )
                        }
                      >
                        Save
                      </button>{' '}
                      <button className="link" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </fieldset>
                  ) : (
                    m.roles.map((r) => r.name).join(', ')
                  )}
                </td>
                <td>{m.status}</td>
                <td className="actions">
                  {can('users.assign_roles') && editing?.id !== m.id && (
                    <button
                      className="link"
                      onClick={() => setEditing({ id: m.id, roleIds: m.roles.map((r) => r.id) })}
                    >
                      Edit roles
                    </button>
                  )}
                  {can('users.update') && (
                    <button
                      className="link"
                      onClick={() =>
                        void act(() =>
                          api('PATCH', `/api/v1/users/${m.id}`, {
                            body: { status: m.status === 'active' ? 'suspended' : 'active' },
                          }),
                        )
                      }
                    >
                      {m.status === 'active' ? 'Suspend' : 'Reactivate'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {can('users.invite') && roles.data && (
        <>
          <h2>Invite someone</h2>
          <Form onSubmit={() => void invite()} submit="Create invitation">
            <Field
              label="Email"
              name="invite-email"
              type="email"
              value={email}
              onChange={setEmail}
              error={errors.email}
            />
            <fieldset className="checks">
              <legend>Roles</legend>
              {roles.data.map((r) => (
                <label key={r.id}>
                  <input
                    type="checkbox"
                    checked={roleIds.includes(r.id)}
                    onChange={() => setRoleIds(toggle(roleIds, r.id))}
                  />{' '}
                  {r.name}
                </label>
              ))}
              {errors.roleIds && <small className="error">{errors.roleIds}</small>}
            </fieldset>
          </Form>
          {link && (
            <Notice kind="ok">
              Email delivery is not set up yet. Send this link to the person (shown once):{' '}
              <code className="wrap">{link}</code>
            </Notice>
          )}
        </>
      )}
    </section>
  );
}

export function RolesPage() {
  const { can } = useSession();
  const roles = useLoad<RoleDto[]>('/api/v1/roles');
  const catalogue = useLoad<PermissionDto[]>('/api/v1/permissions', can('roles.manage'));
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');

  const create = async () => {
    const body = { name, permissions: picked };
    const parsed = zodErrors(NewRole, body);
    setErrors(parsed.errors);
    if (!parsed.data) return;
    try {
      await api('POST', '/api/v1/roles', { body });
      setName('');
      setPicked([]);
      setMessage('');
      await roles.reload();
    } catch (e) {
      const r = apiErrors(e);
      setErrors(r.fields);
      setMessage(r.message);
    }
  };
  const toggle = (code: string) =>
    setPicked((p) => (p.includes(code) ? p.filter((x) => x !== code) : [...p, code]));

  return (
    <section>
      <h1>Roles</h1>
      {roles.error && <Notice kind="error">{roles.error}</Notice>}
      {message && <Notice kind="error">{message}</Notice>}
      {roles.data?.map((r) => (
        <details key={r.id}>
          <summary>
            {r.name} {r.isSystem && <span className="badge">system</span>}
          </summary>
          <p>{r.description}</p>
          <p className="chips">
            {r.permissions.map((p) => (
              <span key={p} className="chip">
                {p}
              </span>
            ))}
          </p>
        </details>
      ))}
      {can('roles.manage') && catalogue.data && (
        <>
          <h2>New custom role</h2>
          <Form onSubmit={() => void create()} submit="Create role">
            <Field
              label="Role name"
              name="role-name"
              value={name}
              onChange={setName}
              error={errors.name}
            />
            <fieldset className="checks">
              <legend>Permissions (you can only grant ones you hold)</legend>
              {catalogue.data.map((p) => (
                <label key={p.code} title={p.description}>
                  <input
                    type="checkbox"
                    checked={picked.includes(p.code)}
                    onChange={() => toggle(p.code)}
                  />{' '}
                  {p.code}
                </label>
              ))}
            </fieldset>
          </Form>
        </>
      )}
    </section>
  );
}

export function BranchesPage() {
  const { can } = useSession();
  const branches = useLoad<BranchDto[]>('/api/v1/branches');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const manage = can('branches.manage');

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setMessage('');
      await branches.reload();
    } catch (e) {
      const r = apiErrors(e);
      setErrors(r.fields);
      setMessage(r.message);
    }
  };
  const create = async () => {
    const body = { code, name };
    const parsed = zodErrors(NewBranch, body);
    setErrors(parsed.errors);
    if (!parsed.data) return;
    await run(async () => {
      await api('POST', '/api/v1/branches', { body });
      setCode('');
      setName('');
    });
  };

  return (
    <section>
      <h1>Branches</h1>
      {branches.error && <Notice kind="error">{branches.error}</Notice>}
      {message && <Notice kind="error">{message}</Notice>}
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Name</th>
            <th>Status</th>
            {manage && <th />}
          </tr>
        </thead>
        <tbody>
          {branches.data?.map((b) => (
            <tr key={b.id}>
              <td>{b.code}</td>
              <td>
                {b.name} {b.isHeadOffice && <span className="badge">head office</span>}
              </td>
              <td>{b.status}</td>
              {manage && (
                <td>
                  {b.status === 'active' && !b.isHeadOffice && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void run(() =>
                            api('PATCH', `/api/v1/branches/${b.id}`, {
                              body: { isHeadOffice: true },
                            }),
                          )
                        }
                      >
                        Make head office
                      </button>{' '}
                      <button
                        type="button"
                        onClick={() =>
                          void run(() => api('POST', `/api/v1/branches/${b.id}/archive`))
                        }
                      >
                        Archive
                      </button>
                    </>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {manage && (
        <>
          <h2>New branch</h2>
          <Form onSubmit={() => void create()} submit="Add branch">
            <Field
              label="Code"
              name="branch-code"
              value={code}
              onChange={setCode}
              error={errors.code}
            />
            <Field
              label="Name"
              name="branch-name"
              value={name}
              onChange={setName}
              error={errors.name}
            />
          </Form>
        </>
      )}
    </section>
  );
}

export function CustomersPage() {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState('');
  const customers = useLoad<CustomerDto[]>(
    `/api/v1/customers${applied ? `?q=${encodeURIComponent(applied)}` : ''}`,
  );
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState('');
  const manage = can('customers.manage');

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setMessage('');
      await customers.reload();
    } catch (e) {
      const r = apiErrors(e);
      setErrors(r.fields);
      setMessage(r.message);
    }
  };
  const create = () =>
    run(async () => {
      const body = {
        displayName: name,
        phones: phone ? [phone] : [],
        email: email || null,
      };
      const created = await api<CustomerDto>('POST', '/api/v1/customers', { body });
      setWarning(
        created.warnings?.length
          ? 'Saved. Another customer shares this email or phone number, so check for a duplicate.'
          : '',
      );
      setName('');
      setPhone('');
      setEmail('');
      setErrors({});
    });

  return (
    <section>
      <h1>Customers</h1>
      {customers.error && <Notice kind="error">{customers.error}</Notice>}
      {message && <Notice kind="error">{message}</Notice>}
      {warning && <Notice kind="ok">{warning}</Notice>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(q);
        }}
      >
        <input
          aria-label="Search customers"
          placeholder="Search name, phone, email or tax id"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit">Search</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Phone</th>
            <th>Email</th>
            <th>Terms</th>
            {manage && <th />}
          </tr>
        </thead>
        <tbody>
          {customers.data?.map((c) => (
            <tr key={c.id}>
              <td>{c.displayName}</td>
              <td>{c.phones[0] ?? ''}</td>
              <td>{c.email ?? ''}</td>
              <td>{c.paymentTermsDays} days</td>
              {manage && (
                <td>
                  <button
                    type="button"
                    onClick={() => void run(() => api('POST', `/api/v1/customers/${c.id}/archive`))}
                  >
                    Archive
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {manage && (
        <>
          <h2>New customer</h2>
          <Form onSubmit={() => void create()} submit="Add customer">
            <Field
              label="Name"
              name="customer-name"
              value={name}
              onChange={setName}
              error={errors.displayName}
            />
            <Field
              label="Phone"
              name="customer-phone"
              value={phone}
              onChange={setPhone}
              error={errors['phones.0']}
            />
            <Field
              label="Email"
              name="customer-email"
              value={email}
              onChange={setEmail}
              error={errors.email}
            />
          </Form>
        </>
      )}
    </section>
  );
}

export function SuppliersPage() {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState('');
  const suppliers = useLoad<SupplierDto[]>(
    `/api/v1/suppliers${applied ? `?q=${encodeURIComponent(applied)}` : ''}`,
  );
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState('');
  const manage = can('suppliers.manage');

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setMessage('');
      await suppliers.reload();
    } catch (e) {
      const r = apiErrors(e);
      setErrors(r.fields);
      setMessage(r.message);
    }
  };
  const create = () =>
    run(async () => {
      const body = {
        displayName: name,
        phones: phone ? [phone] : [],
        email: email || null,
      };
      const created = await api<SupplierDto>('POST', '/api/v1/suppliers', { body });
      setWarning(
        created.warnings?.length
          ? 'Saved. Another party shares this email or phone number, so check for a duplicate.'
          : '',
      );
      setName('');
      setPhone('');
      setEmail('');
      setErrors({});
    });

  return (
    <section>
      <h1>Suppliers</h1>
      {suppliers.error && <Notice kind="error">{suppliers.error}</Notice>}
      {message && <Notice kind="error">{message}</Notice>}
      {warning && <Notice kind="ok">{warning}</Notice>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(q);
        }}
      >
        <input
          aria-label="Search suppliers"
          placeholder="Search name, phone, email or tax id"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit">Search</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Phone</th>
            <th>Email</th>
            <th>Lead time</th>
            {manage && <th />}
          </tr>
        </thead>
        <tbody>
          {suppliers.data?.map((c) => (
            <tr key={c.id}>
              <td>{c.displayName}</td>
              <td>{c.phones[0] ?? ''}</td>
              <td>{c.email ?? ''}</td>
              <td>{c.leadTimeDays} days</td>
              {manage && (
                <td>
                  <button
                    type="button"
                    onClick={() => void run(() => api('POST', `/api/v1/suppliers/${c.id}/archive`))}
                  >
                    Archive
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {manage && (
        <>
          <h2>New supplier</h2>
          <Form onSubmit={() => void create()} submit="Add supplier">
            <Field
              label="Name"
              name="supplier-name"
              value={name}
              onChange={setName}
              error={errors.displayName}
            />
            <Field
              label="Phone"
              name="supplier-phone"
              value={phone}
              onChange={setPhone}
              error={errors['phones.0']}
            />
            <Field
              label="Email"
              name="supplier-email"
              value={email}
              onChange={setEmail}
              error={errors.email}
            />
          </Form>
        </>
      )}
    </section>
  );
}

export function ProductsPage() {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState('');
  const products = useLoad<ProductDto[]>(
    `/api/v1/products${applied ? `?q=${encodeURIComponent(applied)}` : ''}`,
  );
  const units = useLoad<UnitDto[]>('/api/v1/units');
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'good' | 'service'>('good');
  const [barcode, setBarcode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState('');
  const manage = can('products.manage');

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setMessage('');
      await products.reload();
    } catch (e) {
      const r = apiErrors(e);
      setErrors(r.fields);
      setMessage(r.message);
    }
  };
  const create = () =>
    run(async () => {
      const piece = units.data?.find((u) => u.code === (kind === 'service' ? 'hour' : 'piece'));
      await api('POST', '/api/v1/products', {
        body: {
          sku,
          name,
          kind,
          baseUnitId: piece?.id,
          trackStock: kind === 'good',
          barcodes: barcode ? [barcode] : [],
        },
      });
      setSku('');
      setName('');
      setBarcode('');
      setErrors({});
    });

  return (
    <section>
      <h1>Products</h1>
      {products.error && <Notice kind="error">{products.error}</Notice>}
      {message && <Notice kind="error">{message}</Notice>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(q);
        }}
      >
        <input
          aria-label="Search products"
          placeholder="Search name, SKU or barcode"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit">Search</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>SKU</th>
            <th>Name</th>
            <th>Type</th>
            <th>Price</th>
            {manage && <th />}
          </tr>
        </thead>
        <tbody>
          {products.data?.map((p) => (
            <tr key={p.id}>
              <td>{p.sku}</td>
              <td>{p.name}</td>
              <td>{p.kind}</td>
              <td>
                {p.defaultSalePrice
                  ? `${p.defaultSalePrice.currency} ${p.defaultSalePrice.amount}`
                  : ''}
              </td>
              {manage && (
                <td>
                  <button
                    type="button"
                    onClick={() => void run(() => api('POST', `/api/v1/products/${p.id}/archive`))}
                  >
                    Archive
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {manage && (
        <>
          <h2>New product</h2>
          <Form onSubmit={() => void create()} submit="Add product">
            <Field
              label="SKU"
              name="product-sku"
              value={sku}
              onChange={setSku}
              error={errors.sku}
            />
            <Field
              label="Name"
              name="product-name"
              value={name}
              onChange={setName}
              error={errors.name}
            />
            <label>
              Type
              <select value={kind} onChange={(e) => setKind(e.target.value as 'good' | 'service')}>
                <option value="good">Good (stocked)</option>
                <option value="service">Service</option>
              </select>
            </label>
            <Field
              label="Barcode"
              name="product-barcode"
              value={barcode}
              onChange={setBarcode}
              error={errors.barcodes}
            />
          </Form>
        </>
      )}
    </section>
  );
}
