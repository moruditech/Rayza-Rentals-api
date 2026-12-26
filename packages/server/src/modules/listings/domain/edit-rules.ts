/**
 * The edit-to-review rule (D-09, SDD 6.3).
 * A change to rent, photos, area, property or contact numbers returns a live listing to review, and it is hidden until
 * approved again. Other edits take effect immediately and are logged.
 */
export const REVIEW_FIELDS = [
  'rentCents',
  'photos',
  'areaId',
  'propertyId',
  'contactNumbers',
] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];

export function requiresReview(changedFields: readonly string[]): boolean {
  return changedFields.some((field) => (REVIEW_FIELDS as readonly string[]).includes(field));
}

/** Field names of a listing patch that actually differ from the stored value. */
export function changedFields(
  stored: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): string[] {
  return Object.keys(patch).filter(
    (key) => JSON.stringify(stored[key] ?? null) !== JSON.stringify(patch[key] ?? null),
  );
}

/** Photos may be reordered without review: the same pictures are shown. */
export function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');
}
