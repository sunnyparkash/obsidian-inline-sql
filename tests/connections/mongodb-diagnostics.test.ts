import { describe, expect, it } from 'vitest';
import { summarizeMongoClientMetadata, summarizeMongoDiagnosticError } from '../../src/connections/mongodb-diagnostics';
import { summarizeConnectionForDebug, summarizeResultForDebug } from '../../src/debug-logging';

describe('MongoDB diagnostic error sanitization', () => {
  it('redacts credentials, including URL-encoded values', () => {
    const error = Object.assign(new Error('Authentication failed for test_user with p%40ss'), {
      code: 18,
      codeName: 'AuthenticationFailed'
    });

    const summary = summarizeMongoDiagnosticError(error, ['test_user', 'p@ss']);

    expect(summary).toMatchObject({
      name: 'Error',
      message: 'Authentication failed for [redacted] with [redacted]',
      code: 18,
      codeName: 'AuthenticationFailed'
    });
    expect(summary.message).not.toContain('test_user');
    expect(summary.message).not.toContain('p%40ss');
  });

  it('reports whether the generated handshake metadata includes driver identity', () => {
    const summary = summarizeMongoClientMetadata({
      driver: { name: 'nodejs', version: '7.10.0' },
      application: { name: 'Inline SQL Runner' },
      os: { type: 'Windows_NT' },
      platform: 'Node.js v24.13.0'
    });

    expect(summary).toMatchObject({
      available: true,
      driver: { present: true, name: 'nodejs', version: '7.10.0' },
      applicationName: 'Inline SQL Runner',
      os: { type: 'Windows_NT' }
    });
  });

  it('omits credentials and URI from connection details', () => {
    const summary = summarizeConnectionForDebug({
      id: 'mongo-id',
      name: 'Analytics',
      type: 'mongodb',
      uri: 'mongodb://test_user:top-secret@db.example.com:27017/admin',
      database: 'admin',
      username: 'test_user',
      readOnly: true,
      maxRows: 100,
      enabled: true
    });

    expect(summary).toMatchObject({ name: 'Analytics', type: 'mongodb', hosts: ['db.example.com:27017'] });
    expect(summary).not.toHaveProperty('username');
    expect(summary).not.toHaveProperty('uri');
    expect(JSON.stringify(summary)).not.toContain('top-secret');
    expect(JSON.stringify(summary)).not.toContain('test_user');
  });

  it('logs result counts and columns without result values', () => {
    const summary = summarizeResultForDebug([{ id: 1, confidential: 'hidden' }]);

    expect(summary).toEqual({ rowCount: 1, columns: ['id', 'confidential'] });
    expect(JSON.stringify(summary)).not.toContain('hidden');
  });
});
