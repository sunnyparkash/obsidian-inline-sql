import * as os from 'os';
import { MongoClient, type MongoClientOptions } from 'mongodb';

export function createMongoClient(uri: string, options: MongoClientOptions): MongoClient {
  return new MongoClient(uri, {
    ...options,
    runtimeAdapters: { ...options.runtimeAdapters, os }
  });
}
