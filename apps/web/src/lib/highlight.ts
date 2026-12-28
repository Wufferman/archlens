/**
 * A small syntax highlighter for the code viewer: comments, strings, numbers, keywords, types, functions,
 * tags and attributes, line by line. A block comment, a triple-quoted string or a template string that
 * runs over several lines carries over to the next. Good enough to read code; it is not a parser.
 */

export type TokenKind =
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'type'
  | 'function'
  | 'tag'
  | 'attr'
  | 'punct'
  | 'meta'
  | 'plain';
export interface Token {
  kind: TokenKind;
  text: string;
}

interface Lang {
  line?: string[];
  block?: [string, string][];
  strings: string[];
  /** Quotes that may span lines (``` ` ```, `"""`). */
  multi?: string[];
  keywords: Set<string>;
  /** Words starting with a capital letter are types. */
  capsTypes?: boolean;
  markup?: boolean;
  /** Lines starting with @ or # (C# preprocessor, Razor, decorators). */
  meta?: RegExp;
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const C_LIKE_KW =
  'if else for while do switch case default break continue return function var let const new delete typeof instanceof in of class extends super this import export from as async await yield try catch finally throw void null undefined true false static public private protected readonly interface type enum implements namespace abstract declare get set';
const LANGS: Record<string, Lang> = {
  ts: {
    line: ['//'],
    block: [['/*', '*/']],
    strings: ["'", '"'],
    multi: ['`'],
    keywords: words(
      `${C_LIKE_KW} keyof satisfies infer never unknown any string number boolean symbol bigint object`,
    ),
    capsTypes: true,
    meta: /^\s*@\w+/,
  },
  cs: {
    line: ['//'],
    block: [['/*', '*/']],
    strings: ['"', "'"],
    multi: ['"""'],
    keywords: words(
      `${C_LIKE_KW} using record struct sealed partial override virtual internal ref out params is not and or when where select foreach goto lock checked unchecked fixed sizeof stackalloc operator implicit explicit event delegate base object string int long short byte bool decimal double float char uint ulong ushort sbyte dynamic required init with nameof default`,
    ),
    capsTypes: true,
    meta: /^\s*(#\w+|@\w+|\[[A-Z]\w*)/,
  },
  java: {
    line: ['//'],
    block: [['/*', '*/']],
    strings: ['"', "'"],
    multi: ['"""'],
    keywords: words(
      `${C_LIKE_KW} package final synchronized volatile transient native throws assert int long short byte boolean double float char fun val when is object companion data sealed open override internal lateinit suspend`,
    ),
    capsTypes: true,
    meta: /^\s*@\w+/,
  },
  go: {
    line: ['//'],
    block: [['/*', '*/']],
    strings: ['"', "'"],
    multi: ['`'],
    keywords: words(
      'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota string int int64 int32 uint byte rune bool error float64 any',
    ),
    capsTypes: true,
  },
  rust: {
    line: ['//'],
    block: [['/*', '*/']],
    strings: ['"'],
    keywords: words(
      'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while i32 i64 u8 u32 u64 usize f64 bool str String Vec Option Result Some None Ok Err',
    ),
    capsTypes: true,
    meta: /^\s*#!?\[/,
  },
  py: {
    line: ['#'],
    strings: ["'", '"'],
    multi: ['"""', "'''"],
    keywords: words(
      'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self match case',
    ),
    capsTypes: true,
    meta: /^\s*@\w+/,
  },
  rb: {
    line: ['#'],
    strings: ["'", '"'],
    keywords: words(
      'begin end def class module if elsif else unless while until for in do return yield nil true false self require include extend attr_accessor private protected then case when rescue ensure',
    ),
    capsTypes: true,
  },
  php: {
    line: ['//', '#'],
    block: [['/*', '*/']],
    strings: ["'", '"'],
    keywords: words(`${C_LIKE_KW} function echo namespace use require include fn match array`),
    capsTypes: true,
  },
  sh: {
    line: ['#'],
    strings: ["'", '"'],
    keywords: words(
      'if then else elif fi for while do done case esac in function return export local set echo exit',
    ),
  },
  sql: {
    line: ['--'],
    block: [['/*', '*/']],
    strings: ["'"],
    keywords: words(
      'select from where and or not insert into values update set delete create table alter drop index primary key foreign references join left right inner outer on group by order having limit offset as null is in like between distinct union all case when then else end with returning default unique constraint view if exists cascade begin commit rollback SELECT FROM WHERE AND OR NOT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX PRIMARY KEY FOREIGN REFERENCES JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER HAVING LIMIT OFFSET AS NULL IS IN LIKE BETWEEN DISTINCT UNION ALL CASE WHEN THEN ELSE END WITH RETURNING DEFAULT UNIQUE CONSTRAINT VIEW IF EXISTS CASCADE BEGIN COMMIT ROLLBACK',
    ),
  },
  yaml: {
    line: ['#'],
    strings: ["'", '"'],
    keywords: words('true false null yes no on off'),
  },
  css: {
    block: [['/*', '*/']],
    strings: ["'", '"'],
    keywords: words('important media import supports keyframes'),
  },
  json: { strings: ['"'], keywords: words('true false null') },
  html: { block: [['<!--', '-->']], strings: ['"', "'"], keywords: new Set(), markup: true },
  docker: {
    line: ['#'],
    strings: ['"', "'"],
    keywords: words(
      'FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS',
    ),
  },
};
LANGS.razor = {
  ...LANGS.cs!,
  markup: true,
  block: [
    ['@*', '*@'],
    ['<!--', '-->'],
    ['/*', '*/'],
  ],
};
LANGS.vue = {
  ...LANGS.ts!,
  markup: true,
  block: [
    ['<!--', '-->'],
    ['/*', '*/'],
  ],
};
LANGS.toml = { ...LANGS.yaml! };

const EXT: Record<string, string> = {
  ts: 'ts',
  tsx: 'ts',
  mts: 'ts',
  cts: 'ts',
  js: 'ts',
  jsx: 'ts',
  mjs: 'ts',
  cjs: 'ts',
  svelte: 'vue',
  vue: 'vue',
  cs: 'cs',
  csx: 'cs',
  razor: 'razor',
  cshtml: 'razor',
  fs: 'cs',
  java: 'java',
  kt: 'java',
  kts: 'java',
  scala: 'java',
  groovy: 'java',
  gradle: 'java',
  swift: 'java',
  dart: 'java',
  c: 'java',
  h: 'java',
  cpp: 'java',
  cc: 'java',
  hpp: 'java',
  go: 'go',
  rs: 'rust',
  py: 'py',
  rb: 'rb',
  php: 'php',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  ps1: 'sh',
  env: 'sh',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  ini: 'toml',
  properties: 'toml',
  css: 'css',
  scss: 'css',
  less: 'css',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  csproj: 'html',
  props: 'html',
  targets: 'html',
  xaml: 'html',
};

/** The language of a file, or null when it is not one we colour. */
export function languageOf(path: string): string | null {
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (/^(Dockerfile|Containerfile)(\..+)?$|\.Dockerfile$/i.test(base)) return 'docker';
  if (/^(Makefile|\.bashrc|\.profile)$/.test(base)) return 'sh';
  if (/^\.env(\..+)?$/.test(base)) return 'sh';
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : '';
  return EXT[ext] ?? null;
}

const NUMBER = /^(0x[\da-f_]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?)[a-z]*/i;
const WORD = /^[A-Za-z_$][\w$]*/;

/** Tokens of each line, with state carried over lines (comments and strings that span lines). */
export function highlightLines(lang: string | null, lines: string[]): Token[][] {
  const L = lang ? LANGS[lang] : undefined;
  if (!L) return lines.map((l) => [{ kind: 'plain', text: l }]);
  let open: { kind: 'comment' | 'string'; close: string } | null = null;
  const out: Token[][] = [];
  for (const line of lines) {
    const toks: Token[] = [];
    const push = (kind: TokenKind, text: string) => {
      if (!text) return;
      const last = toks.at(-1);
      if (last && last.kind === kind) last.text += text;
      else toks.push({ kind, text });
    };
    let i = 0;
    if (L.meta && !open) {
      const m = L.meta.exec(line);
      if (m && !L.markup) {
        push('plain', line.slice(0, m[0].length - m[0].trimStart().length));
        push('meta', m[0].trimStart());
        i = m[0].length;
      }
    }
    let inTag = false;
    while (i < line.length) {
      if (open) {
        const end = line.indexOf(open.close, i);
        if (end < 0) {
          push(open.kind, line.slice(i));
          i = line.length;
          break;
        }
        push(open.kind, line.slice(i, end + open.close.length));
        i = end + open.close.length;
        open = null;
        continue;
      }
      const rest = line.slice(i);
      const lc = L.line?.find((c) => rest.startsWith(c));
      if (lc && !(lc === '#' && L.markup)) {
        push('comment', rest);
        break;
      }
      const bc = L.block?.find(([a]) => rest.startsWith(a));
      if (bc) {
        open = { kind: 'comment', close: bc[1] };
        push('comment', bc[0]);
        i += bc[0].length;
        continue;
      }
      const mq = L.multi?.find((q) => rest.startsWith(q));
      if (mq) {
        open = { kind: 'string', close: mq };
        push('string', mq);
        i += mq.length;
        continue;
      }
      const ch = line[i]!;
      if (
        L.strings.includes(ch) &&
        !(ch === "'" && /\w/.test(line[i - 1] ?? '') && lang !== 'sql')
      ) {
        let j = i + 1;
        while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
        const text = line.slice(i, j + 1);
        // A JSON or YAML key is a string followed by a colon.
        if ((lang === 'json' || lang === 'yaml') && /^\s*:/.test(line.slice(j + 1)))
          push('attr', text);
        else push(inTag ? 'string' : 'string', text);
        i = j + 1;
        continue;
      }
      if (L.markup) {
        const tag = /^<\/?([A-Za-z][\w.:-]*)/.exec(rest);
        if (tag) {
          push('punct', rest.startsWith('</') ? '</' : '<');
          push('tag', tag[1]!);
          i += tag[0].length;
          inTag = true;
          continue;
        }
        if (inTag && (rest.startsWith('>') || rest.startsWith('/>'))) {
          const t = rest.startsWith('/>') ? '/>' : '>';
          push('punct', t);
          i += t.length;
          inTag = false;
          continue;
        }
        if (inTag) {
          const attr = /^[@:]?[A-Za-z_][\w.:-]*(?==)/.exec(rest);
          if (attr) {
            push('attr', attr[0]);
            i += attr[0].length;
            continue;
          }
        }
        if (lang === 'html' && !inTag) {
          const text = /^[^<]+/.exec(rest);
          if (text) {
            push('plain', text[0]);
            i += text[0].length;
            continue;
          }
        }
        if (rest.startsWith('@') && lang === 'razor') {
          const w = /^@[\w.]*/.exec(rest)![0];
          push('meta', w);
          i += w.length;
          continue;
        }
      }
      if (/\d/.test(ch) && !/[\w$]/.test(line[i - 1] ?? '')) {
        const n = NUMBER.exec(rest);
        if (n) {
          push('number', n[0]);
          i += n[0].length;
          continue;
        }
      }
      const w = WORD.exec(rest);
      if (w) {
        const word = w[0];
        const after = line.slice(i + word.length);
        if (lang === 'yaml' && /^\s*:/.test(after) && !line.slice(0, i).trim().replace(/^-\s*/, ''))
          push('attr', word);
        else if (lang === 'css' && /^\s*:/.test(after) && !line.slice(0, i).includes(':'))
          push('attr', word);
        else if (L.keywords.has(word)) push('keyword', word);
        else if (/^\s*\(/.test(after) && !/^[A-Z]{2,}$/.test(word)) push('function', word);
        else if (L.capsTypes && /^[A-Z]/.test(word)) push('type', word);
        else push('plain', word);
        i += word.length;
        continue;
      }
      push(/[{}()[\];,.<>=+\-*/%!&|?:^~]/.test(ch) ? 'punct' : 'plain', ch);
      i++;
    }
    out.push(toks.length ? toks : [{ kind: 'plain', text: '' }]);
  }
  return out;
}

/** Tailwind colour classes per kind, readable on white and on the dark viewer. */
export const TOKEN_CLASS: Record<TokenKind, string> = {
  comment: 'text-slate-400 italic dark:text-slate-500',
  string: 'text-emerald-700 dark:text-emerald-400',
  number: 'text-orange-600 dark:text-orange-300',
  keyword: 'text-violet-700 dark:text-violet-300',
  type: 'text-sky-700 dark:text-sky-300',
  function: 'text-blue-700 dark:text-blue-300',
  tag: 'text-rose-700 dark:text-rose-300',
  attr: 'text-amber-700 dark:text-amber-300',
  punct: 'text-slate-500 dark:text-slate-400',
  meta: 'text-fuchsia-700 dark:text-fuchsia-300',
  plain: '',
};
