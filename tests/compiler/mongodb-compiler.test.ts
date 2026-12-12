import { describe, expect, it } from 'vitest';
import { compileMongoSql, SqlCompileError } from '../../src/compiler/mongodb-compiler';

describe('MongoDB SQL compiler', () => {
  it('compiles a basic projection and limit', () => {
    const result = compileMongoSql('SELECT customerName, status FROM customers LIMIT 12');
    expect(result.collection).toBe('customers');
    expect(result.pipeline).toContainEqual({ $limit: 12 });
    expect(result.pipeline).toContainEqual({ $project: { _id: 0, customerName: '$customerName', status: '$status' } });
  });

  it('compiles LIMIT with OFFSET into a bounded skip and limit', () => {
    const result = compileMongoSql('SELECT customerName FROM customers LIMIT 12 OFFSET 4');
    expect(result.pipeline).toContainEqual({ $skip: 4 });
    expect(result.pipeline).toContainEqual({ $limit: 12 });
  });

  it('compiles comma-form LIMIT offsets and preserves SELECT *', () => {
    const result = compileMongoSql('SELECT * FROM customers LIMIT 4, 12');
    expect(result.pipeline).toContainEqual({ $skip: 4 });
    expect(result.pipeline).toContainEqual({ $limit: 12 });
    expect(result.pipeline).not.toContainEqual(expect.objectContaining({ $project: expect.anything() }));
  });

  it('rejects write statements', () => {
    expect(() => compileMongoSql("UPDATE customers SET status = 'x'")).toThrow(SqlCompileError);
  });

  it('compiles a supported inner join', () => {
    const result = compileMongoSql('SELECT c.name, o.id FROM customers c INNER JOIN orders o ON c.id = o.customerId');
    expect(result.collection).toBe('customers');
    expect(result.pipeline).toContainEqual({
      $lookup: { from: 'orders', localField: 'id', foreignField: 'customerId', as: '__sql_join' }
    });
    expect(result.pipeline).toContainEqual({ $unwind: '$__sql_join' });
  });

  it('rejects unsupported outer joins rather than running only part of the query', () => {
    expect(() => compileMongoSql('SELECT c.name FROM customers c LEFT JOIN orders o ON c.id = o.customerId')).toThrow(/Only INNER JOIN/);
  });
});
