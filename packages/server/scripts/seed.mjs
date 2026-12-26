// Creates Mpumalanga, Witbank and its areas (FR-A5, DR-3). Safe to run again: existing places are kept.
//
//   npm run build
//   npm run seed -w @rayza/server
//
// Needs MONGODB_URI. The area list is Proposed: check it, then add or switch off areas as needed.
// No area centres are set, so none are invented.
import { compose } from '../dist/app/composition-root.js';

const AREAS = [
  'Witbank Central',
  'Ackerville',
  'Del Judor',
  'Die Heuwel',
  'Duvha Park',
  'Empumelelweni',
  'Hlalanikahle',
  'Klarinet',
  'KwaGuqa',
  'Lynnville',
  'Model Park',
  'Pine Ridge',
  'Reyno Ridge',
  'Schoongezicht',
  'Siyanqoba',
  'Tasbet Park',
  'Thushanang',
  'Vosman',
];

const { platform, modules, apis } = compose({ env: process.env });
const { db, config } = platform;

if (config.mongodbUri === null) {
  console.error('Cannot seed. Missing or invalid setting: MONGODB_URI');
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
  for (const module of modules) await module.registerIndexes(db.get());
  const province = await apis.locations.ensure({
    type: 'province',
    name: 'Mpumalanga',
    parentId: null,
  });
  const town = await apis.locations.ensure({
    type: 'town',
    name: 'Witbank',
    parentId: province.id,
  });
  for (const name of AREAS) {
    await apis.locations.ensure({ type: 'area', name, parentId: town.id });
  }
  console.log(`Witbank is ready with ${AREAS.length} areas.`);
} catch (error) {
  console.error(`Seeding failed: ${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
