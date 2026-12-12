import { describe, expect, it } from 'vitest';
import { validateMongoConnectionUri } from '../../src/connections/mongodb-uri';

describe('MongoDB connection URI validation', () => {
  it('allows standard URI options', () => {
    expect(() => validateMongoConnectionUri('mongodb+srv://cluster.example.net/?tls=true&retryWrites=true')).not.toThrow();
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
