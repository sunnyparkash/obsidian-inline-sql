import { Parser } from 'node-sql-parser';

export class SqlCompileError extends Error {}
const parser = new Parser();
type AstNode = Record<string, unknown>;
type FieldAliases = Record<string, string>;

function isAstNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireAstNode(value: unknown, message: string): AstNode {
  if (!isAstNode(value)) throw new SqlCompileError(message);
  return value;
}

function nameOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!isAstNode(value)) return '';
  const expression = isAstNode(value.expr) ? value.expr : undefined;
  const name = expression?.value ?? value.value;
  return name == null ? '' : String(name);
}

function nodeType(value: unknown): string {
  return isAstNode(value) && typeof value.type === 'string' ? value.type : '';
}

function columnName(value: unknown): string {
  const expr = requireAstNode(value, 'Only field references are supported in this position.');
  if (expr.type !== 'column_ref') throw new SqlCompileError('Only field references are supported in this position.');
  return nameOf(expr.column);
}

function fieldName(value: unknown, aliases: FieldAliases = {}): string {
  const expr = requireAstNode(value, 'Only field references are supported in this position.');
  const column = columnName(expr);
  const table = nameOf(expr.table);
  if (!table || table === '0') return column;
  const resolvedTable = aliases[table.toLowerCase()];
  if (resolvedTable === undefined) throw new SqlCompileError(`Unknown table or alias "${table}" in field reference.`);
  return resolvedTable ? `${resolvedTable}.${column}` : column;
}

function literal(value: unknown, aliases: FieldAliases): unknown {
  const expr = requireAstNode(value, 'Unsupported value expression.');
  if (['number', 'string', 'single_quote_string', 'bool', 'null'].includes(nodeType(expr))) return expr.value;
  if (expr.type === 'column_ref') return `$${fieldName(expr, aliases)}`;
  throw new SqlCompileError(`Unsupported value expression: ${nodeType(expr) || 'unknown'}.`);
}

function compileWhere(value: unknown, aliases: FieldAliases): AstNode {
  const node = requireAstNode(value, 'Unsupported WHERE expression.');
  if (node.type === 'binary_expr') {
    const op = String(node.operator ?? '').toUpperCase();
    const left = node.left;
    const right = node.right;
    if (op === 'AND' || op === 'OR') {
      return { [op === 'AND' ? '$and' : '$or']: [compileWhere(left, aliases), compileWhere(right, aliases)] };
    }
    if (isAstNode(left) && left.type === 'column_ref' && !(isAstNode(right) && right.type === 'binary_expr')) {
      const field = fieldName(left, aliases);
      const value = literal(right, aliases);
      const operators: Record<string, string> = { '=': '$eq', '!=': '$ne', '<>': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' };
      if (operators[op]) return { [field]: { [operators[op]]: value } };
      if (op === 'LIKE' || op === 'NOT LIKE') {
        const pattern = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('%', '.*').replaceAll('_', '.');
        return { [field]: { [op === 'NOT LIKE' ? '$not' : '$regex']: new RegExp(`^${pattern}$`, 'i') } };
      }
      if (op === 'IS' || op === 'IS NOT') return op === 'IS' ? { [field]: null } : { [field]: { $ne: null, $exists: true } };
    }
  }
  if (node.type === 'unary_expr' && String(node.operator ?? '').toUpperCase() === 'NOT') {
    return { $nor: [compileWhere(node.expr, aliases)] };
  }
  throw new SqlCompileError(`Unsupported WHERE expression: ${nodeType(node) || 'unknown'} ${String(node.operator ?? '')}.`);
}

function addSourceAliases(map: FieldAliases, source: AstNode, prefix: string): void {
  const table = nameOf(source.table);
  const alias = nameOf(source.as);
  if (table) map[table.toLowerCase()] = prefix;
  if (alias) map[alias.toLowerCase()] = prefix;
}

function compileJoin(joinedSource: AstNode, baseSource: AstNode, aliases: FieldAliases, pipeline: AstNode[]): void {
  const joinType = String(joinedSource.join ?? '').toUpperCase().trim();
  if (joinType !== 'JOIN' && joinType !== 'INNER JOIN') {
    throw new SqlCompileError('Only INNER JOIN on a single equality is supported for MongoDB queries.');
  }
  const on = isAstNode(joinedSource.on) ? joinedSource.on : undefined;
  const left = on?.left;
  const right = on?.right;
  if (on?.type !== 'binary_expr' || String(on.operator ?? '').trim() !== '=' ||
      !isAstNode(left) || left.type !== 'column_ref' || !isAstNode(right) || right.type !== 'column_ref') {
    throw new SqlCompileError('JOIN requires one equality between qualified fields, such as a.ownerId = b._id.');
  }

  const baseNames = new Set([nameOf(baseSource.as), nameOf(baseSource.table)].filter(Boolean).map((value) => value.toLowerCase()));
  const foreignNames = new Set([nameOf(joinedSource.as), nameOf(joinedSource.table)].filter(Boolean).map((value) => value.toLowerCase()));
  const leftTable = nameOf(left.table).toLowerCase();
  const rightTable = nameOf(right.table).toLowerCase();
  let localExpr: AstNode | undefined;
  let foreignExpr: AstNode | undefined;
  if (baseNames.has(leftTable) && foreignNames.has(rightTable)) { localExpr = left; foreignExpr = right; }
  else if (baseNames.has(rightTable) && foreignNames.has(leftTable)) { localExpr = right; foreignExpr = left; }
  else throw new SqlCompileError('Qualify both JOIN fields with their table names or aliases. The JOIN must connect the two collections in FROM.');

  const foreignCollection = nameOf(joinedSource.table);
  if (!foreignCollection) throw new SqlCompileError('JOIN source must be a collection name; subqueries are not supported.');
  const joinAlias = '__sql_join';
  addSourceAliases(aliases, baseSource, '');
  addSourceAliases(aliases, joinedSource, joinAlias);
  pipeline.push({ $lookup: { from: foreignCollection, localField: columnName(localExpr), foreignField: columnName(foreignExpr), as: joinAlias } });
  pipeline.push({ $unwind: `$${joinAlias}` });
}

function numericValue(value: unknown): number | undefined {
  const rawValue = isAstNode(value) ? value.value : value;
  const number = Number(rawValue);
  return Number.isFinite(number) ? number : undefined;
}

function isStarExpression(value: unknown): boolean {
  if (!isAstNode(value)) return false;
  if (value.type === 'star' || value.column === '*') return true;
  if (!isAstNode(value.column)) return false;
  return value.column.value === '*' || (isAstNode(value.column.expr) && value.column.expr.value === '*');
}

export function compileMongoSql(sql: string, maxRows = 1000): { collection: string; pipeline: AstNode[] } {
  let parsed: unknown;
  try {
    parsed = parser.astify(sql, { database: 'MySQL' });
  } catch (error) {
    throw new SqlCompileError(`Invalid SQL: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Array.isArray(parsed)) {
    if (parsed.length !== 1) throw new SqlCompileError('Multiple SQL statements are not supported.');
    parsed = parsed[0];
  }
  const ast = requireAstNode(parsed, 'Invalid SQL: parser returned an unsupported syntax tree.');
  if (ast.type !== 'select') throw new SqlCompileError('Only SELECT statements are supported. Write operations and DDL are disabled.');
  if (ast.with) throw new SqlCompileError('CTEs are not supported.');
  if (!Array.isArray(ast.from) || ast.from.length === 0 || ast.from.length > 2) {
    throw new SqlCompileError('Query one collection, or use one supported INNER JOIN between two collections.');
  }

  const baseSource = requireAstNode(ast.from[0], 'FROM must identify a collection name; subqueries are not supported.');
  const collection = nameOf(baseSource.table);
  if (!collection) throw new SqlCompileError('FROM must identify a collection name; subqueries are not supported.');
  const pipeline: AstNode[] = [];
  const aliases: FieldAliases = {};
  if (ast.from.length === 2) compileJoin(requireAstNode(ast.from[1], 'JOIN source must be a collection name.'), baseSource, aliases, pipeline);
  else addSourceAliases(aliases, baseSource, '');

  if (ast.where) pipeline.push({ $match: compileWhere(ast.where, aliases) });
  if (Array.isArray(ast.orderby) && ast.orderby.length) {
    const sort: AstNode = {};
    for (const value of ast.orderby) {
      const item = requireAstNode(value, 'Unsupported ORDER BY expression.');
      sort[fieldName(item.expr, aliases)] = String(item.type).toUpperCase() === 'DESC' ? -1 : 1;
    }
    pipeline.push({ $sort: sort });
  }
  const limitNode = isAstNode(ast.limit) ? ast.limit : undefined;
  const limitValues = Array.isArray(limitNode?.value) ? limitNode.value : [];
  const separator = String(limitNode?.seperator ?? '').toLowerCase();
  let offset = numericValue(ast.offset);
  let limitValue: unknown = limitValues[0];
  if (separator === 'offset') offset ??= numericValue(limitValues[1]);
  if (separator === ',') {
    offset ??= numericValue(limitValues[0]);
    limitValue = limitValues[1];
  }
  if (offset !== undefined && offset > 0) pipeline.push({ $skip: Math.max(0, offset) });
  const requestedLimit = numericValue(limitValue);
  const limit = Math.max(1, Math.min(maxRows, requestedLimit ?? maxRows));
  pipeline.push({ $limit: limit });

  const columns = Array.isArray(ast.columns) ? ast.columns : [];
  const firstColumn = isAstNode(columns[0]) ? columns[0].expr : undefined;
  const isStar = columns.length === 1 && (
    (isAstNode(firstColumn) && firstColumn.type === 'star') || isStarExpression(firstColumn)
  );
  if (isStar && ast.from.length > 1) throw new SqlCompileError('SELECT * is ambiguous for a JOIN. Select and alias the fields you need, such as a.name AS accountName.');
  if (!isStar) {
    const project: AstNode = { _id: 0 };
    for (const value of columns) {
      const item = requireAstNode(value, 'Unsupported SELECT projection.');
      const expr = requireAstNode(item.expr, 'Only field references are supported in SELECT projections.');
      const sourceName = expr.type === 'column_ref' ? fieldName(expr, aliases) : '';
      const explicitAlias = nameOf(item.as);
      const outputName = explicitAlias || (expr.type === 'column_ref' ? (nameOf(expr.table) ? `${nameOf(expr.table)}_${columnName(expr)}` : columnName(expr)) : '');
      if (!outputName) throw new SqlCompileError('Expressions require an explicit AS alias.');
      if (expr.type === 'aggr_func' && String(expr.name).toUpperCase() === 'COUNT') {
        throw new SqlCompileError('COUNT and grouped aggregates are not supported in this initial compiler.');
      }
      if (!sourceName) throw new SqlCompileError('Only field references are supported in SELECT projections.');
      project[outputName] = `$${sourceName}`;
    }
    pipeline.push({ $project: project });
  }
  return { collection, pipeline };
}
