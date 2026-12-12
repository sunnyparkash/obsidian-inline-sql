const FILE_BACKED_TLS_OPTIONS = new Set([
  'tlscafile',
  'tlscrlfile',
  'tlscertificatefile',
  'tlscertificatekeyfile',
  'tlscertificatekeyfilepassword'
]);

export function validateMongoConnectionUri(uri: string): void {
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
