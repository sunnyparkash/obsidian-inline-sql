import type { StoredResult } from './stored-result-cache';
import { scanStoredResultReferences, type StoredResultReference } from './stored-result-references';

function quoteIdentifier(identifier: string): string {
  return `[${identifier.replaceAll(']', ']]')}]`;
}

function sqlLiteral(value: unknown): string {
  if (value == null) return 'CAST(NULL AS nvarchar(max))';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Stored result contains a non-finite number that SQL Server cannot represent.');
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  const text = value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return 'CAST(NULL AS nvarchar(max))';
  return `N'${text.replaceAll("'", "''")}'`;
}

function getColumnIndex(result: StoredResult, column: string): number {
  const index = result.columns.indexOf(column);
  if (index < 0) throw new Error(`Stored result has no column named "${column}".`);
  return index;
}

function resultSource(result: StoredResult): string {
  const columns = result.columns;
  const rows = result.rows;
  if (!columns.length) return '(SELECT 1 AS [__inline_sql_empty] WHERE 1 = 0)';
  if (!rows.length) {
    const emptyProjection = columns.map((column) => `CAST(NULL AS nvarchar(max)) AS ${quoteIdentifier(column)}`).join(', ');
    return `(SELECT ${emptyProjection} WHERE 1 = 0)`;
  }
  return `(${rows.map((row) => `SELECT ${columns.map((column, index) =>
    `${sqlLiteral(row[index])} AS ${quoteIdentifier(column)}`).join(', ')}`).join(' UNION ALL ')})`;
}

function aliasFromFollowingSql(sql: string, reference: StoredResultReference): { alias: string; consumeEnd: number } {
  const following = sql.slice(reference.end);
  const match = /^\s+(?:(AS)\s+)?([A-Za-z_][A-Za-z0-9_]*)/i.exec(following);
  const reserved = new Set(['ON', 'WHERE', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'JOIN', 'ORDER', 'GROUP', 'HAVING', 'UNION', 'LIMIT', 'OFFSET', 'FETCH']);
  if (!match || reserved.has(match[2].toUpperCase())) {
    return { alias: reference.name, consumeEnd: reference.end };
  }
  return { alias: match[2], consumeEnd: reference.end + match[0].length };
}

function isTableReference(sql: string, reference: StoredResultReference): boolean {
  return /(?:\bFROM|\bJOIN)\s*$/i.test(sql.slice(0, reference.start));
}

function isWholeInOperand(sql: string, reference: StoredResultReference): boolean {
  return /\bIN\s*\(\s*$/i.test(sql.slice(0, reference.start)) &&
    /^\s*\)/.test(sql.slice(reference.end));
}

function columnSelect(result: StoredResult, column: string, first: boolean): string {
  const columnIndex = getColumnIndex(result, column);
  const source = resultSource(result);
  const firstClause = first ? 'TOP (1) ' : '';
  return `(SELECT ${firstClause}${quoteIdentifier(column)} FROM ${source} AS [__inline_sql_rows])`;
}

export function rewriteMssqlStoredResults(
  sql: string,
  results: ReadonlyMap<string, StoredResult>
): string {
  const references = scanStoredResultReferences(sql);
  const replacements: Array<{ start: number; end: number; value: string }> = [];
  for (const reference of references) {
    const result = results.get(reference.name);
    if (!result) continue;

    if (!reference.column && isTableReference(sql, reference)) {
      const alias = aliasFromFollowingSql(sql, reference);
      replacements.push({
        start: reference.start,
        end: alias.consumeEnd,
        value: `${resultSource(result)} AS ${quoteIdentifier(alias.alias)}`
      });
      continue;
    }

    if (reference.column) {
      const index = getColumnIndex(result, reference.column);
      if (reference.first) {
        replacements.push({ start: reference.start, end: reference.end, value: sqlLiteral(result.rows[0]?.[index]) });
      } else if (isWholeInOperand(sql, reference)) {
        replacements.push({
          start: reference.start,
          end: reference.end,
          value: `SELECT ${quoteIdentifier(reference.column)} FROM ${resultSource(result)} AS [__inline_sql_rows]`
        });
      } else {
        replacements.push({
          start: reference.start,
          end: reference.end,
          value: columnSelect(result, reference.column, false)
        });
      }
    } else {
      throw new Error(`Use "@${reference.name}" as a table in FROM/JOIN, or reference a column as "@${reference.name}.column".`);
    }
  }
  for (const replacement of replacements.reverse()) {
    sql = `${sql.slice(0, replacement.start)}${replacement.value}${sql.slice(replacement.end)}`;
  }
  return sql;
}
