import type { DatabaseConnection } from './types';

export function redactDebugText(value: string, secrets: readonly string[] = []): string {
  let result = value;
  for (const secret of secrets) {
    if (!secret) continue;
    result = result.replaceAll(secret, '[redacted]');
    try {
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) result = result.replaceAll(encoded, '[redacted]');
    } catch {
      // The unencoded value is still redacted if it cannot be URI-encoded.
    }
  }
  return result;
}

export function getMongoHostsForDebug(uri?: string): string[] {
  const authority = uri?.match(/^mongodb(?:\+srv)?:\/\/([^/?#]*)/i)?.[1];
  if (!authority) return [];
  return authority.slice(authority.lastIndexOf('@') + 1).split(',').map((endpoint) => {
    return endpoint.trim();
  }).filter(Boolean);
}

export function summarizeMongoConnectionForDebug(name: string, uri: string, database?: string, tls?: boolean, enabled = true) {
  return {
    name,
    type: 'mongodb',
    hosts: getMongoHostsForDebug(uri),
    database,
    tls,
    enabled
  };
}

export function summarizeConnectionForDebug(connection: DatabaseConnection, databaseName?: string): Record<string, unknown> {
  const common = {
    name: connection.name,
    type: connection.type,
    database: databaseName || connection.database,
    enabled: connection.enabled
  };
  if (connection.type === 'mongodb') {
    return summarizeMongoConnectionForDebug(connection.name, connection.uri ?? '', databaseName || connection.database, connection.tls, connection.enabled);
  }
  return {
    ...common,
    server: connection.server,
    port: connection.port ?? 1433,
    authentication: connection.mssqlAuthentication ?? 'sql',
    encrypt: connection.encrypt ?? true,
    trustServerCertificate: connection.trustServerCertificate ?? false
  };
}

export function summarizeResultForDebug(rows: readonly Record<string, unknown>[]) {
  return {
    rowCount: rows.length,
    columns: [...new Set(rows.flatMap((row) => Object.keys(row)))]
  };
}
