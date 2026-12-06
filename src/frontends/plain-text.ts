// plain-text 前端：textArt 产物 → 去色纯文本行。
// 用于无颜色环境或显式选择；拼接语义段、忽略类别。

import { hash, memoLines } from '../common.ts';
import type { FrontendRenderContext, MermaidFrontend, RenderArtifact } from '../types.ts';

export class PlainTextFrontend implements MermaidFrontend {
  readonly name = 'plain-text';
  readonly input = 'textArt' as const;

  consume(artifact: RenderArtifact, _context: FrontendRenderContext): string[] | null {
    if (artifact.kind !== 'textArt') return null;
    const key = `plain|${hash(JSON.stringify(artifact.rows))}`;
    return memoLines(key, () => artifact.rows.map((row) => row.map((span) => span.text).join('')));
  }
}
