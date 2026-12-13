export type StoredResult = {
  columns: string[];
  rows: unknown[][];
};

export class StoredResultCache {
  private readonly notes = new Map<string, Map<string, StoredResult>>();

  get(notePath: string, name: string): StoredResult | undefined {
    return this.notes.get(notePath)?.get(name);
  }

  set(notePath: string, name: string, result: StoredResult): void {
    let entries = this.notes.get(notePath);
    if (!entries) {
      entries = new Map<string, StoredResult>();
      this.notes.set(notePath, entries);
    }
    entries.set(name, {
      columns: [...result.columns],
      rows: result.rows.map((row) => [...row])
    });
  }

  clearNote(notePath: string): void {
    this.notes.delete(notePath);
  }

  clear(): void {
    this.notes.clear();
  }

  notePaths(): string[] {
    return [...this.notes.keys()];
  }
}
