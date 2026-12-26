import { describe, expect, it } from 'vitest';
import { findCollectionConflicts, findDuplicateModuleNames } from '../collections.js';
import type { AppModule } from '../module.js';

const make = (name: string, collections: string[]): AppModule => ({
  name,
  collections,
  registerIndexes: () => Promise.resolve(),
  registerRoutes: () => undefined,
});

describe('collection ownership', () => {
  it('finds nothing when every collection has one owner', () => {
    expect(
      findCollectionConflicts([make('identity', ['users']), make('audit', ['auditLogs'])]),
    ).toEqual([]);
  });

  it('reports a collection claimed by two modules', () => {
    expect(
      findCollectionConflicts([make('identity', ['users']), make('landlords', ['users', 'x'])]),
    ).toEqual([{ collection: 'users', owners: ['identity', 'landlords'] }]);
  });

  it('does not count one module listing a collection twice', () => {
    expect(findCollectionConflicts([make('identity', ['users', 'users'])])).toEqual([]);
  });

  it('finds duplicate module names', () => {
    expect(findDuplicateModuleNames([make('a', []), make('b', []), make('a', [])])).toEqual(['a']);
  });
});
