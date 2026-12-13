import type { DatabaseConnection } from '../types';

export const DEFAULT_ENVIRONMENT = 'default';
export const DEFAULT_ENVIRONMENT_COLOR = '#5b8def';

export function getConnectionDisplayName(connection: DatabaseConnection): string {
  return connection.group
    ? `${connection.group}:${connection.environment || DEFAULT_ENVIRONMENT}`
    : connection.name;
}

export function findConnectionByName(connections: readonly DatabaseConnection[], name: string): DatabaseConnection | undefined {
  return connections.find((connection) => connection.name === name || getConnectionDisplayName(connection) === name);
}

export function findConnectionByGroupEnvironment(
  connections: readonly DatabaseConnection[],
  group: string,
  environment = DEFAULT_ENVIRONMENT
): DatabaseConnection | undefined {
  return connections.find((connection) =>
    connection.group === group && (connection.environment || DEFAULT_ENVIRONMENT) === environment
  );
}

export function parseGroupedConnectionName(
  connections: readonly DatabaseConnection[],
  name: string
): { group: string; environment: string } | undefined {
  const groups = [...new Set(connections.map((connection) => connection.group).filter((group): group is string => !!group))]
    .sort((left, right) => right.length - left.length);
  for (const group of groups) {
    const prefix = `${group}:`;
    if (name.startsWith(prefix)) return { group, environment: name.slice(prefix.length) || DEFAULT_ENVIRONMENT };
  }
  return undefined;
}

export function getGroupEnvironments(connections: readonly DatabaseConnection[], group: string): string[] {
  return [...new Set(connections
    .filter((connection) => connection.group === group)
    .map((connection) => connection.environment || DEFAULT_ENVIRONMENT))]
    .sort((left, right) => left === DEFAULT_ENVIRONMENT ? -1 : right === DEFAULT_ENVIRONMENT ? 1 : left.localeCompare(right));
}

export function isValidEnvironmentColor(color: string): boolean {
  return /^#[\da-f]{6}$/i.test(color);
}
