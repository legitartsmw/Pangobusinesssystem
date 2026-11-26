import { z } from 'zod';

// --- settings registry: every key has a schema and a default ------------------------------------
export const SETTINGS = {
  date_format: {
    schema: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD']),
    default: 'DD/MM/YYYY' as string,
  },
  number_format: {
    schema: z.strictObject({
      decimalSeparator: z.enum(['.', ',']),
      thousandsSeparator: z.enum([',', '.', ' ', '']),
    }),
    default: { decimalSeparator: '.', thousandsSeparator: ',' } as unknown,
  },
  /** Placeholder until the tax module defines tax classes. */
  default_tax_class: {
    schema: z.string().trim().min(1).max(40).nullable(),
    default: null as unknown,
  },
  /** Placeholder until approvals exist: amount above which an action needs approval, by action. */
  approval_thresholds: {
    schema: z.record(z.string().min(1).max(40), z.number().min(0)),
    default: {} as unknown,
  },
  /** Regular expression an account number must match; the default accepts any plausible account. */
  bank_account_pattern: {
    schema: z
      .string()
      .min(1)
      .max(100)
      .refine((p) => {
        try {
          new RegExp(p);
          return true;
        } catch {
          return false;
        }
      }, 'Not a valid regular expression.'),
    default: '^[A-Za-z0-9 -]{4,34}$' as unknown,
  },
  notifications: {
    schema: z.strictObject({
      email: z.boolean(),
      lowStock: z.boolean(),
      overdueInvoices: z.boolean(),
    }),
    default: { email: true, lowStock: true, overdueInvoices: true } as unknown,
  },
} as const;
export type SettingKey = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export const isSettingKey = (key: string): key is SettingKey => key in SETTINGS;

export const SetSettingRequest = z.strictObject({ value: z.unknown() });
export const SettingDto = z.object({ key: z.string(), value: z.unknown(), isDefault: z.boolean() });
export type SettingDto = z.infer<typeof SettingDto>;

// --- modules ------------------------------------------------------------------------------------
export const MODULE_NAMES = [
  'sales',
  'pos',
  'inventory',
  'purchasing',
  'accounting',
  'crm',
  'hr',
  'projects',
] as const;
export type ModuleName = (typeof MODULE_NAMES)[number];
export const SetModuleRequest = z.strictObject({ enabled: z.boolean() });
export const ModuleDto = z.object({ module: z.string(), enabled: z.boolean() });
export type ModuleDto = z.infer<typeof ModuleDto>;

// --- document numbering --------------------------------------------------------------------------
/** Registered document types and the prefix each starts with. */
export const DOCUMENT_TYPES = {
  sales_invoice: 'INV',
  sales_order: 'SO',
  quotation: 'QT',
  receipt: 'RC',
  credit_note: 'CN',
  purchase_order: 'PO',
  goods_receipt: 'GRN',
  stock_adjustment: 'ADJ',
  journal_entry: 'JE',
} as const;
export type DocumentType = keyof typeof DOCUMENT_TYPES;
export const isDocumentType = (value: string): value is DocumentType => value in DOCUMENT_TYPES;

export const TEMPLATE_TOKENS = ['PREFIX', 'BRANCH', 'YYYY', 'YY', 'MM', 'SEQ'] as const;
export type TemplateToken = (typeof TEMPLATE_TOKENS)[number];

/** Splits a template into literal text and tokens; returns an error message when it is invalid. */
export function parseTemplate(
  template: string,
): { parts: Array<{ literal: string } | { token: TemplateToken }> } | { error: string } {
  const parts: Array<{ literal: string } | { token: TemplateToken }> = [];
  const re = /\{([^{}]*)\}|([^{}]+)|([{}])/g;
  for (const m of template.matchAll(re)) {
    if (m[3]) return { error: 'Unmatched brace in the template.' };
    if (m[2]) {
      if (!/^[A-Za-z0-9\-_/. ]*$/.test(m[2]))
        return { error: 'The template has invalid characters.' };
      parts.push({ literal: m[2] });
    } else {
      const token = m[1] as TemplateToken;
      if (!(TEMPLATE_TOKENS as readonly string[]).includes(token)) {
        return { error: `Unknown token {${m[1]}}.` };
      }
      parts.push({ token });
    }
  }
  return { parts };
}

export const SequenceConfig = z
  .strictObject({
    prefix: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{0,10}$/, 'Use up to 10 letters, digits or dashes.'),
    template: z.string().trim().min(1).max(60),
    padding: z.number().int().min(1).max(10),
    periodReset: z.enum(['never', 'yearly', 'monthly']),
    branchScoped: z.boolean(),
  })
  .superRefine((c, ctx) => {
    const parsed = parseTemplate(c.template);
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', path: ['template'], message });
    if ('error' in parsed) return issue(parsed.error);
    const tokens = new Set(parsed.parts.flatMap((p) => ('token' in p ? [p.token] : [])));
    if (!tokens.has('SEQ')) issue('The template must contain {SEQ}.');
    if (tokens.has('BRANCH') && !c.branchScoped) issue('{BRANCH} needs branch scoping.');
    const hasYear = tokens.has('YYYY') || tokens.has('YY');
    if (c.periodReset === 'yearly' && !hasYear) issue('A yearly reset needs {YYYY} or {YY}.');
    if (c.periodReset === 'monthly' && !(hasYear && tokens.has('MM'))) {
      issue('A monthly reset needs {YYYY} (or {YY}) and {MM}.');
    }
  });
export type SequenceConfig = z.infer<typeof SequenceConfig>;

export const SequenceDto = z.object({
  docType: z.string(),
  prefix: z.string(),
  template: z.string(),
  padding: z.number(),
  periodReset: z.string(),
  branchScoped: z.boolean(),
  example: z.string(),
  isDefault: z.boolean(),
});
export type SequenceDto = z.infer<typeof SequenceDto>;

export const SettingChangedPayload = z.object({ key: z.string() });
export type SettingChangedPayload = z.infer<typeof SettingChangedPayload>;
export const ModuleToggledPayload = z.object({ module: z.string(), enabled: z.boolean() });
export type ModuleToggledPayload = z.infer<typeof ModuleToggledPayload>;
