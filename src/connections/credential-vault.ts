export type EncryptedCredential = { iv: string; ciphertext: string };
export type CredentialVaultMetadata = {
  version: 1;
  salt: string;
  iterations: number;
  verifier: EncryptedCredential;
};

const ITERATIONS = 310_000;
const CHECK_VALUE = 'obsidian-sql-runner-credential-vault-v1';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

export class CredentialVault {
  private key: CryptoKey | null = null;

  get unlocked(): boolean { return this.key !== null; }

  async create(masterPassword: string): Promise<CredentialVaultMetadata> {
    this.ensureCrypto();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await this.deriveKey(masterPassword, salt, ITERATIONS);
    const verifier = await this.encryptWithKey(key, CHECK_VALUE);
    this.key = key;
    return { version: 1, salt: toBase64(salt), iterations: ITERATIONS, verifier };
  }

  async unlock(masterPassword: string, metadata: CredentialVaultMetadata): Promise<void> {
    this.ensureCrypto();
    if (metadata.version !== 1) throw new Error('This password vault version is not supported.');
    if (!Number.isInteger(metadata.iterations) || metadata.iterations < 100_000 || metadata.iterations > 1_000_000) {
      throw new Error('Password vault settings are invalid.');
    }
    try {
      const key = await this.deriveKey(masterPassword, fromBase64(metadata.salt), metadata.iterations);
      const check = await this.decryptWithKey(key, metadata.verifier);
      if (check !== CHECK_VALUE) throw new Error('Password verification failed.');
      this.key = key;
    } catch {
      this.key = null;
      throw new Error('Incorrect master password or damaged password vault.');
    }
  }

  lock(): void { this.key = null; }

  async encrypt(value: string): Promise<EncryptedCredential> {
    if (!this.key) throw new Error('Unlock the password vault before saving database passwords.');
    return this.encryptWithKey(this.key, value);
  }

  async decrypt(value: EncryptedCredential): Promise<string> {
    if (!this.key) throw new Error('Unlock the password vault in plugin settings to use saved database passwords.');
    try { return await this.decryptWithKey(this.key, value); }
    catch { throw new Error('Could not decrypt this saved password. Check that the password vault is unlocked with the correct master password.'); }
  }

  private ensureCrypto(): void {
    if (!window.crypto?.subtle) throw new Error('Web Crypto is unavailable. Passwords cannot be encrypted on this Obsidian runtime.');
  }

  private async deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: asArrayBuffer(salt), iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  private async encryptWithKey(key: CryptoKey, value: string): Promise<EncryptedCredential> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: asArrayBuffer(iv) }, key, new TextEncoder().encode(value));
    return { iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(encrypted)) };
  }

  private async decryptWithKey(key: CryptoKey, encrypted: EncryptedCredential): Promise<string> {
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: asArrayBuffer(fromBase64(encrypted.iv)) }, key, asArrayBuffer(fromBase64(encrypted.ciphertext)));
    return new TextDecoder().decode(clear);
  }
}
