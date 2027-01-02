export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Status exposed by every integration adapter (Implementation Plan, Section 6.1). */
export type IntegrationStatus = 'ready' | 'not_configured' | 'failing';

export type SettingClass = 'core' | 'feature' | 'optional';

/**
 * set      a valid value was supplied
 * default  nothing supplied, a default is used
 * missing  nothing supplied, the dependent feature is unavailable
 * invalid  a value was supplied but rejected; it is treated as missing (rule 2)
 */
export type SettingState = 'set' | 'default' | 'missing' | 'invalid';

export interface SettingReport {
  readonly name: string;
  readonly class: SettingClass;
  readonly state: SettingState;
  /** Why a value was rejected, or what happens when it is missing. Never contains a value. */
  readonly note?: string;
}

export interface R2Config {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBucket: string;
  readonly privateBucket: string;
}

export interface CloudinaryConfig {
  readonly cloudName: string;
  readonly apiKey: string;
  readonly apiSecret: string;
}

export interface MailjetConfig {
  readonly apiKey: string;
  readonly apiSecret: string;
  readonly fromAddress: string;
  readonly fromName: string;
}

export interface KekConfig {
  /** Version used for new encryption (CRYPTO_KEK_CURRENT). */
  readonly currentVersion: number;
  /** Every valid KEK version found in the environment. */
  readonly keys: ReadonlyMap<number, Buffer>;
}

export interface BackupConfig {
  readonly passphrase: string;
}

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly port: number;
  readonly logLevel: LogLevel;

  /** Core settings (D-31). Null when missing or invalid. */
  readonly mongodbUri: string | null;
  /** Origins only, for example https://rayza.example. Links and CORS use these and nothing else. */
  readonly publicSiteUrl: string | null;
  readonly landlordAppUrl: string | null;
  readonly adminAppUrl: string | null;
  /** Administrators are signed out after this long without a request (ADMIN_IDLE_MINUTES). */
  readonly adminIdleMinutes: number;

  readonly assetsUrl: string | null;
  readonly r2: R2Config | null;
  /** When set, images and documents are stored here and R2 is not used. */
  readonly cloudinary: CloudinaryConfig | null;
  readonly mailjet: MailjetConfig | null;
  /** A second Cloudinary account that keeps a copy of the room photos. */
  readonly photoBackup: CloudinaryConfig | null;
  /** Null without a valid passphrase: no daily backup is made. */
  readonly backup: BackupConfig | null;
  readonly kek: KekConfig | null;
  readonly blindIndexKey: Buffer | null;
  readonly nameIndexKey: Buffer | null;
  readonly exportEncryptionKey: Buffer | null;

  readonly originSecret: string | null;
  /** Lets the tenant web server pass on its visitor's IP address, so limits apply per visitor. */
  readonly tenantServerSecret: string | null;
  readonly revalidateSecret: string | null;
  readonly errorTrackerDsn: string | null;

  readonly jobsEnabled: boolean;
  readonly emailDailyCap: number;
  readonly imageConcurrency: number;
  readonly hashConcurrency: number;
  readonly listingExpiryDays: number;
  readonly flagThreshold: number;

  /** One entry per environment variable, for startup logging and admin status. No values. */
  readonly settings: readonly SettingReport[];
  /** Every secret value found, so the logger can scrub them from any text. */
  readonly secretValues: readonly string[];
}
