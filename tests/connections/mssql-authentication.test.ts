import { describe, expect, it } from 'vitest';
import { buildMssqlAuthenticationConfig } from '../../src/connections/mssql-authentication';

describe('SQL Server authentication configuration', () => {
  it('keeps existing connections on SQL Server login authentication', () => {
    expect(buildMssqlAuthenticationConfig({ username: 'reporter' }, 'secret')).toEqual({
      user: 'reporter',
      password: 'secret'
    });
  });

  it('preserves whitespace in passwords and tokens', () => {
    expect(buildMssqlAuthenticationConfig({ username: 'reporter' }, ' secret ')).toEqual({
      user: 'reporter',
      password: ' secret '
    });
    expect(buildMssqlAuthenticationConfig({ mssqlAuthentication: 'entra-access-token' }, ' token ')).toEqual({
      authentication: { type: 'azure-active-directory-access-token', options: { token: ' token ' } }
    });
  });

  it.each([
    ['sql', { username: 'reporter' }, 'secret', { user: 'reporter', password: 'secret' }],
    ['windows-ntlm', { username: 'reporter', domain: 'CORP' }, 'secret', { user: 'reporter', password: 'secret', domain: 'CORP' }]
  ] as const)('builds %s credentials', (mssqlAuthentication, connection, secret, expected) => {
    expect(buildMssqlAuthenticationConfig({ ...connection, mssqlAuthentication }, secret)).toEqual(expected);
  });

  it.each([
    ['entra-default', {}, '', { type: 'azure-active-directory-default', options: {} }],
    ['entra-default', { clientId: 'app-id' }, '', { type: 'azure-active-directory-default', options: { clientId: 'app-id' } }],
    ['entra-service-principal', { clientId: 'app-id', tenantId: 'tenant-id' }, 'client-secret', {
      type: 'azure-active-directory-service-principal-secret',
      options: { clientId: 'app-id', tenantId: 'tenant-id', clientSecret: 'client-secret' }
    }],
    ['entra-access-token', {}, 'access-token', {
      type: 'azure-active-directory-access-token',
      options: { token: 'access-token' }
    }],
    ['entra-username-password', { username: 'user@example.com', clientId: 'app-id', tenantId: 'tenant-id' }, 'password', {
      type: 'azure-active-directory-password',
      options: { userName: 'user@example.com', clientId: 'app-id', tenantId: 'tenant-id', password: 'password' }
    }]
  ] as const)('builds %s Microsoft Entra credentials', (mssqlAuthentication, connection, secret, expected) => {
    expect(buildMssqlAuthenticationConfig({ ...connection, mssqlAuthentication }, secret)).toEqual({ authentication: expected });
  });

  it.each([
    ['sql', {}, '', /SQL Server login username/],
    ['windows-ntlm', { username: 'user' }, 'secret', /Windows domain/],
    ['entra-service-principal', { tenantId: 'tenant-id' }, 'secret', /application \(client\) ID/],
    ['entra-access-token', {}, '', /access token/],
    ['entra-username-password', { username: 'user', clientId: 'app-id' }, 'password', /tenant ID/]
  ] as const)('rejects incomplete %s credentials', (mssqlAuthentication, connection, secret, error) => {
    expect(() => buildMssqlAuthenticationConfig({
      ...connection,
      mssqlAuthentication
    }, secret)).toThrow(error);
  });
});
