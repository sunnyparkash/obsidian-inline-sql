import { describe, expect, it } from 'vitest';
import { findMissingStoredResults, scanStoredResultReferences } from '../src/stored-result-references';

describe('stored-result references', () => {
  it('scans table, column, and first-row references', () => {
    expect(scanStoredResultReferences('SELECT * FROM @user_stats JOIN @other ON x IN (@user_stats.total) AND y = @user_stats.first.total'))
      .toEqual([
        { name: 'user_stats', first: false, start: 14, end: 25 },
        { name: 'other', first: false, start: 31, end: 37 },
        { name: 'user_stats', column: 'total', first: false, start: 47, end: 64 },
        { name: 'user_stats', column: 'total', first: true, start: 74, end: 97 }
      ]);
  });

  it('ignores references inside strings and comments', () => {
    expect(scanStoredResultReferences("SELECT '@hidden', \"@also_hidden\" -- @comment\n/* @block */ FROM @visible"))
      .toEqual([{ name: 'visible', first: false, start: 63, end: 71 }]);
  });

  it('identifies unique missing result names for inline errors', () => {
    const references = scanStoredResultReferences('SELECT * FROM @missing WHERE id IN (@missing.id, @available.id)');
    expect(findMissingStoredResults(references, (name) => name === 'available')).toEqual(['missing']);
  });
});
