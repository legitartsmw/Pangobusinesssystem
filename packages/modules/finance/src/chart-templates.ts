import type { AccountRole, AccountType } from '@sme/contracts';

export interface TemplateAccount {
  code: string;
  name: string;
  type: AccountType;
  /** Code of the parent account in the same template. */
  parent?: string;
  postable?: boolean;
  control?: boolean;
  /** The account role this account plays once the template is applied. */
  role?: AccountRole;
}
export interface ChartTemplate {
  id: string;
  name: string;
  description: string;
  accounts: readonly TemplateAccount[];
}

const header = (
  code: string,
  name: string,
  type: AccountType,
  parent?: string,
): TemplateAccount => ({
  code,
  name,
  type,
  parent,
  postable: false,
});

/**
 * Starting charts are data: a country or industry adds a template here (or later, in the
 * database) without touching posting logic. Account names and codes are suggestions the owner
 * edits freely; only the role mapping matters to other modules.
 */
export const CHART_TEMPLATES: readonly ChartTemplate[] = [
  {
    id: 'sme-general',
    name: 'General small business',
    description: 'Cash, bank, mobile money, receivables, stock, payables, tax, sales and costs.',
    accounts: [
      header('1000', 'Assets', 'asset'),
      header('1100', 'Cash and bank', 'asset', '1000'),
      { code: '1110', name: 'Cash on hand', type: 'asset', parent: '1100', role: 'cash' },
      { code: '1120', name: 'Bank account', type: 'asset', parent: '1100', role: 'bank' },
      { code: '1130', name: 'Mobile money', type: 'asset', parent: '1100', role: 'mobile_money' },
      {
        code: '1200',
        name: 'Accounts receivable',
        type: 'asset',
        parent: '1000',
        control: true,
        role: 'accounts_receivable',
      },
      { code: '1300', name: 'Inventory', type: 'asset', parent: '1000', role: 'inventory' },
      {
        code: '1400',
        name: 'Tax paid on purchases',
        type: 'asset',
        parent: '1000',
        role: 'vat_input',
      },
      header('2000', 'Liabilities', 'liability'),
      {
        code: '2100',
        name: 'Accounts payable',
        type: 'liability',
        parent: '2000',
        control: true,
        role: 'accounts_payable',
      },
      {
        code: '2200',
        name: 'Tax collected on sales',
        type: 'liability',
        parent: '2000',
        role: 'vat_output',
      },
      {
        code: '2300',
        name: 'Customer deposits',
        type: 'liability',
        parent: '2000',
        role: 'customer_deposits',
      },
      header('3000', 'Equity', 'equity'),
      { code: '3100', name: "Owner's capital", type: 'equity', parent: '3000' },
      {
        code: '3200',
        name: 'Retained earnings',
        type: 'equity',
        parent: '3000',
        role: 'retained_earnings',
      },
      header('4000', 'Income', 'income'),
      {
        code: '4100',
        name: 'Sales revenue',
        type: 'income',
        parent: '4000',
        role: 'sales_revenue',
      },
      { code: '4200', name: 'Other income', type: 'income', parent: '4000', role: 'other_income' },
      { code: '4300', name: 'Stock gains', type: 'income', parent: '4000', role: 'inventory_gain' },
      header('5000', 'Expenses', 'expense'),
      { code: '5100', name: 'Cost of goods sold', type: 'expense', parent: '5000', role: 'cogs' },
      {
        code: '5200',
        name: 'Stock losses and write-offs',
        type: 'expense',
        parent: '5000',
        role: 'inventory_loss',
      },
      {
        code: '5300',
        name: 'Rounding differences',
        type: 'expense',
        parent: '5000',
        role: 'rounding',
      },
      { code: '5400', name: 'Operating expenses', type: 'expense', parent: '5000' },
    ],
  },
];
