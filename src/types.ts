import type { CredentialVaultMetadata, EncryptedCredential } from './connections/credential-vault';

export type MssqlAuthenticationType =
  | 'sql'
  | 'windows-ntlm'
  | 'entra-default'
  | 'entra-service-principal'
  | 'entra-access-token'
  | 'entra-username-password';

export type DatabaseConnection = {
  id: string; name: string; type: 'mongodb' | 'mssql'; uri?: string; server?: string; port?: number; database?: string;
  group?: string; environment?: string; environmentColor?: string;
  username?: string; tls?: boolean; connectionTimeout?: number; queryTimeout?: number;
  encrypt?: boolean; trustServerCertificate?: boolean;
  mssqlAuthentication?: MssqlAuthenticationType; domain?: string; clientId?: string; tenantId?: string;
  readOnly: boolean; maxRows: number; enabled: boolean;
};
export type SqlBlockOptions = { connection?: string; group?: string; env?: string; db?: string; id?: string; result?: string; timeout?: number; maxRows?: number };
export type QueryResult = { columns: string[]; rows: Record<string, unknown>[]; durationMs: number; executedAt: number };
export type PluginSettings = {
  connections: DatabaseConnection[];
  defaultConnection?: string;
  debug?: boolean;
  credentialVault?: CredentialVaultMetadata;
  encryptedCredentials?: Record<string, EncryptedCredential>;
};
export const DEFAULT_SETTINGS: PluginSettings = { connections: [], debug: false };

