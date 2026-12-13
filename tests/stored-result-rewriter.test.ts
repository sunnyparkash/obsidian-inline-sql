import { describe, expect, it } from 'vitest';
import { prepareMssqlQuery } from '../src/compiler/mssql-query';
import { rewriteMssqlStoredResults } from '../src/stored-result-rewriter';

describe('SQL Server stored-result rewriter', () => {
  const results = new Map([
    ['stats', { columns: ['user_id', 'total'], rows: [[7, 42], [8, 84]] }]
  ]);

  it('rewrites a table reference and keeps an explicit alias', () => {
    expect(rewriteMssqlStoredResults('SELECT s.total FROM @stats AS s', results))
      .toBe('SELECT s.total FROM (SELECT 7 AS [user_id], 42 AS [total] UNION ALL SELECT 8 AS [user_id], 84 AS [total]) AS [s]');
  });

  it('rewrites column references as a query for IN and first-row scalar values', () => {
    expect(rewriteMssqlStoredResults('SELECT * FROM orders WHERE id IN (@stats.user_id) AND total = @stats.first.total', results))
      .toBe('SELECT * FROM orders WHERE id IN (SELECT [user_id] FROM (SELECT 7 AS [user_id], 42 AS [total] UNION ALL SELECT 8 AS [user_id], 84 AS [total]) AS [__inline_sql_rows]) AND total = 42');
  });

  it('passes rewritten stored tables through the read-only SQL Server query preparer', () => {
    const rewritten = rewriteMssqlStoredResults('SELECT s.total FROM @stats AS s WHERE s.user_id IN (@stats.user_id)', results);
    expect(() => prepareMssqlQuery(rewritten, 100)).not.toThrow();
  });

  it('rewrites a column used in a scalar comparison as a scalar subquery', () => {
    expect(rewriteMssqlStoredResults('SELECT * FROM orders WHERE total = @stats.total', results))
      .toBe('SELECT * FROM orders WHERE total = (SELECT [total] FROM (SELECT 7 AS [user_id], 42 AS [total] UNION ALL SELECT 8 AS [user_id], 84 AS [total]) AS [__inline_sql_rows])');
  });

  it('rejects a stored result used as a scalar without a column', () => {
    expect(() => rewriteMssqlStoredResults('SELECT @stats FROM orders', results))
      .toThrow('Use "@stats" as a table in FROM/JOIN, or reference a column as "@stats.column".');
  });

  it('escapes string values and safely represents an empty result', () => {
    const values = new Map([
      ['quoted', { columns: ['label'], rows: [["O'Brien"]] }],
      ['empty', { columns: ['value'], rows: [] }]
    ]);
    expect(rewriteMssqlStoredResults('SELECT * FROM @quoted', values))
      .toBe("SELECT * FROM (SELECT N'O''Brien' AS [label]) AS [quoted]");
    expect(rewriteMssqlStoredResults('SELECT * FROM @empty', values))
      .toBe('SELECT * FROM (SELECT CAST(NULL AS nvarchar(max)) AS [value] WHERE 1 = 0) AS [empty]');
  });
});
