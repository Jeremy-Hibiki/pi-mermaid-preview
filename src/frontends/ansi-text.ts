// ansi-text 前端：textArt 产物 → 按 pi 主题上色的 ANSI 行。
//
// 语义类别 → 主题 token 的映射是前端策略；SGR 生成走 pi-tui 的
// foregroundAnsi（与 TUI 其余部分完全一致的颜色管线）。

import { foregroundAnsi } from '@earendil-works/pi-tui';
import { hash, memoLines } from '../common.ts';
import type {
  FrontendRenderContext,
  MermaidFrontend,
  RenderArtifact,
  SpanClass,
} from '../types.ts';

/** 语义类别 → pi 主题 token。text/none 不上色（跟随默认前景）。 */
const CLASS_TOKEN: Partial<Record<SpanClass, string>> = {
  border: 'border',
  edge: 'accent',
  edgeLabel: 'muted',
  title: 'muted',
};

const RESET = '\x1b[39m';

export function spansToAnsiLines(
  rows: RenderArtifact extends never ? never : { text: string; cls: SpanClass }[][],
  context: FrontendRenderContext,
): string[] {
  const { tokens, colorMode } = context.colors;
  return rows.map((row) => {
    let line = '';
    let open = false;
    for (const span of row) {
      const token = CLASS_TOKEN[span.cls];
      const color = token ? tokens[token] : undefined;
      if (!color) {
        if (open) {
          line += RESET;
          open = false;
        }
        line += span.text;
        continue;
      }
      line += foregroundAnsi(color, colorMode) + span.text + RESET;
      open = false;
    }
    if (open) line += RESET;
    return line;
  });
}

export class AnsiTextFrontend implements MermaidFrontend {
  readonly name = 'ansi-text';
  readonly input = 'textArt' as const;

  consume(artifact: RenderArtifact, context: FrontendRenderContext): string[] | null {
    if (artifact.kind !== 'textArt') return null;
    const key = `ansi|${hash(JSON.stringify(artifact.rows))}|${context.widthCells}|${context.colors.colorMode}`;
    return memoLines(key, () => spansToAnsiLines(artifact.rows, context));
  }
}
