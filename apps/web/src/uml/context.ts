import {
  childDiagramOf,
  defaultDeploymentEnvironment,
  diagramsContaining,
  flowsTouching,
  indexById,
  representativeAt,
  systemsByRelevance,
  UML_KINDS,
  type LandscapeSnapshot,
  type UmlKind,
} from '@archlens/model';

/**
 * What the person was looking at, used to open the matching UML view: the C4 diagram (its scope),
 * a flow being played, a selected object, or an environment.
 */
export interface UmlContext {
  diagramId?: string | null;
  flowId?: string | null;
  objectId?: string | null;
  environmentId?: string | null;
}

export const isUmlKind = (k: string | null | undefined): k is UmlKind =>
  !!k && (UML_KINDS as readonly string[]).includes(k);

/** The object the context is about: the selection, else the diagram's scope. */
function focusOf(s: LandscapeSnapshot, ctx: UmlContext): string | null {
  if (ctx.objectId && s.objects.some((o) => o.id === ctx.objectId)) return ctx.objectId;
  const d = s.diagrams.find((x) => x.id === ctx.diagramId);
  return d?.scopeObjectId ?? null;
}

/**
 * Which UML kind fits a context best: a flow → its sequence; zoomed into a system or app → its
 * components; an environment → deployment; the context diagram → use cases.
 */
export function bestKind(s: LandscapeSnapshot, ctx: UmlContext): UmlKind {
  if (ctx.flowId) return 'sequence';
  if (ctx.environmentId) return 'deployment';
  return focusOf(s, ctx) ? 'component' : 'usecase';
}

/** The subject (flow, object or environment id) a kind shows for a context. */
export function subjectFor(s: LandscapeSnapshot, kind: UmlKind, ctx: UmlContext): string | null {
  const index = indexById(s.objects);
  const focus = focusOf(s, ctx);
  const rootOf = (id: string) => representativeAt(id, new Set(), index);
  switch (kind) {
    case 'sequence': {
      if (ctx.flowId && s.flows.some((f) => f.id === ctx.flowId)) return ctx.flowId;
      if (focus) {
        const f = flowsTouching(s, focus).find((x) => x.steps.length);
        if (f) return f.id;
        return focus;
      }
      const diagramFlow = s.flows.find((f) => f.diagramId === ctx.diagramId && f.steps.length);
      if (diagramFlow) return diagramFlow.id;
      const first = s.flows.find((f) => f.steps.length);
      if (first) return first.id;
      return s.objects.find((o) => o.type === 'actor')?.id ?? null;
    }
    case 'usecase': {
      const root = focus ? rootOf(focus) : null;
      if (root && index.get(root)?.type === 'system') return root;
      return systemsByRelevance(s)[0]?.id ?? null;
    }
    case 'component': {
      if (!focus) return null;
      const o = index.get(focus)!;
      if (o.type === 'system' || o.type === 'app') return o.id;
      return o.parentId;
    }
    case 'deployment': {
      if (ctx.environmentId && s.environments.some((e) => e.id === ctx.environmentId)) {
        return ctx.environmentId;
      }
      return defaultDeploymentEnvironment(s);
    }
  }
}

/** The C4 diagram that best matches a UML subject, so "Diagrams" goes back to the same place. */
export function c4DiagramFor(
  s: LandscapeSnapshot,
  kind: UmlKind,
  subject: string | null,
): string | null {
  const root = s.diagrams.find((d) => d.level === 'context')?.id ?? null;
  if (!subject) return root;
  const flow = s.flows.find((f) => f.id === subject);
  if (flow) return flow.diagramId;
  const o = s.objects.find((x) => x.id === subject);
  if (!o) return root;
  if (kind === 'component' || kind === 'usecase')
    return childDiagramOf(o.id, s.diagrams)?.id ?? root;
  return diagramsContaining(o.id, s)[0]?.id ?? root;
}
