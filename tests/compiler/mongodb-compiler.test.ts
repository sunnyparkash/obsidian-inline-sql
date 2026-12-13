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

  it('uses cached rows as an in-memory FROM source', () => {
    const storedResults = new Map([
      ['user_stats', { columns: ['user_id', 'total'], rows: [[7, 42], [8, 84]] }]
    ]);
    const result = compileMongoSql('SELECT * FROM @user_stats', 100, storedResults);
    expect(result.initialDocuments).toEqual([
      { user_id: 7, total: 42 },
      { user_id: 8, total: 84 }
    ]);
    expect(result.pipeline).toContainEqual({ $limit: 100 });
  });

  it('resolves stored columns in IN and first-row scalar comparisons', () => {
    const storedResults = new Map([
      ['user_stats', { columns: ['user_id'], rows: [[7], [8]] }]
    ]);
    const result = compileMongoSql(
      'SELECT * FROM orders WHERE user_id IN (@user_stats.user_id) AND owner_id = @user_stats.first.user_id',
      100,
      storedResults
    );
    expect(result.pipeline).toContainEqual({
      $match: { $and: [{ user_id: { $in: [7, 8] } }, { owner_id: { $eq: 7 } }] }
    });
  });

  it('joins a collection to cached rows using an in-memory lookup pipeline', () => {
    const storedResults = new Map([
      ['user_stats', { columns: ['user_id'], rows: [[7]] }]
    ]);
    const result = compileMongoSql(
      'SELECT o.user_id FROM orders o JOIN @user_stats s ON o.user_id = s.user_id',
      100,
      storedResults
    );
    expect(result.pipeline).toContainEqual({
      $lookup: {
        let: { __sql_local_value: '$user_id' },
        pipeline: [
          { $documents: [{ user_id: 7 }] },
          { $match: { $expr: { $eq: ['$user_id', '$$__sql_local_value'] } } }
        ],
        as: '__sql_join'
      }
    });
  });

  it('rejects unsupported outer joins rather than running only part of the query', () => {
    expect(() => compileMongoSql('SELECT c.name FROM customers c LEFT JOIN orders o ON c.id = o.customerId')).toThrow(/Only INNER JOIN/);
  });
});
