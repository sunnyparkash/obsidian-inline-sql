export type StoredResultReference = {
  name: string;
  column?: string;
  first: boolean;
  start: number;
  end: number;
};

function isIdentifierStart(character: string | undefined): boolean {
  return character !== undefined && /[A-Za-z_]/.test(character);
}

function isIdentifierPart(character: string | undefined): boolean {
  return character !== undefined && /[A-Za-z0-9_]/.test(character);
}

function skipQuoted(sql: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < sql.length) {
    if (quote === ']' && sql[index] === ']' && sql[index + 1] === ']') {
      index += 2;
      continue;
    }
    if (sql[index] === quote) {
      if (sql[index + 1] === quote && quote !== ']') {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index++;
  }
  return sql.length;
}

export function scanStoredResultReferences(sql: string): StoredResultReference[] {
  const references: StoredResultReference[] = [];
  let index = 0;
  while (index < sql.length) {
    const character = sql[index];
    if (character === "'" || character === '"' || character === '`' || character === '[') {
      index = skipQuoted(sql, index, character === '[' ? ']' : character);
      continue;
    }
    if (character === '-' && sql[index + 1] === '-') {
      const newline = sql.indexOf('\n', index + 2);
      index = newline < 0 ? sql.length : newline + 1;
      continue;
    }
    if (character === '/' && sql[index + 1] === '*') {
      const close = sql.indexOf('*/', index + 2);
      index = close < 0 ? sql.length : close + 2;
      continue;
    }
    if (character !== '@' || !isIdentifierStart(sql[index + 1])) {
      index++;
      continue;
    }

    const start = index;
    index++;
    const nameStart = index;
    while (isIdentifierPart(sql[index])) index++;
    const name = sql.slice(nameStart, index);
    let first = false;
    let column: string | undefined;
    if (sql[index] === '.') {
      index++;
      const memberStart = index;
      while (isIdentifierPart(sql[index])) index++;
      const member = sql.slice(memberStart, index);
      if (member === 'first' && sql[index] === '.') {
        first = true;
        index++;
        const columnStart = index;
        while (isIdentifierPart(sql[index])) index++;
        column = sql.slice(columnStart, index) || undefined;
      } else {
        column = member || undefined;
      }
    }
    references.push({ name, ...(column ? { column } : {}), first, start, end: index });
  }
  return references;
}

export function findMissingStoredResults(
  references: readonly StoredResultReference[],
  hasResult: (name: string) => boolean
): string[] {
  return [...new Set(references.map((reference) => reference.name).filter((name) => !hasResult(name)))];
}
