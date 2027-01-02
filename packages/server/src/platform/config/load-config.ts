import type {
  AppConfig,
  KekConfig,
  LogLevel,
  MailjetConfig,
  NodeEnv,
  R2Config,
  SettingClass,
  SettingReport,
} from './types.js';
import {
  parseBoolean,
  parseEmailAddress,
  parseEnum,
  parseInteger,
  parseKey32,
  parseMongoUri,
  parseOrigin,
  parseSharedSecret,
  parseString,
  parseUrl,
  type Parsed,
} from './parsers.js';

export type Env = Readonly<Record<string, string | undefined>>;

const NODE_ENVS = ['development', 'test', 'production'] as const satisfies readonly NodeEnv[];
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const satisfies readonly LogLevel[];

/** Shortest value worth scrubbing from log text. Shorter values would damage ordinary words. */
const MIN_SCRUBBED_SECRET_LENGTH = 8;

/**
 * Reads the environment and reports problems. It never throws (D-23, D-31):
 * 1. Validation reports problems. 2. An invalid value is treated as missing.
 */
export function loadConfig(env: Env): AppConfig {
  const settings: SettingReport[] = [];
  const secretValues = new Set<string>();

  const remember = (raw: string | undefined): void => {
    const value = raw?.trim();
    if (value !== undefined && value.length >= MIN_SCRUBBED_SECRET_LENGTH) secretValues.add(value);
  };

  /** Records the setting and returns the value, or null when missing or invalid. */
  function take<T>(
    name: string,
    settingClass: SettingClass,
    parsed: Parsed<T>,
    whenMissing: string,
  ): T | null {
    if (parsed.kind === 'ok') {
      settings.push({ name, class: settingClass, state: 'set' });
      return parsed.value;
    }
    if (parsed.kind === 'invalid') {
      settings.push({
        name,
        class: settingClass,
        state: 'invalid',
        note: `${parsed.reason}. Treated as missing. ${whenMissing}`,
      });
      return null;
    }
    settings.push({ name, class: settingClass, state: 'missing', note: whenMissing });
    return null;
  }

  /** Like take, but falls back to a default and reports "default" when nothing valid is supplied. */
  function takeWithDefault<T>(
    name: string,
    parsed: Parsed<T>,
    fallback: T,
    describeDefault: string,
  ): T {
    if (parsed.kind === 'ok') {
      settings.push({ name, class: 'optional', state: 'set' });
      return parsed.value;
    }
    settings.push({
      name,
      class: 'optional',
      state: parsed.kind === 'invalid' ? 'invalid' : 'default',
      note:
        parsed.kind === 'invalid'
          ? `${parsed.reason}. Using the default ${describeDefault}.`
          : `Using the default ${describeDefault}.`,
    });
    return fallback;
  }

  // ---- Core (D-31) ----------------------------------------------------------------------
  remember(env['MONGODB_URI']);
  const mongodbUri = take(
    'MONGODB_URI',
    'core',
    parseMongoUri(env['MONGODB_URI']),
    'The API returns 503 SERVICE_UNAVAILABLE and public pages show an error page.',
  );
  if (mongodbUri !== null) {
    try {
      const password = decodeURIComponent(new URL(mongodbUri).password);
      remember(password);
    } catch {
      // A URI that cannot be parsed is still scrubbed as a whole above.
    }
  }

  const publicSiteUrl = take(
    'PUBLIC_SITE_URL',
    'core',
    parseOrigin(env['PUBLIC_SITE_URL']),
    'Room and share links are unavailable, and the tenant site cannot call the API.',
  );
  const landlordAppUrl = take(
    'LANDLORD_APP_URL',
    'core',
    parseOrigin(env['LANDLORD_APP_URL']),
    'Email links are unavailable, and the landlord dashboard cannot call the API.',
  );
  const adminAppUrl = take(
    'ADMIN_APP_URL',
    'core',
    parseOrigin(env['ADMIN_APP_URL']),
    'The admin console cannot call the API.',
  );

  // ---- Runtime --------------------------------------------------------------------------
  const nodeEnv = takeWithDefault<NodeEnv>(
    'NODE_ENV',
    parseEnum(env['NODE_ENV'], NODE_ENVS),
    'production',
    'production',
  );
  const port = takeWithDefault('PORT', parseInteger(env['PORT'], 1, 65535), 3000, '3000');
  const logLevel = takeWithDefault<LogLevel>(
    'LOG_LEVEL',
    parseEnum(env['LOG_LEVEL'], LOG_LEVELS),
    'info',
    'info',
  );

  const adminIdleMinutes = takeWithDefault(
    'ADMIN_IDLE_MINUTES',
    parseInteger(env['ADMIN_IDLE_MINUTES'], 2, 480),
    15,
    '15',
  );

  // ---- Images and documents (Cloudflare R2) ---------------------------------------------
  const assetsUrl = take(
    'ASSETS_URL',
    'feature',
    parseOrigin(env['ASSETS_URL']),
    'Image URLs cannot be built. Placeholders are shown.',
  );

  const r2Note = 'Photo and document uploads return 503 FEATURE_UNAVAILABLE.';
  remember(env['R2_SECRET_ACCESS_KEY']);
  const r2Parts = {
    accountId: take('R2_ACCOUNT_ID', 'feature', parseString(env['R2_ACCOUNT_ID']), r2Note),
    accessKeyId: take('R2_ACCESS_KEY_ID', 'feature', parseString(env['R2_ACCESS_KEY_ID']), r2Note),
    secretAccessKey: take(
      'R2_SECRET_ACCESS_KEY',
      'feature',
      parseString(env['R2_SECRET_ACCESS_KEY']),
      r2Note,
    ),
    publicBucket: take('R2_PUBLIC_BUCKET', 'feature', parseString(env['R2_PUBLIC_BUCKET']), r2Note),
    privateBucket: take(
      'R2_PRIVATE_BUCKET',
      'feature',
      parseString(env['R2_PRIVATE_BUCKET']),
      r2Note,
    ),
  };
  const r2: R2Config | null =
    r2Parts.accountId !== null &&
    r2Parts.accessKeyId !== null &&
    r2Parts.secretAccessKey !== null &&
    r2Parts.publicBucket !== null &&
    r2Parts.privateBucket !== null
      ? {
          accountId: r2Parts.accountId,
          accessKeyId: r2Parts.accessKeyId,
          secretAccessKey: r2Parts.secretAccessKey,
          publicBucket: r2Parts.publicBucket,
          privateBucket: r2Parts.privateBucket,
        }
      : null;

  // ---- Images and documents (Cloudinary, used instead of R2 when set) ------------------
  const cloudNote = 'Cloudinary is off. R2 is used if it is set.';
  remember(env['CLOUDINARY_API_SECRET']);
  const cloudParts = {
    cloudName: take(
      'CLOUDINARY_CLOUD_NAME',
      'feature',
      parseString(env['CLOUDINARY_CLOUD_NAME']),
      cloudNote,
    ),
    apiKey: take(
      'CLOUDINARY_API_KEY',
      'feature',
      parseString(env['CLOUDINARY_API_KEY']),
      cloudNote,
    ),
    apiSecret: take(
      'CLOUDINARY_API_SECRET',
      'feature',
      parseString(env['CLOUDINARY_API_SECRET']),
      cloudNote,
    ),
  };
  const cloudinary =
    cloudParts.cloudName !== null && cloudParts.apiKey !== null && cloudParts.apiSecret !== null
      ? {
          cloudName: cloudParts.cloudName,
          apiKey: cloudParts.apiKey,
          apiSecret: cloudParts.apiSecret,
        }
      : null;

  // ---- Photo copies (a second Cloudinary account) --------------------------------------
  const copyNote = 'Room photos have no second copy.';
  remember(env['PHOTO_BACKUP_API_SECRET']);
  const copyParts = {
    cloudName: take(
      'PHOTO_BACKUP_CLOUD_NAME',
      'feature',
      parseString(env['PHOTO_BACKUP_CLOUD_NAME']),
      copyNote,
    ),
    apiKey: take(
      'PHOTO_BACKUP_API_KEY',
      'feature',
      parseString(env['PHOTO_BACKUP_API_KEY']),
      copyNote,
    ),
    apiSecret: take(
      'PHOTO_BACKUP_API_SECRET',
      'feature',
      parseString(env['PHOTO_BACKUP_API_SECRET']),
      copyNote,
    ),
  };
  // A copy in the same account would protect nothing.
  const photoBackup =
    copyParts.cloudName !== null &&
    copyParts.apiKey !== null &&
    copyParts.apiSecret !== null &&
    copyParts.cloudName !== cloudinary?.cloudName
      ? {
          cloudName: copyParts.cloudName,
          apiKey: copyParts.apiKey,
          apiSecret: copyParts.apiSecret,
        }
      : null;

  // ---- Email (Mailjet) ------------------------------------------------------------------
  const mailNote = 'Emails are held in the outbox until Mailjet is configured.';
  remember(env['MAILJET_API_KEY']);
  remember(env['MAILJET_API_SECRET']);
  const mailParts = {
    apiKey: take('MAILJET_API_KEY', 'feature', parseString(env['MAILJET_API_KEY']), mailNote),
    apiSecret: take(
      'MAILJET_API_SECRET',
      'feature',
      parseString(env['MAILJET_API_SECRET']),
      mailNote,
    ),
    fromAddress: take(
      'MAIL_FROM_ADDRESS',
      'feature',
      parseEmailAddress(env['MAIL_FROM_ADDRESS']),
      mailNote,
    ),
    fromName: take('MAIL_FROM_NAME', 'feature', parseString(env['MAIL_FROM_NAME']), mailNote),
  };
  const mailjet: MailjetConfig | null =
    mailParts.apiKey !== null &&
    mailParts.apiSecret !== null &&
    mailParts.fromAddress !== null &&
    mailParts.fromName !== null
      ? {
          apiKey: mailParts.apiKey,
          apiSecret: mailParts.apiSecret,
          fromAddress: mailParts.fromAddress,
          fromName: mailParts.fromName,
        }
      : null;

  // ---- Backups --------------------------------------------------------------------------
  const backupNote = 'No daily database backup is made.';
  remember(env['BACKUP_PASSPHRASE']);
  const backupPassphrase = take(
    'BACKUP_PASSPHRASE',
    'feature',
    parseSharedSecret(env['BACKUP_PASSPHRASE']),
    backupNote,
  );
  const backup = backupPassphrase === null ? null : { passphrase: backupPassphrase };

  // ---- Encryption keys (Implementation Plan, Sections 8.9 and 8.10) ---------------------
  const kek = loadKek(env, take, remember);

  remember(env['CRYPTO_BLIND_INDEX_KEY']);
  const blindIndexKey = take(
    'CRYPTO_BLIND_INDEX_KEY',
    'feature',
    parseKey32(env['CRYPTO_BLIND_INDEX_KEY']),
    'Registration, login and password reset return 503 FEATURE_UNAVAILABLE.',
  );
  remember(env['CRYPTO_NAME_INDEX_KEY']);
  const nameIndexKey = take(
    'CRYPTO_NAME_INDEX_KEY',
    'feature',
    parseKey32(env['CRYPTO_NAME_INDEX_KEY']),
    'Admin name search returns 503 FEATURE_UNAVAILABLE.',
  );
  remember(env['EXPORT_ENCRYPTION_KEY']);
  const exportEncryptionKey = take(
    'EXPORT_ENCRYPTION_KEY',
    'feature',
    parseKey32(env['EXPORT_ENCRYPTION_KEY']),
    'The monthly export is skipped, with an admin warning.',
  );

  // ---- Optional -------------------------------------------------------------------------
  remember(env['CF_ORIGIN_SECRET']);
  const originSecret = take(
    'CF_ORIGIN_SECRET',
    'optional',
    parseSharedSecret(env['CF_ORIGIN_SECRET']),
    'The socket IP address is used, with a warning.',
  );
  remember(env['TENANT_SERVER_SECRET']);
  const tenantServerSecret = take(
    'TENANT_SERVER_SECRET',
    'optional',
    parseSharedSecret(env['TENANT_SERVER_SECRET']),
    'Requests from the tenant web server are limited as one visitor.',
  );
  remember(env['REVALIDATE_SECRET']);
  const revalidateSecret = take(
    'REVALIDATE_SECRET',
    'optional',
    parseSharedSecret(env['REVALIDATE_SECRET']),
    'Changes reach the tenant site only when its cache expires (up to five minutes).',
  );
  remember(env['ERROR_TRACKER_DSN']);
  const errorTrackerDsn = take(
    'ERROR_TRACKER_DSN',
    'optional',
    parseUrl(env['ERROR_TRACKER_DSN']),
    'Errors go to the logs only.',
  );

  const jobsEnabled = takeWithDefault(
    'JOBS_ENABLED',
    parseBoolean(env['JOBS_ENABLED']),
    true,
    'true',
  );
  const emailDailyCap = takeWithDefault(
    'EMAIL_DAILY_CAP',
    parseInteger(env['EMAIL_DAILY_CAP'], 1, 1_000_000),
    200,
    '200',
  );
  const imageConcurrency = takeWithDefault(
    'IMAGE_CONCURRENCY',
    parseInteger(env['IMAGE_CONCURRENCY'], 1, 16),
    1,
    '1',
  );
  const hashConcurrency = takeWithDefault(
    'HASH_CONCURRENCY',
    parseInteger(env['HASH_CONCURRENCY'], 1, 16),
    1,
    '1',
  );
  const listingExpiryDays = takeWithDefault(
    'LISTING_EXPIRY_DAYS',
    parseInteger(env['LISTING_EXPIRY_DAYS'], 1, 365),
    14,
    '14',
  );
  const flagThreshold = takeWithDefault(
    'FLAG_THRESHOLD',
    parseInteger(env['FLAG_THRESHOLD'], 1, 100),
    3,
    '3',
  );

  return {
    nodeEnv,
    port,
    logLevel,
    mongodbUri,
    publicSiteUrl,
    landlordAppUrl,
    adminAppUrl,
    adminIdleMinutes,
    assetsUrl,
    r2,
    cloudinary,
    photoBackup,
    mailjet,
    backup,
    kek,
    blindIndexKey,
    nameIndexKey,
    exportEncryptionKey,
    originSecret,
    tenantServerSecret,
    revalidateSecret,
    errorTrackerDsn,
    jobsEnabled,
    emailDailyCap,
    imageConcurrency,
    hashConcurrency,
    listingExpiryDays,
    flagThreshold,
    settings,
    secretValues: [...secretValues],
  };
}

type Take = <T>(
  name: string,
  settingClass: SettingClass,
  parsed: Parsed<T>,
  whenMissing: string,
) => T | null;

/**
 * KEK versions are read from CRYPTO_KEK_V1, CRYPTO_KEK_V2 and so on.
 * CRYPTO_KEK_CURRENT names the version used for new encryption, written as 1 or v1.
 * Assumption: the documents do not say whether CRYPTO_KEK_CURRENT holds a version number or a key.
 * It is treated as a version number so that a key is never stored twice.
 */
function loadKek(
  env: Env,
  take: Take,
  remember: (raw: string | undefined) => void,
): KekConfig | null {
  const note =
    'Registration, login, contact reveal, uploads and the admin console return 503 FEATURE_UNAVAILABLE.';

  const keys = new Map<number, Buffer>();
  const versionNames = Object.keys(env)
    .map((name) => /^CRYPTO_KEK_V(\d+)$/.exec(name))
    .filter((match): match is RegExpExecArray => match !== null)
    .sort((a, b) => Number(a[1]) - Number(b[1]));

  for (const match of versionNames) {
    const name = match[0];
    remember(env[name]);
    const key = take(name, 'feature', parseKey32(env[name]), note);
    if (key !== null) keys.set(Number(match[1]), key);
  }

  const currentRaw = env['CRYPTO_KEK_CURRENT'];
  const current = take(
    'CRYPTO_KEK_CURRENT',
    'feature',
    ((): Parsed<number> => {
      const value = parseString(currentRaw);
      if (value.kind !== 'ok') return value;
      const match = /^v?(\d+)$/i.exec(value.value);
      const version = match?.[1] === undefined ? Number.NaN : Number(match[1]);
      return Number.isSafeInteger(version) && version >= 1
        ? { kind: 'ok', value: version }
        : { kind: 'invalid', reason: 'must be a key version such as 1 or v1' };
    })(),
    note,
  );

  if (current === null) return null;
  if (!keys.has(current)) {
    // The current version points at a key that is missing or invalid.
    return null;
  }
  return { currentVersion: current, keys };
}
