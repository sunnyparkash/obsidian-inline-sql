export type ResultSort = { column: string; direction: 'asc' | 'desc' };
export type CopyResultFormat = 'tsv' | 'json' | 'text' | 'markdown';

export function getResultColumns(rows: readonly Record<string, unknown>[]): string[] {
  return [...new Set(rows.flatMap((row) => Object.keys(row)))];
}

export function getResultCellText(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function compareValues(left: unknown, right: unknown): number {
  if (left == null || right == null) return left == null ? right == null ? 0 : 1 : -1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  if (typeof left === 'boolean' && typeof right === 'boolean') return Number(left) - Number(right);
  if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime();
  return getResultCellText(left).localeCompare(getResultCellText(right), undefined, { numeric: true, sensitivity: 'base' });
}

export function sortResultRows(rows: readonly Record<string, unknown>[], sort?: ResultSort): Record<string, unknown>[] {
  if (!sort) return [...rows];
  const direction = sort.direction === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => compareValues(left.row[sort.column], right.row[sort.column]) * direction || left.index - right.index)
    .map(({ row }) => row);
}

export function toCsvValue(value: unknown): string {
  const text = getResultCellText(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsvRow(values: readonly unknown[]): string {
  return values.map(toCsvValue).join(',');
}

export function toCsv(rows: readonly Record<string, unknown>[], columns: readonly string[], includeHeaders = true): string {
  const lines = rows.map((row) => toCsvRow(columns.map((column) => row[column])));
  if (includeHeaders) lines.unshift(toCsvRow(columns));
  return lines.join('\r\n');
}

function toTsvValue(value: unknown): string {
  const text = getResultCellText(value);
  return /["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toTsvRow(values: readonly unknown[]): string {
  return values.map(toTsvValue).join('\t');
}

export function toTsv(rows: readonly Record<string, unknown>[], columns: readonly string[], includeHeaders = true): string {
  const lines = rows.map((row) => toTsvRow(columns.map((column) => row[column])));
  if (includeHeaders) lines.unshift(toTsvRow(columns));
  return lines.join('\r\n');
}

export function toPlainText(rows: readonly Record<string, unknown>[], columns: readonly string[], includeHeaders = true): string {
  if (!columns.length) return '';
  const values = rows.map((row) => columns.map((column) => getResultCellText(row[column]).replace(/[\r\n]+/g, ' ')));
  const widths = columns.map((column, index) => Math.max(
    includeHeaders ? column.length : 0,
    ...values.map((row) => row[index].length)
  ));
  const formatRow = (row: readonly string[]) => row.map((value, index) => value.padEnd(widths[index])).join('  ').trimEnd();
  const lines = values.map(formatRow);
  if (includeHeaders) {
    lines.unshift(formatRow(columns));
    lines.splice(1, 0, widths.map((width) => '-'.repeat(width)).join('  ').trimEnd());
  }
  return lines.join('\n');
}

function markdownCell(value: unknown): string {
  return getResultCellText(value).replace(/[\r\n]+/g, '<br>').replaceAll('|', '\\|');
}

export function toMarkdownTable(rows: readonly Record<string, unknown>[], columns: readonly string[]): string {
  if (!columns.length) return '';
  const lines = [
    `| ${columns.map(markdownCell).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${columns.map((column) => markdownCell(row[column])).join(' | ')} |`)
  ];
  return lines.join('\n');
}

export function formatResultForCopy(
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
  format: CopyResultFormat,
  withHeader = true
): string {
  switch (format) {
    case 'tsv': return toTsv(rows, columns, withHeader);
    case 'json': return JSON.stringify(rows, null, 2);
    case 'text': return toPlainText(rows, columns, withHeader);
    case 'markdown': return toMarkdownTable(rows, columns);
  }
}
