import { nameWords, type LocationType } from '../../../shared/index.js';

/** Province, town and area (DR-3, NFR-M1). A new town is data, not a code change. */
const PARENT_TYPE: Record<LocationType, LocationType | null> = {
  province: null,
  town: 'province',
  area: 'town',
};

/** The type a location's parent must have. Null means it has no parent. */
export function requiredParentType(type: LocationType): LocationType | null {
  return PARENT_TYPE[type];
}

/** URL-safe name: "Reyno Ridge" becomes "reyno-ridge". Unique among siblings. */
export function slugFromName(name: string): string {
  return nameWords(name).join('-');
}
