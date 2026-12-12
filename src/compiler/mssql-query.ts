import { Parser } from 'node-sql-parser';
import type { Select } from 'node-sql-parser';

export class MssqlQueryError extends Error {}

const parser = new Parser();
type AstNode = Record<string, unknown>;

function isAstNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSelectAst(value: unknown): value is Select & AstNode {
  return isAstNode(value) && value.type === 'select';
}

function numericValue(value: unknown): number | undefined {
  const firstValue = isAstNode(value) ? value.value : value;
  const rawValue = isAstNode(firstValue) ? firstValue.value : firstValue;
  const numeric = Number(rawValue);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : undefined;
}

/** Validate one read-only SQL Server SELECT and inject a server-side row cap. */
export function prepareMssqlQuery(sql: string, maxRows: number): string {
  let parsed: unknown;
  try {
    parsed = parser.astify(sql, { database: 'TransactSQL' });
  } catch (error) {
    throw new MssqlQueryError(`Invalid SQL Server query: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (Array.isArray(parsed)) {
    if (parsed.length !== 1) throw new MssqlQueryError('Multiple SQL statements are not supported.');
    parsed = parsed[0];
  }
  if (!isSelectAst(parsed)) throw new MssqlQueryError('Only SELECT statements can run through the SQL Server adapter.');
  const ast = parsed;
  if (ast.with) throw new MssqlQueryError('CTEs are not yet supported by the SQL Server read-only validator.');
  const into = isAstNode(ast.into) ? ast.into : undefined;
  if (into?.table || into?.position) throw new MssqlQueryError('SELECT INTO is not allowed because it writes data.');
  const top = isAstNode(ast.top) ? ast.top : undefined;
  if (top?.percent) throw new MssqlQueryError('TOP PERCENT is not supported; use a numeric TOP limit.');

  const requestedCap = Number(maxRows);
  const cap = Number.isFinite(requestedCap) && requestedCap > 0
    ? Math.min(Math.floor(requestedCap), 5000)
    : 500;
  const limit = isAstNode(ast.limit) ? ast.limit : undefined;
  if (limit?.offset) {
    const fetch = isAstNode(limit.fetch) ? limit.fetch : undefined;
    const fetchCount = numericValue(fetch?.value);
    const fetchValue = isAstNode(fetch?.value) ? fetch.value : undefined;
    if (!fetchCount || !fetchValue) throw new MssqlQueryError('OFFSET requires FETCH NEXT with a positive row count.');
    fetchValue.value = Math.min(fetchCount, cap);
  } else if (limit) {
    const rawLimit = Array.isArray(limit.value) ? limit.value[0] : limit.value;
    const requested = numericValue(rawLimit);
    ast.top = { value: requested ? Math.min(requested, cap) : cap, percent: null, parentheses: true };
    ast.limit = null;
  } else {
    const requested = top ? numericValue(top.value) : undefined;
    if (ast.top && !requested) throw new MssqlQueryError('TOP must use a positive integer row count.');
    ast.top = { value: requested ? Math.min(requested, cap) : cap, percent: null, parentheses: true };
  }

  try {
    return parser.sqlify(ast, { database: 'TransactSQL' });
  } catch (error) {
    throw new MssqlQueryError(`Could not prepare a bounded SQL Server query: ${error instanceof Error ? error.message : String(error)}`);
  }
}
