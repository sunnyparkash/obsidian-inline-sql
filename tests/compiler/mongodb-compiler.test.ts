import { describe, expect, it } from 'vitest';
import { compileMongoSql, SqlCompileError } from '../../src/compiler/mongodb-compiler';

describe('MongoDB SQL compiler', () => {
  it('compiles a basic projection and limit', () => {
    const result = compileMongoSql('SELECT customerName, status FROM customers LIMIT 12');
    expect(result.collection).toBe('customers');
    expect(result.pipeline).toContainEqual({ $limit: 12 });
    expect(result.pipeline).toContainEqual({ $project: { _id: 0, customerName: '$customerName', status: '$status' } });
  });

  it('rejects write statements', () => {
    expect(() => compileMongoSql("UPDATE customers SET status = 'x'")).toThrow(SqlCompileError);
  });

  it('rejects joins rather than running only part of the query', () => {
    expect(() => compileMongoSql('SELECT c.name FROM customers c JOIN orders o ON c.id = o.customerId')).toThrow(/JOIN/);
  });
});
