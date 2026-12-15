/**
 * A quick outline of a source file: its classes, interfaces, functions and methods, with line
 * numbers, so the Code level of a component can show what is inside a file and jump to it.
 * Line-based patterns, not a parser: good enough to find your way, never relied on for the model.
 */
export type SymbolKind = 'class' | 'interface' | 'type' | 'function' | 'method' | 'route';

export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  /** 1-based line number. */
  line: number;
  /** Indented under a class (methods). */
  nested: boolean;
}

type Rule = { re: RegExp; kind: SymbolKind; nested?: boolean };

const JS: Rule[] = [
  {
    re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    kind: 'class',
  },
  { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
  { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=/, kind: 'type' },
  {
    re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    kind: 'function',
  },
  {
    re: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
    kind: 'function',
  },
  {
    re: /^\s*(?:app|router|server|fastify)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)/,
    kind: 'route',
  },
  {
    re: /^\s+(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*(?!if\b|for\b|while\b|switch\b|catch\b|return\b|function\b)([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/,
    kind: 'method',
    nested: true,
  },
];

const PY: Rule[] = [
  { re: /^class\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^\s+(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 'method', nested: true },
];

const GO: Rule[] = [
  { re: /^type\s+([A-Za-z_]\w*)\s+struct\b/, kind: 'class' },
  { re: /^type\s+([A-Za-z_]\w*)\s+interface\b/, kind: 'interface' },
  { re: /^func\s+\([^)]*\)\s*([A-Za-z_]\w*)/, kind: 'method' },
  { re: /^func\s+([A-Za-z_]\w*)/, kind: 'function' },
];

const C_LIKE: Rule[] = [
  {
    re: /^\s*(?:(?:public|private|protected|internal|static|abstract|sealed|final|partial|open|data)\s+)*(?:class|record|struct|object|enum)\s+([A-Za-z_]\w*)/,
    kind: 'class',
  },
  {
    re: /^\s*(?:(?:public|private|protected|internal)\s+)*interface\s+([A-Za-z_]\w*)/,
    kind: 'interface',
  },
  {
    re: /^\s*(?:(?:public|private|protected|internal|override|suspend)\s+)*fun\s+([A-Za-z_]\w*)/,
    kind: 'method',
    nested: true,
  },
  {
    re: /^\s+(?:(?:public|private|protected|internal|static|async|override|virtual|final|synchronized)\s+)+[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\([^;]*$/,
    kind: 'method',
    nested: true,
  },
];

const RUST: Rule[] = [
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/, kind: 'type' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/, kind: 'interface' },
  { re: /^\s*impl(?:<[^>]*>)?\s+(?:[\w:<>]+\s+for\s+)?([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'function' },
  {
    re: /^\s+(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
    kind: 'method',
    nested: true,
  },
];

const RUBY: Rule[] = [
  { re: /^\s*(?:class|module)\s+([A-Z][\w:]*)/, kind: 'class' },
  { re: /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/, kind: 'method', nested: true },
];

const PHP: Rule[] = [
  { re: /^\s*(?:abstract\s+|final\s+)?class\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^\s*interface\s+([A-Za-z_]\w*)/, kind: 'interface' },
  {
    re: /^\s+(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+([A-Za-z_]\w*)/,
    kind: 'method',
    nested: true,
  },
  { re: /^function\s+([A-Za-z_]\w*)/, kind: 'function' },
];

function rulesFor(path: string): Rule[] | null {
  const ext = path.toLowerCase().split('.').pop() ?? '';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'vue', 'svelte'].includes(ext))
    return JS;
  if (ext === 'py') return PY;
  if (ext === 'go') return GO;
  if (['java', 'kt', 'kts', 'cs', 'scala', 'swift', 'dart'].includes(ext)) return C_LIKE;
  if (ext === 'rs') return RUST;
  if (ext === 'rb') return RUBY;
  if (ext === 'php') return PHP;
  return null;
}

const MAX_SYMBOLS = 400;

/** The symbols of a file, in order; empty for languages it does not know. */
export function outline(path: string, text: string): CodeSymbol[] {
  const rules = rulesFor(path);
  if (!rules) return [];
  const out: CodeSymbol[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < MAX_SYMBOLS; i++) {
    const l = lines[i]!;
    if (l.length > 400 || /^\s*(\/\/|#|\*|\/\*)/.test(l)) continue;
    for (const r of rules) {
      const m = r.re.exec(l);
      if (!m) continue;
      const name = r.kind === 'route' ? `${m[1]!.toUpperCase()} ${m[2]}` : m[1]!;
      out.push({ name, kind: r.kind, line: i + 1, nested: !!r.nested && /^\s/.test(l) });
      break;
    }
  }
  return out;
}

/** Whether a path looks like source code worth outlining (for picking the first file to show). */
export const isSourceFile = (path: string) => rulesFor(path) !== null;
