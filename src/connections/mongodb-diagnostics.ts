import type { MongoClient } from 'mongodb';
import { redactDebugText } from '../debug-logging';

type DiagnosticError = {
  name: string;
  message: string;
  code?: number | string;
  codeName?: string;
  labels?: string[];
  cause?: DiagnosticError;
};

type HeartbeatSnapshot = {
  status: 'succeeded' | 'failed';
  durationMs: number;
  awaited: boolean;
  minWireVersion?: number;
  maxWireVersion?: number;
  helloOk?: boolean;
  isWritablePrimary?: boolean;
  ok?: number | string | boolean;
  failure?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function summarizeMongoDiagnosticError(error: unknown, secrets: readonly string[] = []): DiagnosticError {
  const record = isRecord(error) ? error : {};
  const summary: DiagnosticError = {
    name: error instanceof Error ? error.name : typeof error,
    message: redactDebugText(error instanceof Error ? error.message : String(error), secrets)
  };
  if (typeof record.code === 'string' || typeof record.code === 'number') summary.code = record.code;
  if (typeof record.codeName === 'string') summary.codeName = record.codeName;
  if (Array.isArray(record.errorLabels)) summary.labels = record.errorLabels.filter((label): label is string => typeof label === 'string');
  if (record.cause !== undefined && record.cause !== error) summary.cause = summarizeMongoDiagnosticError(record.cause, secrets);
  return summary;
}

export function summarizeMongoClientMetadata(metadata: unknown, secrets: readonly string[] = []) {
  if (!isRecord(metadata)) return { available: false, valueType: typeof metadata };

  const driver = isRecord(metadata.driver) ? metadata.driver : undefined;
  const application = isRecord(metadata.application) ? metadata.application : undefined;
  const os = isRecord(metadata.os) ? metadata.os : undefined;
  const stringField = (record: Record<string, unknown> | undefined, field: string) => {
    const value = record?.[field];
    return typeof value === 'string' ? redactDebugText(value, secrets) : undefined;
  };

  return {
    available: true,
    keys: Object.keys(metadata).sort(),
    driver: {
      present: !!driver,
      name: stringField(driver, 'name'),
      version: stringField(driver, 'version')
    },
    applicationName: stringField(application, 'name'),
    os: {
      type: stringField(os, 'type'),
      name: stringField(os, 'name'),
      architecture: stringField(os, 'architecture')
    },
    platform: stringField(metadata, 'platform')
  };
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function booleanField(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function scalarField(value: unknown): number | string | boolean | undefined {
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? value : undefined;
}

export function attachMongoDiagnostics(client: MongoClient, operation: string, persist?: (entry: string) => Promise<void>) {
  const servers = new Map<string, {
    address: string;
    type: string;
    minWireVersion: number;
    maxWireVersion: number;
    error?: unknown;
  }>();
  const heartbeats: HeartbeatSnapshot[] = [];

  const recordHeartbeat = (heartbeat: HeartbeatSnapshot) => {
    heartbeats.push(heartbeat);
    if (heartbeats.length > 8) heartbeats.shift();
  };

  client.on('serverDescriptionChanged', (event) => {
    const description = event.newDescription;
    servers.set(event.address, {
      address: event.address,
      type: description.type,
      minWireVersion: description.minWireVersion,
      maxWireVersion: description.maxWireVersion,
      error: description.error ?? undefined
    });
  });

  client.on('serverHeartbeatSucceeded', (event) => {
    const reply = event.reply;
    recordHeartbeat({
      status: 'succeeded',
      durationMs: event.duration,
      awaited: event.awaited,
      minWireVersion: numberField(reply.minWireVersion),
      maxWireVersion: numberField(reply.maxWireVersion),
      helloOk: booleanField(reply.helloOk),
      isWritablePrimary: booleanField(reply.isWritablePrimary) ?? booleanField(reply.ismaster),
      ok: scalarField(reply.ok)
    });
  });

  client.on('serverHeartbeatFailed', (event) => {
    recordHeartbeat({
      status: 'failed',
      durationMs: event.duration,
      awaited: event.awaited,
      failure: event.failure
    });
  });

  const log = async (result: 'success' | 'failure', error: unknown, secrets: readonly string[]) => {
    let clientMetadata;
    try {
      // The driver keeps the generated handshake metadata in this internal option.
      clientMetadata = summarizeMongoClientMetadata(await Promise.resolve(Reflect.get(client.options, 'metadata')), secrets);
    } catch (metadataError) {
      clientMetadata = { resolutionError: summarizeMongoDiagnosticError(metadataError, secrets) };
    }
    const report = {
      operation,
      result,
      clientMetadata,
      runtime: typeof process === 'undefined'
        ? undefined
        : { node: process.versions.node, electron: process.versions.electron },
      servers: Array.from(servers.values(), (server) => ({
        ...server,
        error: server.error ? summarizeMongoDiagnosticError(server.error, secrets) : undefined
      })),
      heartbeats: heartbeats.map((heartbeat) => ({
        ...heartbeat,
        failure: heartbeat.failure ? summarizeMongoDiagnosticError(heartbeat.failure, secrets) : undefined
      })),
      error: error === undefined ? undefined : summarizeMongoDiagnosticError(error, secrets)
    };
    const message = `[Inline SQL] MongoDB ${operation} diagnostics`;
    const serialized = JSON.stringify({ message, ...report }, null, 2);
    if (persist) await persist(serialized);
  };

  return {
    logSuccess(secrets: readonly string[] = []) { return log('success', undefined, secrets); },
    logFailure(error: unknown, secrets: readonly string[] = []) { return log('failure', error, secrets); }
  };
}
