import { describe, expect, it } from 'vitest';
import { isSourceFile, outline } from '../src/lib/outline';

const names = (path: string, text: string) =>
  outline(path, text).map((s) => `${s.kind}:${s.name}@${s.line}${s.nested ? '>' : ''}`);

describe('code outline', () => {
  it('finds TypeScript classes, functions, arrow functions, methods and routes', () => {
    const ts = [
      "import x from 'y';",
      'export interface Order { id: string }',
      'export type Id = string;',
      'export class OrderService {',
      '  async place(order: Order): Promise<void> {',
      '    if (order) {',
      '    }',
      '  }',
      '}',
      'export async function main() {}',
      'export const charge = async (n: number) => n;',
      "app.post('/orders', handler);",
      '// function commented() {}',
    ].join('\n');
    expect(names('src/a.ts', ts)).toEqual([
      'interface:Order@2',
      'type:Id@3',
      'class:OrderService@4',
      'method:place@5>',
      'function:main@10',
      'function:charge@11',
      'route:POST /orders@12',
    ]);
  });

  it('knows Python, Go, Java/C# and Rust', () => {
    expect(names('a.py', 'class Shop:\n    def buy(self):\n        pass\ndef main():\n')).toEqual([
      'class:Shop@1',
      'method:buy@2>',
      'function:main@4',
    ]);
    expect(names('a.go', 'type Shop struct {}\nfunc (s *Shop) Buy() {}\nfunc main() {}\n')).toEqual(
      ['class:Shop@1', 'method:Buy@2', 'function:main@3'],
    );
    expect(names('A.java', 'public class Shop {\n  public void buy(int n) {\n  }\n}\n')).toEqual([
      'class:Shop@1',
      'method:buy@2>',
    ]);
    expect(
      names('a.rs', 'pub struct Shop;\nimpl Shop {\n    pub fn buy(&self) {}\n}\nfn main() {}\n'),
    ).toEqual(['class:Shop@1', 'class:Shop@2', 'method:buy@3>', 'function:main@5']);
  });

  it('leaves other files alone', () => {
    expect(outline('README.md', '# class Foo')).toEqual([]);
    expect(isSourceFile('src/x.ts')).toBe(true);
    expect(isSourceFile('package.json')).toBe(false);
  });
});
