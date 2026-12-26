// Test accounts for a STAGING system, so the front ends can be tried against real data.
// Never run it against production.
//
//   npm run build
//   npm run seed -w @rayza/server
//   ALLOW_TEST_ACCOUNTS=yes TEST_PASSWORD='...' npm run seed-staging -w @rayza/server
//
// Creates two landlords and one administrator. The administrator's authenticator secret is printed once.
import { passwordSchema } from '../dist/shared/index.js';
import { connect } from './lib.mjs';

if (process.env.ALLOW_TEST_ACCOUNTS !== 'yes') {
  console.error('Refused. Set ALLOW_TEST_ACCOUNTS=yes, on a staging system only.');
  process.exit(1);
}
const password = passwordSchema.safeParse(process.env.TEST_PASSWORD ?? '');
if (!password.success) {
  console.error(`TEST_PASSWORD: ${password.error.issues.map((issue) => issue.message).join(' ')}`);
  process.exit(1);
}

const { platform, modules, apis } = await connect([
  'mongodbUri',
  'kek',
  'blindIndexKey',
  'nameIndexKey',
]);

try {
  for (const module of modules) await module.registerIndexes(platform.db.get());
  const landlords = [
    { fullName: 'Test Landlord One', email: 'landlord1@example.com', mobile: '+27820000001' },
    { fullName: 'Test Landlord Two', email: 'landlord2@example.com', mobile: '+27820000002' },
  ];
  for (const landlord of landlords) {
    const made = await apis.identity.createTestLandlord({ ...landlord, password: password.data });
    console.log(`${landlord.email}: ${made === null ? 'already exists' : 'created'}`);
  }
  try {
    const admin = await apis.identity.createAdmin({
      fullName: 'Test Administrator',
      email: 'admin@example.com',
      password: password.data,
    });
    console.log('admin@example.com: created. Add this to an authenticator app now:');
    console.log(`  ${admin.otpauthUri}`);
  } catch (error) {
    if (error?.code !== 'CONFLICT') throw error;
    console.log('admin@example.com: already exists');
  }
} catch (error) {
  console.error(`Failed: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  await platform.db.close();
}
