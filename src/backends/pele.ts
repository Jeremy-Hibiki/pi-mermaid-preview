// pele 引擎后端：全图型 Mermaid → SVG。产物是原始 SVG 文本——
// CSS 变量替换、栅格化、终端注入全部是前端的事，引擎层不感知。

import { createRequire } from 'node:module';
import { hash, memoArtifact } from '../common.ts';
import type { BackendRenderContext, MermaidEngineBackend, RenderArtifact } from '../types.ts';

const requireModule = createRequire(import.meta.url);

interface PeleModule {
  render(
    source: string,
    options?: Record<string, unknown>,
  ): { svg: string; width: number; height: number };
}

let peleModule: PeleModule | undefined;
function requirePele(): PeleModule {
  if (!peleModule) peleModule = requireModule('pele') as PeleModule;
  return peleModule;
}

export class PeleBackend implements MermaidEngineBackend {
  readonly name = 'pele';
  readonly outputs = ['svg'] as const;

  render(source: string, _context: BackendRenderContext): RenderArtifact | null {
    return memoArtifact(`pele|${hash(source)}`, () =>
      this.renderUncached(source),
    ) as RenderArtifact | null;
  }

  private renderUncached(source: string): RenderArtifact | null {
    try {
      const result = requirePele().render(source, {});
      return { kind: 'svg', svg: result.svg, widthPx: result.width, heightPx: result.height };
    } catch {
      return null;
    }
  }
}
