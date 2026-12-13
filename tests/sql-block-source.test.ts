import { describe, expect, it } from 'vitest';
import { updateSqlBlockSource } from '../src/sql-block-source';

describe('SQL block source updates', () => {
  it('updates only the selected fenced block and preserves CRLF line endings and attributes', () => {
    const source = [
      'Before',
      '```sql group=reports env=qa',
      'SELECT old_value',
      '```',
      '```sql',
      'SELECT unchanged',
      '```',
      'After'
    ].join('\r\n');

    expect(updateSqlBlockSource(source, 1, 3, 'SELECT old_value', 'SELECT new_value\nFROM reports')).toBe([
      'Before',
      '```sql group=reports env=qa',
      'SELECT new_value',
      'FROM reports',
      '```',
      '```sql',
      'SELECT unchanged',
      '```',
      'After'
    ].join('\r\n'));
  });

  it('rejects a stale source block instead of overwriting newer note content', () => {
    const source = '```sql\nSELECT changed\n```';
    expect(() => updateSqlBlockSource(source, 0, 2, 'SELECT old', 'SELECT new'))
      .toThrow('The SQL block changed in the note.');
  });
});
