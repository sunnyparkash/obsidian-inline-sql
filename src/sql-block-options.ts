export function parseSqlBlockOptions(fence: string): Record<string, string> {
  const options: Record<string, string> = {};
  const pattern = /([\w-]+)=(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s]+))/g;
  for (const match of fence.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    options[match[1]] = value.replace(/\\(["'\\])/g, '$1');
  }
  return options;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function frontmatterOption(frontmatter: Record<string, unknown>, key: string): string | undefined {
  const value = frontmatter[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function mergeSqlBlockOptions(
  blockOptions: Record<string, string>,
  frontmatterValue: unknown
): Record<string, string> {
  const frontmatter = isRecord(frontmatterValue) ? frontmatterValue : {};
  const options: Record<string, string> = {};
  const mappings: Array<[string, string]> = [
    ['connection', 'sqlConnection'],
    ['group', 'sqlGroup'],
    ['env', 'sqlEnv'],
    ['db', 'sqlDb']
  ];
  for (const [option, key] of mappings) {
    const value = frontmatterOption(frontmatter, key);
    if (value) options[option] = value;
  }
  const database = frontmatterOption(frontmatter, 'sqlDatabase');
  if (!options.db && database) options.db = database;
  for (const [key, value] of Object.entries(blockOptions)) {
    if (value.trim()) options[key] = value.trim();
  }
  return options;
}
