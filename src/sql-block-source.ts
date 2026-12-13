type SourceLine = {
  text: string;
  start: number;
  contentEnd: number;
  end: number;
  newline: string;
};

function getSourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  const pattern = /([^\r\n]*)(\r\n|\n|\r|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (!match[0].length) break;
    const start = match.index;
    const contentEnd = start + match[1].length;
    const end = start + match[0].length;
    lines.push({ text: match[1], start, contentEnd, end, newline: match[2] });
    if (match[2] === '') break;
  }
  return lines;
}

function normalizeSql(sql: string): string {
  return sql.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
}

export function updateSqlBlockSource(
  source: string,
  lineStart: number,
  lineEnd: number,
  previousSql: string,
  nextSql: string
): string {
  const lines = getSourceLines(source);
  const firstLine = Math.max(0, lineStart);
  const lastLine = Math.min(lines.length - 1, lineEnd + 1);
  let openingLine = -1;
  let openingFence = '';
  for (let index = firstLine; index <= lastLine; index++) {
    const match = lines[index]?.text.match(/^\s*(`{3,})\s*sql(?:\s|$)/i);
    if (match) {
      openingLine = index;
      openingFence = match[1];
      break;
    }
  }
  if (openingLine < 0) throw new Error('Could not locate this SQL block in the note.');

  const closingPattern = new RegExp(`^\\s*\`{${openingFence.length},}\\s*$`);
  let closingLine = -1;
  for (let index = openingLine + 1; index <= lastLine; index++) {
    if (closingPattern.test(lines[index]?.text ?? '')) {
      closingLine = index;
      break;
    }
  }
  if (closingLine < 0) throw new Error('Could not locate the end of this SQL block in the note.');

  const bodyStart = lines[openingLine].end;
  const bodyEnd = lines[closingLine].start;
  const existingSql = source.slice(bodyStart, bodyEnd);
  if (normalizeSql(existingSql) !== normalizeSql(previousSql)) {
    throw new Error('The SQL block changed in the note. Reload it before saving your edit.');
  }

  const newline = lines[openingLine].newline || '\n';
  let replacement = nextSql.replace(/\r\n?|\n/g, newline);
  if (replacement && !/(?:\r\n|\n|\r)$/.test(replacement)) replacement += newline;
  return `${source.slice(0, bodyStart)}${replacement}${source.slice(bodyEnd)}`;
}
