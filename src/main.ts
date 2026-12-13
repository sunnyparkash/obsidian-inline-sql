import { App, MarkdownPostProcessorContext, Modal, Notice, normalizePath, Plugin, PluginSettingTab, Setting } from 'obsidian';
import type { SettingDefinition, SettingDefinitionItem } from 'obsidian';
import mssql from 'mssql';
import { compileMongoSql } from './compiler/mongodb-compiler';
import { prepareMssqlQuery } from './compiler/mssql-query';
import { CredentialVault } from './connections/credential-vault';
import { createMongoClient } from './connections/mongodb-client';
import { attachMongoDiagnostics } from './connections/mongodb-diagnostics';
import { resolveMongoUriCredentials, validateMongoConnectionUri, type MongoUriCredentials } from './connections/mongodb-uri';
import { redactDebugText, summarizeConnectionForDebug, summarizeMongoConnectionForDebug, summarizeResultForDebug } from './debug-logging';
import { DEFAULT_SETTINGS, DatabaseConnection, PluginSettings } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ConnectionPrefill = { name: string; database?: string };
type DebugQueryContext = {
  connection: Record<string, unknown>;
  query: string;
  database?: string;
  collection?: string;
  secrets: string[];
};
type DebugEventLogger = (event: Record<string, unknown>, secrets?: readonly string[]) => Promise<void>;

export default class SqlRunnerPlugin extends Plugin {
  settings: PluginSettings = DEFAULT_SETTINGS;
  private secrets = new Map<string, string>();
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
    this.addCommand({ id: 'clear-session-credentials', name: 'Lock password vault and clear session credentials', callback: () => { this.lockCredentialVault(); new Notice('Password vault locked.'); } });
  }
  async saveSettings() { await this.saveData(this.settings); }
  async addConnection(connection: DatabaseConnection, password: string) {
    await this.saveSecret(connection.id, password);
    this.settings.connections.push(connection);
    await this.saveSettings();
  }
  private openAddConnectionForm(name: string, database?: string) {
    const prefill = { name, database };
    const onSubmit = (connection: DatabaseConnection, password: string) => this.addConnection(connection, password);
    const logEvent: DebugEventLogger = (event, secrets) => this.logDebugEvent(event, secrets);
    new ConnectionTypeModal(this.app, (type) => {
      if (type === 'mssql') new SqlServerConnectionModal(this.app, onSubmit, logEvent, undefined, '', prefill).open();
      else new AddConnectionModal(this.app, onSubmit, logEvent, (entry) => this.appendDebugLog(entry), () => this.settings.debug === true, undefined, '', prefill).open();
    }, name, database).open();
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

  async saveSecret(id: string, password: string) {
    if (!password) {
      delete this.settings.encryptedCredentials?.[id];
      this.secrets.delete(id);
      await this.saveSettings();
      return;
    }
    if (!this.settings.credentialVault) throw new Error('Set a master password in plugin settings before saving database passwords.');
    if (!this.credentialVault.unlocked) throw new Error('Unlock the password vault in plugin settings before saving database passwords.');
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
    const info = ctx.getSectionInfo(el)?.text ?? '';
    const fence = info.match(/^```sql\s*(.*)$/m)?.[1] ?? '';
    const attrs: Record<string, string> = {};
    for (const match of fence.matchAll(/([\w-]+)=([\w.-]+)/g)) attrs[match[1]] = match[2];
    const allowed = new Set(['connection', 'db', 'id', 'result', 'timeout', 'maxRows']);
    const unknown = Object.keys(attrs).filter((key) => !allowed.has(key));
    const pre = el.createEl('pre', { cls: 'sql-runner-source' }); pre.createEl('code', { text: sql });
    const bar = el.createDiv({ cls: 'sql-runner-controls' });
    const status = bar.createSpan({ cls: 'sql-runner-status', text: unknown.length ? `Unknown options: ${unknown.join(', ')}` : 'Not run' });
    const run = bar.createEl('button', { text: 'Run query' });
    const output = el.createDiv({ cls: 'sql-runner-result' });
    run.addEventListener('click', () => { void executeQuery(); });
    const executeQuery = async () => {
      let databaseName: string | undefined;
      let dispatchedSql: string | undefined;
      let debugQueryContext: DebugQueryContext | undefined;
      output.empty(); status.setText('Running…'); run.disabled = true;
      try {
        const name = attrs.connection ?? this.app.metadataCache.getCache(ctx.sourcePath)?.frontmatter?.sqlConnection ?? this.settings.defaultConnection;
        if (typeof name !== 'string' || !name.trim()) throw new Error('Choose a connection using the connection= option or sqlConnection frontmatter.');
        const connectionName = name.trim();
        const matchingConnections = this.settings.connections.filter((item) => item.name === connectionName);
        const connection = matchingConnections.find((item) => item.enabled);
        if (!connection && matchingConnections.length) throw new Error(`Connection "${connectionName}" is disabled. Enable it in plugin settings.`);
        if (!connection) {
          this.openAddConnectionForm(connectionName, attrs.db);
          status.setText(`Connection "${connectionName}" is not configured. Add it, then run this query again.`);
          return;
        }
        if (!connection.readOnly) throw new Error('This connection is not marked read-only.');
        const requestedMaxRows = Number(attrs.maxRows);
        const maxRows = Number.isFinite(requestedMaxRows) && requestedMaxRows > 0
          ? Math.min(Math.floor(requestedMaxRows), 5000)
          : Math.min(connection.maxRows || 500, 5000);

        if (connection.type === 'mssql') {
          databaseName = attrs.db || connection.database;
          if (!databaseName) throw new Error('Specify the SQL Server database with db= in this block or set a default database for the connection.');
          if (!connection.server) throw new Error('This SQL Server connection has no server configured. Edit the connection in plugin settings.');
          dispatchedSql = prepareMssqlQuery(sql, maxRows);
          const credential = await this.getSecret(connection.id);
          debugQueryContext = {
            connection: summarizeConnectionForDebug(connection, databaseName),
            query: dispatchedSql,
            database: databaseName,
            secrets: [connection.username ?? '', credential]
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
            user: connection.username,
            password: credential,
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
            await this.logDebugEvent({
              event: 'query-result',
              connection: debugQueryContext.connection,
              database: debugQueryContext.database,
              query: debugQueryContext.query,
              ...summarizeResultForDebug(docs)
            }, debugQueryContext.secrets);
            const durationMs = performance.now() - queryStarted;
            status.setText(`Completed in ${Math.round(durationMs)} ms · ${docs.length} rows`);
            renderTable(output, docs);
          } finally { await pool.close().catch(() => {}); }
          return;
        }

        if (!connection.uri) throw new Error('This MongoDB connection has no URI configured. Edit the connection in plugin settings.');
        const compiled = compileMongoSql(sql, maxRows);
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
          if (!databaseName) throw new Error('Specify a database with db= in this SQL block or set a default database for the connection.');
          debugQueryContext = {
            connection: summarizeConnectionForDebug(connection, databaseName),
            query: sql,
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
          const docs = await client.db(databaseName).collection(compiled.collection).aggregate(compiled.pipeline, { maxTimeMS, allowDiskUse: false }).toArray();
          await this.logDebugEvent({
            event: 'query-result',
            connection: debugQueryContext.connection,
            database: debugQueryContext.database,
            collection: debugQueryContext.collection,
            query: debugQueryContext.query,
            ...summarizeResultForDebug(docs)
          }, debugQueryContext.secrets);
          const durationMs = performance.now() - start;
          status.setText(`Completed in ${Math.round(durationMs)} ms · ${docs.length} rows`);
          renderTable(output, docs);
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
      }
      finally { run.disabled = false; }
    };
  }
}

function renderTable(container: HTMLElement, rows: Record<string, unknown>[]) {
  if (!rows.length) { container.createEl('p', { text: 'No rows returned.' }); return; }
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const table = container.createEl('table', { cls: 'sql-runner-table' });
  const head = table.createEl('thead').createEl('tr'); columns.forEach((name) => head.createEl('th', { text: name }));
  const body = table.createEl('tbody');
  for (const row of rows) { const tr = body.createEl('tr'); for (const col of columns) { const value = row[col]; tr.createEl('td', { text: value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value) }); } }
}

class ConnectionSettingsTab extends PluginSettingTab {
  constructor(app: App, private plugin: SqlRunnerPlugin) { super(app, plugin); }
  getSettingDefinitions(): SettingDefinitionItem[] {
    const vaultDescription = !this.plugin.hasCredentialVault
      ? 'Not configured. Set a master password to save encrypted database passwords.'
      : this.plugin.isCredentialVaultUnlocked
        ? 'Unlocked for this Obsidian session.'
        : 'Locked. Unlock it to use or edit saved passwords.';
    const connectionItems: SettingDefinition[] = this.plugin.settings.connections.map((connection) => ({
      name: connection.name,
      desc: connection.type === 'mssql' ? 'SQL Server connection.' : 'MongoDB connection.',
      render: (setting) => {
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
            desc: 'Used when a note has no sqlConnection frontmatter.',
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
            desc: 'Uses encrypted transport and validates the server certificate by default.',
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
      new Notice(error instanceof Error ? error.message : String(error));
      return;
    }
    const onSubmit = async (updated: DatabaseConnection, savedPassword: string): Promise<void> => {
      await this.plugin.saveSecret(updated.id, savedPassword);
      const index = this.plugin.settings.connections.findIndex((item) => item.id === connection.id);
      if (index >= 0) this.plugin.settings.connections[index] = updated;
      await this.plugin.saveSettings();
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
    private connectionName: string,
    private database?: string
  ) { super(app); }

  onOpen() {
    this.titleEl.setText('Add database connection');
    const { contentEl } = this;
    contentEl.empty();
    const details = [`Connection name: ${this.connectionName}`, ...(this.database ? [`Default database: ${this.database}`] : [])];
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
  private server = '';
  private port = '1433';
  private database = '';
  private username = '';
  private password = '';
  private encrypt = true;
  private trustServerCertificate = false;
  private enabled = true;
  private tested = false;
  private testRun = 0;
  private setSaveDisabled?: (disabled: boolean) => void;
  private testStatus?: HTMLElement;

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
      this.server = existing.server ?? '';
      this.port = String(existing.port ?? 1433);
      this.database = existing.database ?? '';
      this.username = existing.username ?? '';
      this.password = existingPassword;
      this.encrypt = existing.encrypt ?? true;
      this.trustServerCertificate = existing.trustServerCertificate ?? false;
      this.enabled = existing.enabled;
    } else if (prefill) {
      this.name = prefill.name;
      this.database = prefill.database ?? '';
    }
  }

  onOpen() {
    const editing = !!this.existing;
    this.titleEl.setText(editing ? 'Edit SQL Server connection' : 'Add SQL Server connection');
    const { contentEl } = this;
    contentEl.empty();
    new Setting(contentEl).setName('Connection name').addText((text) => text.setPlaceholder('reporting').setValue(this.name).onChange((value) => { this.name = value.trim(); }));
    new Setting(contentEl).setName('Server').setDesc('Host name or IP address.').addText((text) => text.setPlaceholder('sql.example.com').setValue(this.server).onChange((value) => { this.server = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('Port').addText((text) => text.setPlaceholder('1433').setValue(this.port).onChange((value) => { this.port = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('Default database (optional)').setDesc('You can select a database per SQL block with db=directory.').addText((text) => text.setValue(this.database).onChange((value) => { this.database = value.trim(); this.invalidateTest(); }));
    new Setting(contentEl).setName('SQL login username').addText((text) => text.setValue(this.username).onChange((value) => { this.username = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Password').setDesc('Encrypted with the password vault master password when saved.').addText((text) => { text.inputEl.type = 'password'; text.setValue(this.password); text.onChange((value) => { this.password = value; this.invalidateTest(); }); });
    new Setting(contentEl).setName('Encrypt connection').setDesc('Enabled by default; server certificates are validated.').addToggle((toggle) => toggle.setValue(this.encrypt).onChange((value) => { this.encrypt = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Trust server certificate').setDesc('Only enable for a server using a self-signed certificate you trust.').addToggle((toggle) => toggle.setValue(this.trustServerCertificate).onChange((value) => { this.trustServerCertificate = value; this.invalidateTest(); }));
    new Setting(contentEl).setName('Connection enabled').addToggle((toggle) => toggle.setValue(this.enabled).onChange((value) => { this.enabled = value; }));
    new Setting(contentEl).addButton((button) => button.setButtonText('Test connection').onClick(() => { void this.testConnection(); }));
    this.testStatus = contentEl.createEl('p', { cls: 'sql-runner-status', text: 'Test the connection before saving it.' });
    new Setting(contentEl).addButton((button) => button.setButtonText('Cancel').onClick(() => this.close())).addButton((button) => {
      button.setButtonText(editing ? 'Save changes' : 'Add connection').setCta().setDisabled(true);
      this.setSaveDisabled = (disabled) => button.setDisabled(disabled);
      const saveConnection = async () => {
        const port = Number(this.port);
        if (!this.name || !this.server || !this.username) { new Notice('Enter a connection name, server, and SQL login username.'); return; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { new Notice('Enter a valid TCP port from 1 to 65535.'); return; }
        if (!this.tested) { new Notice('Test the connection successfully before saving it.'); return; }
        const connection: DatabaseConnection = {
          id: this.existing?.id ?? crypto.randomUUID(), type: 'mssql', name: this.name,
          server: this.server, port, database: this.database || undefined, username: this.username || undefined,
          encrypt: this.encrypt, trustServerCertificate: this.trustServerCertificate,
          readOnly: true, maxRows: this.existing?.maxRows ?? 500, enabled: this.enabled
        };
        button.setDisabled(true);
        try { await this.onSubmit(connection, this.password); this.close(); new Notice(editing ? `Connection “${this.name}” updated.` : `Connection “${this.name}” added.`); }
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
      user: this.username,
      password: this.password,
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
    if (!this.name || !this.server || !this.username) {
      this.testStatus?.setText('Enter a connection name, server, and SQL login username first.');
      return;
    }
    if (!Number.isInteger(Number(this.port)) || Number(this.port) < 1 || Number(this.port) > 65535) {
      this.testStatus?.setText('Enter a valid TCP port from 1 to 65535.');
      return;
    }
    const testRun = ++this.testRun;
    this.tested = false;
    this.setSaveDisabled?.(true);
    this.testStatus?.setText('Testing SQL Server connection…');
    const pool = this.buildPool();
    const connection = {
      name: this.name,
      type: 'mssql',
      server: this.server,
      port: Number(this.port),
      database: this.database || undefined,
      encrypt: this.encrypt,
      trustServerCertificate: this.trustServerCertificate
    };
    const secrets = [this.username, this.password];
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

  onClose() { this.contentEl.empty(); this.password = ''; }
}

class AddConnectionModal extends Modal {
  private name = '';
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
      this.uri = existing.uri ?? '';
      this.database = existing.database ?? '';
      this.username = existing.username ?? '';
      this.password = existingPassword;
      this.tls = existing.tls ?? false;
      this.enabled = existing.enabled;
    } else if (prefill) {
      this.name = prefill.name;
      this.database = prefill.database ?? '';
    }
  }

  onOpen() {
    const editing = !!this.existing;
    this.titleEl.setText(editing ? 'Edit MongoDB connection' : 'Add MongoDB connection');
    const { contentEl } = this;
    contentEl.empty();
    new Setting(contentEl).setName('Connection name').addText((text) => text.setPlaceholder('analytics').setValue(this.name).onChange((value) => { this.name = value.trim(); }));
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
        if (!this.name || !this.uri) { new Notice('Enter a connection name and MongoDB URI.'); return; }
        if (!this.tested) { new Notice('Test the connection successfully before adding it.'); return; }
        if (!/^mongodb(?:\+srv)?:\/\//i.test(this.uri)) { new Notice('The URI must start with mongodb:// or mongodb+srv://.'); return; }
        let mongoCredentials: MongoUriCredentials;
        try {
          mongoCredentials = resolveMongoUriCredentials(this.uri, this.username, this.password);
          validateMongoConnectionUri(mongoCredentials.uri);
        }
        catch (error) { new Notice(error instanceof Error ? error.message : String(error)); return; }
        const connection: DatabaseConnection = { id: this.existing?.id ?? crypto.randomUUID(), name: this.name, type: 'mongodb', uri: mongoCredentials.uri, database: this.database || undefined, username: mongoCredentials.username, tls: this.tls, readOnly: this.existing?.readOnly ?? true, maxRows: this.existing?.maxRows ?? 500, enabled: this.enabled };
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
