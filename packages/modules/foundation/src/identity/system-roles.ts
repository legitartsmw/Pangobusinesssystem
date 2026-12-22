/**
 * System roles seeded for every organisation (SECURITY_MODEL §4). They are immutable; to
 * customise, create a custom role. `ALL` means every code in the catalogue at seeding time.
 * A test checks that every code named here exists in the database catalogue.
 */
export interface SystemRoleDefinition {
  name: string;
  description: string;
  permissions: readonly string[] | 'ALL';
}

export const OWNER_ROLE_NAME = 'Owner';

const VIEW_ALL = [
  'org.view',
  'branches.view',
  'settings.view',
  'customers.view',
  'suppliers.view',
  'products.view',
  'sales.view',
  'inventory.view',
  'purchasing.view',
  'accounting.view',
  'reports.view',
] as const;

export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  { name: OWNER_ROLE_NAME, description: 'Full control of the organisation.', permissions: 'ALL' },
  {
    name: 'Admin',
    description: 'Runs the organisation day to day; cannot change organisation settings.',
    permissions: [
      'org.view',
      'branches.view',
      'settings.view',
      'users.view',
      'users.invite',
      'users.update',
      'users.assign_roles',
      'branches.manage',
      'audit.read',
      'roles.view',
      'roles.manage',
      'customers.view',
      'customers.manage',
      'suppliers.view',
      'suppliers.manage',
      'suppliers.bank.read',
      'products.view',
      'products.manage',
      'sales.view',
      'sales.create',
      'sales.complete',
      'sales.void',
      'pos.operate',
      'inventory.view',
      'inventory.adjust',
      'inventory.adjust.approve',
      'purchasing.view',
      'purchasing.create',
      'purchasing.approve',
      'accounting.view',
      'accounting.post',
      'accounting.accounts.manage',
      'accounting.periods.manage',
      'accounting.periods.reopen',
      'accounting.tax.manage',
      'hr.view',
      'hr.manage',
      'reports.view',
    ],
  },
  {
    name: 'Accountant',
    description: 'Keeps the books and reads business activity.',
    permissions: [
      ...VIEW_ALL,
      'accounting.post',
      'accounting.accounts.manage',
      'accounting.periods.manage',
      'accounting.tax.manage',
      'suppliers.bank.read',
    ],
  },
  {
    name: 'Sales',
    description: 'Sells to customers.',
    permissions: [
      'org.view',
      'branches.view',
      'settings.view',
      'customers.view',
      'customers.manage',
      'products.view',
      'inventory.view',
      'sales.view',
      'sales.create',
    ],
  },
  {
    name: 'Cashier',
    description: 'Operates the till.',
    permissions: [
      'org.view',
      'branches.view',
      'settings.view',
      'customers.view',
      'products.view',
      'sales.view',
      'sales.create',
      'sales.complete',
      'pos.operate',
    ],
  },
  {
    name: 'Storekeeper',
    description: 'Looks after stock.',
    permissions: [
      'org.view',
      'branches.view',
      'settings.view',
      'products.view',
      'inventory.view',
      'inventory.adjust',
      'purchasing.view',
    ],
  },
  {
    name: 'Procurement',
    description: 'Buys from suppliers.',
    permissions: [
      'org.view',
      'branches.view',
      'settings.view',
      'suppliers.view',
      'suppliers.manage',
      'products.view',
      'inventory.view',
      'purchasing.view',
      'purchasing.create',
    ],
  },
  {
    name: 'HR',
    description: 'Manages people records.',
    permissions: [
      'org.view',
      'branches.view',
      'settings.view',
      'users.view',
      'hr.view',
      'hr.manage',
    ],
  },
  { name: 'Viewer', description: 'Read-only access to business data.', permissions: VIEW_ALL },
];
