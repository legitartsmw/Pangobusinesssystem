// Public entry point of the foundation module (ADR-0001, ADR-0011).
// Only what is exported here may be used by other modules.
export type {
  Country,
  Currency,
  Organization,
  SettingChanges,
  SettingKey,
} from './organization/organization.js';
export { SETTING_KEYS, diffSettings, toOrganizationDto } from './organization/organization.js';
export { OrganizationRepository } from './organization/organization.repository.js';
export { OrganizationService } from './organization/organization.service.js';
export type { UpdateSettingsCommand } from './organization/organization.service.js';
