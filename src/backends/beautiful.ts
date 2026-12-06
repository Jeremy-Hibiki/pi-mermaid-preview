// beautiful-mermaid 引擎后端：双产物引擎。
//   svg      renderMermaidSVG（flowchart/state/sequence/class/er/xychart）
//   textArt  renderMermaidASCII——但它输出的是已上色的 ANSI 字符串，没有语义
//            span 结构。适配：用 'none' 色模式拿纯文本行，整行归为 text 类别，
//            让前端按统一语义模型上色。
// 颜色决策全部留给前端；引擎这里只用 colorMode:'none' 拿骨架。

import { renderMermaidASCII, renderMermaidSVG } from 'beautiful-mermaid';
import { hash, memoArtifact } from '../common.ts';
import type {
  BackendRenderContext,
  MermaidEngineBackend,
  RenderArtifact,
  StyledSpan,
} from '../types.ts';

function plainRows(text: string): StyledSpan[][] {
  return text.split('\n').map((line) => [{ text: line, cls: 'text' as const }]);
}

export class BeautifulBackend implements MermaidEngineBackend {
  readonly name = 'beautiful';
  readonly outputs = ['textArt', 'svg'] as const;

  render(
    source: string,
    { widthCells, isDark, prefer }: BackendRenderContext,
  ): RenderArtifact | null {
    return memoArtifact(`beautiful|${hash(source)}|${widthCells}|${isDark}|${prefer}`, () =>
      this.renderUncached(source, widthCells, isDark, prefer),
    ) as RenderArtifact | null;
  }

  private renderSvgArtifact(source: string, isDark: boolean): RenderArtifact | null {
    try {
      const svg = renderMermaidSVG(source, {
        bg: isDark ? '#1e1e1e' : '#ffffff',
        fg: isDark ? '#d4d4d4' : '#27272a',
      });
      return { kind: 'svg', svg };
    } catch {
      return null;
    }
  }

  private renderUncached(
    source: string,
    widthCells: number,
    isDark: boolean,
    prefer?: 'svg' | 'textArt',
  ): RenderArtifact | null {
    // prefer svg（终端支持图像时调度层的提示）：SVG 是 beautiful-mermaid 的招牌产物
    if (prefer === 'svg') {
      const svgArt = this.renderSvgArtifact(source, isDark);
      if (svgArt) return svgArt;
    }
    // textArt 优先——终端文本图是这个库的强项
    try {
      const out = renderMermaidASCII(source, { useAscii: false, colorMode: 'none' });
      const rows = plainRows(out);
      const width = Math.max(0, ...out.split('\n').map((l) => l.length));
      if (width <= widthCells) {
        return { kind: 'textArt', rows, widthCells: width };
      }
    } catch {
      // fall through to svg
    }
    // SVG 兜底：xychart 等 ASCII 画不了的类型
    return this.renderSvgArtifact(source, isDark);
  }
}
