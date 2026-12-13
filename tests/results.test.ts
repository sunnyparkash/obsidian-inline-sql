import { describe, expect, it } from 'vitest';
import { formatResultForCopy, getResultColumns, sortResultRows, toCsv, toCsvRow, toMarkdownTable, toPlainText, toTsv } from '../src/results';

describe('result utilities', () => {
  const rows = [{ name: 'B, Inc.', score: 2 }, { name: 'A "Co"', score: 1 }];

  it('derives columns and sorts stably by a selected column', () => {
    expect(getResultColumns(rows)).toEqual(['name', 'score']);
    expect(sortResultRows(rows, { column: 'score', direction: 'asc' })).toEqual([rows[1], rows[0]]);
    const ties = [{ score: 1, id: 'first' }, { score: 1, id: 'second' }];
    expect(sortResultRows(ties, { column: 'score', direction: 'desc' })).toEqual(ties);
  });

  it('formats CSV with headers and correctly escaped values', () => {
    expect(toCsv(rows.slice(0, 1), ['name', 'score'])).toBe('name,score\r\n"B, Inc.",2');
    expect(toCsvRow(['name', 'score'])).toBe('name,score');
    expect(toCsvRow(['A "Co"', 'line\nnext'])).toBe('"A ""Co""","line\nnext"');
  });

  it('formats TSV with optional headers and escaping', () => {
    expect(toTsv([{ value: 'a\tb' }], ['value'])).toBe('value\r\n"a\tb"');
    expect(toTsv([{ value: 'a\tb' }], ['value'], false)).toBe('"a\tb"');
  });

  it('formats readable fixed-width text with optional headers', () => {
    expect(toPlainText(rows.slice(0, 1), ['name', 'score'])).toBe('name     score\n-------  -----\nB, Inc.  2');
    expect(toPlainText(rows.slice(0, 1), ['name', 'score'], false)).toBe('B, Inc.  2');
  });

  it('formats Markdown tables and JSON objects', () => {
    expect(toMarkdownTable([{ name: 'Acme | Co', score: 2 }], ['name', 'score']))
      .toBe('| name | score |\n| --- | --- |\n| Acme \\| Co | 2 |');
    expect(formatResultForCopy(rows.slice(0, 1), ['name', 'score'], 'json', false))
      .toBe(JSON.stringify(rows.slice(0, 1), null, 2));
  });
});
