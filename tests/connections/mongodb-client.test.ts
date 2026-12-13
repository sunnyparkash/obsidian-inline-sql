import { describe, expect, it } from 'vitest';
import * as os from 'os';
import { createMongoClient } from '../../src/connections/mongodb-client';

describe('MongoDB client setup', () => {
  it('uses the Node OS adapter and generates driver handshake metadata', async () => {
    const client = createMongoClient('mongodb://localhost:27017', {});
    try {
      const metadata = await Promise.resolve(Reflect.get(client.options, 'metadata'));
      const runtime = await Promise.resolve(Reflect.get(client.options, 'runtime'));

      expect(runtime.os).toBe(os);
      expect(metadata).toMatchObject({
        driver: { name: 'nodejs', version: expect.any(String) },
        os: { type: expect.any(String) }
      });
    } finally {
      await client.close();
    }
  });
});
