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

export const LandscapeSchema = z.object({
  id: IdSchema,
  name: Name,
  description: Description.default(''),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Landscape = z.infer<typeof LandscapeSchema>;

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

/** Everything that belongs to one landscape. Also the body of the JSON export format. */
export const LandscapeSnapshotSchema = z.object({
  landscape: LandscapeSchema,
  objects: z.array(ModelObjectSchema).default([]),
  connections: z.array(ConnectionSchema).default([]),
  diagrams: z.array(DiagramSchema).default([]),
  diagramObjects: z.array(DiagramObjectSchema).default([]),
  diagramConnections: z.array(DiagramConnectionSchema).default([]),
  flows: z.array(FlowSchema).default([]),
});
export type LandscapeSnapshot = z.infer<typeof LandscapeSnapshotSchema>;

export const EXPORT_FORMAT = 'archlens.landscape';
export const EXPORT_VERSION = 1;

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
  .object({ name: Name, description: Description })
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

export const SetConnectionVisibilityInputSchema = z.object({
  connectionId: IdSchema,
  hidden: z.boolean(),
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
