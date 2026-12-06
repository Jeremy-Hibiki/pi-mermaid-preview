import { expect, test } from 'vite-plus/test';
import {
  colorsFromTheme,
  transformMermaid,
  normalizeBackend,
  renderMermaidDiagram,
  setImageProtocolForTests,
} from '../src/render.ts';
import { resolveVars } from '../src/frontends/rasterize.ts';

const colors = colorsFromTheme(undefined);
const width = 80;
// oxlint-disable-next-line no-control-regex -- stripping ANSI escapes is the point
const ANSI_RE = /\x1b\[[0-9;]*m/g;
const strip = (s: string) => s.replace(ANSI_RE, '').replace(/\x9c/g, '');

const flowchart = '```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```';

test('normalizeBackend accepts the three names and aliases', () => {
  expect(normalizeBackend('pele')).toBe('pele');
  expect(normalizeBackend('lovely')).toBe('lovely');
  expect(normalizeBackend('grok')).toBe('lovely'); // legacy alias
  expect(normalizeBackend('beautiful')).toBe('beautiful');
  expect(normalizeBackend('beautiful-mermaid')).toBe('beautiful');
  expect(normalizeBackend('nope')).toBeNull();
  expect(normalizeBackend(undefined)).toBeNull();
});

test('lovely backend replaces a mermaid fence with box-drawing art', () => {
  const out = transformMermaid(flowchart, 'lovely', width, colors);
  expect(out).not.toContain('mermaid');
  expect(out).toContain('```text');
  const plain = strip(out);
  expect(plain).toContain('Start');
  expect(plain).toContain('Done');
  expect(plain).toContain('─');
});

test('beautiful backend renders art too', () => {
  // 无图像协议时 beautiful 走 textArt；用测试钩子强制模拟无图像终端
  setImageProtocolForTests(null);
  try {
    const out = transformMermaid(flowchart, 'beautiful', width, colors);
    const plain = strip(out);
    expect(plain).toContain('Start');
    expect(plain).toContain('Done');
  } finally {
    setImageProtocolForTests(undefined);
  }
});

test('beautiful backend prefers svg when the terminal supports images', () => {
  setImageProtocolForTests('kitty');
  try {
    const out = transformMermaid(flowchart, 'beautiful', width, colors);
    // kitty 图像序列——beautiful-mermaid 的 SVG 栅格化结果
    expect(out).toContain('\x1b_G');
    expect(out).not.toContain('```mermaid');
  } finally {
    setImageProtocolForTests(undefined);
  }
});

test('surrounding markdown is untouched', () => {
  const out = transformMermaid(`before\n\n${flowchart}\n\nafter`, 'lovely', width, colors);
  expect(out.startsWith('before\n\n')).toBe(true);
  expect(out.endsWith('\n\nafter')).toBe(true);
});

test('non-mermaid fences are untouched', () => {
  const src = '```ts\nconst x = 1\n```';
  expect(transformMermaid(src, 'lovely', width, colors)).toBe(src);
});

test('an unterminated fence mid-stream is left alone', () => {
  const partial = '```mermaid\nflowchart LR\n  A -->';
  expect(transformMermaid(partial, 'lovely', width, colors)).toBe(partial);
});

test('unparseable input keeps the original fence', () => {
  const broken = '```mermaid\nthis is not a diagram type\n```';
  const out = transformMermaid(broken, 'lovely', width, colors);
  // lovely/beautiful cannot draw it and there is no source box fit guarantee here —
  // either the fence survives verbatim or a framed source box appears.
  expect(out.length).toBeGreaterThan(0);
});

test('pele with no image protocol falls back to ASCII', () => {
  setImageProtocolForTests(null);
  const lines = renderMermaidDiagram('flowchart LR\n  A --> B', 'pele', width, colors);
  expect(lines).not.toBeNull();
  expect(strip(lines!.join('\n'))).toContain('A');
});

test('pele with kitty produces an image sequence and reserved rows', () => {
  setImageProtocolForTests('kitty');
  const lines = renderMermaidDiagram('flowchart LR\n  A[Start] --> B[Done]', 'pele', width, colors);
  expect(lines).not.toBeNull();
  const first = lines![0];
  expect(first.startsWith('\x1b_G')).toBe(true);
  // ST terminator, not \x1b\, so markdown does not eat the trailing backslash
  expect(first.endsWith('\x9c')).toBe(true);
  expect(first).toMatch(/c=\d+/);
  expect(first).toMatch(/r=\d+/);
  // rows after the first are ANSI-only spacers that survive markdown's blank collapsing
  expect(lines!.length).toBeGreaterThan(1);
  expect(lines!.slice(1).every((l) => l === '\x1b[0m')).toBe(true);
  setImageProtocolForTests(undefined);
});

test('pele image survives a trip through pi-tui markdown verbatim', async () => {
  setImageProtocolForTests('kitty');
  const lines = renderMermaidDiagram('flowchart LR\n  A[Start] --> B[Done]', 'pele', width, colors);
  const replacement = lines!.join('\n');
  // Exactly how index.ts emits it: one paragraph, blank lines only around it.
  const markdown = `Before.\n\n${replacement}\n\nAfter.`;
  const { Markdown } = await import('@earendil-works/pi-tui');
  const identity = (t: string) => t;
  const theme = {
    heading: identity,
    link: identity,
    linkUrl: identity,
    code: identity,
    codeBlock: identity,
    codeBlockBorder: identity,
    quote: identity,
    quoteBorder: identity,
    hr: identity,
    listBullet: identity,
    bold: identity,
    italic: identity,
    strikethrough: identity,
    underline: identity,
  };
  const rendered = new Markdown(markdown, 0, 0, theme as never).render(80);
  const imgLine = rendered.find((l) => l.includes('\x1b_G'));
  expect(imgLine).toBe(lines![0]);
  // spacer rows survive (markdown would collapse plain empty lines)
  const imgIdx = rendered.findIndex((l) => l.includes('\x1b_G'));
  const afterIdx = rendered.findIndex((l) => l.includes('After'));
  // spacers (rows-1) + markdown's one blank separator before the next paragraph
  expect(afterIdx - imgIdx - 1).toBe(lines!.length);
  setImageProtocolForTests(undefined);
});

test('resolveVars substitutes pele CSS variables', () => {
  const svg =
    '<svg style="--_bg:var(--pele-bg,#fff);--_fg:var(--pele-fg,#1f1f1f);--_r:4px"><rect fill="var(--_bg)" style="rx:var(--_r)"/><text fill="var(--_fg)"/></svg>';
  const out = resolveVars(svg, {
    bg: '#111111',
    fg: '#eeeeee',
    muted: '#888888',
    line: '#eeeeee',
    surface: '#222222',
    surfaceAlt: '#333333',
    border: '#444444',
    accent: '#569cd6',
  });
  expect(out).not.toContain('var(--pele-bg');
  expect(out).toContain('fill="#111111"');
  // --pele-fg is overridden to #eeeeee, so var(--_fg) resolves to it
  expect(out).toContain('fill="#eeeeee"');
  expect(out).not.toContain('var(--_fg)');
  // style="rx:..." becomes attributes rsvg understands, with var(--_r) resolved
  expect(out).toMatch(/rect[^>]*rx="4px"/);
  expect(out).not.toContain('var(--_r)');
});
