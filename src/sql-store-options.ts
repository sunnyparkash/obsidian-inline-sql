export type SqlStoreOptions = {
  storeName?: string;
  invalidStoreName?: string;
  refresh: boolean;
};

const STORE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseSqlStoreOptions(info: string): SqlStoreOptions {
  const storeMatch = /(?:^|\s)store\s*=\s*([^\s]*)/i.exec(info);
  const storeName = storeMatch ? storeMatch[1] : undefined;
  return {
    ...(storeName && STORE_NAME_PATTERN.test(storeName) ? { storeName } : {}),
    ...(storeMatch && !STORE_NAME_PATTERN.test(storeName ?? '') ? { invalidStoreName: storeName ?? '' } : {}),
    refresh: /(?:^|\s)refresh\s*=\s*true(?=\s|$)/i.test(info)
  };
}
