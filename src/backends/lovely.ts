// lovely-mermaid 引擎后端：Unicode box-drawing 语义文本图。
//（pi 内置同款渲染器；覆盖 flowchart/state/class/er/sequence/pie/mindmap/timeline/gitGraph）
// 产物是 textArt——带语义类别的 span 行，上色是前端的事。

import { createRequire } from 'node:module';
import { hash, memoArtifact } from '../common.ts';
import type {
  BackendRenderContext,
  MermaidEngineBackend,
  RenderArtifact,
  StyledSpan,
} from '../types.ts';

const requireModule = createRequire(import.meta.url);

interface LovelyArt {
  plain: string[];
  styled: { text: string; role: string }[][];
  width: number;
  warnings: string[];
}

interface LovelyModule {
  render(src: string): LovelyArt | null;
  sourceBox(
    src: string,
    maxWidth?: number,
  ): { plain: string[]; styled?: { text: string; role: string }[][] };
}

let lovelyModule: LovelyModule | undefined;
function requireLovely(): LovelyModule {
  if (!lovelyModule) lovelyModule = requireModule('lovely-mermaid') as LovelyModule;
  return lovelyModule;
}

const VALID_CLASSES = new Set(['border', 'text', 'edge', 'edgeLabel', 'title', 'none']);

function toSpans(
  rows: { text: string; role: string }[][] | undefined,
  plain: string[],
): StyledSpan[][] {
  if (rows) {
    return rows.map((row) =>
      row.map((span) => ({
        text: span.text,
        cls: (VALID_CLASSES.has(span.role) ? span.role : 'none') as StyledSpan['cls'],
      })),
    );
  }
  // sourceBox 旧版无 styled：整行按 text 处理
  return plain.map((line) => [{ text: line, cls: 'text' as const }]);
}

export class LovelyBackend implements MermaidEngineBackend {
  readonly name = 'lovely';
  readonly outputs = ['textArt'] as const;

  render(source: string, { widthCells }: BackendRenderContext): RenderArtifact | null {
    return memoArtifact(`lovely|${hash(source)}|${widthCells}`, () =>
      this.renderUncached(source, widthCells),
    ) as RenderArtifact | null;
  }

  private renderUncached(source: string, widthCells: number): RenderArtifact | null {
    const grok = requireLovely();
    try {
      const art = grok.render(source);
      if (art && art.width <= widthCells) {
        return { kind: 'textArt', rows: toSpans(art.styled, art.plain), widthCells: art.width };
      }
      // 过宽或画不了：带框源码兜底，按可用宽度硬换行
      const box = grok.sourceBox(source, widthCells);
      if (box && Math.max(...box.plain.map((l) => l.length)) <= widthCells) {
        return {
          kind: 'textArt',
          rows: toSpans(box.styled, box.plain),
          widthCells: Math.max(...box.plain.map((l) => l.length)),
        };
      }
    } catch {
      // fall through
    }
    return null;
  }
}
