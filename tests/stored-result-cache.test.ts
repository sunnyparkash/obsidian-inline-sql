import { describe, expect, it } from 'vitest';
import { StoredResultCache } from '../src/stored-result-cache';

describe('StoredResultCache', () => {
  it('overwrites values by note and name without colliding across notes', () => {
    const cache = new StoredResultCache();
    cache.set('one.md', 'stats', { columns: ['total'], rows: [[1]] });
    cache.set('one.md', 'stats', { columns: ['total'], rows: [[2]] });
    cache.set('two.md', 'stats', { columns: ['total'], rows: [[3]] });

    expect(cache.get('one.md', 'stats')?.rows).toEqual([[2]]);
    expect(cache.get('two.md', 'stats')?.rows).toEqual([[3]]);
  });

  it('clears only the closed note and can clear all cache entries', () => {
    const cache = new StoredResultCache();
    cache.set('one.md', 'stats', { columns: ['total'], rows: [[1]] });
    cache.set('two.md', 'stats', { columns: ['total'], rows: [[2]] });

    cache.clearNote('one.md');
    expect(cache.get('one.md', 'stats')).toBeUndefined();
    expect(cache.get('two.md', 'stats')?.rows).toEqual([[2]]);

    cache.clear();
    expect(cache.notePaths()).toEqual([]);
  });
});
