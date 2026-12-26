import { describe, expect, it } from 'vitest';
import { loadConfig, missingCoreSettings, problemSettings } from '../index.js';

const KEY_A = Buffer.alloc(32, 1).toString('base64');
const KEY_B = Buffer.alloc(32, 2).toString('base64');

describe('loadConfig with an empty environment (D-23, D-31)', () => {
  const config = loadConfig({});

  it('does not throw and uses the documented defaults', () => {
    expect(config.nodeEnv).toBe('production');
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe('info');
    expect(config.jobsEnabled).toBe(true);
    expect(config.emailDailyCap).toBe(200);
    expect(config.imageConcurrency).toBe(1);
    expect(config.hashConcurrency).toBe(1);
    expect(config.listingExpiryDays).toBe(14);
    expect(config.flagThreshold).toBe(3);
  });

  it('leaves every integration unconfigured', () => {
    expect(config.mongodbUri).toBeNull();
    expect(config.publicSiteUrl).toBeNull();
    expect(config.assetsUrl).toBeNull();
    expect(config.r2).toBeNull();
    expect(config.mailjet).toBeNull();
    expect(config.kek).toBeNull();
    expect(config.blindIndexKey).toBeNull();
    expect(config.nameIndexKey).toBeNull();
    expect(config.exportEncryptionKey).toBeNull();
    expect(config.originSecret).toBeNull();
    expect(config.errorTrackerDsn).toBeNull();
  });

  it('reports the two Core settings as missing', () => {
    expect(missingCoreSettings(config)).toEqual([
      'MONGODB_URI',
      'PUBLIC_SITE_URL',
      'LANDLORD_APP_URL',
      'ADMIN_APP_URL',
    ]);
  });

  it('reports a state for every variable in Implementation Plan 6.2', () => {
    const names = config.settings.map((setting) => setting.name);
    for (const expected of [
      'MONGODB_URI',
      'PUBLIC_SITE_URL',
      'LANDLORD_APP_URL',
      'ADMIN_APP_URL',
      'PORT',
      'NODE_ENV',
      'ASSETS_URL',
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_PUBLIC_BUCKET',
      'R2_PRIVATE_BUCKET',
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET',
      'MAILJET_API_KEY',
      'MAILJET_API_SECRET',
      'MAIL_FROM_ADDRESS',
      'MAIL_FROM_NAME',
      'CRYPTO_KEK_CURRENT',
      'CRYPTO_BLIND_INDEX_KEY',
      'CRYPTO_NAME_INDEX_KEY',
      'EXPORT_ENCRYPTION_KEY',
      'CF_ORIGIN_SECRET',
      'ERROR_TRACKER_DSN',
      'JOBS_ENABLED',
      'EMAIL_DAILY_CAP',
      'IMAGE_CONCURRENCY',
      'HASH_CONCURRENCY',
      'LISTING_EXPIRY_DAYS',
      'FLAG_THRESHOLD',
      'ADMIN_IDLE_MINUTES',
      'LOG_LEVEL',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('flags missing Core and Feature settings as problems but not optional ones', () => {
    const names = problemSettings(config).map((setting) => setting.name);
    expect(names).toContain('MONGODB_URI');
    expect(names).toContain('MAILJET_API_KEY');
    expect(names).not.toContain('LOG_LEVEL');
    expect(names).not.toContain('CF_ORIGIN_SECRET');
  });
});

describe('Core settings', () => {
  it('accepts a MongoDB URI and an https origin', () => {
    const config = loadConfig({
      MONGODB_URI: 'mongodb+srv://user:pw-value-1@cluster0.example.mongodb.net/rayza',
      PUBLIC_SITE_URL: 'https://rayza.example/',
      LANDLORD_APP_URL: 'https://rayza.example/',
      ADMIN_APP_URL: 'https://rayza.example/',
    });
    expect(config.mongodbUri).not.toBeNull();
    expect(config.publicSiteUrl).toBe('https://rayza.example');
    expect(missingCoreSettings(config)).toEqual([]);
  });

  it.each([
    ['not a url'],
    ['http://rayza.example'],
    ['https://rayza.example/path'],
    ['https://rayza.example/?x=1'],
    ['https://user:pw@rayza.example'],
  ])('treats PUBLIC_SITE_URL %s as invalid, so it is missing', (value) => {
    const config = loadConfig({ PUBLIC_SITE_URL: value });
    expect(config.publicSiteUrl).toBeNull();
    expect(config.settings.find((s) => s.name === 'PUBLIC_SITE_URL')?.state).toBe('invalid');
  });

  it('allows http on localhost for development', () => {
    expect(
      loadConfig({
        PUBLIC_SITE_URL: 'http://localhost:3000',
        LANDLORD_APP_URL: 'http://localhost:3000',
        ADMIN_APP_URL: 'http://localhost:3000',
      }).publicSiteUrl,
    ).toBe('http://localhost:3000');
  });

  it('treats a non-MongoDB URI as invalid', () => {
    const config = loadConfig({ MONGODB_URI: 'postgres://example' });
    expect(config.mongodbUri).toBeNull();
    expect(missingCoreSettings(config)).toContain('MONGODB_URI');
  });
});

describe('invalid values fall back and are reported', () => {
  it('uses defaults for bad numbers, booleans and enums', () => {
    const config = loadConfig({
      PORT: 'abc',
      NODE_ENV: 'staging',
      LOG_LEVEL: 'loud',
      JOBS_ENABLED: 'maybe',
      EMAIL_DAILY_CAP: '-5',
      IMAGE_CONCURRENCY: '0',
      FLAG_THRESHOLD: '1.5',
    });
    expect(config.port).toBe(3000);
    expect(config.nodeEnv).toBe('production');
    expect(config.logLevel).toBe('info');
    expect(config.jobsEnabled).toBe(true);
    expect(config.emailDailyCap).toBe(200);
    expect(config.imageConcurrency).toBe(1);
    expect(config.flagThreshold).toBe(3);
    const states = Object.fromEntries(config.settings.map((s) => [s.name, s.state]));
    expect(states['PORT']).toBe('invalid');
    expect(states['JOBS_ENABLED']).toBe('invalid');
  });

  it('reads valid optional values', () => {
    const config = loadConfig({
      PORT: '8080',
      NODE_ENV: 'development',
      LOG_LEVEL: 'DEBUG',
      JOBS_ENABLED: 'false',
      EMAIL_DAILY_CAP: '500',
      LISTING_EXPIRY_DAYS: '21',
    });
    expect(config.port).toBe(8080);
    expect(config.nodeEnv).toBe('development');
    expect(config.logLevel).toBe('debug');
    expect(config.jobsEnabled).toBe(false);
    expect(config.emailDailyCap).toBe(500);
    expect(config.listingExpiryDays).toBe(21);
  });

  it('never throws, whatever the environment holds', () => {
    const hostile: Record<string, string> = {};
    for (const name of [
      'MONGODB_URI',
      'PUBLIC_SITE_URL',
      'LANDLORD_APP_URL',
      'ADMIN_APP_URL',
      'ASSETS_URL',
      'MAIL_FROM_ADDRESS',
      'CRYPTO_KEK_CURRENT',
      'CRYPTO_KEK_V1',
      'CRYPTO_KEK_V999999999999999999999',
      'CRYPTO_BLIND_INDEX_KEY',
      'ERROR_TRACKER_DSN',
      'CF_ORIGIN_SECRET',
    ]) {
      hostile[name] = '\u0000%%%\n  ';
    }
    expect(() => loadConfig(hostile)).not.toThrow();
  });
});

describe('feature groups need every part', () => {
  it('configures R2 only when all five values are present', () => {
    const base = {
      R2_ACCOUNT_ID: 'account',
      R2_ACCESS_KEY_ID: 'access',
      R2_SECRET_ACCESS_KEY: 'secret-value',
      R2_PUBLIC_BUCKET: 'public',
    };
    expect(loadConfig(base).r2).toBeNull();
    expect(loadConfig({ ...base, R2_PRIVATE_BUCKET: 'private' }).r2).toEqual({
      accountId: 'account',
      accessKeyId: 'access',
      secretAccessKey: 'secret-value',
      publicBucket: 'public',
      privateBucket: 'private',
    });
  });

  it('configures Mailjet only with valid keys, sender address and name', () => {
    const base = {
      MAILJET_API_KEY: 'mj-key-value',
      MAILJET_API_SECRET: 'mj-secret-value',
      MAIL_FROM_NAME: 'Rayza Rentals',
    };
    expect(loadConfig({ ...base, MAIL_FROM_ADDRESS: 'not-an-email' }).mailjet).toBeNull();
    expect(loadConfig({ ...base, MAIL_FROM_ADDRESS: 'Hello@Rayza.Example' }).mailjet).toEqual({
      apiKey: 'mj-key-value',
      apiSecret: 'mj-secret-value',
      fromAddress: 'hello@rayza.example',
      fromName: 'Rayza Rentals',
    });
  });
});

describe('encryption keys', () => {
  it('accepts 32-byte base64 keys and rejects anything else', () => {
    const config = loadConfig({
      CRYPTO_BLIND_INDEX_KEY: KEY_A,
      CRYPTO_NAME_INDEX_KEY: 'short',
      EXPORT_ENCRYPTION_KEY: KEY_B,
    });
    expect(config.blindIndexKey?.length).toBe(32);
    expect(config.nameIndexKey).toBeNull();
    expect(config.exportEncryptionKey?.length).toBe(32);
  });

  it('reads KEK versions and the current version (1 or v1)', () => {
    const config = loadConfig({
      CRYPTO_KEK_V1: KEY_A,
      CRYPTO_KEK_V2: KEY_B,
      CRYPTO_KEK_CURRENT: 'v2',
    });
    expect(config.kek?.currentVersion).toBe(2);
    expect([...(config.kek?.keys.keys() ?? [])]).toEqual([1, 2]);
    expect(loadConfig({ CRYPTO_KEK_V1: KEY_A, CRYPTO_KEK_CURRENT: '1' }).kek?.currentVersion).toBe(
      1,
    );
  });

  it('has no KEK when the current version points at a missing or invalid key', () => {
    expect(loadConfig({ CRYPTO_KEK_V1: KEY_A, CRYPTO_KEK_CURRENT: '2' }).kek).toBeNull();
    expect(loadConfig({ CRYPTO_KEK_V1: 'bad', CRYPTO_KEK_CURRENT: '1' }).kek).toBeNull();
    expect(loadConfig({ CRYPTO_KEK_V1: KEY_A }).kek).toBeNull();
    expect(loadConfig({ CRYPTO_KEK_V1: KEY_A, CRYPTO_KEK_CURRENT: 'latest' }).kek).toBeNull();
  });
});

describe('secrets', () => {
  it('collects secret values for log scrubbing, including the URI password', () => {
    const config = loadConfig({
      MONGODB_URI: 'mongodb+srv://app:S3cretPassw0rd@cluster0.example.mongodb.net/rayza',
      CRYPTO_BLIND_INDEX_KEY: KEY_A,
      CF_ORIGIN_SECRET: 'origin-secret-value-123',
      MAILJET_API_SECRET: 'mj-secret-value',
    });
    expect(config.secretValues).toContain('S3cretPassw0rd');
    expect(config.secretValues).toContain(KEY_A);
    expect(config.secretValues).toContain('origin-secret-value-123');
    expect(config.secretValues).toContain('mj-secret-value');
  });

  it('never puts a value in the settings report', () => {
    const config = loadConfig({
      MONGODB_URI: 'mongodb+srv://app:S3cretPassw0rd@cluster0.example.mongodb.net/rayza',
      CRYPTO_BLIND_INDEX_KEY: KEY_A,
      CRYPTO_NAME_INDEX_KEY: 'bad-key-value-that-is-long-enough',
    });
    const report = JSON.stringify(config.settings);
    expect(report).not.toContain('S3cretPassw0rd');
    expect(report).not.toContain(KEY_A);
    expect(report).not.toContain('bad-key-value-that-is-long-enough');
  });
});
