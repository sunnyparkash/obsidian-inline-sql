import { Parser } from 'node-sql-parser';

export class MssqlQueryError extends Error {}

const parser = new Parser();

function numericValue(value: any): number | undefined {
  const numeric = Number(value?.value ?? value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : undefined;
}

/** Validate one read-only SQL Server SELECT and inject a server-side row cap. */
export function prepareMssqlQuery(sql: string, maxRows: number): string {
  let ast: any;
  try { ast = parser.astify(sql, { database: 'TransactSQL' }); }
  catch (error) { throw new MssqlQueryError(`Invalid SQL Server query: ${error instanceof Error ? error.message : String(error)}`); }

  if (Array.isArray(ast)) {
    if (ast.length !== 1) throw new MssqlQueryError('Multiple SQL statements are not supported.');
    ast = ast[0];
  }
  if (ast.type !== 'select') throw new MssqlQueryError('Only SELECT statements can run through the SQL Server adapter.');
  if (ast.with) throw new MssqlQueryError('CTEs are not yet supported by the SQL Server read-only validator.');
  if (ast.into?.table || ast.into?.position) throw new MssqlQueryError('SELECT INTO is not allowed because it writes data.');
  if (ast.top?.percent) throw new MssqlQueryError('TOP PERCENT is not supported; use a numeric TOP limit.');

  const requestedCap = Number(maxRows);
  const cap = Number.isFinite(requestedCap) && requestedCap > 0
    ? Math.min(Math.floor(requestedCap), 5000)
    : 500;
  if (ast.limit?.offset) {
    const fetchCount = numericValue(ast.limit.fetch?.value);
    if (!fetchCount) throw new MssqlQueryError('OFFSET requires FETCH NEXT with a positive row count.');
    ast.limit.fetch.value.value = Math.min(fetchCount, cap);
  } else if (ast.limit) {
    const requested = numericValue(ast.limit.value?.[0] ?? ast.limit.value);
    ast.top = { value: requested ? Math.min(requested, cap) : cap, percent: null, parentheses: true };
    ast.limit = null;
  } else {
    const requested = ast.top ? numericValue(ast.top.value) : undefined;
    if (ast.top && !requested) throw new MssqlQueryError('TOP must use a positive integer row count.');
    ast.top = { value: requested ? Math.min(requested, cap) : cap, percent: null, parentheses: true };
  }

  try { return parser.sqlify(ast, { database: 'TransactSQL' }); }
  catch (error) { throw new MssqlQueryError(`Could not prepare a bounded SQL Server query: ${error instanceof Error ? error.message : String(error)}`); }
}
