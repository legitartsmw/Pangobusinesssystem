// Public entry point of the finance module (ADR-0001, ADR-0011).

// Chart of accounts and account roles (P2-LN01)
export { AccountRepository } from './account.repository.js';
export type { AccountRecord } from './account.repository.js';
export { AccountService, toAccountDto } from './account.service.js';
export { CHART_TEMPLATES } from './chart-templates.js';
