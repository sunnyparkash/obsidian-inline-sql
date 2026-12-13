import { describe, expect, it } from 'vitest';
import { parseSqlStoreOptions } from '../src/sql-store-options';

describe('SQL store options', () => {
  it('parses a store name and refresh flag from the fence info', () => {
    expect(parseSqlStoreOptions('sql store=user_stats refresh=true maxRows=100')).toEqual({
      storeName: 'user_stats',
      refresh: true
    });
  });

  it('accepts equals-delimited flags used by other SQL block options', () => {
    expect(parseSqlStoreOptions('store=tenant refresh=true')).toEqual({
      storeName: 'tenant',
      refresh: true
    });
  });

  it('keeps invalid names separate and tolerates unknown trailing flags', () => {
    expect(parseSqlStoreOptions('store=not-valid refresh=false other=value')).toEqual({
      invalidStoreName: 'not-valid',
      refresh: false
    });
  });

  it('does not report a store when no store flag is present', () => {
    expect(parseSqlStoreOptions('connection=analytics')).toEqual({ refresh: false });
  });

  it('reports a store flag without a name as invalid', () => {
    expect(parseSqlStoreOptions('store=')).toEqual({ invalidStoreName: '', refresh: false });
  });

  it('does not parse the obsolete colon-delimited store syntax', () => {
    expect(parseSqlStoreOptions('store: tenant')).toEqual({ refresh: false });
  });
});
