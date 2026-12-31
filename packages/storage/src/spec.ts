import type { EntityName } from './types';

/** How a field is stored in SQL. Mongo/IndexedDB/memory store entities as-is. */
export type ColumnKind =
  | 'id'
  /** A primary key that is not a generated id (settings keyed by email address). */
  | 'longId'
  | 'ref'
  | 'nullableRef'
  | 'name'
  | 'text'
  | 'short'
  | 'time'
  | 'number'
  | 'bool'
  | 'json'
  /** JSON that can be large (history): longtext on MySQL/MariaDB. */
  | 'longJson';

export interface ColumnSpec {
  field: string;
  column: string;
  kind: ColumnKind;
  /** JSON columns: the value when the row has none (default `[]`). */
  empty?: unknown;
}

export interface EntitySpec {
  entity: EntityName;
  table: string;
  columns: ColumnSpec[];
  /** Columns (by column name) that get a secondary index. */
  indexes: string[];
}

const c = (field: string, kind: ColumnKind, column?: string, empty?: unknown): ColumnSpec => ({
  field,
  kind,
  column: column ?? field.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`),
  ...(empty !== undefined ? { empty } : {}),
});

/** An object's code binding when it has none (rows from before migration 0009 have NULL). */
export const EMPTY_SOURCE_VALUE = { repo: '', ref: '', path: '' };

const scoped = [c('id', 'id'), c('landscapeId', 'ref')];
const times = [c('createdAt', 'time'), c('updatedAt', 'time')];

export const ENTITY_SPECS: Record<EntityName, EntitySpec> = {
  landscapes: {
    entity: 'landscapes',
    table: 'landscapes',
    columns: [
      c('id', 'id'),
      c('name', 'name'),
      c('description', 'text'),
      c('rules', 'json'),
      ...times,
    ],
    indexes: [],
  },
  objects: {
    entity: 'objects',
    table: 'model_objects',
    columns: [
      ...scoped,
      c('type', 'short'),
      c('name', 'name'),
      c('description', 'text'),
      c('technologies', 'json'),
      c('parentId', 'nullableRef'),
      c('external', 'bool', 'is_external'),
      c('links', 'json'),
      c('tags', 'json'),
      c('source', 'json', 'code_source', EMPTY_SOURCE_VALUE),
      ...times,
    ],
    indexes: ['landscape_id', 'parent_id'],
  },
  connections: {
    entity: 'connections',
    table: 'connections',
    columns: [
      ...scoped,
      c('originId', 'ref'),
      c('targetId', 'ref'),
      c('description', 'text'),
      c('technology', 'name'),
      c('direction', 'short'),
      ...times,
    ],
    indexes: ['landscape_id', 'origin_id', 'target_id'],
  },
  diagrams: {
    entity: 'diagrams',
    table: 'diagrams',
    columns: [
      ...scoped,
      c('level', 'short'),
      c('scopeObjectId', 'nullableRef'),
      c('name', 'name'),
      ...times,
    ],
    indexes: ['landscape_id', 'scope_object_id'],
  },
  diagramObjects: {
    entity: 'diagramObjects',
    table: 'diagram_objects',
    columns: [
      ...scoped,
      c('diagramId', 'ref'),
      c('objectId', 'ref'),
      c('x', 'number'),
      c('y', 'number'),
      c('w', 'number'),
      c('h', 'number'),
    ],
    indexes: ['landscape_id', 'diagram_id', 'object_id'],
  },
  diagramConnections: {
    entity: 'diagramConnections',
    table: 'diagram_connections',
    columns: [
      ...scoped,
      c('diagramId', 'ref'),
      c('connectionId', 'ref'),
      c('hidden', 'bool', 'is_hidden'),
      c('bendX', 'number'),
      c('bendY', 'number'),
    ],
    indexes: ['landscape_id', 'diagram_id', 'connection_id'],
  },
  flows: {
    entity: 'flows',
    table: 'flows',
    columns: [
      ...scoped,
      c('diagramId', 'ref'),
      c('name', 'name'),
      c('description', 'text'),
      c('steps', 'json'),
      ...times,
    ],
    indexes: ['landscape_id', 'diagram_id'],
  },
  zones: {
    entity: 'zones',
    table: 'zones',
    columns: [
      ...scoped,
      c('name', 'name'),
      c('description', 'text'),
      c('color', 'short', 'zone_color'),
      c('objectIds', 'json'),
      ...times,
    ],
    indexes: ['landscape_id'],
  },
  environments: {
    entity: 'environments',
    table: 'environments',
    columns: [
      ...scoped,
      c('name', 'name'),
      c('description', 'text'),
      c('position', 'number', 'sort_position'),
      ...times,
    ],
    indexes: ['landscape_id'],
  },
  pipelines: {
    entity: 'pipelines',
    table: 'pipelines',
    columns: [
      ...scoped,
      c('name', 'name'),
      c('description', 'text'),
      c('repository', 'text', 'repository_url'),
      c('branch', 'name'),
      c('provider', 'name'),
      c('deployProvider', 'name'),
      c('objectIds', 'json'),
      c('stages', 'json'),
      ...times,
    ],
    indexes: ['landscape_id'],
  },
  deployments: {
    entity: 'deployments',
    table: 'deployments',
    columns: [
      ...scoped,
      c('environmentId', 'ref'),
      c('objectId', 'ref'),
      c('url', 'text', 'endpoint_url'),
      c('version', 'name', 'version_label'),
      c('notes', 'text'),
      ...times,
    ],
    indexes: ['landscape_id', 'environment_id', 'object_id'],
  },
  hosts: {
    entity: 'hosts',
    table: 'hosts',
    columns: [
      ...scoped,
      c('name', 'name'),
      c('description', 'text'),
      c('kind', 'short', 'host_kind'),
      c('technology', 'name'),
      c('provider', 'name'),
      c('location', 'name', 'host_location'),
      c('url', 'text', 'host_url'),
      c('parentId', 'nullableRef'),
      c('environmentId', 'nullableRef'),
      c('objectIds', 'json'),
      c('position', 'number', 'sort_position'),
      ...times,
    ],
    indexes: ['landscape_id', 'parent_id'],
  },
  landscapeLinks: {
    entity: 'landscapeLinks',
    table: 'landscape_links',
    columns: [
      ...scoped,
      c('fromObjectId', 'nullableRef'),
      c('peerId', 'nullableRef'),
      c('targetLandscapeId', 'ref'),
      c('targetObjectId', 'nullableRef'),
      c('targetLandscapeName', 'name'),
      c('targetObjectName', 'name'),
      c('description', 'text'),
      c('technology', 'name'),
      ...times,
    ],
    indexes: ['landscape_id', 'target_landscape_id'],
  },
  peers: {
    entity: 'peers',
    table: 'instance_peers',
    columns: [
      c('id', 'id'),
      c('name', 'name'),
      c('url', 'text', 'peer_url'),
      c('ourSecretHash', 'name'),
      c('theirSecret', 'name'),
      c('status', 'short', 'peer_status'),
      c('note', 'text'),
      c('lastSeenAt', 'time'),
      ...times,
    ],
    indexes: [],
  },
  settings: {
    entity: 'settings',
    table: 'instance_settings',
    columns: [c('id', 'longId'), c('value', 'json', 'setting_value'), c('updatedAt', 'time')],
    indexes: [],
  },
  commits: {
    entity: 'commits',
    table: 'landscape_commits',
    columns: [
      ...scoped,
      c('parentId', 'nullableRef'),
      c('authorKey', 'name'),
      c('authorName', 'name'),
      c('message', 'text', 'commit_message'),
      c('changes', 'longJson'),
      c('truncated', 'bool', 'is_truncated'),
      c('sealed', 'bool', 'is_sealed'),
      c('createdAt', 'time'),
    ],
    indexes: ['landscape_id'],
  },
};

export function toRow(spec: EntitySpec, entity: object): Record<string, unknown> {
  const e = entity as Record<string, unknown>;
  const row: Record<string, unknown> = {};
  for (const col of spec.columns) {
    const v = e[col.field];
    switch (col.kind) {
      case 'json':
      case 'longJson':
        row[col.column] = JSON.stringify(v ?? col.empty ?? []);
        break;
      case 'bool':
        row[col.column] = v ? 1 : 0;
        break;
      case 'nullableRef':
        row[col.column] = v ?? null;
        break;
      case 'text':
      case 'name':
        row[col.column] = v ?? '';
        break;
      default:
        row[col.column] = v;
    }
  }
  return row;
}

export function fromRow<T>(spec: EntitySpec, row: Record<string, unknown>): T {
  const e: Record<string, unknown> = {};
  for (const col of spec.columns) {
    const v = row[col.column];
    switch (col.kind) {
      case 'json':
      case 'longJson':
        e[col.field] =
          typeof v === 'string'
            ? JSON.parse(v)
            : (v ?? (col.empty !== undefined ? structuredClone(col.empty) : []));
        break;
      case 'bool':
        e[col.field] = v === true || v === 1 || v === '1';
        break;
      case 'number':
        e[col.field] = typeof v === 'number' ? v : Number(v);
        break;
      case 'nullableRef':
        e[col.field] = v ?? null;
        break;
      default:
        e[col.field] = v ?? '';
    }
  }
  return e as T;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
