import { describe, expect, it } from 'vitest';
import { findConnectionByGroupEnvironment, findConnectionByName, getConnectionDisplayName, getGroupEnvironments } from '../../src/connections/grouping';
import type { DatabaseConnection } from '../../src/types';

const connections: DatabaseConnection[] = [
  { id: 'legacy', name: 'Reports', type: 'mssql', readOnly: true, maxRows: 100, enabled: true },
  { id: 'dev', name: 'openage:dev', group: 'openage', environment: 'dev', type: 'mongodb', readOnly: true, maxRows: 100, enabled: true },
  { id: 'default', name: 'openage:default', group: 'openage', type: 'mongodb', readOnly: true, maxRows: 100, enabled: true },
  { id: 'prod', name: 'openage:prod', group: 'openage', environment: 'prod', type: 'mongodb', readOnly: true, maxRows: 100, enabled: true }
];

describe('grouped connections', () => {
  it('keeps legacy names and derives group labels with a default environment', () => {
    expect(getConnectionDisplayName(connections[0])).toBe('Reports');
    expect(getConnectionDisplayName(connections[2])).toBe('openage:default');
  });

  it('resolves exact and group/environment selections', () => {
    expect(findConnectionByName(connections, 'openage:dev')?.id).toBe('dev');
    expect(findConnectionByGroupEnvironment(connections, 'openage', 'prod')?.id).toBe('prod');
    expect(findConnectionByGroupEnvironment(connections, 'openage')?.id).toBe('default');
  });

  it('lists configured environments with default first', () => {
    expect(getGroupEnvironments(connections, 'openage')).toEqual(['default', 'dev', 'prod']);
  });
});
