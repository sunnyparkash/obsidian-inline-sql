import { describe, expect, it } from 'vitest';
import { MssqlQueryError, prepareMssqlQuery } from '../../src/compiler/mssql-query';

describe('SQL Server query validator', () => {
  it('adds a server-side row cap to an unbounded SELECT', () => {
    const query = prepareMssqlQuery('SELECT name FROM dbo.Users', 100);
    expect(query).toMatch(/TOP\s*\(100\)/i);
  });

  it('reduces an existing TOP limit to the configured maximum', () => {
    const query = prepareMssqlQuery('SELECT TOP (1000) name FROM dbo.Users', 100);
    expect(query).toMatch(/TOP\s*\(100\)/i);
  });

  it('rejects write statements', () => {
    expect(() => prepareMssqlQuery("UPDATE dbo.Users SET name = 'x'", 100)).toThrow(MssqlQueryError);
  });
});
