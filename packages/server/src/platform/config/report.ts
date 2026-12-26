import type { AppConfig, SettingReport } from './types.js';

/** Names of Core settings that are missing or invalid. */
export function missingCoreSettings(config: AppConfig): string[] {
  const missing: string[] = [];
  if (config.mongodbUri === null) missing.push('MONGODB_URI');
  if (config.publicSiteUrl === null) missing.push('PUBLIC_SITE_URL');
  if (config.landlordAppUrl === null) missing.push('LANDLORD_APP_URL');
  if (config.adminAppUrl === null) missing.push('ADMIN_APP_URL');
  return missing;
}

/** Settings that need attention: invalid, or missing without a default. */
export function problemSettings(config: AppConfig): SettingReport[] {
  return config.settings.filter(
    (setting) =>
      setting.state === 'invalid' || (setting.state === 'missing' && setting.class !== 'optional'),
  );
}
