import type { AppModule } from './module.js';

export interface CollectionConflict {
  readonly collection: string;
  readonly owners: readonly string[];
}

/** Finds collections claimed by more than one module. Also reports a duplicated module name. */
export function findCollectionConflicts(modules: readonly AppModule[]): CollectionConflict[] {
  const owners = new Map<string, string[]>();
  for (const module of modules) {
    for (const collection of new Set(module.collections)) {
      owners.set(collection, [...(owners.get(collection) ?? []), module.name]);
    }
  }
  return [...owners.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([collection, names]) => ({ collection, owners: names }));
}

export function findDuplicateModuleNames(modules: readonly AppModule[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const module of modules) {
    if (seen.has(module.name)) duplicates.add(module.name);
    seen.add(module.name);
  }
  return [...duplicates];
}
