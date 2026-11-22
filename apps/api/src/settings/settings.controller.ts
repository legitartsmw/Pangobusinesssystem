import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { ModuleDto, SequenceDto, SettingDto } from '@sme/contracts';
import type { AuthenticatedSession, SettingsService } from '@sme/foundation';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { SETTINGS_SERVICE } from './settings.tokens.js';

abstract class Base {
  constructor(
    @Inject(DATABASE) protected readonly db: Database,
    @Inject(SETTINGS_SERVICE) protected readonly settings: SettingsService,
  ) {}
}

@Controller('api/v1/settings')
@RequiresTenant()
export class SettingsController extends Base {
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<SettingDto[]> {
    return this.settings.listSettings(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  @Get(':key')
  get(@Param('key') key: string, @CurrentAuth() auth: AuthenticatedSession): Promise<SettingDto> {
    return this.settings.getSetting(this.db.tenantExecutor(), auth.userId, key);
  }

  @RequirePermission(PERMISSIONS.SETTINGS_MANAGE)
  @Put(':key')
  set(
    @Param('key') key: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<SettingDto> {
    return this.settings.setSetting(this.db.tenantExecutor(), auth.userId, key, body);
  }
}

@Controller('api/v1/modules')
@RequiresTenant()
export class ModulesController extends Base {
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<ModuleDto[]> {
    return this.settings.listModules(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.SETTINGS_MANAGE)
  @Put(':module')
  set(
    @Param('module') module: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<ModuleDto> {
    return this.settings.setModule(this.db.tenantExecutor(), auth.userId, module, body);
  }
}

@Controller('api/v1/document-sequences')
@RequiresTenant()
export class DocumentSequencesController extends Base {
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<SequenceDto[]> {
    return this.settings.listSequences(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  @Get(':docType')
  get(
    @Param('docType') docType: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<SequenceDto> {
    return this.settings.getSequence(this.db.tenantExecutor(), auth.userId, docType);
  }

  @RequirePermission(PERMISSIONS.SETTINGS_MANAGE)
  @Put(':docType')
  set(
    @Param('docType') docType: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<SequenceDto> {
    return this.settings.setSequence(this.db.tenantExecutor(), auth.userId, docType, body);
  }
}
