import { describe, expect, it } from 'vitest';
import { highlightLines, languageOf } from '../src/lib/highlight';

const kinds = (lang: string, src: string) =>
  highlightLines(lang, src.split('\n')).map((l) =>
    l
      .filter((t) => t.kind !== 'plain' && t.kind !== 'punct')
      .map((t) => `${t.kind}:${t.text.trim()}`),
  );

describe('highlight', () => {
  it('knows languages by file name', () => {
    expect(languageOf('src/Pages/Orders.razor')).toBe('razor');
    expect(languageOf('api/Dockerfile')).toBe('docker');
    expect(languageOf('a/b.tsx')).toBe('ts');
    expect(languageOf('README')).toBeNull();
  });

  it('colours C# keywords, types, strings, numbers, attributes and comments', () => {
    expect(
      kinds(
        'cs',
        '[HttpGet("{id}")]\npublic async Task<OrderDto> Get(int id) => await Find(42); // x',
      ),
    ).toEqual([
      ['meta:[HttpGet', 'string:"{id}"'],
      [
        'keyword:public',
        'keyword:async',
        'type:Task',
        'type:OrderDto',
        'function:Get',
        'keyword:int',
        'keyword:await',
        'function:Find',
        'number:42',
        'comment:// x',
      ],
    ]);
  });

  it('carries block comments and template strings over lines', () => {
    expect(kinds('ts', '/* a\nb */ const x = `one\ntwo` + 1;')).toEqual([
      ['comment:/* a'],
      ['comment:b */', 'keyword:const', 'string:`one'],
      ['string:two`', 'number:1'],
    ]);
  });

  it('colours tags and attributes in Razor and HTML, and keys in YAML and JSON', () => {
    expect(kinds('razor', '<button class="btn" @onclick="Save">Go</button>')).toEqual([
      [
        'tag:button',
        'attr:class',
        'string:"btn"',
        'attr:@onclick',
        'string:"Save"',
        'type:Go',
        'tag:button',
      ],
    ]);
    expect(kinds('yaml', 'image: postgres:16 # db')).toEqual([
      ['attr:image', 'number:16', 'comment:# db'],
    ]);
    expect(kinds('json', '{"a": true}')).toEqual([['attr:"a"', 'keyword:true']]);
  });
});
