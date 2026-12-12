import { Parser } from 'node-sql-parser';

export class SqlCompileError extends Error {}
const parser = new Parser();
type Obj = Record<string, any>;
type FieldAliases = Record<string, string>;

function nameOf(node: any): string {
  if (typeof node === 'string') return node;
  return String(node?.expr?.value ?? node?.value ?? '');
}

function columnName(expr: Obj): string {
  if (expr.type !== 'column_ref') throw new SqlCompileError('Only field references are supported in this position.');
  return nameOf(expr.column);
}

function fieldName(expr: Obj, aliases: FieldAliases = {}): string {
  const column = columnName(expr);
  const table = nameOf(expr.table);
  if (!table || table === '0') return column;
  const resolvedTable = aliases[table.toLowerCase()];
  if (resolvedTable === undefined) throw new SqlCompileError(`Unknown table or alias "${table}" in field reference.`);
  return resolvedTable ? `${resolvedTable}.${column}` : column;
}

function literal(expr: Obj, aliases: FieldAliases): unknown {
  if (expr.type === 'number' || expr.type === 'string' || expr.type === 'single_quote_string' || expr.type === 'bool' || expr.type === 'null') return expr.value;
  if (expr.type === 'column_ref') return `$${fieldName(expr, aliases)}`;
  throw new SqlCompileError(`Unsupported value expression: ${expr.type ?? 'unknown'}.`);
}

function compileWhere(node: Obj, aliases: FieldAliases): Obj {
  if (node.type === 'binary_expr') {
    const op = String(node.operator).toUpperCase();
    if (op === 'AND' || op === 'OR') return { [op === 'AND' ? '$and' : '$or']: [compileWhere(node.left, aliases), compileWhere(node.right, aliases)] };
    if (node.left.type === 'column_ref' && node.right.type !== 'binary_expr') {
      const field = fieldName(node.left, aliases), value = literal(node.right, aliases);
      const operators: Record<string, string> = { '=': '$eq', '!=': '$ne', '<>': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' };
      if (operators[op]) return { [field]: { [operators[op]]: value } };
      if (op === 'LIKE' || op === 'NOT LIKE') {
        const pattern = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('%', '.*').replaceAll('_', '.');
        return { [field]: { [op === 'NOT LIKE' ? '$not' : '$regex']: new RegExp(`^${pattern}$`, 'i') } };
      }
      if (op === 'IS' || op === 'IS NOT') return op === 'IS' ? { [field]: null } : { [field]: { $ne: null, $exists: true } };
    }
  }
  if (node.type === 'unary_expr' && String(node.operator).toUpperCase() === 'NOT') return { $nor: [compileWhere(node.expr, aliases)] };
  throw new SqlCompileError(`Unsupported WHERE expression: ${node.type ?? 'unknown'} ${node.operator ?? ''}.`);
}

function addSourceAliases(map: FieldAliases, source: Obj, prefix: string) {
  const table = nameOf(source.table);
  const alias = nameOf(source.as);
  if (table) map[table.toLowerCase()] = prefix;
  if (alias) map[alias.toLowerCase()] = prefix;
}

function compileJoin(joinedSource: Obj, baseSource: Obj, aliases: FieldAliases, pipeline: Obj[]): void {
  const joinType = String(joinedSource.join ?? '').toUpperCase().trim();
  if (joinType !== 'JOIN' && joinType !== 'INNER JOIN') {
    throw new SqlCompileError('Only INNER JOIN on a single equality is supported for MongoDB queries.');
  }
  const on = joinedSource.on;
  if (on?.type !== 'binary_expr' || String(on.operator).trim() !== '=' || on.left?.type !== 'column_ref' || on.right?.type !== 'column_ref') {
    throw new SqlCompileError('JOIN requires one equality between qualified fields, such as a.ownerId = b._id.');
  }

  const baseNames = new Set([nameOf(baseSource.as), nameOf(baseSource.table)].filter(Boolean).map((value) => value.toLowerCase()));
  const foreignNames = new Set([nameOf(joinedSource.as), nameOf(joinedSource.table)].filter(Boolean).map((value) => value.toLowerCase()));
  const leftTable = nameOf(on.left.table).toLowerCase();
  const rightTable = nameOf(on.right.table).toLowerCase();
  let localExpr: Obj, foreignExpr: Obj;
  if (baseNames.has(leftTable) && foreignNames.has(rightTable)) { localExpr = on.left; foreignExpr = on.right; }
  else if (baseNames.has(rightTable) && foreignNames.has(leftTable)) { localExpr = on.right; foreignExpr = on.left; }
  else throw new SqlCompileError('Qualify both JOIN fields with their table names or aliases. The JOIN must connect the two collections in FROM.');

  const foreignCollection = nameOf(joinedSource.table);
  if (!foreignCollection) throw new SqlCompileError('JOIN source must be a collection name; subqueries are not supported.');
  const joinAlias = '__sql_join';
  addSourceAliases(aliases, baseSource, '');
  addSourceAliases(aliases, joinedSource, joinAlias);
  pipeline.push({ $lookup: { from: foreignCollection, localField: columnName(localExpr), foreignField: columnName(foreignExpr), as: joinAlias } });
  pipeline.push({ $unwind: `$${joinAlias}` });
}

export function compileMongoSql(sql: string, maxRows = 1000): { collection: string; pipeline: Obj[] } {
  let ast: any;
  try { ast = parser.astify(sql, { database: 'MySQL' }); } catch (error) { throw new SqlCompileError(`Invalid SQL: ${error instanceof Error ? error.message : String(error)}`); }
  if (Array.isArray(ast)) {
    if (ast.length !== 1) throw new SqlCompileError('Multiple SQL statements are not supported.');
    ast = ast[0];
  }
  if (ast.type !== 'select') throw new SqlCompileError('Only SELECT statements are supported. Write operations and DDL are disabled.');
  if (ast.with) throw new SqlCompileError('CTEs are not supported.');
  if (!ast.from?.length || ast.from.length > 2) throw new SqlCompileError('Query one collection, or use one supported INNER JOIN between two collections.');

  const baseSource = ast.from[0];
  const collection = nameOf(baseSource.table);
  if (!collection) throw new SqlCompileError('FROM must identify a collection name; subqueries are not supported.');
  const pipeline: Obj[] = [];
  const aliases: FieldAliases = {};
  if (ast.from.length === 2) compileJoin(ast.from[1], baseSource, aliases, pipeline);
  else addSourceAliases(aliases, baseSource, '');

  if (ast.where) pipeline.push({ $match: compileWhere(ast.where, aliases) });
  if (ast.orderby?.length) {
    const sort: Obj = {};
    for (const item of ast.orderby) sort[fieldName(item.expr, aliases)] = String(item.type).toUpperCase() === 'DESC' ? -1 : 1;
    pipeline.push({ $sort: sort });
  }
  if (Number(ast.offset?.value ?? ast.offset ?? 0) > 0) pipeline.push({ $skip: Math.max(0, Number(ast.offset?.value ?? ast.offset)) });
  const limit = Math.max(1, Math.min(maxRows, Number(ast.limit?.value?.[0]?.value ?? ast.limit?.value ?? maxRows)));
  pipeline.push({ $limit: limit });

  const firstColumn = ast.columns?.[0]?.expr;
  const isStar = ast.columns?.length === 1 && (
    firstColumn?.type === 'star' || firstColumn?.column === '*' || firstColumn?.column?.value === '*' || firstColumn?.column?.expr?.value === '*'
  );
  if (isStar && ast.from.length > 1) throw new SqlCompileError('SELECT * is ambiguous for a JOIN. Select and alias the fields you need, such as a.name AS accountName.');
  if (!isStar) {
    const project: Obj = { _id: 0 };
    for (const item of ast.columns ?? []) {
      const expr = item.expr;
      const sourceName = expr.type === 'column_ref' ? fieldName(expr, aliases) : '';
      const outputName = String(item.as ?? (expr.type === 'column_ref' ? (nameOf(expr.table) ? `${nameOf(expr.table)}_${columnName(expr)}` : columnName(expr)) : ''));
      if (!outputName) throw new SqlCompileError('Expressions require an explicit AS alias.');
      if (expr.type === 'aggr_func' && String(expr.name).toUpperCase() === 'COUNT') throw new SqlCompileError('COUNT and grouped aggregates are not supported in this initial compiler.');
      if (!sourceName) throw new SqlCompileError('Only field references are supported in SELECT projections.');
      project[outputName] = `$${sourceName}`;
    }
    pipeline.push({ $project: project });
  }
  return { collection, pipeline };
}
