import { z } from 'zod';

export const OBJECT_TYPES = ['actor', 'system', 'app', 'store', 'component'] as const;
export const DIAGRAM_LEVELS = ['context', 'app', 'component'] as const;
export const CONNECTION_DIRECTIONS = ['outgoing', 'bidirectional', 'none'] as const;

export const ObjectTypeSchema = z.enum(OBJECT_TYPES);
export const DiagramLevelSchema = z.enum(DIAGRAM_LEVELS);
export const ConnectionDirectionSchema = z.enum(CONNECTION_DIRECTIONS);

export type ObjectType = z.infer<typeof ObjectTypeSchema>;
export type DiagramLevel = z.infer<typeof DiagramLevelSchema>;
export type ConnectionDirection = z.infer<typeof ConnectionDirectionSchema>;

export const IdSchema = z.string().uuid();
const Timestamp = z.string().min(1);
const Name = z.string().trim().min(1, 'Name is required').max(200);
const Description = z.string().max(5000);
const Tag = z.string().trim().min(1).max(60);

export const LinkSchema = z.object({
  label: z.string().trim().max(200).default(''),
  url: z.string().trim().url().max(2000),
});
export type Link = z.infer<typeof LinkSchema>;

/** Which boxes a rule is about. A tag, zone or box also means everything inside it. */
export const RuleSelectorSchema = z
  .object({
    by: z.enum(['any', 'type', 'tag', 'zone', 'object', 'external']),
    /** The type, tag, or the id of the zone or box; empty for `any` and `external`. */
    value: z.string().trim().max(100).default(''),
  })
  .strict()
  .refine((s) => s.by === 'any' || s.by === 'external' || !!s.value, {
    message: 'Pick what the rule is about',
    path: ['value'],
  });
export type RuleSelector = z.infer<typeof RuleSelectorSchema>;

/** Connections someone looked at and accepted: the rule leaves them alone. */
const Allowed = z.array(IdSchema).max(1000).default([]);

/** A rule the model should follow, checked as it changes (see architecture.ts). */
export const ArchitectureRuleSchema = z.discriminatedUnion('kind', [
  z.object({ id: IdSchema, kind: z.literal('foreign-store'), allowed: Allowed }).strict(),
  z.object({ id: IdSchema, kind: z.literal('cycles'), allowed: Allowed }).strict(),
  z
    .object({
      id: IdSchema,
      kind: z.literal('forbid'),
      from: RuleSelectorSchema,
      to: RuleSelectorSchema,
      allowed: Allowed,
    })
    .strict(),
  z
    .object({
      id: IdSchema,
      kind: z.literal('require'),
      field: z.enum(['description', 'technology', 'code']),
      types: z.array(ObjectTypeSchema).min(1, 'Pick at least one type').max(5),
    })
    .strict(),
]);
export type ArchitectureRule = z.infer<typeof ArchitectureRuleSchema>;
const Rules = z.array(ArchitectureRuleSchema).max(50);

export const LandscapeSchema = z.object({
  id: IdSchema,
  name: Name,
  description: Description.default(''),
  /** Rules the model should follow. */
  rules: Rules.default([]),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Landscape = z.infer<typeof LandscapeSchema>;

/**
 * Where an object's code lives: a repository (URL, or owner/name on GitHub), a branch or tag
 * (empty: the repository's default branch) and a folder inside it (empty: the whole repository).
 * An empty `repo` means not bound; the object then uses its parent's binding, if any.
 */
export const SourceSchema = z.object({
  repo: z.string().trim().max(2000).default(''),
  ref: z.string().trim().max(255).default(''),
  path: z
    .string()
    .trim()
    .max(1000)
    .default('')
    .transform((p) => p.replace(/^\/+|\/+$/g, '')),
});
export type Source = z.infer<typeof SourceSchema>;
export const EMPTY_SOURCE: Source = { repo: '', ref: '', path: '' };

export const ModelObjectSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  type: ObjectTypeSchema,
  name: Name,
  description: Description.default(''),
  technologies: z.array(Tag).max(30).default([]),
  parentId: IdSchema.nullable().default(null),
  external: z.boolean().default(false),
  links: z.array(LinkSchema).max(30).default([]),
  tags: z.array(Tag).max(30).default([]),
  source: SourceSchema.default(EMPTY_SOURCE),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type ModelObject = z.infer<typeof ModelObjectSchema>;

export const ConnectionSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  originId: IdSchema,
  targetId: IdSchema,
  description: z.string().max(500).default(''),
  technology: z.string().max(200).default(''),
  direction: ConnectionDirectionSchema.default('outgoing'),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Connection = z.infer<typeof ConnectionSchema>;

export const DiagramSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  level: DiagramLevelSchema,
  scopeObjectId: IdSchema.nullable().default(null),
  name: Name,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Diagram = z.infer<typeof DiagramSchema>;

const Coord = z.number().finite().min(-1e6).max(1e6);
const Size = z.number().finite().min(20).max(5000);

export const DiagramObjectSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  diagramId: IdSchema,
  objectId: IdSchema,
  x: Coord,
  y: Coord,
  w: Size,
  h: Size,
});
export type DiagramObject = z.infer<typeof DiagramObjectSchema>;

export const DiagramConnectionSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  diagramId: IdSchema,
  connectionId: IdSchema,
  /** A model connection is shown automatically when both ends are on the diagram; `hidden` opts out. */
  hidden: z.boolean().default(false),
  /**
   * Where the user dragged the line on this diagram: offset of its middle from the straight
   * line between the two boxes (0, 0: drawn automatically). Moves along with the boxes.
   */
  bendX: Coord.default(0),
  bendY: Coord.default(0),
});
export type DiagramConnection = z.infer<typeof DiagramConnectionSchema>;

export const FlowStepSchema = z.object({
  id: IdSchema,
  connectionId: IdSchema,
  description: z.string().max(500).default(''),
});
export type FlowStep = z.infer<typeof FlowStepSchema>;

export const FlowSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  diagramId: IdSchema,
  name: Name,
  description: Description.default(''),
  steps: z.array(FlowStepSchema).max(200).default([]),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Flow = z.infer<typeof FlowSchema>;

/** A zone's colour: #rrggbb. */
export const ZoneColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour such as #0ea5e9')
  .transform((c) => c.toLowerCase());
export const ZONE_COLORS = [
  '#0ea5e9',
  '#22c55e',
  '#f59e0b',
  '#ef4444',
  '#a855f7',
  '#14b8a6',
  '#ec4899',
  '#64748b',
];

/**
 * A zone groups systems on the system landscape (a network, a business area, a trust boundary…). A system can be in
 * several zones, so zones may overlap; each is drawn as a coloured frame around its systems.
 */
export const ZoneSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  name: Name,
  description: Description.default(''),
  color: ZoneColorSchema.default('#0ea5e9'),
  /** The systems (and people) in it. */
  objectIds: z.array(IdSchema).max(1000).default([]),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Zone = z.infer<typeof ZoneSchema>;

// ---------------------------------------------------------------------------
// Delivery: where code lives, how it is built and deployed, and what each environment talks to.
// Kept deliberately small so it stays easy to maintain: environments, pipelines (one per
// repository/workflow, with ordered stages that may deploy to an environment) and optional
// per-environment deployment details. Everything else is derived from the model.
// ---------------------------------------------------------------------------

const ShortText = z.string().trim().max(200);
const Url = z.string().trim().max(2000);

export const EnvironmentSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  name: Name,
  description: Description.default(''),
  /** Left-to-right order in the delivery view (dev → staging → production). */
  position: z.number().int().min(0).max(10_000).default(0),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Environment = z.infer<typeof EnvironmentSchema>;

export const PipelineStageSchema = z.object({
  id: IdSchema,
  name: z.string().trim().min(1).max(100),
  /** The environment this stage deploys to; null for build/test stages. */
  environmentId: IdSchema.nullable().default(null),
  /** Needs a manual approval/trigger. */
  manual: z.boolean().default(false),
});
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const PipelineSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  name: Name,
  description: Description.default(''),
  /** Where the code is stored, e.g. https://github.com/acme/webshop or acme/webshop. */
  repository: Url.default(''),
  branch: ShortText.default(''),
  /** CI system that builds and tests, e.g. GitHub Actions, GitLab CI, Jenkins, Azure Pipelines. */
  provider: ShortText.default(''),
  /**
   * CD system that deploys to environments when it is a different one, e.g. Argo CD, Flux,
   * Octopus Deploy, Spinnaker. Empty: the CI system deploys too.
   */
  deployProvider: ShortText.default(''),
  /** Model objects (usually apps and stores) this pipeline builds and deploys. */
  objectIds: z.array(IdSchema).max(200).default([]),
  stages: z.array(PipelineStageSchema).max(50).default([]),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Pipeline = z.infer<typeof PipelineSchema>;

/**
 * Optional details about one object in one environment: the URL of an app in staging, the version
 * running, or which instance of an external service (sandbox vs live) an environment uses.
 * An explicit deployment also marks an object as present in an environment without a pipeline.
 */
export const DeploymentSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  environmentId: IdSchema,
  objectId: IdSchema,
  url: Url.default(''),
  version: ShortText.default(''),
  notes: z.string().max(2000).default(''),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Deployment = z.infer<typeof DeploymentSchema>;

// ---------------------------------------------------------------------------
// Infrastructure: where things physically/virtually run. A host is anything that runs software:
// a server, VM, NAS, Kubernetes cluster, container runtime, PaaS service or hosting provider. Hosts nest
// (NAS → Docker; cluster → namespace) and may belong to one environment.
// ---------------------------------------------------------------------------

export const HOST_KINDS = [
  'server',
  'vm',
  'nas',
  'cluster',
  'container-runtime',
  'cloud-service',
  'web-hosting',
  'serverless',
  'database-service',
  'network',
  'other',
] as const;
export const HostKindSchema = z.enum(HOST_KINDS);
export type HostKind = z.infer<typeof HostKindSchema>;

export const HostSchema = z.object({
  id: IdSchema,
  landscapeId: IdSchema,
  name: Name,
  description: Description.default(''),
  kind: HostKindSchema.default('server'),
  /** How things run there, e.g. Docker Compose, Kubernetes, IIS, systemd, Windows Service. */
  technology: ShortText.default(''),
  /** Who provides it, e.g. a hosting provider, Azure, Hetzner, on-premises. */
  provider: ShortText.default(''),
  /** Where it is, e.g. "Office rack", "West Europe", "Copenhagen DC". */
  location: ShortText.default(''),
  url: Url.default(''),
  /** Enclosing host (Docker on a NAS, a namespace in a cluster); null at the top level. */
  parentId: IdSchema.nullable().default(null),
  /** The environment this host serves; null when shared or not applicable. */
  environmentId: IdSchema.nullable().default(null),
  /** Model objects (usually apps and stores) running directly on this host. */
  objectIds: z.array(IdSchema).max(500).default([]),
  position: z.number().int().min(0).max(10_000).default(0),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Host = z.infer<typeof HostSchema>;

// ---------------------------------------------------------------------------
// Landscape links: a system or app in this landscape depends on one in another landscape,
// on this archlens instance or on a connected one (federation). The link belongs to the
// landscape it starts from; the target is referenced by id, with its names remembered so the
// link still reads well when the target is unreachable or gone.
// ---------------------------------------------------------------------------

export const LandscapeLinkSchema = z.object({
  id: IdSchema,
  /** The landscape the link starts from (and belongs to). */
  landscapeId: IdSchema,
  /** The system or app it starts from; null for the landscape as a whole. */
  fromObjectId: IdSchema.nullable().default(null),
  /** The connected archlens instance holding the target; null for this instance. */
  peerId: IdSchema.nullable().default(null),
  targetLandscapeId: IdSchema,
  /** The system or app it points at; null for the landscape as a whole. */
  targetObjectId: IdSchema.nullable().default(null),
  targetLandscapeName: ShortText.default(''),
  targetObjectName: ShortText.default(''),
  description: Description.default(''),
  technology: ShortText.default(''),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type LandscapeLink = z.infer<typeof LandscapeLinkSchema>;

// ---------------------------------------------------------------------------
// Peers: other archlens instances this one is connected to. Server-side only (never exported).
// Each side creates a connection key; a connection is open once both sides added the other's.
// ---------------------------------------------------------------------------

export const PEER_STATUSES = ['pending', 'connected', 'closed'] as const;
export const PeerStatusSchema = z.enum(PEER_STATUSES);
export type PeerStatus = z.infer<typeof PeerStatusSchema>;

export const PeerSchema = z.object({
  id: IdSchema,
  /** The other instance's name (from its key), or a label until their key is added. */
  name: ShortText,
  /** Their base URL ('' until their key is added). */
  url: z.string().max(2000).default(''),
  /**
   * While our invitation is unused: `invite:<SHA-256 of its one-time token>:<expiry, epoch s>`.
   * Connections made with version 1 keys: SHA-256 (hex) of the secret in our key. Otherwise ''.
   */
  ourSecretHash: z.string().max(255),
  /**
   * How we recognise them: `ed25519:<their public key>` (requests are signed), or for version 1
   * keys the shared secret from their key. '' until known.
   */
  theirSecret: z.string().max(255).default(''),
  status: PeerStatusSchema.default('pending'),
  /** Why it is closed, or the last error talking to them. */
  note: Description.default(''),
  lastSeenAt: z.string().max(40).default(''),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Peer = z.infer<typeof PeerSchema>;

/** Everything that belongs to one landscape. Also the body of the JSON export format. */
export const LandscapeSnapshotSchema = z.object({
  landscape: LandscapeSchema,
  objects: z.array(ModelObjectSchema).default([]),
  connections: z.array(ConnectionSchema).default([]),
  diagrams: z.array(DiagramSchema).default([]),
  diagramObjects: z.array(DiagramObjectSchema).default([]),
  diagramConnections: z.array(DiagramConnectionSchema).default([]),
  flows: z.array(FlowSchema).default([]),
  zones: z.array(ZoneSchema).default([]),
  environments: z.array(EnvironmentSchema).default([]),
  pipelines: z.array(PipelineSchema).default([]),
  deployments: z.array(DeploymentSchema).default([]),
  hosts: z.array(HostSchema).default([]),
  links: z.array(LandscapeLinkSchema).default([]),
});
export type LandscapeSnapshot = z.infer<typeof LandscapeSnapshotSchema>;

export const EXPORT_FORMAT = 'archlens.landscape';
export const EXPORT_VERSION = 9;

export const ExportDocumentSchema = LandscapeSnapshotSchema.extend({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(EXPORT_VERSION),
  exportedAt: z.string(),
});
export type ExportDocument = z.infer<typeof ExportDocumentSchema>;

// ---------------------------------------------------------------------------
// API / service inputs
// ---------------------------------------------------------------------------

export const CreateLandscapeInputSchema = z.object({
  id: IdSchema.optional(),
  name: Name,
  description: Description.optional(),
});
export type CreateLandscapeInput = z.infer<typeof CreateLandscapeInputSchema>;

export const UpdateLandscapeInputSchema = z
  .object({ name: Name, description: Description, rules: Rules })
  .partial()
  .strict();
export type UpdateLandscapeInput = z.infer<typeof UpdateLandscapeInputSchema>;

export const PlacementInputSchema = z.object({
  diagramId: IdSchema,
  x: Coord,
  y: Coord,
  w: Size.optional(),
  h: Size.optional(),
});
export type PlacementInput = z.infer<typeof PlacementInputSchema>;

export const CreateObjectInputSchema = z.object({
  id: IdSchema.optional(),
  type: ObjectTypeSchema,
  name: Name,
  description: Description.optional(),
  technologies: z.array(Tag).max(30).optional(),
  parentId: IdSchema.nullable().optional(),
  external: z.boolean().optional(),
  links: z.array(LinkSchema).max(30).optional(),
  tags: z.array(Tag).max(30).optional(),
  source: SourceSchema.optional(),
  /** Optionally place the new object on a diagram in the same operation. */
  placement: PlacementInputSchema.extend({ id: IdSchema.optional() }).optional(),
});
export type CreateObjectInput = z.infer<typeof CreateObjectInputSchema>;

export const UpdateObjectInputSchema = z
  .object({
    name: Name,
    description: Description,
    technologies: z.array(Tag).max(30),
    parentId: IdSchema.nullable(),
    external: z.boolean(),
    links: z.array(LinkSchema).max(30),
    tags: z.array(Tag).max(30),
    source: SourceSchema,
  })
  .partial()
  .strict();
export type UpdateObjectInput = z.infer<typeof UpdateObjectInputSchema>;

export const CreateConnectionInputSchema = z.object({
  id: IdSchema.optional(),
  originId: IdSchema,
  targetId: IdSchema,
  description: z.string().max(500).optional(),
  technology: z.string().max(200).optional(),
  direction: ConnectionDirectionSchema.optional(),
});
export type CreateConnectionInput = z.infer<typeof CreateConnectionInputSchema>;

export const UpdateConnectionInputSchema = z
  .object({
    originId: IdSchema,
    targetId: IdSchema,
    description: z.string().max(500),
    technology: z.string().max(200),
    direction: ConnectionDirectionSchema,
  })
  .partial()
  .strict();
export type UpdateConnectionInput = z.infer<typeof UpdateConnectionInputSchema>;

export const UpdateDiagramInputSchema = z.object({ name: Name }).partial().strict();
export type UpdateDiagramInput = z.infer<typeof UpdateDiagramInputSchema>;

export const CreatePlacementInputSchema = z.object({
  id: IdSchema.optional(),
  objectId: IdSchema,
  x: Coord,
  y: Coord,
  w: Size.optional(),
  h: Size.optional(),
});
export type CreatePlacementInput = z.infer<typeof CreatePlacementInputSchema>;

export const MovePlacementsInputSchema = z.object({
  moves: z
    .array(
      z.object({
        id: IdSchema,
        x: Coord,
        y: Coord,
        w: Size.optional(),
        h: Size.optional(),
      }),
    )
    .min(1)
    .max(1000),
});
export type MovePlacementsInput = z.infer<typeof MovePlacementsInputSchema>;

/** Show, hide or reshape a model connection on one diagram (fields left out stay as they are). */
export const SetConnectionVisibilityInputSchema = z.object({
  connectionId: IdSchema,
  hidden: z.boolean().optional(),
  bendX: Coord.optional(),
  bendY: Coord.optional(),
});
export type SetConnectionVisibilityInput = z.infer<typeof SetConnectionVisibilityInputSchema>;

export const FlowStepInputSchema = z.object({
  id: IdSchema.optional(),
  connectionId: IdSchema,
  description: z.string().max(500).optional(),
});

export const CreateFlowInputSchema = z.object({
  id: IdSchema.optional(),
  diagramId: IdSchema,
  name: Name,
  description: Description.optional(),
  steps: z.array(FlowStepInputSchema).max(200).optional(),
});
export type CreateFlowInput = z.infer<typeof CreateFlowInputSchema>;

export const UpdateFlowInputSchema = z
  .object({
    name: Name,
    description: Description,
    steps: z.array(FlowStepInputSchema).max(200),
  })
  .partial()
  .strict();
export type UpdateFlowInput = z.infer<typeof UpdateFlowInputSchema>;

export const CreateZoneInputSchema = z.object({
  id: IdSchema.optional(),
  name: Name,
  description: Description.optional(),
  color: ZoneColorSchema.optional(),
  objectIds: z.array(IdSchema).max(1000).optional(),
});
export type CreateZoneInput = z.infer<typeof CreateZoneInputSchema>;

export const UpdateZoneInputSchema = z
  .object({
    name: Name,
    description: Description,
    color: ZoneColorSchema,
    objectIds: z.array(IdSchema).max(1000),
  })
  .partial()
  .strict();
export type UpdateZoneInput = z.infer<typeof UpdateZoneInputSchema>;

// --- delivery inputs ---

export const CreateEnvironmentInputSchema = z.object({
  id: IdSchema.optional(),
  name: Name,
  description: Description.optional(),
  position: z.number().int().min(0).max(10_000).optional(),
});
export type CreateEnvironmentInput = z.infer<typeof CreateEnvironmentInputSchema>;

export const UpdateEnvironmentInputSchema = z
  .object({ name: Name, description: Description, position: z.number().int().min(0).max(10_000) })
  .partial()
  .strict();
export type UpdateEnvironmentInput = z.infer<typeof UpdateEnvironmentInputSchema>;

export const PipelineStageInputSchema = z.object({
  id: IdSchema.optional(),
  name: z.string().trim().min(1).max(100),
  environmentId: IdSchema.nullable().optional(),
  manual: z.boolean().optional(),
});
export type PipelineStageInput = z.infer<typeof PipelineStageInputSchema>;

const pipelineFields = {
  name: Name,
  description: Description,
  repository: Url,
  branch: ShortText,
  provider: ShortText,
  deployProvider: ShortText,
  objectIds: z.array(IdSchema).max(200),
  stages: z.array(PipelineStageInputSchema).max(50),
};

export const CreatePipelineInputSchema = z
  .object(pipelineFields)
  .partial()
  .required({ name: true })
  .extend({ id: IdSchema.optional() });
export type CreatePipelineInput = z.infer<typeof CreatePipelineInputSchema>;

export const UpdatePipelineInputSchema = z.object(pipelineFields).partial().strict();
export type UpdatePipelineInput = z.infer<typeof UpdatePipelineInputSchema>;

const deploymentFields = {
  url: Url,
  version: ShortText,
  notes: z.string().max(2000),
};

export const CreateDeploymentInputSchema = z
  .object(deploymentFields)
  .partial()
  .extend({ id: IdSchema.optional(), environmentId: IdSchema, objectId: IdSchema });
export type CreateDeploymentInput = z.infer<typeof CreateDeploymentInputSchema>;

export const UpdateDeploymentInputSchema = z.object(deploymentFields).partial().strict();
export type UpdateDeploymentInput = z.infer<typeof UpdateDeploymentInputSchema>;

// --- infrastructure inputs ---

const hostFields = {
  name: Name,
  description: Description,
  kind: HostKindSchema,
  technology: ShortText,
  provider: ShortText,
  location: ShortText,
  url: Url,
  parentId: IdSchema.nullable(),
  environmentId: IdSchema.nullable(),
  objectIds: z.array(IdSchema).max(500),
  position: z.number().int().min(0).max(10_000),
};

export const CreateHostInputSchema = z
  .object(hostFields)
  .partial()
  .required({ name: true })
  .extend({ id: IdSchema.optional() });
export type CreateHostInput = z.infer<typeof CreateHostInputSchema>;

export const UpdateHostInputSchema = z.object(hostFields).partial().strict();
export type UpdateHostInput = z.infer<typeof UpdateHostInputSchema>;

// --- landscape link inputs ---

const landscapeLinkFields = {
  fromObjectId: IdSchema.nullable(),
  peerId: IdSchema.nullable(),
  targetLandscapeId: IdSchema,
  targetObjectId: IdSchema.nullable(),
  description: Description,
  technology: ShortText,
};

export const CreateLandscapeLinkInputSchema = z
  .object(landscapeLinkFields)
  .partial()
  .required({ targetLandscapeId: true })
  .extend({
    id: IdSchema.optional(),
    // Names of a remote target (a connected instance); local targets are looked up instead.
    targetLandscapeName: ShortText.optional(),
    targetObjectName: ShortText.optional(),
  })
  .strict();
export type CreateLandscapeLinkInput = z.infer<typeof CreateLandscapeLinkInputSchema>;

export const UpdateLandscapeLinkInputSchema = z
  .object({ description: Description, technology: ShortText, fromObjectId: IdSchema.nullable() })
  .partial()
  .strict();
export type UpdateLandscapeLinkInput = z.infer<typeof UpdateLandscapeLinkInputSchema>;
