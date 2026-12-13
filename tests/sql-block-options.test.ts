import { describe, expect, it } from 'vitest';
import { mergeSqlBlockOptions, parseSqlBlockOptions } from '../src/sql-block-options';

describe('SQL block options', () => {
  it('parses group, environment, and colon-delimited connection values', () => {
    expect(parseSqlBlockOptions('group=openage env=qa connection=openage:dev')).toEqual({
      group: 'openage',
      env: 'qa',
      connection: 'openage:dev'
    });
  });

  it('supports quoted values containing spaces', () => {
    expect(parseSqlBlockOptions('group="Open Age" env=qa')).toEqual({ group: 'Open Age', env: 'qa' });
  });

  it('uses note frontmatter as defaults and gives block options precedence', () => {
    expect(mergeSqlBlockOptions(
      { group: 'block-group', db: 'block-db' },
      { sqlConnection: 'file-connection', sqlGroup: 'file-group', sqlEnv: 'prod', sqlDb: 'file-db' }
    )).toEqual({
      connection: 'file-connection',
      group: 'block-group',
      env: 'prod',
      db: 'block-db'
    });
  });

  it('lets block-level values override every corresponding frontmatter default', () => {
    expect(mergeSqlBlockOptions(
      { connection: 'block-connection', group: 'block-group', env: 'dev', db: 'block-db' },
      { sqlConnection: 'file-connection', sqlGroup: 'file-group', sqlEnv: 'prod', sqlDb: 'file-db' }
    )).toEqual({
      connection: 'block-connection',
      group: 'block-group',
      env: 'dev',
      db: 'block-db'
    });
  });

  it('accepts sqlDatabase as a descriptive alias for sqlDb', () => {
    expect(mergeSqlBlockOptions({}, { sqlDatabase: 'warehouse' })).toEqual({ db: 'warehouse' });
  });
});
