/** Typed permission codes. A test asserts this list equals the database catalogue exactly. */
export const PERMISSIONS = {
  ORG_VIEW: 'org.view',
  ORG_UPDATE: 'org.update',
  USERS_VIEW: 'users.view',
  USERS_INVITE: 'users.invite',
  USERS_UPDATE: 'users.update',
  USERS_ASSIGN_ROLES: 'users.assign_roles',
  ROLES_VIEW: 'roles.view',
  ROLES_MANAGE: 'roles.manage',
  CUSTOMERS_VIEW: 'customers.view',
  CUSTOMERS_MANAGE: 'customers.manage',
  SUPPLIERS_VIEW: 'suppliers.view',
  SUPPLIERS_MANAGE: 'suppliers.manage',
  SUPPLIERS_BANK_READ: 'suppliers.bank.read',
  PRODUCTS_VIEW: 'products.view',
  PRODUCTS_MANAGE: 'products.manage',
  SALES_VIEW: 'sales.view',
  SALES_CREATE: 'sales.create',
  SALES_COMPLETE: 'sales.complete',
  SALES_VOID: 'sales.void',
  POS_OPERATE: 'pos.operate',
  INVENTORY_VIEW: 'inventory.view',
  INVENTORY_ADJUST: 'inventory.adjust',
  INVENTORY_ADJUST_APPROVE: 'inventory.adjust.approve',
  PURCHASING_VIEW: 'purchasing.view',
  PURCHASING_CREATE: 'purchasing.create',
  PURCHASING_APPROVE: 'purchasing.approve',
  ACCOUNTING_VIEW: 'accounting.view',
  ACCOUNTING_POST: 'accounting.post',
  ACCOUNTING_ACCOUNTS_MANAGE: 'accounting.accounts.manage',
  ACCOUNTING_PERIODS_MANAGE: 'accounting.periods.manage',
  ACCOUNTING_PERIODS_REOPEN: 'accounting.periods.reopen',
  ACCOUNTING_TAX_MANAGE: 'accounting.tax.manage',
  HR_VIEW: 'hr.view',
  HR_MANAGE: 'hr.manage',
  REPORTS_VIEW: 'reports.view',
  BRANCHES_VIEW: 'branches.view',
  BRANCHES_MANAGE: 'branches.manage',
  AUDIT_READ: 'audit.read',
  SETTINGS_VIEW: 'settings.view',
  SETTINGS_MANAGE: 'settings.manage',
} as const;

export type KnownPermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSION_CODES: readonly KnownPermissionCode[] = Object.values(PERMISSIONS);

export type PermissionScope = 'own' | 'branch' | 'organization';
export interface EffectivePermission {
  code: string;
  scope: PermissionScope;
}
