import { Module } from '@nestjs/common';
import type { DynamicModule, Type } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import {
  AuthRepository,
  AuthService,
  CommonPasswordChecker,
  IdentityRepository,
  IdentityService,
  SqlMembershipChecker,
  OrganizationRepository,
  OrganizationService,
  RegistrationService,
  BranchRepository,
  BranchService,
  AuditService,
  AuditQueryService,
  SettingsRepository,
  SettingsService,
  PartyRepository,
  PartyService,
  CustomerRepository,
  CustomerService,
  SupplierRepository,
  SupplierService,
  CatalogueRepository,
  CatalogueService,
  UnitService,
} from '@sme/foundation';
import type { AuthServiceOptions } from '@sme/foundation';
import { FieldCipher, IdempotencyStore, OutboxWriter } from '@sme/kernel';
import type { Logger } from '@sme/kernel';
import type { Env } from './config/env.js';
import { DATABASE, DatabaseService, ENV } from './database/database.service.js';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor.js';
import {
  DEFAULT_LOCK_WAIT_MS,
  IDEMPOTENCY_LOCK_WAIT_MS,
  IDEMPOTENCY_SCOPE,
  IDEMPOTENCY_STORE,
  PUBLIC_IDEMPOTENCY_SCOPE,
} from './idempotency/idempotency.tokens.js';
import type { IdempotencyScopeResolver } from './idempotency/idempotency.tokens.js';
import { OUTBOX_WRITER } from './outbox/outbox.tokens.js';
import { Argon2PasswordHasher } from './auth/argon2-password-hasher.js';
import { AuthController } from './auth/auth.controller.js';
import { AUTH_SERVICE, PASSWORD_HASHER } from './auth/auth.tokens.js';
import { LogAuthAuditSink } from './auth/log-audit-sink.js';
import { SessionGuard } from './auth/session.guard.js';
import { IDENTITY_SERVICE } from './identity/identity.tokens.js';
import {
  InvitationsController,
  PermissionsController,
  RolesController,
  UsersController,
} from './identity/identity.controllers.js';
import {
  REGISTRATION_LIMIT,
  REGISTRATION_SERVICE,
  RegistrationController,
} from './registration/registration.controller.js';
import { BranchesController, MemberBranchesController } from './branch/branch.controller.js';
import {
  DocumentSequencesController,
  ModulesController,
  SettingsController,
} from './settings/settings.controller.js';
import { SETTINGS_SERVICE } from './settings/settings.tokens.js';
import { CustomersController } from './customer/customer.controller.js';
import { CUSTOMER_SERVICE, PARTY_SERVICE } from './customer/customer.tokens.js';
import { PartiesController, SuppliersController } from './supplier/supplier.controller.js';
import { SUPPLIER_SERVICE } from './supplier/supplier.tokens.js';
import {
  CategoriesController,
  ProductsController,
  UnitsController,
} from './catalogue/catalogue.controller.js';
import { CATALOGUE_SERVICE, UNIT_SERVICE } from './catalogue/catalogue.tokens.js';
import {
  AccountRepository,
  AccountService,
  JournalRepository,
  JournalService,
  PeriodRepository,
  PaymentMethodRepository,
  PaymentMethodService,
  PeriodService,
  TaxRepository,
  TaxService,
} from '@sme/finance';
import {
  JournalEntriesController,
  TrialBalanceController,
} from './accounting/journal.controller.js';
import { FiscalPeriodsController, FiscalYearsController } from './accounting/period.controller.js';
import { PaymentMethodsController } from './accounting/payment-method.controller.js';
import {
  TaxCalculationController,
  TaxRatesController,
  TaxRulesController,
} from './accounting/tax.controller.js';
import {
  AccountRolesController,
  AccountsController,
  ChartTemplatesController,
} from './accounting/accounting.controller.js';
import {
  ACCOUNT_SERVICE,
  JOURNAL_SERVICE,
  PAYMENT_METHOD_SERVICE,
  PERIOD_SERVICE,
  TAX_SERVICE,
} from './accounting/accounting.tokens.js';
import { AuditController } from './audit/audit.controller.js';
import { AUDIT_QUERY_SERVICE, AUDIT_SERVICE } from './audit/audit.tokens.js';
import { BRANCH_SERVICE } from './branch/branch.tokens.js';
import { OrganizationController } from './organization/organization.controller.js';
import { ORGANIZATION_SERVICE } from './organization/organization.tokens.js';
import { TenantTransactionInterceptor } from './tenancy/tenant-transaction.interceptor.js';
import './auth/auth.types.js';
import { HealthController } from './health/health.controller.js';
import { AllExceptionsFilter } from './http/all-exceptions.filter.js';
import { LOGGER } from './logging/logger.token.js';

export interface AppModuleOptions {
  logger: Logger;
  /** @internal Test seam: extra controllers mounted next to the real ones. */
  extraControllers?: Type<unknown>[];
  /** @internal Test seam / P1-LN04 hook: tenant that owns a request's idempotency keys. */
  idempotencyScope?: IdempotencyScopeResolver;
  /** @internal Test seam: how long a duplicate waits for the in-flight original. */
  idempotencyLockWaitMs?: number;
  /** @internal Test seam: clock, throttle and session policy for AuthService. */
  authOptions?: AuthServiceOptions;
  /** Test seam for the public registration rate limit. */
  registrationLimit?: { perWindow: number; windowMs: number };
}

@Module({})
export class AppModule {
  static register(env: Env, options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        OrganizationController,
        UsersController,
        RegistrationController,
        RolesController,
        PermissionsController,
        InvitationsController,
        BranchesController,
        AuditController,
        CustomersController,
        SuppliersController,
        ProductsController,
        CategoriesController,
        UnitsController,
        AccountsController,
        AccountRolesController,
        ChartTemplatesController,
        FiscalYearsController,
        FiscalPeriodsController,
        JournalEntriesController,
        TaxRatesController,
        PaymentMethodsController,
        TaxRulesController,
        TaxCalculationController,
        TrialBalanceController,
        PartiesController,
        SettingsController,
        ModulesController,
        DocumentSequencesController,
        MemberBranchesController,
        ...(options.extraControllers ?? []),
      ],
      providers: [
        { provide: ENV, useValue: env },
        { provide: LOGGER, useValue: options.logger },
        { provide: DATABASE, useClass: DatabaseService },
        { provide: OUTBOX_WRITER, useValue: new OutboxWriter() },
        { provide: IDEMPOTENCY_STORE, useValue: new IdempotencyStore() },
        {
          provide: IDEMPOTENCY_SCOPE,
          useValue:
            options.idempotencyScope ??
            (((request: FastifyRequest) =>
              request.auth?.activeOrganizationId ??
              PUBLIC_IDEMPOTENCY_SCOPE) as IdempotencyScopeResolver),
        },
        {
          provide: IDEMPOTENCY_LOCK_WAIT_MS,
          useValue: options.idempotencyLockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
        },
        IdempotencyInterceptor,
        { provide: PASSWORD_HASHER, useValue: new Argon2PasswordHasher() },
        {
          provide: AUTH_SERVICE,
          inject: [PASSWORD_HASHER],
          useFactory: (hasher: Argon2PasswordHasher) =>
            new AuthService(
              new AuthRepository(),
              hasher,
              new CommonPasswordChecker(),
              new LogAuthAuditSink(options.logger),
              {
                ...options.authOptions,
                memberships: options.authOptions?.memberships ?? new SqlMembershipChecker(),
                sessions: options.authOptions?.sessions ?? {
                  idleMs: env.SESSION_IDLE_MINUTES * 60_000,
                  absoluteMs: env.SESSION_ABSOLUTE_MINUTES * 60_000,
                  touchIntervalMs: 60_000,
                },
              },
            ),
        },
        {
          provide: ORGANIZATION_SERVICE,
          useValue: new OrganizationService(new OrganizationRepository(), new OutboxWriter()),
        },
        {
          provide: IDENTITY_SERVICE,
          inject: [AUTH_SERVICE, AUDIT_SERVICE],
          useFactory: (auth: AuthService, audit: AuditService) =>
            new IdentityService(new IdentityRepository(), new OutboxWriter(), auth, {
              clock: options.authOptions?.clock,
              audit,
            }),
        },
        {
          provide: BRANCH_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new BranchService(new BranchRepository(), new OutboxWriter(), identity, audit),
        },
        { provide: AUDIT_SERVICE, useValue: new AuditService() },
        { provide: PARTY_SERVICE, useValue: new PartyService(new PartyRepository()) },
        {
          provide: UNIT_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new UnitService(new CatalogueRepository(), identity, audit),
        },
        {
          provide: ACCOUNT_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new AccountService(new AccountRepository(), new OutboxWriter(), identity, audit),
        },
        {
          provide: JOURNAL_SERVICE,
          inject: [
            ACCOUNT_SERVICE,
            PERIOD_SERVICE,
            SETTINGS_SERVICE,
            IDENTITY_SERVICE,
            AUDIT_SERVICE,
          ],
          useFactory: (
            accounts: AccountService,
            periods: PeriodService,
            settings: SettingsService,
            identity: IdentityService,
            audit: AuditService,
          ) =>
            new JournalService(
              new JournalRepository(),
              new AccountRepository(),
              accounts,
              periods,
              settings,
              new OutboxWriter(),
              identity,
              audit,
            ),
        },
        {
          provide: PAYMENT_METHOD_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new PaymentMethodService(
              new PaymentMethodRepository(),
              new AccountRepository(),
              new OutboxWriter(),
              identity,
              audit,
            ),
        },
        {
          provide: TAX_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new TaxService(new TaxRepository(), new OutboxWriter(), identity, audit),
        },
        {
          provide: PERIOD_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new PeriodService(new PeriodRepository(), new OutboxWriter(), identity, audit),
        },
        {
          provide: CATALOGUE_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new CatalogueService(new CatalogueRepository(), new OutboxWriter(), identity, audit),
        },
        {
          provide: SUPPLIER_SERVICE,
          inject: [PARTY_SERVICE, IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (parties: PartyService, identity: IdentityService, audit: AuditService) =>
            new SupplierService(
              new SupplierRepository(),
              parties,
              new SettingsRepository(),
              FieldCipher.fromConfig(env.FIELD_ENCRYPTION_KEYS),
              new OutboxWriter(),
              identity,
              audit,
            ),
        },
        {
          provide: CUSTOMER_SERVICE,
          inject: [PARTY_SERVICE, IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (parties: PartyService, identity: IdentityService, audit: AuditService) =>
            new CustomerService(
              new CustomerRepository(),
              parties,
              new OutboxWriter(),
              identity,
              audit,
            ),
        },
        {
          provide: SETTINGS_SERVICE,
          inject: [IDENTITY_SERVICE, AUDIT_SERVICE],
          useFactory: (identity: IdentityService, audit: AuditService) =>
            new SettingsService(
              new SettingsRepository(),
              new OutboxWriter(),
              identity,
              audit,
              options.authOptions?.clock,
            ),
        },
        {
          provide: AUDIT_QUERY_SERVICE,
          inject: [IDENTITY_SERVICE],
          useFactory: (identity: IdentityService) => new AuditQueryService(identity),
        },
        {
          provide: REGISTRATION_SERVICE,
          inject: [
            AUTH_SERVICE,
            IDENTITY_SERVICE,
            ORGANIZATION_SERVICE,
            BRANCH_SERVICE,
            UNIT_SERVICE,
          ],
          useFactory: (
            auth: AuthService,
            identity: IdentityService,
            orgs: OrganizationService,
            branches: BranchService,
            units: UnitService,
          ) => new RegistrationService(orgs, identity, auth, new OutboxWriter(), branches, units),
        },
        {
          provide: REGISTRATION_LIMIT,
          useValue: options.registrationLimit ?? { perWindow: 5, windowMs: 60 * 60_000 },
        },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_INTERCEPTOR, useClass: TenantTransactionInterceptor },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    };
  }
}
