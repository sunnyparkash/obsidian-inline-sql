import { describe, expect, it } from 'vitest';
import { resolveMongoUriCredentials, validateMongoConnectionUri } from '../../src/connections/mongodb-uri';

describe('MongoDB connection URI validation', () => {
  it('allows standard URI options', () => {
    expect(() => validateMongoConnectionUri('mongodb+srv://cluster.example.net/?tls=true&retryWrites=true')).not.toThrow();
  });

  it('extracts and removes percent-encoded credentials from the URI', () => {
    const connection = resolveMongoUriCredentials('mongodb://app%40user:p%40ss%3Aword@db.example.net:27017/admin');

    expect(connection).toEqual({
      uri: 'mongodb://db.example.net:27017/admin',
      username: 'app@user',
      password: 'p@ss:word'
    });
    expect(() => validateMongoConnectionUri(connection.uri)).not.toThrow();
  });

  it('lets separately supplied credentials override URI credentials', () => {
    const connection = resolveMongoUriCredentials(
      'mongodb://uri-user:uri-password@db.example.net:27017/admin',
      'field-user',
      'field-password'
    );

    expect(connection).toEqual({
      uri: 'mongodb://db.example.net:27017/admin',
      username: 'field-user',
      password: 'field-password'
    });
  });

  it('uses separately supplied username with the URI password when only username is overridden', () => {
    const connection = resolveMongoUriCredentials(
      'mongodb://uri-user:uri-password@db.example.net:27017/admin',
      'field-user'
    );

    expect(connection.username).toBe('field-user');
    expect(connection.password).toBe('uri-password');
  });

  it('rejects file-backed TLS certificate options', () => {
    expect(() => validateMongoConnectionUri('mongodb://db.example.net/?tlsCAFile=C%3A%5Cprivate%5Cca.pem'))
      .toThrow(/certificate file paths are not supported/i);
  });

  it('rejects OIDC authentication that can read identity token files', () => {
    expect(() => validateMongoConnectionUri('mongodb://db.example.net/?authMechanism=MONGODB-OIDC'))
      .toThrow(/OIDC authentication is not supported/i);
  });
});
