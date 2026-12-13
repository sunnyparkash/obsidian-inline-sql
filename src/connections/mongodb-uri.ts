const FILE_BACKED_TLS_OPTIONS = new Set([
  'tlscafile',
  'tlscrlfile',
  'tlscertificatefile',
  'tlscertificatekeyfile',
  'tlscertificatekeyfilepassword'
]);

export type MongoUriCredentials = {
  uri: string;
  username?: string;
  password?: string;
};

function decodeCredential(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error('MongoDB URI credentials must be percent-encoded.');
  }
}

export function resolveMongoUriCredentials(uri: string, usernameOverride?: string, passwordOverride?: string): MongoUriCredentials {
  const schemeSeparator = uri.indexOf('://');
  if (schemeSeparator < 0) return { uri, username: usernameOverride || undefined, password: passwordOverride || undefined };

  const authorityStart = schemeSeparator + 3;
  const remainder = uri.slice(authorityStart);
  const authorityLength = remainder.search(/[/?#]/);
  const authorityEnd = authorityLength < 0 ? uri.length : authorityStart + authorityLength;
  const authority = uri.slice(authorityStart, authorityEnd);
  const atIndex = authority.lastIndexOf('@');
  if (atIndex < 0) return { uri, username: usernameOverride || undefined, password: passwordOverride || undefined };

  const userInfo = authority.slice(0, atIndex);
  const separator = userInfo.indexOf(':');
  const embeddedUsername = decodeCredential(separator < 0 ? userInfo : userInfo.slice(0, separator));
  const embeddedPassword = separator < 0 ? undefined : decodeCredential(userInfo.slice(separator + 1));
  const normalizedUri = `${uri.slice(0, authorityStart)}${authority.slice(atIndex + 1)}${uri.slice(authorityEnd)}`;

  return {
    uri: normalizedUri,
    username: usernameOverride || embeddedUsername || undefined,
    password: passwordOverride || embeddedPassword
  };
}

export function validateMongoConnectionUri(uri: string): void {
  resolveMongoUriCredentials(uri);

  const queryStart = uri.indexOf('?');
  if (queryStart < 0) return;
  const query = uri.slice(queryStart + 1).split('#', 1)[0];
  for (const [key, value] of new URLSearchParams(query)) {
    const option = key.toLowerCase();
    if (FILE_BACKED_TLS_OPTIONS.has(option) && value.trim()) {
      throw new Error('TLS certificate file paths are not supported. Use system-trusted certificates.');
    }
    if (option === 'authmechanism' && value.toUpperCase() === 'MONGODB-OIDC') {
      throw new Error('MongoDB OIDC authentication is not supported. Use username and password authentication.');
    }
  }
}
