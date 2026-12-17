import { App, MarkdownPostProcessorContext, MarkdownView, Menu, Modal, Notice, normalizePath, Plugin, PluginSettingTab, setIcon, Setting } from 'obsidian';
import type { SettingDefinition, SettingDefinitionItem } from 'obsidian';
import mssql from 'mssql';
import { compileMongoSql } from './compiler/mongodb-compiler';
import { prepareMssqlQuery } from './compiler/mssql-query';
import { CredentialVault } from './connections/credential-vault';
import { buildMssqlAuthenticationConfig } from './connections/mssql-authentication';
import { createMongoClient } from './connections/mongodb-client';
import { attachMongoDiagnostics } from './connections/mongodb-diagnostics';
import { DEFAULT_ENVIRONMENT, DEFAULT_ENVIRONMENT_COLOR, findConnectionByGroupEnvironment, findConnectionByName, getConnectionDisplayName, getGroupEnvironments, isValidEnvironmentColor, parseGroupedConnectionName } from './connections/grouping';
import { resolveMongoUriCredentials, validateMongoConnectionUri, type MongoUriCredentials } from './connections/mongodb-uri';
import { redactDebugText, summarizeConnectionForDebug, summarizeMongoConnectionForDebug, summarizeResultForDebug } from './debug-logging';
import { formatResultForCopy, getResultCellText, getResultColumns, sortResultRows, toCsv, toCsvRow, type CopyResultFormat, type ResultSort } from './results';
import { parseSqlStoreOptions } from './sql-store-options';
import { updateSqlBlockSource } from './sql-block-source';
import { mergeSqlBlockOptions, parseSqlBlockOptions } from './sql-block-options';
import { StoredResultCache } from './stored-result-cache';
import { findMissingStoredResults, scanStoredResultReferences } from './stored-result-references';
import { rewriteMssqlStoredResults } from './stored-result-rewriter';
import { DEFAULT_SETTINGS, DatabaseConnection, MssqlAuthenticationType, PluginSettings } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ConnectionPrefill = { name: string; database?: string; group?: string; environment?: string };
type ConnectionIdentity = Pick<DatabaseConnection, 'name' | 'group' | 'environment' | 'environmentColor'>;
type DebugQueryContext = {
  connection: Record<string, unknown>;
  query: string;
  database?: string;
  collection?: string;
  secrets: string[];
};
type DebugEventLogger = (event: Record<string, unknown>, secrets?: readonly string[]) => Promise<void>;
const MSSQL_AUTHENTICATION_OPTIONS: { value: MssqlAuthenticationType; label: string }[] = [
  { value: 'sql', label: 'SQL Server login' },
  { value: 'windows-ntlm', label: 'Windows login (NTLM)' },
  { value: 'entra-default', label: 'Microsoft Entra ID (default credentials)' },
  { value: 'entra-service-principal', label: 'Microsoft Entra ID (service principal)' },
  { value: 'entra-access-token', label: 'Microsoft Entra ID (access token)' },
  { value: 'entra-username-password', label: 'Microsoft Entra ID (username and password)' }
];

function isMssqlAuthenticationType(value: string): value is MssqlAuthenticationType {
  return MSSQL_AUTHENTICATION_OPTIONS.some((option) => option.value === value);
}

function addConnectionIdentitySettings(
  contentEl: HTMLElement,
  initial: ConnectionIdentity
): () => ConnectionIdentity {
  let nameInput: HTMLInputElement | undefined;
  let groupInput: HTMLInputElement | undefined;
  let environmentInput: HTMLInputElement | undefined;
  let colorInput: HTMLInputElement | undefined;
  let standaloneName = initial.name;

  new Setting(contentEl).setName('Connection name').addText((text) => {
    nameInput = text.inputEl;
    text.setPlaceholder('reporting').setValue(initial.name);
  });
  new Setting(contentEl).setName('Group (optional)').setDesc('Leave blank for a standalone connection.')
    .addText((text) => { groupInput = text.inputEl; text.setValue(initial.group ?? ''); });
  new Setting(contentEl).setName('Environment').setDesc('Used with a group; defaults to "default".')
    .addText((text) => { environmentInput = text.inputEl; text.setValue(initial.environment ?? DEFAULT_ENVIRONMENT); });
  new Setting(contentEl).setName('Environment color').setDesc('Color shown for this environment in SQL blocks.')
    .addText((text) => {
      colorInput = text.inputEl;
      colorInput.type = 'color';
      text.setValue(isValidEnvironmentColor(initial.environmentColor ?? '') ? initial.environmentColor! : DEFAULT_ENVIRONMENT_COLOR);
    });

  const updateName = () => {
    if (!nameInput || !groupInput || !environmentInput) return;
    const group = groupInput.value.trim();
    const environment = environmentInput.value.trim() || DEFAULT_ENVIRONMENT;
    nameInput.disabled = !!group;
    nameInput.value = group ? `${group}:${environment}` : standaloneName;
  };
  const nameInputElement = nameInput;
  nameInputElement?.addEventListener('input', () => {
    if (nameInputElement && !nameInputElement.disabled) standaloneName = nameInputElement.value.trim();
  });
  groupInput?.addEventListener('input', updateName);
  environmentInput?.addEventListener('input', updateName);
  updateName();

  return () => {
    if (!nameInput || !groupInput || !environmentInput || !colorInput) {
      throw new Error('Connection identity fields could not be initialized.');
    }
    const group = groupInput.value.trim();
    const environment = environmentInput.value.trim() || DEFAULT_ENVIRONMENT;
    return {
      name: group ? `${group}:${environment}` : standaloneName.trim(),
      group: group || undefined,
      environment: group ? environment : undefined,
      environmentColor: group && isValidEnvironmentColor(colorInput.value) ? colorInput.value : undefined
    };
  };
}

function getConnectionGroupLabel(connection: DatabaseConnection): string | undefined {
  return connection.group ? `${connection.group} · ${connection.environment || DEFAULT_ENVIRONMENT}` : undefined;
}

export default class SqlRunnerPlugin extends Plugin {
  settings: PluginSettings = DEFAULT_SETTINGS;
  private secrets = new Map<string, string>();
  private storedResults = new StoredResultCache();
  private credentialVault = new CredentialVault();
  private debugLogWriteQueue: Promise<void> = Promise.resolve();

  appendDebugLog(entry: string): Promise<void> {
    if (!this.settings.debug) return Promise.resolve();
    const pluginDirectory = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const logPath = normalizePath(`${pluginDirectory}/debug.log`);
    const adapter = this.app.vault.adapter;
    const write = async () => {
      const previous = await adapter.exists(logPath) ? await adapter.read(logPath) : '';
      const timestampedEntry = `--- ${new Date().toISOString()} ---\n${entry}`;
      let contents = `${previous}${previous && !previous.endsWith('\n') ? '\n' : ''}${timestampedEntry}\n`;
      const maxCharacters = 256 * 1024;
      if (contents.length > maxCharacters) {
        const nextEntry = contents.indexOf('\n--- ', contents.length - maxCharacters);
        contents = nextEntry >= 0 ? contents.slice(nextEntry + 1) : contents.slice(-maxCharacters);
      }
      await adapter.write(logPath, contents);
    };
    const pendingWrite = this.debugLogWriteQueue.then(write);
    this.debugLogWriteQueue = pendingWrite.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[Inline SQL] Could not write debug log to ${logPath}: ${message}`);
    });
    return this.debugLogWriteQueue;
  }

  async logDebugEvent(event: Record<string, unknown>, secrets: readonly string[] = []) {
    if (!this.settings.debug) return;
    const serialized = JSON.stringify(event, null, 2);
    await this.appendDebugLog(redactDebugText(serialized, secrets));
  }

  async onload() {
    const storedSettings: unknown = await this.loadData();
    this.settings = { ...DEFAULT_SETTINGS, ...(isRecord(storedSettings) ? storedSettings : {}) };
    if (!Array.isArray(this.settings.connections)) this.settings.connections = [];
    if (typeof this.settings.debug !== 'boolean') this.settings.debug = false;
    if (!this.settings.encryptedCredentials || typeof this.settings.encryptedCredentials !== 'object') this.settings.encryptedCredentials = {};
    let migratedCredentials = false;
    for (const connection of this.settings.connections) {
      if (!connection || connection.type !== 'mongodb' || typeof connection.uri !== 'string') continue;
      const embedded = connection.uri.match(/^(mongodb(?:\+srv)?:\/\/)([^/@]+)@/i);
      if (embedded) {
        const separator = embedded[2].indexOf(':');
        const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
        connection.username ||= decode(separator < 0 ? embedded[2] : embedded[2].slice(0, separator));
        if (separator >= 0 && !this.secrets.has(connection.id)) this.secrets.set(connection.id, decode(embedded[2].slice(separator + 1)));
        connection.uri = connection.uri.replace(embedded[0], `${embedded[1]}`);
        migratedCredentials = true;
      }
    }
    if (migratedCredentials) await this.saveSettings();
    this.addSettingTab(new ConnectionSettingsTab(this.app, this));
    this.registerMarkdownCodeBlockProcessor('sql', (source, el, ctx) => this.renderSqlBlock(source, el, ctx));
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      const openPaths = new Set(this.app.workspace.getLeavesOfType('markdown')
        .map((leaf) => leaf.view instanceof MarkdownView ? leaf.view.file?.path : undefined)
        .filter((path): path is string => !!path));
      for (const notePath of this.storedResults.notePaths()) {
        if (!openPaths.has(notePath)) this.storedResults.clearNote(notePath);
      }
    }));
    this.registerEvent(this.app.vault.on('delete', (file) => this.storedResults.clearNote(file.path)));
    this.registerEvent(this.app.vault.on('rename', (_file, oldPath) => this.storedResults.clearNote(oldPath)));
    this.addCommand({ id: 'clear-session-credentials', name: 'Lock password vault and clear session credentials', callback: () => { this.lockCredentialVault(); new Notice('Password vault locked.'); } });
  }
  onunload() { this.storedResults.clear(); }
  async saveSettings() { await this.saveData(this.settings); }
  private ensureUniqueConnectionName(connection: DatabaseConnection, exceptId?: string) {
    const name = getConnectionDisplayName(connection);
    if (this.settings.connections.some((item) => item.id !== exceptId && getConnectionDisplayName(item) === name)) {
      throw new Error(`A connection named "${name}" already exists.`);
    }
  }
  async addConnection(connection: DatabaseConnection, password: string) {
    this.ensureUniqueConnectionName(connection);
    await this.saveSecret(connection.id, password);
    this.settings.connections.push(connection);
    await this.saveSettings();
  }
  async updateConnection(connection: DatabaseConnection, password: string) {
    this.ensureUniqueConnectionName(connection, connection.id);
    const index = this.settings.connections.findIndex((item) => item.id === connection.id);
    if (index < 0) throw new Error('The connection being edited no longer exists.');
    await this.saveSecret(connection.id, password);
    this.settings.connections[index] = connection;
    await this.saveSettings();
  }
  private openAddConnectionForm(name: string, database?: string, group?: string, environment?: string) {
    const prefill: ConnectionPrefill = { name, database, group, environment };
    const onSubmit = (connection: DatabaseConnection, password: string) => this.addConnection(connection, password);
    const logEvent: DebugEventLogger = (event, secrets) => this.logDebugEvent(event, secrets);
    new ConnectionTypeModal(this.app, (type) => {
      if (type === 'mssql') new SqlServerConnectionModal(this.app, onSubmit, logEvent, undefined, '', prefill).open();
      else new AddConnectionModal(this.app, onSubmit, logEvent, (entry) => this.appendDebugLog(entry), () => this.settings.debug === true, undefined, '', prefill).open();
    }, prefill).open();
  }
  get hasCredentialVault() { return !!this.settings.credentialVault; }
  get isCredentialVaultUnlocked() { return this.credentialVault.unlocked; }
  lockCredentialVault() { this.credentialVault.lock(); this.secrets.clear(); }

  async setupCredentialVault(masterPassword: string) {
    const metadata = await this.credentialVault.create(masterPassword);
    const encryptedCredentials = { ...(this.settings.encryptedCredentials ?? {}) };
    for (const [id, password] of this.secrets) if (password) encryptedCredentials[id] = await this.credentialVault.encrypt(password);
    this.settings.credentialVault = metadata;
    this.settings.encryptedCredentials = encryptedCredentials;
    this.secrets.clear();
    await this.saveSettings();
  }

  async unlockCredentialVault(masterPassword: string) {
    if (!this.settings.credentialVault) throw new Error('No password vault has been set up.');
    await this.credentialVault.unlock(masterPassword, this.settings.credentialVault);
    let migrated = false;
    for (const [id, password] of this.secrets) {
      if (password && !this.settings.encryptedCredentials?.[id]) {
        this.settings.encryptedCredentials ??= {};
        this.settings.encryptedCredentials[id] = await this.credentialVault.encrypt(password);
        migrated = true;
      }
    }
    this.secrets.clear();
    if (migrated) await this.saveSettings();
  }

  async getSecret(id: string): Promise<string> {
    const encrypted = this.settings.encryptedCredentials?.[id];
    if (this.settings.credentialVault && !this.credentialVault.unlocked && (encrypted || this.secrets.has(id))) {
      throw new Error('Unlock the password vault in plugin settings to use saved database passwords.');
    }
    if (encrypted) return this.credentialVault.decrypt(encrypted);
    return this.secrets.get(id) ?? '';
  }

  needsCredentialVaultUnlock(id: string): boolean {
    return !!this.settings.credentialVault &&
      !this.credentialVault.unlocked &&
      (!!this.settings.encryptedCredentials?.[id] || this.secrets.has(id));
  }

  async saveSecret(id: string, password: string) {
    if (!password) {
      delete this.settings.encryptedCredentials?.[id];
      this.secrets.delete(id);
      await this.saveSettings();
      return;
    }
    if (!this.settings.credentialVault) throw new Error('Set a master password in plugin settings before saving database credentials.');
    if (!this.credentialVault.unlocked) throw new Error('Unlock the password vault in plugin settings before saving database credentials.');
    const encrypted = await this.credentialVault.encrypt(password);
    this.settings.encryptedCredentials ??= {};
    this.settings.encryptedCredentials[id] = encrypted;
    this.secrets.delete(id);
    await this.saveSettings();
  }

  async deleteSecret(id: string) {
    delete this.settings.encryptedCredentials?.[id];
    this.secrets.delete(id);
    await this.saveSettings();
  }

  private renderSqlBlock(sql: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
    const blockSection = ctx.getSectionInfo(el);
    const info = blockSection?.text ?? '';
    const fence = info.match(/^```sql\s*(.*)$/m)?.[1] ?? '';
    const blockAttrs = parseSqlBlockOptions(fence);
    const storeOptions = parseSqlStoreOptions(fence);
    if (storeOptions.invalidStoreName !== undefined) {
      new Notice('Invalid SQL result store name. Use store= followed by a letter or underscore, then letters, numbers, or underscores.');
    }
    const frontmatter = this.app.metadataCache.getCache(ctx.sourcePath)?.frontmatter;
    const attrs = mergeSqlBlockOptions(blockAttrs, frontmatter);
    const allowed = new Set(['connection', 'group', 'env', 'db', 'id', 'result', 'timeout', 'maxRows', 'store', 'refresh']);
    const unknown = Object.keys(blockAttrs).filter((key) => !allowed.has(key));
    let currentSql = sql;
    const initialDirectName = attrs.connection ?? this.settings.defaultConnection;
    const initialDirectConnection = typeof initialDirectName === 'string'
      ? findConnectionByName(this.settings.connections, initialDirectName.trim())
      : undefined;
    const inferredScope = initialDirectConnection?.group
      ? { group: initialDirectConnection.group, environment: initialDirectConnection.environment || DEFAULT_ENVIRONMENT }
      : typeof initialDirectName === 'string'
        ? parseGroupedConnectionName(this.settings.connections, initialDirectName.trim())
        : undefined;
    const hasBlockConnection = !!blockAttrs.connection?.trim();
    const hasBlockGroup = !!blockAttrs.group?.trim();
    const useDirectConnection = hasBlockConnection || (!!attrs.connection?.trim() && !hasBlockGroup);
    const hasGroupAttribute = !useDirectConnection && !!attrs.group?.trim();
    let activeGroup = useDirectConnection
      ? inferredScope?.group
      : attrs.group?.trim() || inferredScope?.group;
    let activeEnvironment = hasBlockConnection
      ? inferredScope?.environment || DEFAULT_ENVIRONMENT
      : attrs.env?.trim() || (useDirectConnection
        ? inferredScope?.environment || DEFAULT_ENVIRONMENT
        : hasGroupAttribute ? DEFAULT_ENVIRONMENT : inferredScope?.environment || DEFAULT_ENVIRONMENT);
    const groupHeader = activeGroup ? el.createDiv({ cls: 'sql-runner-group-header' }) : undefined;
    const sourceBlock = el.createDiv({ cls: 'sql-runner-source-container' });
    const editorInput = sourceBlock.createEl('textarea', {
      cls: 'sql-runner-source',
      attr: { 'aria-label': 'SQL query', spellcheck: 'false' }
    });
    editorInput.value = currentSql;

    const bar = el.createDiv({ cls: 'sql-runner-controls' });
    const leftControls = bar.createDiv({ cls: 'sql-runner-controls-start' });
    const rightControls = bar.createDiv({ cls: 'sql-runner-controls-end' });
    const environmentSelect = activeGroup ? leftControls.createEl('select', { cls: 'sql-runner-environment-select', attr: { 'aria-label': 'Environment' } }) : undefined;
    if (activeGroup && environmentSelect) {
      const environments = getGroupEnvironments(this.settings.connections, activeGroup);
      if (!environments.includes(activeEnvironment)) environments.unshift(activeEnvironment);
      for (const environment of environments) environmentSelect.createEl('option', { value: environment, text: environment });
      environmentSelect.value = activeEnvironment;
    }
    const run = rightControls.createEl('button', { cls: 'sql-runner-run', attr: { 'aria-label': 'Run query', title: 'Run query' } });
    setIcon(run, 'play');
    const output = el.createDiv({ cls: 'sql-runner-result' });
    const footer = el.createDiv({ cls: 'sql-runner-footer' });
    const footerDetails = footer.createDiv({ cls: 'sql-runner-footer-details' });
    const status = footerDetails.createSpan({ cls: 'sql-runner-status', text: unknown.length ? `Unknown options: ${unknown.join(', ')}` : 'Not run' });
    const resultSummary = footerDetails.createSpan({ cls: 'sql-runner-result-summary' });
    const storeSummary = footerDetails.createSpan({ cls: 'sql-runner-store-summary' });
    const footerActions = footer.createDiv({ cls: 'sql-runner-footer-actions' });
    const viewControl = footerActions.createDiv({ cls: 'sql-runner-footer-control' });
    viewControl.createEl('span', { text: 'View' });
    const viewSelect = viewControl.createEl('select', { cls: 'sql-runner-viewer', attr: { 'aria-label': 'Result view' } });
    viewSelect.createEl('option', { value: 'table', text: 'TABLE' });
    viewSelect.createEl('option', { value: 'json', text: 'JSON' });
    viewControl.hidden = true;
    const copyControls = footerActions.createDiv({ cls: 'sql-runner-copy-controls' });
    const copyFormat = copyControls.createEl('select', { attr: { 'aria-label': 'Copy format' } });
    for (const [value, label] of [
      ['tsv', 'TSV'],
      ['json', 'JSON'],
      ['text', 'TEXT'],
      ['markdown', 'TABLE (Markdown)']
    ]) {
      copyFormat.createEl('option', { value, text: label });
    }
    const withHeaderLabel = copyControls.createEl('label', { cls: 'sql-runner-copy-header' });
    const withHeader = withHeaderLabel.createEl('input', { attr: { type: 'checkbox' } });
    withHeader.checked = true;
    withHeaderLabel.createSpan({ text: 'With Header' });
    const copyResult = copyControls.createEl('button', { text: 'Copy' });
    copyControls.hidden = true;
    let currentRows: Record<string, unknown>[] | undefined;
    let currentSort: ResultSort | undefined;
    let saveTimer: number | undefined;
    let saveQueue: Promise<void> = Promise.resolve();
    let savedLineDelta = 0;
    const updateEnvironmentDisplay = () => {
      if (!activeGroup || !groupHeader) return;
      groupHeader.setText(`${activeGroup} · ${activeEnvironment}`);
      const connection = findConnectionByGroupEnvironment(this.settings.connections, activeGroup, activeEnvironment);
      const color = connection?.environmentColor;
      groupHeader.style.backgroundColor = isValidEnvironmentColor(color ?? '') ? color! : DEFAULT_ENVIRONMENT_COLOR;
    };
    const requestedConnectionName = () => {
      if (attrs.connection && !activeGroup) return attrs.connection.trim();
      if (activeGroup) return `${activeGroup}:${activeEnvironment}`;
      return typeof initialDirectName === 'string' ? initialDirectName.trim() : undefined;
    };
    const renderCurrentResult = () => {
      if (!currentRows) return;
      const columns = getResultColumns(currentRows);
      viewControl.hidden = false;
      copyControls.hidden = false;
      copyResult.disabled = columns.length === 0;
      withHeader.disabled = columns.length === 0 || (copyFormat.value !== 'tsv' && copyFormat.value !== 'text');
      renderResultView(output, currentRows, viewSelect.value === 'json' ? 'json' : 'table', currentSort, (nextSort) => {
        currentSort = nextSort;
        renderCurrentResult();
      });
    };
    const persistSqlEdit = (): Promise<void> => {
      const nextSql = editorInput.value;
      if (nextSql === currentSql) return saveQueue;
      saveQueue = saveQueue.then(async () => {
        if (nextSql === currentSql) return;
        status.setText('Saving SQL to note…');
        const file = this.app.vault.getFileByPath(ctx.sourcePath);
        if (!blockSection || !file) throw new Error('Could not locate the note source for this SQL block.');
        const lineDelta = (nextSql.match(/\r\n|\r|\n/g) ?? []).length - (currentSql.match(/\r\n|\r|\n/g) ?? []).length;
        await this.app.vault.process(file, (source) =>
          updateSqlBlockSource(source, blockSection.lineStart, blockSection.lineEnd + savedLineDelta, currentSql, nextSql)
        );
        savedLineDelta += lineDelta;
        currentSql = nextSql;
        status.setText(editorInput.value === nextSql ? 'SQL saved automatically.' : 'Saving SQL…');
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        status.setText(`Could not auto-save SQL: ${message}`);
      });
      return saveQueue;
    };
    const flushSqlSave = async (): Promise<boolean> => {
      if (saveTimer !== undefined) {
        window.clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      await persistSqlEdit();
      return editorInput.value === currentSql;
    };
    editorInput.addEventListener('input', () => {
      currentRows = undefined;
      currentSort = undefined;
      output.empty();
      resultSummary.empty();
      storeSummary.empty();
      viewControl.hidden = true;
      copyControls.hidden = true;
      status.setText('Unsaved SQL changes…');
      if (saveTimer !== undefined) window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => {
        saveTimer = undefined;
        void persistSqlEdit();
      }, 400);
    });
    editorInput.addEventListener('blur', () => { void flushSqlSave(); });
    updateEnvironmentDisplay();
    environmentSelect?.addEventListener('change', () => {
      if (run.disabled) return;
      activeEnvironment = environmentSelect.value;
      updateEnvironmentDisplay();
      currentRows = undefined;
      output.empty();
      resultSummary.empty();
      storeSummary.empty();
      viewControl.hidden = true;
      copyControls.hidden = true;
      status.setText(`Selected ${activeGroup}:${activeEnvironment}. Click Run query to load results.`);
    });
    viewSelect.addEventListener('change', renderCurrentResult);
    copyFormat.addEventListener('change', () => {
      withHeader.disabled = !currentRows || getResultColumns(currentRows).length === 0 ||
        (copyFormat.value !== 'tsv' && copyFormat.value !== 'text');
    });
    copyResult.addEventListener('click', () => {
      if (!currentRows) return;
      const columns = getResultColumns(currentRows);
      const format = copyFormat.value;
      if (format !== 'tsv' && format !== 'json' && format !== 'text' && format !== 'markdown') return;
      const rows = sortResultRows(currentRows, currentSort);
      void copyResultText(formatResultForCopy(rows, columns, format, withHeader.checked), 'Result');
    });
    run.addEventListener('click', () => { void executeQuery(); });
    const executeQuery = async () => {
      run.disabled = true;
      editorInput.disabled = true;
      if (environmentSelect) environmentSelect.disabled = true;
      let sqlWasSaved = await flushSqlSave();
      if (!sqlWasSaved) sqlWasSaved = await flushSqlSave();
      if (!sqlWasSaved) {
        const saveMessage = status.textContent || 'The SQL changes could not be saved.';
        status.setText('Query not run because the SQL changes were not saved.');
        output.empty();
        output.createEl('div', { cls: 'sql-runner-error', text: saveMessage });
        run.disabled = false;
        editorInput.disabled = false;
        if (environmentSelect) environmentSelect.disabled = false;
        return;
      }
      const queryToRun = editorInput.value;
      const references = scanStoredResultReferences(queryToRun);
      const storedResults = new Map<string, { columns: string[]; rows: unknown[][] }>();
      for (const reference of references) {
        const result = this.storedResults.get(ctx.sourcePath, reference.name);
        if (result) storedResults.set(reference.name, result);
      }
      let databaseName: string | undefined;
      let dispatchedSql: string | undefined;
      let debugQueryContext: DebugQueryContext | undefined;
      output.empty(); currentRows = undefined; resultSummary.empty(); storeSummary.empty(); viewControl.hidden = true; copyControls.hidden = true; status.setText('Running…');
      try {
        const missingResults = findMissingStoredResults(references, (name) => storedResults.has(name));
        if (missingResults.length) {
          throw new Error(`Stored result ${missingResults.map((name) => `@${name}`).join(', ')} is unavailable. Run the block that defines it first.`);
        }
        const connectionName = requestedConnectionName();
        if (!connectionName)         throw new Error('Choose a connection using connection= or group=, or set sqlConnection/sqlGroup in the note frontmatter.');
        const matchingConnections = activeGroup
          ? this.settings.connections.filter((item) => item.group === activeGroup && (item.environment || DEFAULT_ENVIRONMENT) === activeEnvironment)
          : this.settings.connections.filter((item) => item.name === connectionName);
        const matchingConnection = activeGroup
          ? findConnectionByGroupEnvironment(this.settings.connections, activeGroup, activeEnvironment)
          : findConnectionByName(this.settings.connections, connectionName);
        const connection = matchingConnection?.enabled ? matchingConnection : undefined;
        if (!connection && matchingConnections.length) throw new Error(`Connection "${connectionName}" is disabled. Enable it in plugin settings.`);
        if (!connection) {
          this.openAddConnectionForm(connectionName, attrs.db, activeGroup, activeEnvironment);
          status.setText(`Connection "${connectionName}" is not configured. Add it, then run this query again.`);
          return;
        }
        if (!connection.readOnly) throw new Error('This connection is not marked read-only.');
        const requestedMaxRows = Number(attrs.maxRows);
        const maxRows = Number.isFinite(requestedMaxRows) && requestedMaxRows > 0
          ? Math.min(Math.floor(requestedMaxRows), 5000)
          : Math.min(connection.maxRows || 500, 5000);

        if (this.needsCredentialVaultUnlock(connection.id)) {
          status.setText('Unlock the password vault to run this query.');
          new PasswordVaultModal(this.app, this, false, () => { void executeQuery(); }).open();
          return;
        }

        if (connection.type === 'mssql') {
          databaseName = attrs.db || connection.database;
          if (!databaseName) throw new Error('Specify the SQL Server database with db= or sqlDb in note frontmatter, or set a default database for the connection.');
          if (!connection.server) throw new Error('This SQL Server connection has no server configured. Edit the connection in plugin settings.');
          dispatchedSql = prepareMssqlQuery(rewriteMssqlStoredResults(queryToRun, storedResults), maxRows);
          const credential = await this.getSecret(connection.id);
          const authenticationConfig = buildMssqlAuthenticationConfig(connection, credential);
          debugQueryContext = {
            connection: summarizeConnectionForDebug(connection, databaseName),
            query: queryToRun,
            database: databaseName,
            secrets: [connection.username ?? '', connection.domain ?? '', connection.clientId ?? '', connection.tenantId ?? '', credential]
          };
          await this.logDebugEvent({
            event: 'query-started',
            connection: debugQueryContext.connection,
            database: debugQueryContext.database,
            query: debugQueryContext.query
          }, debugQueryContext.secrets);
          const timeoutMs = (Number(attrs.timeout) || connection.queryTimeout || 30) * 1000;
          const pool = new mssql.ConnectionPool({
            server: connection.server,
            port: connection.port || 1433,
            database: databaseName,
            ...authenticationConfig,
            connectionTimeout: (connection.connectionTimeout || 10) * 1000,
            requestTimeout: timeoutMs,
            options: {
              encrypt: connection.encrypt ?? true,
              trustServerCertificate: connection.trustServerCertificate ?? false,
              appName: 'Inline SQL Runner'
            },
            pool: { max: 3, min: 0, idleTimeoutMillis: 30000 }
          });
          const queryStarted = performance.now();
          try {
            await pool.connect();
            const result = await pool.request().query(dispatchedSql);
            const docs = result.recordset ?? [];
            const resultColumns = result.recordset ? Object.keys(result.recordset.columns ?? {}) : [];
            await this.logDebugEvent({
              event: 'query-result',
              connection: debugQueryContext.connection,
              database: debugQueryContext.database,
              query: debugQueryContext.query,
              ...summarizeResultForDebug(docs)
            }, debugQueryContext.secrets);
            const durationMs = performance.now() - queryStarted;
            status.setText('Query completed.');
            resultSummary.setText(`${docs.length} rows · ${Math.round(durationMs)} ms`);
            currentRows = docs;
            this.storeQueryResult(ctx.sourcePath, storeOptions.storeName, docs, resultColumns);
            storeSummary.setText(storeOptions.storeName ? `Stored as @${storeOptions.storeName}` : '');
            renderCurrentResult();
          } finally { await pool.close().catch(() => {}); }
          return;
        }

        if (!connection.uri) throw new Error('This MongoDB connection has no URI configured. Edit the connection in plugin settings.');
        const compiled = compileMongoSql(queryToRun, maxRows, storedResults);
        const credential = await this.getSecret(connection.id);
        const mongoCredentials = resolveMongoUriCredentials(connection.uri, connection.username, credential);
        validateMongoConnectionUri(mongoCredentials.uri);
        const hasMongoAuth = mongoCredentials.username !== undefined || mongoCredentials.password !== undefined;
        const client = createMongoClient(mongoCredentials.uri, {
          appName: 'Inline SQL Runner', serverSelectionTimeoutMS: (connection.connectionTimeout ?? 10) * 1000,
          maxPoolSize: 3, tls: connection.tls, serverMonitoringMode: 'poll',
          ...(hasMongoAuth ? { auth: { username: mongoCredentials.username ?? '', password: mongoCredentials.password ?? '' } } : {})
        });
        const diagnostics = this.settings.debug
          ? attachMongoDiagnostics(client, 'query', (entry) => this.appendDebugLog(entry))
          : undefined;
        const start = performance.now();
        try {
          databaseName = attrs.db || connection.database;
          if (!databaseName) throw new Error('Specify a database with db= or sqlDb in note frontmatter, or set a default database for the connection.');
          debugQueryContext = {
            connection: summarizeConnectionForDebug(connection, databaseName),
            query: queryToRun,
            database: databaseName,
            collection: compiled.collection,
            secrets: [connection.uri, mongoCredentials.username ?? '', mongoCredentials.password ?? '', credential]
          };
          await this.logDebugEvent({
            event: 'query-started',
            connection: debugQueryContext.connection,
            database: debugQueryContext.database,
            collection: debugQueryContext.collection,
            query: debugQueryContext.query
          }, debugQueryContext.secrets);
          const maxTimeMS = (Number(attrs.timeout) || connection.queryTimeout || 30) * 1000;
          const aggregateOptions = { maxTimeMS, allowDiskUse: false };
          const docs = compiled.initialDocuments
            ? await client.db(databaseName).aggregate([{ $documents: compiled.initialDocuments }, ...compiled.pipeline], aggregateOptions).toArray()
            : await client.db(databaseName).collection(compiled.collection).aggregate(compiled.pipeline, aggregateOptions).toArray();
          await this.logDebugEvent({
            event: 'query-result',
            connection: debugQueryContext.connection,
            database: debugQueryContext.database,
            collection: debugQueryContext.collection,
            query: debugQueryContext.query,
            ...summarizeResultForDebug(docs)
          }, debugQueryContext.secrets);
          const durationMs = performance.now() - start;
          status.setText('Query completed.');
          resultSummary.setText(`${docs.length} rows · ${Math.round(durationMs)} ms`);
          currentRows = docs;
          this.storeQueryResult(ctx.sourcePath, storeOptions.storeName, docs, compiled.columns);
          storeSummary.setText(storeOptions.storeName ? `Stored as @${storeOptions.storeName}` : '');
          renderCurrentResult();
        } catch (error) {
          if (diagnostics) await diagnostics.logFailure(error, debugQueryContext?.secrets ?? []);
          throw error;
        } finally { await client.close(); }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (debugQueryContext) {
          await this.logDebugEvent({
            event: 'query-failed',
            connection: debugQueryContext.connection,
            database: debugQueryContext.database,
            collection: debugQueryContext.collection,
            query: debugQueryContext.query,
            error: message
          }, debugQueryContext.secrets);
        }
        status.setText('Query failed');
        output.createEl('div', { cls: 'sql-runner-error', text: message });
        resultSummary.empty();
      }
      finally {
        run.disabled = false;
        editorInput.disabled = false;
        if (environmentSelect) environmentSelect.disabled = false;
      }
    };
  }
  private storeQueryResult(notePath: string, name: string | undefined, rows: Record<string, unknown>[], fallbackColumns: string[] = []): void {
    if (!name) return;
    const columns = rows.length ? getResultColumns(rows) : fallbackColumns;
    this.storedResults.set(notePath, name, {
      columns,
      rows: rows.map((row) => columns.map((column) => row[column]))
    });
  }
}

async function copyResultText(text: string, label: string): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
    await navigator.clipboard.writeText(text);
    new Notice(`${label} copied.`);
  } catch (error) {
    new Notice(`Could not copy ${label.toLowerCase()}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function showCopyMenu(event: MouseEvent, actions: Array<{ title: string; text: string }>): void {
  event.preventDefault();
  const menu = new Menu();
  for (const action of actions) {
    menu.addItem((item) => item.setTitle(action.title).setIcon('copy').onClick(() => { void copyResultText(action.text, action.title); }));
  }
  menu.showAtMouseEvent(event);
}

function renderResultView(
  container: HTMLElement,
  rows: Record<string, unknown>[],
  viewer: 'table' | 'json',
  sort: ResultSort | undefined,
  onSortChange: (sort: ResultSort | undefined) => void
): void {
  container.empty();
  const columns = getResultColumns(rows);
  const sortedRows = sortResultRows(rows, sort);
  if (viewer === 'json') {
    container.createEl('pre', { cls: 'sql-runner-json', text: JSON.stringify(sortedRows, null, 2) });
    return;
  }
  if (!rows.length) {
    container.createEl('p', { text: 'No rows returned.' });
    return;
  }
  const table = container.createEl('table', { cls: 'sql-runner-table' });
  const head = table.createEl('thead').createEl('tr');
  for (const column of columns) {
    const th = head.createEl('th');
    const direction = sort?.column === column ? sort.direction : undefined;
    const sortButton = th.createEl('button', { text: `${column}${direction === 'asc' ? ' ▲' : direction === 'desc' ? ' ▼' : ''}` });
    sortButton.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none');
    sortButton.addEventListener('click', () => {
      const next = sort?.column !== column
        ? { column, direction: 'asc' as const }
        : sort.direction === 'asc'
          ? { column, direction: 'desc' as const }
          : undefined;
      onSortChange(next);
    });
  }
  const body = table.createEl('tbody');
  for (const row of sortedRows) {
    const tr = body.createEl('tr');
    tr.addEventListener('contextmenu', (event) => {
      showCopyMenu(event, [{ title: 'Copy row with header', text: toCsv([row], columns) }]);
    });
    for (const column of columns) {
      const td = tr.createEl('td', { text: getResultCellText(row[column]) });
      td.addEventListener('contextmenu', (event) => {
        event.stopPropagation();
        const value = row[column];
        showCopyMenu(event, [
          { title: 'Copy cell with header', text: `${toCsvRow([column])}\r\n${toCsvRow([value])}` },
          { title: 'Copy cell without header', text: toCsvRow([value]) }
        ]);
      });
    }
  }
}

class ConnectionSettingsTab extends PluginSettingTab {
  constructor(app: App, private plugin: SqlRunnerPlugin) { super(app, plugin); }
  getSettingDefinitions(): SettingDefinitionItem[] {
    const vaultDescription = !this.plugin.hasCredentialVault
      ? 'Not configured. Set a master password to save encrypted database credentials.'
      : this.plugin.isCredentialVaultUnlocked
        ? 'Unlocked for this Obsidian session.'
        : 'Locked. Unlock it to use or edit saved credentials.';
    const connectionItems: SettingDefinition[] = this.plugin.settings.connections.map((connection) => ({
      name: getConnectionDisplayName(connection),
      desc: `${connection.type === 'mssql' ? 'SQL Server' : 'MongoDB'} connection.${getConnectionGroupLabel(connection) ? ` Group ${getConnectionGroupLabel(connection)}.` : ''}`,
      render: (setting) => {
        if (connection.group) {
          const color = isValidEnvironmentColor(connection.environmentColor ?? '') ? connection.environmentColor! : DEFAULT_ENVIRONMENT_COLOR;
          const badge = setting.controlEl.createSpan({ cls: 'sql-runner-environment-badge', text: connection.environment || DEFAULT_ENVIRONMENT });
          badge.style.backgroundColor = color;
        }
        setting.addButton((button) => button.setButtonText('Edit').onClick(() => { void this.editConnection(connection); }));
        setting.addButton((button) => button.setButtonText('Delete').setDestructive().onClick(() => { void this.deleteConnection(connection); }));
      }
    }));

    return [
      {
        type: 'group',
        heading: 'General settings',
        items: [
          {
            name: 'Plugin version',
            desc: `v${this.plugin.manifest.version}`
          },
          {
            name: 'Password vault',
            desc: vaultDescription,
            render: (setting) => {
              if (!this.plugin.hasCredentialVault) {
                setting.addButton((button) => button.setButtonText('Set master password').setCta().onClick(() => new PasswordVaultModal(this.app, this.plugin, true, () => this.update()).open()));
              } else if (this.plugin.isCredentialVaultUnlocked) {
                setting.addButton((button) => button.setButtonText('Lock').onClick(() => { this.plugin.lockCredentialVault(); this.update(); }));
              } else {
                setting.addButton((button) => button.setButtonText('Unlock').setCta().onClick(() => new PasswordVaultModal(this.app, this.plugin, false, () => this.update()).open()));
              }
            }
          },
          {
            name: 'Default connection',
            desc: 'Used when a note has no sqlConnection or sqlGroup frontmatter.',
            control: { type: 'text', key: 'defaultConnection', defaultValue: '' }
          },
          {
            name: 'Debug',
            desc: 'When enabled, logs SQL text and connection endpoints without credentials, plus result row counts and columns (not values), to debug.log.',
            control: { type: 'toggle', key: 'debug', defaultValue: false }
          }
        ]
      },
      {
        type: 'group',
        heading: 'Database connections',
        items: [
          ...connectionItems,
          {
            name: 'Add MongoDB connection',
            desc: 'URI credentials are extracted when saved; separate credential fields override URI values. Use a read-only database account.',
            action: () => new AddConnectionModal(
              this.app,
              (connection, password) => this.addConnection(connection, password),
              (event, secrets) => this.plugin.logDebugEvent(event, secrets),
              (entry) => this.plugin.appendDebugLog(entry),
              () => this.plugin.settings.debug === true
            ).open()
          },
          {
            name: 'Add SQL Server connection',
            desc: 'Supports SQL, Windows NTLM, and Microsoft Entra authentication. Uses encrypted transport and validates the server certificate by default.',
            action: () => new SqlServerConnectionModal(
              this.app,
              (connection, password) => this.addConnection(connection, password),
              (event, secrets) => this.plugin.logDebugEvent(event, secrets)
            ).open()
          }
        ]
      }
    ];
  }

  getControlValue(key: string): unknown {
    if (key === 'defaultConnection') return this.plugin.settings.defaultConnection ?? '';
    if (key === 'debug') return this.plugin.settings.debug === true;
    return undefined;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === 'defaultConnection' && typeof value === 'string') {
      this.plugin.settings.defaultConnection = value || undefined;
    } else if (key === 'debug' && typeof value === 'boolean') {
      this.plugin.settings.debug = value;
    } else {
      throw new Error(`Unsupported setting control "${key}".`);
    }
    await this.plugin.saveSettings();
  }

  private async addConnection(connection: DatabaseConnection, password: string): Promise<void> {
    await this.plugin.addConnection(connection, password);
    this.update();
  }

  private async editConnection(connection: DatabaseConnection): Promise<void> {
    let password = '';
    try {
      password = await this.plugin.getSecret(connection.id);
    } catch (error) {
      if (this.plugin.needsCredentialVaultUnlock(connection.id)) {
        new PasswordVaultModal(this.app, this.plugin, false, () => { void this.editConnection(connection); }).open();
        return;
      }
      new Notice(error instanceof Error ? error.message : String(error));
      return;
    }
    const onSubmit = async (updated: DatabaseConnection, savedPassword: string): Promise<void> => {
      await this.plugin.updateConnection(updated, savedPassword);
      this.update();
    };
    const logEvent: DebugEventLogger = (event, secrets) => this.plugin.logDebugEvent(event, secrets);
    if (connection.type === 'mssql') new SqlServerConnectionModal(this.app, onSubmit, logEvent, connection, password).open();
    else new AddConnectionModal(this.app, onSubmit, logEvent, (entry) => this.plugin.appendDebugLog(entry), () => this.plugin.settings.debug === true, connection, password).open();
  }

  private async deleteConnection(connection: DatabaseConnection): Promise<void> {
    try {
      this.plugin.settings.connections = this.plugin.settings.connections.filter((item) => item.id !== connection.id);
      await this.plugin.deleteSecret(connection.id);
      await this.plugin.saveSettings();
      this.update();
    } catch (error) {
      new Notice(`Could not delete connection: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

class ConnectionTypeModal extends Modal {
  constructor(
    app: App,
    private onSelect: (type: 'mongodb' | 'mssql') => void,
    private prefill: ConnectionPrefill
  ) { super(app); }

  onOpen() {
    this.titleEl.setText('Add database connection');
    const { contentEl } = this;
    contentEl.empty();
    const details = [
      `Connection name: ${this.prefill.name}`,
      ...(this.prefill.group ? [`Group: ${this.prefill.group}`, `Environment: ${this.prefill.environment || DEFAULT_ENVIRONMENT}`] : []),
      ...(this.prefill.database ? [`Default database: ${this.prefill.database}`] : [])
    ];
    contentEl.createEl('p', { text: `${details.join(' · ')}. Choose the database type to continue.` });
    new Setting(contentEl).setName('MongoDB').setDesc('Add a MongoDB connection.').addButton((button) => {
      button.setButtonText('Continue').setCta().onClick(() => {
        this.close();
        this.onSelect('mongodb');
      });
    });
    new Setting(contentEl).setName('SQL Server').setDesc('Add a Microsoft SQL Server connection.').addButton((button) => {
      button.setButtonText('Continue').onClick(() => {
        this.close();
        this.onSelect('mssql');
      });
    });
    new Setting(contentEl).addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()));
  }

  onClose() { this.contentEl.empty(); }
}

class PasswordVaultModal extends Modal {
  private password = '';
  private confirmation = '';

  constructor(app: App, private plugin: SqlRunnerPlugin, private setup: boolean, private onComplete: () => void) { super(app); }

  onOpen() {
    this.titleEl.setText(this.setup ? 'Set password vault master password' : 'Unlock password vault');
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('p', { text: this.setup ? 'This password encrypts all saved database passwords. Keep it safe; it cannot be recovered.' : 'Enter your master password to decrypt saved database passwords for this session.' });
    new Setting(contentEl).setName('Master password').addText((text) => { text.inputEl.type = 'password'; text.onChange((value) => { this.password = value; }); });
    if (this.setup) new Setting(contentEl).setName('Confirm master password').addText((text) => { text.inputEl.type = 'password'; text.onChange((value) => { this.confirmation = value; }); });
    new Setting(contentEl).addButton((button) => button.setButtonText('Cancel').onClick(() => this.close())).addButton((button) => {
      button.setButtonText(this.setup ? 'Create vault' : 'Unlock').setCta();
      const submit = async () => {
        if (!this.password) { new Notice('Enter the master password.'); return; }
        if (this.setup && this.password.length < 12) { new Notice('Use a master password with at least 12 characters.'); return; }
        if (this.setup && this.password !== this.confirmation) { new Notice('The master passwords do not match.'); return; }
        button.setDisabled(true);
        try {
          if (this.setup) await this.plugin.setupCredentialVault(this.password);
          else await this.plugin.unlockCredentialVault(this.password);
          this.onComplete();
          this.close();
          new Notice(this.setup ? 'Encrypted password vault created and unlocked.' : 'Password vault unlocked.');
        } catch (error) {
          new Notice(error instanceof Error ? error.message : String(error));
          button.setDisabled(false);
        }
      };
      button.onClick(() => { void submit(); });
    });
  }

  onClose() { this.contentEl.empty(); this.password = ''; this.confirmation = ''; }
}

class SqlServerConnectionModal extends Modal {
  private name = '';
  private group = '';
  private environment = DEFAULT_ENVIRONMENT;
  private environmentColor = DEFAULT_ENVIRONMENT_COLOR;
  private getConnectionIdentity?: () => ConnectionIdentity;
  private server = '';
  private port = '1433';
  private database = '';
  private authentication: MssqlAuthenticationType = 'sql';
  private username = '';
  private domain = '';
  private clientId = '';
  private tenantId = '';
  private password = '';
  private encrypt = true;
  private trustServerCertificate = false;
  private enabled = true;
  private tested = false;
  private testRun = 0;
  private setSaveDisabled?: (disabled: boolean) => void;
  private testStatus?: HTMLElement;
  private authenticationSettings?: HTMLElement;

  constructor(
    app: App,
    private onSubmit: (connection: DatabaseConnection, password: string) => Promise<void>,
    private logDebugEvent: DebugEventLogger,
    private existing?: DatabaseConnection,
    existingPassword = '',
    prefill?: ConnectionPrefill
  ) {
    super(app);
    if (existing) {
      this.name = existing.name;
      this.group = existing.group ?? '';
      this.environment = existing.environment ?? DEFAULT_ENVIRONMENT;
      this.environmentColor = existing.environmentColor ?? DEFAULT_ENVIRONMENT_COLOR;
      this.server = existing.server ?? '';
      this.port = String(existing.port ?? 1433);
      this.database = existing.database ?? '';
      this.authentication = existing.mssqlAuthentication ?? 'sql';
      this.username = existing.username ?? '';
      this.domain = existing.domain ?? '';
      this.clientId = existing.clientId ?? '';
      this.tenantId = existing.tenantId ?? '';
      this.password = existingPassword;
      this.encrypt = existing.encrypt ?? true;
      this.trustServerCertificate = existing.trustServerCertificate ?? false;
      this.enabled = existing.enabled;
    } else if (prefill) {
      this.name = prefill.name;
      this.group = prefill.group ?? '';
      this.environment = prefill.environment ?? DEFAULT_ENVIRONMENT;
      this.database = prefill.database ?? '';
    }
  }

  onOpen() {
    const editing = !!this.existing;
    this.titleEl.setText(editing ? 'Edit SQL Server connection' : 'Add SQL Server connection');
    const { contentEl } = this;
    contentEl.empty();
    this.getConnectionIdentity = addConnectionIdentitySettings(contentEl, {
      name: this.name,
      group: this.group,
      environment: this.environment,
      environmentColor: this.environmentColor
    });
    new Setting(contentEl).setName('Server').setDesc('Host name or IP address.').addText((text) => text.setPlaceholder('sql.example.com').setValue(this.server).onChange((value) => { this.server = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('Port').addText((text) => text.setPlaceholder('1433').setValue(this.port).onChange((value) => { this.port = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('Default database (optional)').setDesc('You can select a database per SQL block with db=directory.').addText((text) => text.setValue(this.database).onChange((value) => { this.database = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('Authentication type').addDropdown((dropdown) => {
      for (const option of MSSQL_AUTHENTICATION_OPTIONS) dropdown.addOption(option.value, option.label);
      dropdown.setValue(this.authentication).onChange((value) => {
        if (!isMssqlAuthenticationType(value)) return;
        this.authentication = value;
        this.invalidateTest();
        this.renderAuthenticationSettings();
      });
    });
    this.authenticationSettings = contentEl.createDiv();
    this.renderAuthenticationSettings();
    new Setting(contentEl).setName('Encrypt connection').setDesc('Enabled by default; server certificates are validated.').addToggle((toggle) => toggle.setValue(this.encrypt).onChange((value) => { this.encrypt = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Trust server certificate').setDesc('Only enable for a server using a self-signed certificate you trust.').addToggle((toggle) => toggle.setValue(this.trustServerCertificate).onChange((value) => { this.trustServerCertificate = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Connection enabled').addToggle((toggle) => toggle.setValue(this.enabled).onChange((value) => { this.enabled = value; }));
    new Setting(contentEl).addButton((button) => button.setButtonText('Test connection').onClick(() => { void this.testConnection(); }));
    this.testStatus = contentEl.createEl('p', { cls: 'sql-runner-status', text: 'Test the connection before saving it.' });
    new Setting(contentEl).addButton((button) => button.setButtonText('Cancel').onClick(() => this.close())).addButton((button) => {
      button.setButtonText(editing ? 'Save changes' : 'Add connection').setCta().setDisabled(true);
      this.setSaveDisabled = (disabled) => button.setDisabled(disabled);
      const saveConnection = async () => {
        const identity = this.getConnectionIdentity?.();
        if (!identity?.name) { new Notice('Enter a connection name.'); return; }
        this.name = identity.name;
        const port = Number(this.port);
        if (!this.name || !this.server) { new Notice('Enter a connection name and server.'); return; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { new Notice('Enter a valid TCP port from 1 to 65535.'); return; }
        try { buildMssqlAuthenticationConfig(this.getAuthenticationConnection(), this.getCredentialSecret()); }
        catch (error) { new Notice(error instanceof Error ? error.message : String(error)); return; }
        if (!this.tested) { new Notice('Test the connection successfully before saving it.'); return; }
        const connection: DatabaseConnection = {
          id: this.existing?.id ?? crypto.randomUUID(), type: 'mssql', ...identity,
          server: this.server, port, database: this.database || undefined, ...this.getAuthenticationConnection(),
          encrypt: this.encrypt, trustServerCertificate: this.trustServerCertificate,
          readOnly: true, maxRows: this.existing?.maxRows ?? 500, enabled: this.enabled
        };
        button.setDisabled(true);
        try { await this.onSubmit(connection, this.getCredentialSecret()); this.close(); new Notice(editing ? `Connection “${this.name}” updated.` : `Connection “${this.name}” added.`); }
        catch (error) { new Notice(`Could not save SQL Server connection: ${error instanceof Error ? error.message : String(error)}`); button.setDisabled(!this.tested); }
      };
      button.onClick(() => { void saveConnection(); });
    });
  }

  private buildPool() {
    const port = Number(this.port);
    return new mssql.ConnectionPool({
      server: this.server,
      port,
      ...(this.database ? { database: this.database } : {}),
      ...buildMssqlAuthenticationConfig(this.getAuthenticationConnection(), this.getCredentialSecret()),
      connectionTimeout: 7000,
      requestTimeout: 7000,
      options: { encrypt: this.encrypt, trustServerCertificate: this.trustServerCertificate, appName: 'Inline SQL Runner' },
      pool: { max: 1, min: 0, idleTimeoutMillis: 10000 }
    });
  }

  private invalidateTest() {
    this.testRun++;
    this.tested = false;
    this.setSaveDisabled?.(true);
    this.testStatus?.setText('Connection details changed. Test the connection again before saving it.');
  }

  private async testConnection() {
    const identity = this.getConnectionIdentity?.();
    if (!identity?.name || !this.server) {
      this.testStatus?.setText('Enter a connection name and server first.');
      return;
    }
    this.name = identity.name;
    if (!Number.isInteger(Number(this.port)) || Number(this.port) < 1 || Number(this.port) > 65535) {
      this.testStatus?.setText('Enter a valid TCP port from 1 to 65535.');
      return;
    }
    try { buildMssqlAuthenticationConfig(this.getAuthenticationConnection(), this.getCredentialSecret()); }
    catch (error) {
      this.testStatus?.setText(error instanceof Error ? error.message : String(error));
      return;
    }
    const testRun = ++this.testRun;
    this.tested = false;
    this.setSaveDisabled?.(true);
    this.testStatus?.setText('Testing SQL Server connection…');
    const pool = this.buildPool();
    const connection = {
      name: this.name,
      group: identity.group,
      environment: identity.environment,
      type: 'mssql',
      server: this.server,
      port: Number(this.port),
      database: this.database || undefined,
      authentication: this.authentication,
      encrypt: this.encrypt,
      trustServerCertificate: this.trustServerCertificate
    };
    const secrets = [this.username, this.domain, this.clientId, this.tenantId, this.getCredentialSecret()];
    await this.logDebugEvent({ event: 'connection-test-started', connection }, secrets);
    try {
      await pool.connect();
      await pool.request().query('SELECT 1 AS connection_test');
      if (testRun !== this.testRun) return;
      this.tested = true;
      this.setSaveDisabled?.(false);
      await this.logDebugEvent({ event: 'connection-test-succeeded', connection }, secrets);
      this.testStatus?.setText('Connection test succeeded. You can save this connection now.');
    } catch (error) {
      if (testRun !== this.testRun) return;
      const message = redactDebugText(error instanceof Error ? error.message : String(error), secrets);
      await this.logDebugEvent({ event: 'connection-test-failed', connection, error: message }, secrets);
      this.testStatus?.setText(`Connection test failed: ${message}`);
    } finally { await pool.close().catch(() => {}); }
  }

  private getAuthenticationConnection(): Pick<DatabaseConnection, 'mssqlAuthentication' | 'username' | 'domain' | 'clientId' | 'tenantId'> {
    const usesUsername = this.authentication === 'sql' || this.authentication === 'windows-ntlm' || this.authentication === 'entra-username-password';
    return {
      mssqlAuthentication: this.authentication,
      username: usesUsername ? this.username : undefined,
      domain: this.authentication === 'windows-ntlm' ? this.domain : undefined,
      clientId: this.authentication === 'entra-default' || this.authentication === 'entra-service-principal' || this.authentication === 'entra-username-password' ? this.clientId : undefined,
      tenantId: this.authentication === 'entra-service-principal' || this.authentication === 'entra-username-password' ? this.tenantId : undefined
    };
  }

  private getCredentialSecret(): string {
    return this.authentication === 'entra-default' ? '' : this.password;
  }

  private renderAuthenticationSettings() {
    const container = this.authenticationSettings;
    if (!container) return;
    container.empty();
    if (this.authentication === 'sql' || this.authentication === 'windows-ntlm' || this.authentication === 'entra-username-password') {
      const usernameLabel = this.authentication === 'sql'
        ? 'SQL login username'
        : this.authentication === 'windows-ntlm' ? 'Windows username' : 'Microsoft Entra username';
      new Setting(container).setName(usernameLabel).addText((text) => text.setValue(this.username).onChange((value) => { this.username = value; this.invalidateTest(); }));
    }
    if (this.authentication === 'windows-ntlm') {
      new Setting(container).setName('Windows domain').setDesc('NTLM credentials are supplied explicitly; this does not use the current Windows user.').addText((text) => text.setValue(this.domain).onChange((value) => { this.domain = value; this.invalidateTest(); }));
    }
    if (this.authentication === 'entra-default') {
      new Setting(container).setName('Client ID (optional)').setDesc('Uses the Microsoft Entra default credential chain available to Obsidian, such as Azure CLI, environment credentials, or managed identity.').addText((text) => text.setValue(this.clientId).onChange((value) => { this.clientId = value; this.invalidateTest(); }));
    }
    if (this.authentication === 'entra-service-principal' || this.authentication === 'entra-username-password') {
      new Setting(container).setName('Application (client) ID').addText((text) => text.setValue(this.clientId).onChange((value) => { this.clientId = value; this.invalidateTest(); }));
      new Setting(container).setName('Tenant ID').addText((text) => text.setValue(this.tenantId).onChange((value) => { this.tenantId = value; this.invalidateTest(); }));
    }
    if (this.authentication !== 'entra-default') {
      const secretLabel = this.authentication === 'entra-service-principal'
        ? 'Client secret'
        : this.authentication === 'entra-access-token' ? 'Access token' : this.authentication === 'entra-username-password' ? 'Microsoft Entra password' : 'Password';
      const secretDescription = this.authentication === 'entra-access-token'
        ? 'Tokens expire and must be replaced manually. Encrypted with the password vault master password when saved.'
        : this.authentication === 'entra-username-password'
          ? 'This legacy password flow may be blocked by MFA or tenant policy. Encrypted with the password vault master password when saved.'
          : 'Encrypted with the password vault master password when saved.';
      new Setting(container).setName(secretLabel).setDesc(secretDescription).addText((text) => {
        text.inputEl.type = 'password';
        text.setValue(this.password);
        text.onChange((value) => { this.password = value; this.invalidateTest(); });
      });
    }
  }

  onClose() { this.contentEl.empty(); this.password = ''; }
}

class AddConnectionModal extends Modal {
  private name = '';
  private group = '';
  private environment = DEFAULT_ENVIRONMENT;
  private environmentColor = DEFAULT_ENVIRONMENT_COLOR;
  private getConnectionIdentity?: () => ConnectionIdentity;
  private uri = 'mongodb://localhost:27017';
  private database = '';
  private username = '';
  private password = '';
  private tls = false;
  private enabled = true;
  private tested = false;
  private testRun = 0;
  private setAddDisabled?: (disabled: boolean) => void;
  private testStatus?: HTMLElement;

  constructor(
    app: App,
    private onSubmit: (connection: DatabaseConnection, password: string) => Promise<void>,
    private logDebugEvent: DebugEventLogger,
    private persistDiagnostic: (entry: string) => Promise<void>,
    private debugEnabled: () => boolean,
    private existing?: DatabaseConnection,
    existingPassword = '',
    prefill?: ConnectionPrefill
  ) {
    super(app);
    if (existing) {
      this.name = existing.name;
      this.group = existing.group ?? '';
      this.environment = existing.environment ?? DEFAULT_ENVIRONMENT;
      this.environmentColor = existing.environmentColor ?? DEFAULT_ENVIRONMENT_COLOR;
      this.uri = existing.uri ?? '';
      this.database = existing.database ?? '';
      this.username = existing.username ?? '';
      this.password = existingPassword;
      this.tls = existing.tls ?? false;
      this.enabled = existing.enabled;
    } else if (prefill) {
      this.name = prefill.name;
      this.group = prefill.group ?? '';
      this.environment = prefill.environment ?? DEFAULT_ENVIRONMENT;
      this.database = prefill.database ?? '';
    }
  }

  onOpen() {
    const editing = !!this.existing;
    this.titleEl.setText(editing ? 'Edit MongoDB connection' : 'Add MongoDB connection');
    const { contentEl } = this;
    contentEl.empty();
    this.getConnectionIdentity = addConnectionIdentitySettings(contentEl, {
      name: this.name,
      group: this.group,
      environment: this.environment,
      environmentColor: this.environmentColor
    });
    new Setting(contentEl).setName('MongoDB URI').setDesc('Credentials in the URI are accepted and removed when saved. Separate username or password fields override their URI values.').addText((text) => text.setValue(this.uri).onChange((value) => { this.uri = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('Default database (optional)').setDesc('You can choose a database separately in each SQL block with db=directory.').addText((text) => text.setPlaceholder('Set per query if blank').setValue(this.database).onChange((value) => { this.database = value.trim(); }));
    new Setting(contentEl).setName('Username').addText((text) => text.setPlaceholder('Optional').setValue(this.username).onChange((value) => { this.username = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Database password').setDesc('Saved encrypted after a successful test. Set and unlock the password vault in settings first.').addText((text) => { text.inputEl.type = 'password'; text.setValue(this.password); text.onChange((value) => { this.password = value; this.invalidateTest(); }); });
    new Setting(contentEl).setName('Use TLS').addToggle((toggle) => toggle.setValue(this.tls).onChange((value) => { this.tls = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Connection enabled').addToggle((toggle) => toggle.setValue(this.enabled).onChange((value) => { this.enabled = value; }));
    new Setting(contentEl).addButton((button) => button.setButtonText('Test connection').onClick(() => { void this.testConnection(); }));
    this.testStatus = contentEl.createEl('p', { cls: 'sql-runner-status', text: 'Test the connection before adding it.' });
    new Setting(contentEl).addButton((button) => button.setButtonText('Cancel').onClick(() => this.close())).addButton((button) => {
      button.setButtonText(editing ? 'Save changes' : 'Add connection').setCta().setDisabled(true);
      this.setAddDisabled = (disabled) => button.setDisabled(disabled);
      const saveConnection = async () => {
        const identity = this.getConnectionIdentity?.();
        if (!identity?.name || !this.uri) { new Notice('Enter a connection name and MongoDB URI.'); return; }
        this.name = identity.name;
        if (!this.tested) { new Notice('Test the connection successfully before adding it.'); return; }
        if (!/^mongodb(?:\+srv)?:\/\//i.test(this.uri)) { new Notice('The URI must start with mongodb:// or mongodb+srv://.'); return; }
        let mongoCredentials: MongoUriCredentials;
        try {
          mongoCredentials = resolveMongoUriCredentials(this.uri, this.username, this.password);
          validateMongoConnectionUri(mongoCredentials.uri);
        }
        catch (error) { new Notice(error instanceof Error ? error.message : String(error)); return; }
        const connection: DatabaseConnection = { id: this.existing?.id ?? crypto.randomUUID(), ...identity, type: 'mongodb', uri: mongoCredentials.uri, database: this.database || undefined, username: mongoCredentials.username, tls: this.tls, readOnly: this.existing?.readOnly ?? true, maxRows: this.existing?.maxRows ?? 500, enabled: this.enabled };
        button.setDisabled(true);
        try { await this.onSubmit(connection, mongoCredentials.password ?? ''); this.close(); new Notice(editing ? `Connection “${this.name}” updated.` : `Connection “${this.name}” added.`); }
        catch (error) { new Notice(`Could not save connection: ${error instanceof Error ? error.message : String(error)}`); button.setDisabled(!this.tested); }
      };
      button.onClick(() => { void saveConnection(); });
    });
  }

  private invalidateTest() {
    this.testRun++;
    this.tested = false;
    this.setAddDisabled?.(true);
    this.testStatus?.setText('Connection details changed. Test the connection again before adding it.');
  }

  private async testConnection() {
    const identity = this.getConnectionIdentity?.();
    if (!identity?.name) {
      this.testStatus?.setText('Enter a connection name.');
      return;
    }
    this.name = identity.name;
    if (!/^mongodb(?:\+srv)?:\/\//i.test(this.uri)) {
      this.testStatus?.setText('Enter a valid MongoDB URI before testing.');
      return;
    }
    let mongoCredentials: MongoUriCredentials;
    try {
      mongoCredentials = resolveMongoUriCredentials(this.uri, this.username, this.password);
      validateMongoConnectionUri(mongoCredentials.uri);
    } catch (error) {
      this.testStatus?.setText(error instanceof Error ? error.message : String(error));
      return;
    }
    const testRun = ++this.testRun;
    this.tested = false;
    this.setAddDisabled?.(true);
    this.testStatus?.setText('Testing connection…');
    const connection = summarizeMongoConnectionForDebug(this.name, this.uri, this.database || undefined, this.tls, this.enabled);
    const secrets = [this.uri, mongoCredentials.username ?? '', mongoCredentials.password ?? '', this.username, this.password];
    await this.logDebugEvent({ event: 'connection-test-started', connection }, secrets);
    const hasMongoAuth = mongoCredentials.username !== undefined || mongoCredentials.password !== undefined;
    const client = createMongoClient(mongoCredentials.uri, {
      serverSelectionTimeoutMS: 7000,
      tls: this.tls,
      serverMonitoringMode: 'poll',
      ...(hasMongoAuth ? { auth: { username: mongoCredentials.username ?? '', password: mongoCredentials.password ?? '' } } : {})
    });
    const diagnostics = this.debugEnabled() ? attachMongoDiagnostics(client, 'connection-test', this.persistDiagnostic) : undefined;
    try {
      await client.connect();
      await client.db('admin').command({ ping: 1 });
      if (testRun !== this.testRun) return;
      this.tested = true;
      this.setAddDisabled?.(false);
      await this.logDebugEvent({ event: 'connection-test-succeeded', connection }, secrets);
      if (diagnostics) await diagnostics.logSuccess(secrets);
      this.testStatus?.setText('Connection test succeeded. You can add this connection now.');
    } catch (error) {
      if (testRun !== this.testRun) return;
      const message = redactDebugText(error instanceof Error ? error.message : String(error), secrets);
      await this.logDebugEvent({ event: 'connection-test-failed', connection, error: message }, secrets);
      if (diagnostics) await diagnostics.logFailure(error, secrets);
      this.testStatus?.setText(`Connection test failed: ${message}`);
    } finally {
      await client.close().catch(() => {});
    }
  }

  onClose() { this.contentEl.empty(); }
}
