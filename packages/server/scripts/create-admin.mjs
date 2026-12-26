// Creates an administrator account (there is no sign-up for administrators).
//
//   npm run build
//   npm run create-admin -w @rayza/server
//
// It needs the same environment variables as the server: MONGODB_URI and the CRYPTO_* keys.
// Answers are asked for on the terminal. For scripted use, pass --name, --email and --mobile
// (mobile is optional) and set ADMIN_PASSWORD. A password on the terminal is not echoed.
import { createInterface } from 'node:readline/promises';
import {
  emailSchema,
  passwordSchema,
  personNameSchema,
  saMobileSchema,
} from '../dist/shared/index.js';
import { compose } from '../dist/app/composition-root.js';

function flag(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function ask(rl, question, { hidden = false } = {}) {
  if (!hidden || !process.stdin.isTTY) return (await rl.question(question)).trim();
  process.stdout.write(question);
  return new Promise((resolve) => {
    let value = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const onData = (chunk) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (char === '\u0003') process.exit(130); // Ctrl+C
        if (char === '\u007f') value = value.slice(0, -1);
        else value += char;
      }
    };
    process.stdin.on('data', onData);
  });
}

function parse(schema, value, label) {
  const result = schema.safeParse(value);
  if (!result.success) {
    console.error(`${label}: ${result.error.issues.map((issue) => issue.message).join(' ')}`);
    process.exit(1);
  }
  return result.data;
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const fullName = parse(
  personNameSchema,
  flag('name') ?? (await ask(rl, 'Full name: ')),
  'Full name',
);
const email = parse(
  emailSchema,
  flag('email') ?? (await ask(rl, 'Email address: ')),
  'Email address',
);
const mobileInput = flag('mobile') ?? (await ask(rl, 'Mobile number (optional): '));
const mobile = mobileInput === '' ? undefined : parse(saMobileSchema, mobileInput, 'Mobile number');
const password = parse(
  passwordSchema,
  process.env.ADMIN_PASSWORD ?? (await ask(rl, 'Password: ', { hidden: true })),
  'Password',
);
rl.close();

const { platform, modules, apis } = compose({ env: process.env });
const { db, config } = platform;

const missing = [];
if (config.mongodbUri === null) missing.push('MONGODB_URI');
if (config.kek === null) missing.push('CRYPTO_KEK_CURRENT and CRYPTO_KEK_V<n>');
if (config.blindIndexKey === null) missing.push('CRYPTO_BLIND_INDEX_KEY');
if (config.nameIndexKey === null) missing.push('CRYPTO_NAME_INDEX_KEY');
if (missing.length > 0) {
  console.error(
    `Cannot create an administrator. Missing or invalid settings: ${missing.join(', ')}`,
  );
  process.exit(1);
}

db.start();
const started = Date.now();
while (db.status() !== 'ready') {
  if (Date.now() - started > 30_000) {
    console.error('Could not connect to the database within 30 seconds.');
    await db.close();
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

try {
  // The unique indexes must exist before the first account is written.
  for (const module of modules) await module.registerIndexes(db.get());
  const created = await apis.identity.createAdmin({ fullName, email, mobile, password });
  console.log('\nAdministrator created.');
  console.log('\nAdd this to an authenticator app now. It is shown only once.');
  console.log(`  Secret:  ${created.totpSecret}`);
  console.log(`  Link:    ${created.otpauthUri}`);
  console.log('\nSign in at /admin with the email and password, then the 6-digit code.');
} catch (error) {
  console.error(
    error?.fields
      ? `Could not create the administrator: ${JSON.stringify(error.fields)}`
      : `Could not create the administrator: ${error?.message ?? error}`,
  );
  process.exitCode = 1;
} finally {
  await db.close();
}
