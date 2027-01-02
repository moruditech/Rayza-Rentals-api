import type { StaffRole } from '../../../shared/index.js';

/**
 * What each role may call under /api/admin. A super administrator may call everything. A route that is not
 * listed here is for super administrators only, so a new route is closed until someone opens it.
 */
const REVIEWER: readonly StaffRole[] = ['reviewer'];
const AGENT: readonly StaffRole[] = ['field_agent'];
const BOTH: readonly StaffRole[] = ['reviewer', 'field_agent'];

const RULES: ReadonlyArray<[method: string, path: RegExp, roles: readonly StaffRole[]]> = [
  ['GET', /^\/me$/, BOTH],
  // Their own account.
  ['PATCH', /^\/me$/, BOTH],
  ['POST', /^\/me\/(password|email)$/, BOTH],
  ['GET', /^\/stats$/, BOTH],
  ['GET', /^\/landlords\/search$/, BOTH],
  ['GET', /^\/landlords\/[^/]+$/, BOTH],
  ['GET', /^\/landlords\/[^/]+\/rooms$/, BOTH],
  ['POST', /^\/landlords$/, AGENT],
  ['POST', /^\/landlords\/[^/]+\/invite$/, AGENT],
  // Identity documents are not for field agents.
  ['GET', /^\/verifications$/, REVIEWER],
  ['POST', /^\/verifications\/[^/]+\/decision$/, REVIEWER],
  ['POST', /^\/verifications\/[^/]+\/documents\/[^/]+\/link$/, REVIEWER],
  ['GET', /^\/verifications\/[^/]+\/documents\/[^/]+$/, REVIEWER],
  ['GET', /^\/listings\/queue$/, REVIEWER],
  ['POST', /^\/listings\/[^/]+\/(decision|number-confirmed|lift-suspension)$/, REVIEWER],
  // Inspections and the visited badge.
  ['GET', /^\/visits(\/.*)?$/, BOTH],
  ['POST', /^\/visits(\/.*)?$/, BOTH],
  ['GET', /^\/reports$/, REVIEWER],
  ['POST', /^\/reports\/[^/]+\/action$/, REVIEWER],
  ['GET', /^\/report-summary$/, REVIEWER],
];

/** `path` is relative to /api/admin. */
export function staffMayCall(role: StaffRole, method: string, path: string): boolean {
  if (role === 'super_admin') return true;
  const clean = path.length > 1 ? path.replace(/\/$/, '') : path;
  const verb = method === 'HEAD' ? 'GET' : method;
  // Express matches paths without regard to case.
  return RULES.some(
    ([m, pattern, roles]) =>
      m === verb && pattern.test(clean.toLowerCase()) && roles.includes(role),
  );
}
