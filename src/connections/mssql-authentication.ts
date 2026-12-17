import type { config as MssqlConfig } from 'mssql';
import type { MssqlAuthenticationType } from '../types';

type MssqlAuthenticationConnection = {
  mssqlAuthentication?: MssqlAuthenticationType;
  username?: string;
  domain?: string;
  clientId?: string;
  tenantId?: string;
};

type MssqlAuthenticationConfig = Pick<MssqlConfig, 'user' | 'password' | 'domain' | 'authentication'>;

function requireValue(value: string | undefined, label: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new Error(`Enter ${label}.`);
  return normalized;
}

function requireSecret(value: string, label: string): string {
  if (!value) throw new Error(`Enter ${label}.`);
  return value;
}

export function buildMssqlAuthenticationConfig(
  connection: MssqlAuthenticationConnection,
  secret: string
): MssqlAuthenticationConfig {
  switch (connection.mssqlAuthentication ?? 'sql') {
    case 'sql':
      return {
        user: requireValue(connection.username, 'a SQL Server login username'),
        password: requireSecret(secret, 'a SQL Server login password')
      };
    case 'windows-ntlm':
      return {
        user: requireValue(connection.username, 'a Windows username'),
        password: requireSecret(secret, 'a Windows password'),
        domain: requireValue(connection.domain, 'a Windows domain')
      };
    case 'entra-default': {
      const clientId = connection.clientId?.trim();
      return {
        authentication: {
          type: 'azure-active-directory-default',
          options: clientId ? { clientId } : {}
        }
      };
    }
    case 'entra-service-principal':
      return {
        authentication: {
          type: 'azure-active-directory-service-principal-secret',
          options: {
            clientId: requireValue(connection.clientId, 'an application (client) ID'),
            tenantId: requireValue(connection.tenantId, 'a tenant ID'),
            clientSecret: requireSecret(secret, 'a client secret')
          }
        }
      };
    case 'entra-access-token':
      return {
        authentication: {
          type: 'azure-active-directory-access-token',
          options: { token: requireSecret(secret, 'an access token') }
        }
      };
    case 'entra-username-password':
      return {
        authentication: {
          type: 'azure-active-directory-password',
          options: {
            userName: requireValue(connection.username, 'a Microsoft Entra username'),
            password: requireSecret(secret, 'a Microsoft Entra password'),
            clientId: requireValue(connection.clientId, 'an application (client) ID'),
            tenantId: requireValue(connection.tenantId, 'a tenant ID')
          }
        }
      };
  }
}
