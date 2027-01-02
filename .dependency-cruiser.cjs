/**
 * Boundary rules (Architecture Phase 3.3, Section 11, plus the layer rules in Section 5.1).
 * Enforced in CI and in `npm run boundaries`.
 *
 * Test files (`__tests__` folders and `*.test.ts(x)`) are excluded from the check, because
 * integration tests legitimately cross module boundaries.
 *
 * File-name commitments for later phases:
 *  - `platform/crypto` keeps the cipher classes in field-cipher.ts, blob-cipher.ts,
 *    blind-index.ts and name-token-index.ts, and re-exports them only from ciphers.ts.
 *    The barrel index.ts of `platform/crypto` must not re-export the cipher classes.
 */

const SERVER = '^packages/server/src';
const MODULES = `${SERVER}/modules`;

/** Section 4: "May call" table. Each module may import only these modules' index.ts. */
const ALLOWED_DEPENDENCIES = {
  identity: ['landlords', 'notifications', 'audit'],
  landlords: ['notifications', 'audit'],
  locations: ['audit'],
  listings: ['landlords', 'locations', 'media', 'verification', 'notifications', 'audit'],
  media: [],
  verification: ['landlords', 'notifications', 'audit'],
  availability: ['listings', 'notifications', 'audit'],
  moderation: ['listings', 'landlords', 'media', 'notifications', 'audit'],
  visits: ['listings', 'landlords', 'audit'],
  analytics: ['listings'],
  notifications: [],
  audit: [],
};

const dependencyTableRules = Object.entries(ALLOWED_DEPENDENCIES).map(([name, allowed]) => ({
  name: `module-dependency-table-${name}`,
  comment: `Architecture 3.3, Section 4: ${name} may call ${allowed.length ? allowed.join(', ') : 'no other module'}.`,
  severity: 'error',
  from: { path: `${MODULES}/${name}/` },
  to: {
    path: `${MODULES}/[^/]+/`,
    pathNot: `${MODULES}/(${[name, ...allowed].join('|')})/`,
  },
}));

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Architecture 3.3, Section 11: no cycles.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'module-public-api-only',
      comment: "Architecture 3.3, Section 11: import only another module's index.ts.",
      severity: 'error',
      from: { path: `${MODULES}/([^/]+)/` },
      to: {
        path: `${MODULES}/[^/]+/`,
        pathNot: [`${MODULES}/$1/`, `${MODULES}/[^/]+/index\\.ts$`],
      },
    },
    ...dependencyTableRules,
    {
      name: 'domain-purity',
      comment: 'Architecture 3.3, Section 11: domain code may import only the shared folder.',
      severity: 'error',
      from: { path: `${MODULES}/([^/]+)/domain/` },
      to: {
        pathNot: [`${MODULES}/$1/domain/`, `${SERVER}/shared/`],
      },
    },
    {
      name: 'platform-independence',
      comment: 'Architecture 3.3, Section 11: platform code may not import business modules.',
      severity: 'error',
      from: { path: `${SERVER}/platform/` },
      to: { path: `${MODULES}/` },
    },
    {
      name: 'encryption-placement',
      comment:
        'Architecture 3.3, Section 11 (P8): only modules/*/infra may import the cipher classes.',
      severity: 'error',
      from: {
        pathNot: [`${MODULES}/[^/]+/infra/`, `${SERVER}/platform/crypto/`],
      },
      to: {
        path: `${SERVER}/platform/crypto/(ciphers|field-cipher|blob-cipher|blind-index|name-token-index)\\.ts$`,
      },
    },
    {
      name: 'api-layer-not-infra',
      comment: 'Architecture 3.3, Section 5.1: api must not import its own infra.',
      severity: 'error',
      from: { path: `${MODULES}/([^/]+)/api/` },
      to: { path: `${MODULES}/$1/infra/` },
    },
    {
      name: 'application-layer-not-express',
      comment: 'Architecture 3.3, Section 5.1: application code must not import Express.',
      severity: 'error',
      from: { path: `${MODULES}/[^/]+/application/` },
      to: { path: '^node_modules/(express|@types/express)(/|$)' },
    },
    {
      name: 'shared-is-standalone',
      comment: 'The shared folder holds rules and types and imports nothing else of the server.',
      severity: 'error',
      from: { path: `${SERVER}/shared/` },
      to: { path: `${SERVER}/`, pathNot: `${SERVER}/shared/` },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: ['/__tests__/', '/test-support/', '\\.test\\.tsx?$', 'vitest\\.config\\.ts$'],
    },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'packages/server/tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.cjs', '.mjs', '.json'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
