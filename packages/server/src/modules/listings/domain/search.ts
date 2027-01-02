/**
 * Public search: filtering, sorting, paging and the counts beside each filter. Pure, so it is easy to test.
 * It works on small rows for every public room, which is enough for one town. Move it into database
 * queries if the platform grows to many thousands of rooms.
 */

export const SEARCH_SORTS = ['recent', 'rent_asc', 'rent_desc', 'verification'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

export const HISTOGRAM_BINS = 8;
export const HISTOGRAM_BIN_CENTS = 30_000;

export interface SearchRow {
  id: string;
  slug: string;
  areaId: string;
  rentCents: number;
  roomType: string | null;
  terms: Readonly<Record<string, boolean>>;
  /** Water and electricity are both included. */
  utilities: boolean;
  /** Null if the landlord never said. */
  privateRoom: boolean | null;
  /** YYYY-MM-DD. Null means now. */
  availableFrom: string | null;
  visited: boolean;
  /** When the landlord last confirmed the room, or when it went live. */
  confirmedAt: number;
  updatedAt: Date;
}

export interface SearchFilters {
  areaId?: string | undefined;
  minRentCents?: number | undefined;
  maxRentCents?: number | undefined;
  roomType?: string | undefined;
  terms: readonly string[];
  visitedOnly: boolean;
  utilitiesOnly?: boolean | undefined;
  sharing?: 'private' | 'shared' | undefined;
  /** YYYY-MM-DD: the room must be free on or before this day. */
  availableBy?: string | undefined;
}

type Skip = 'area' | 'type' | 'rent' | 'maxRent' | 'sharing';

export function matches(row: SearchRow, filters: SearchFilters, skip?: Skip): boolean {
  const { areaId, roomType, minRentCents, maxRentCents } = filters;
  if (skip !== 'area' && areaId !== undefined && row.areaId !== areaId) return false;
  if (skip !== 'type' && roomType !== undefined && row.roomType !== roomType) return false;
  if (skip !== 'rent') {
    if (minRentCents !== undefined && row.rentCents < minRentCents) return false;
    if (skip !== 'maxRent' && maxRentCents !== undefined && row.rentCents > maxRentCents)
      return false;
  }
  if (filters.visitedOnly && !row.visited) return false;
  if (filters.utilitiesOnly === true && !row.utilities) return false;
  const { sharing } = filters;
  if (skip !== 'sharing' && sharing !== undefined && row.privateRoom !== (sharing === 'private'))
    return false;
  const { availableBy } = filters;
  if (availableBy !== undefined && row.availableFrom !== null && row.availableFrom > availableBy)
    return false;
  return filters.terms.every((term) => row.terms[term] === true);
}

/** Every sort is a list of numbers compared in order, smallest first. The room ID breaks ties. */
export function sortKey(row: SearchRow, sort: SearchSort): number[] {
  const newest = -row.confirmedAt;
  if (sort === 'rent_asc') return [row.rentCents, newest];
  if (sort === 'rent_desc') return [-row.rentCents, newest];
  if (sort === 'verification') return [row.visited ? 0 : 1, newest];
  return [newest];
}

export interface Position {
  key: number[];
  id: string;
}

export function comparePositions(a: Position, b: Position): number {
  for (let i = 0; i < a.key.length; i += 1) {
    const difference = (a.key[i] ?? 0) - (b.key[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export const encodeCursor = (sort: SearchSort, position: Position): string =>
  Buffer.from(JSON.stringify([sort, position.key, position.id])).toString('base64url');

/** Null if the cursor is not one of ours, or belongs to another sort order. */
export function decodeCursor(cursor: string, sort: SearchSort): Position | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (!Array.isArray(value)) return null;
    const [from, key, id] = value as unknown[];
    const length = sort === 'recent' ? 1 : 2;
    if (from !== sort || typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) return null;
    if (!Array.isArray(key) || key.length !== length || !key.every((n) => Number.isFinite(n)))
      return null;
    return { key: key as number[], id };
  } catch {
    return null;
  }
}

export function pageOf(
  rows: readonly SearchRow[],
  sort: SearchSort,
  after: Position | null,
  size: number,
): { ids: string[]; next: Position | null } {
  const ordered = rows
    .map((row) => ({ id: row.id, key: sortKey(row, sort) }))
    .sort(comparePositions)
    .filter((position) => after === null || comparePositions(position, after) > 0);
  const page = ordered.slice(0, size);
  return {
    ids: page.map((position) => position.id),
    next: ordered.length > size ? (page.at(-1) ?? null) : null,
  };
}

export interface SearchFacets {
  /** Rooms per area ID, with every filter except the area applied. */
  areas: Record<string, number>;
  /** Rooms per room type, with every filter except the room type applied. */
  roomTypes: Record<string, number>;
  /** Rooms in the result that accept each term. */
  terms: Record<string, number>;
  /** Rooms in the result with water and electricity included. */
  utilities: number;
  /** Rooms of each kind, with every filter except this one applied. */
  sharing: { private: number; shared: number };
  /** Rooms in the result that staff have visited. */
  visited: number;
  /** Eight bars of R300, the last one open ended. Every filter except rent is applied. */
  rentHistogram: number[];
  /** How many rooms would match if the maximum rent were removed. */
  withoutMaxRent: number;
}

export function facetsOf(
  rows: readonly SearchRow[],
  filters: SearchFilters,
  termKeys: readonly string[],
): SearchFacets {
  const areas: Record<string, number> = {};
  const roomTypes: Record<string, number> = {};
  const terms: Record<string, number> = Object.fromEntries(termKeys.map((term) => [term, 0]));
  const rentHistogram = Array.from({ length: HISTOGRAM_BINS }, () => 0);
  const sharing = { private: 0, shared: 0 };
  let utilities = 0;
  let visited = 0;
  let withoutMaxRent = 0;
  for (const row of rows) {
    if (matches(row, filters, 'area')) areas[row.areaId] = (areas[row.areaId] ?? 0) + 1;
    if (row.roomType !== null && matches(row, filters, 'type'))
      roomTypes[row.roomType] = (roomTypes[row.roomType] ?? 0) + 1;
    if (matches(row, filters, 'rent')) {
      const bin = Math.min(HISTOGRAM_BINS - 1, Math.floor(row.rentCents / HISTOGRAM_BIN_CENTS));
      rentHistogram[bin] = (rentHistogram[bin] ?? 0) + 1;
    }
    if (matches(row, filters, 'maxRent')) withoutMaxRent += 1;
    if (row.privateRoom !== null && matches(row, filters, 'sharing'))
      sharing[row.privateRoom ? 'private' : 'shared'] += 1;
    if (!matches(row, filters)) continue;
    if (row.visited) visited += 1;
    if (row.utilities) utilities += 1;
    for (const term of termKeys) if (row.terms[term]) terms[term] = (terms[term] ?? 0) + 1;
  }
  return {
    areas,
    roomTypes,
    terms,
    utilities,
    sharing,
    visited,
    rentHistogram,
    withoutMaxRent,
  };
}
