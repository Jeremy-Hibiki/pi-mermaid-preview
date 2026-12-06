// 调度层：后端（Mermaid 引擎）× 前端（渲染技术）的组合与回退。
//
// 后端产出类型化产物（svg / textArt），前端消费产物生成替换行；
// 两层只通过产物类型耦合（见 types.ts）。这里负责：
//   - 策略：哪些组合按什么顺序尝试
//   - 回退：当前组合失败时的降级链
//
// 默认策略（用户可通过 /mermaid 换引擎）：
//   pele 引擎       → kitty-image（SVG 内联图像）；无图像能力时降级 grok 引擎文本图
//   lovely 引擎     → ansi-text；画不了时 beautiful 引擎补位
//   beautiful 引擎  → ansi-text；画不了时 grok 引擎补位

import { BeautifulBackend } from './backends/beautiful.ts';
import { LovelyBackend } from './backends/lovely.ts';
import { PeleBackend } from './backends/pele.ts';
import type { MermaidColors } from './common.ts';
import { AnsiTextFrontend } from './frontends/ansi-text.ts';
import { detectImageProtocol } from './frontends/kitty-image.ts';
import { KittyImageFrontend } from './frontends/kitty-image.ts';
import type {
  BackendRenderContext,
  FrontendRenderContext,
  MermaidEngineBackend,
  MermaidFrontend,
} from './types.ts';

export type BackendName = 'auto' | 'pele' | 'lovely' | 'beautiful';

export const BACKENDS: BackendName[] = ['auto', 'pele', 'lovely', 'beautiful'];

export function normalizeBackend(value: string | undefined): BackendName | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === 'beautiful-mermaid') return 'beautiful';
  if (v === 'grok') return 'lovely'; // legacy alias — grok-mermaid was replaced by lovely-mermaid
  if (v === 'auto' || v === 'pele' || v === 'lovely' || v === 'beautiful') return v as BackendName;
  return null;
}

// ---------------------------------------------------------------------------
// 注册表
// ---------------------------------------------------------------------------

export const engines: Record<Exclude<BackendName, 'auto'>, MermaidEngineBackend> = {
  pele: new PeleBackend(),
  lovely: new LovelyBackend(),
  beautiful: new BeautifulBackend(),
};

export const frontends = {
  kittyImage: new KittyImageFrontend(),
  ansiText: new AnsiTextFrontend(),
} satisfies Record<string, MermaidFrontend>;

/** 检测到的内联图像协议（kitty/iterm2/null），状态展示用。 */
export function getImageProtocol() {
  return detectImageProtocol();
}

// ---------------------------------------------------------------------------
// 组合渲染
// ---------------------------------------------------------------------------

function tryCombo(
  engine: MermaidEngineBackend,
  frontend: MermaidFrontend,
  source: string,
  backendCtx: BackendRenderContext,
  frontendCtx: FrontendRenderContext,
): string[] | null {
  const artifact = engine.render(source, backendCtx);
  if (!artifact) return null;
  return frontend.consume(artifact, frontendCtx);
}

/**
 * 渲染一个 mermaid 图的内容。返回 null 表示"保留原围栏不动"。
 * 引擎选择决定布局，前端选择决定渲染技术；失败沿降级链走。
 */
export interface DiagramRender {
  lines: string[];
  /** 实际产出该结果的引擎（auto 链下可能与请求的后端不同）。 */
  engine: Exclude<BackendName, 'auto'>;
}

function withEngine(
  lines: string[] | null,
  engine: Exclude<BackendName, 'auto'>,
): DiagramRender | null {
  return lines ? { lines, engine } : null;
}

/**
 * Like renderMermaidDiagram but also reports which engine actually produced the
 * output — relevant for the auto fallback chain.
 */
export function renderMermaidDiagramEx(
  source: string,
  backend: BackendName,
  width: number,
  colors: MermaidColors,
): DiagramRender | null {
  return renderMermaidDiagramImpl(source, backend, width, colors, true) as DiagramRender | null;
}

export function renderMermaidDiagram(
  source: string,
  backend: BackendName,
  width: number,
  colors: MermaidColors,
): string[] | null {
  return renderMermaidDiagramImpl(source, backend, width, colors, false) as string[] | null;
}

function renderMermaidDiagramImpl(
  source: string,
  backend: BackendName,
  width: number,
  colors: MermaidColors,
  withMeta: boolean,
): string[] | DiagramRender | null {
  const trimmed = source.trimEnd();
  if (!trimmed.trim()) return null;
  const backendCtx: BackendRenderContext = {
    widthCells: width,
    isDark: colors.isDark,
    // beautiful 的招牌是 SVG；终端能吃图像时优先 SVG，否则文本图
    prefer: backend === 'beautiful' && getImageProtocol() ? 'svg' : undefined,
  };
  const frontendCtx: FrontendRenderContext = { widthCells: width, colors };

  if (backend === 'auto') {
    // 自动链：pele → beautiful svg（仅图像终端）→ beautiful textArt → lovely
    const finish = (lines: string[] | null, engine: Exclude<BackendName, 'auto'>) =>
      lines ? (withMeta ? withEngine(lines, engine) : lines) : null;
    const peleOut = tryCombo(engines.pele, frontends.kittyImage, trimmed, backendCtx, frontendCtx);
    if (peleOut) return finish(peleOut, 'pele');
    if (getImageProtocol()) {
      const svgOut = tryCombo(
        engines.beautiful,
        frontends.kittyImage,
        trimmed,
        { ...backendCtx, prefer: 'svg' },
        frontendCtx,
      );
      if (svgOut) return finish(svgOut, 'beautiful');
    }
    const bOut = tryCombo(engines.beautiful, frontends.ansiText, trimmed, backendCtx, frontendCtx);
    if (bOut) return finish(bOut, 'beautiful');
    return finish(
      tryCombo(engines.lovely, frontends.ansiText, trimmed, backendCtx, frontendCtx),
      'lovely',
    );
  }

  if (backend === 'pele') {
    // 首选：pele SVG → kitty 内联图像
    const wrap = (lines: string[] | null, engine: Exclude<BackendName, 'auto'>) =>
      lines ? (withMeta ? withEngine(lines, engine) : lines) : null;
    const image = tryCombo(engines.pele, frontends.kittyImage, trimmed, backendCtx, frontendCtx);
    if (image) return wrap(image, 'pele');
    // 降级：lovely/beautiful 文本图 → ANSI
    const lov = tryCombo(engines.lovely, frontends.ansiText, trimmed, backendCtx, frontendCtx);
    if (lov) return wrap(lov, 'lovely');
    return wrap(
      tryCombo(engines.beautiful, frontends.ansiText, trimmed, backendCtx, frontendCtx),
      'beautiful',
    );
  }

  if (backend === 'beautiful' && backendCtx.prefer === 'svg') {
    // SVG 优先路径：beautiful SVG → kitty-image，失败降级文本图
    const wrapB = (lines: string[] | null, engine: Exclude<BackendName, 'auto'>) =>
      lines ? (withMeta ? withEngine(lines, engine) : lines) : null;
    const svgFirst = tryCombo(
      engines.beautiful,
      frontends.kittyImage,
      trimmed,
      backendCtx,
      frontendCtx,
    );
    if (svgFirst) return wrapB(svgFirst, 'beautiful');
    const bText = tryCombo(
      engines.beautiful,
      frontends.ansiText,
      trimmed,
      { ...backendCtx, prefer: undefined },
      frontendCtx,
    );
    if (bText) return wrapB(bText, 'beautiful');
    return wrapB(
      tryCombo(engines.lovely, frontends.ansiText, trimmed, backendCtx, frontendCtx),
      'lovely',
    );
  }
  // 文本引擎 → ANSI 前端，另一文本引擎补位
  const other: BackendName = backend === 'lovely' ? 'beautiful' : 'lovely';
  const pick = (lines: string[] | null, engine: Exclude<BackendName, 'auto'>) =>
    lines ? (withMeta ? withEngine(lines, engine) : lines) : null;
  const primary = tryCombo(engines[backend], frontends.ansiText, trimmed, backendCtx, frontendCtx);
  if (primary) return pick(primary, backend as Exclude<BackendName, 'auto'>);
  return pick(
    tryCombo(engines[other], frontends.ansiText, trimmed, backendCtx, frontendCtx),
    other as Exclude<BackendName, 'auto'>,
  );
}

// Re-export for tests and external consumers
export { setImageProtocolForTests } from './frontends/kitty-image.ts';
export { colorsFromTheme } from './common.ts';
export type { MermaidColors } from './common.ts';

// ---------------------------------------------------------------------------
// Standalone fence-transform helper (used by tests and available to consumers
// that want replacement-style transformation; the extension itself renders
// append-style via agent_end + custom messages).
// ---------------------------------------------------------------------------

const MERMAID_FENCE_RE = /^(`{3,}|~{3,})[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/gm;

function fenceBlock(art: string[]): string {
  return '```text\n' + art.join('\n') + '\n```';
}

/** Image lines must sit outside fences — pi-tui passes image sequences through only in flow content. */
function blockReplacement(lines: string[]): string {
  if (lines.some((l) => l.includes('\x1b_G') || l.includes('\x1b]1337;File='))) {
    return lines.join('\n');
  }
  return fenceBlock(lines);
}

export function transformMermaid(
  markdown: string,
  backend: BackendName,
  width: number,
  colors: MermaidColors,
): string {
  return markdown.replace(MERMAID_FENCE_RE, (whole, _marks: string, body: string) => {
    const lines = renderMermaidDiagram(body, backend, width, colors);
    if (!lines) return whole;
    return '\n' + blockReplacement(lines) + '\n';
  });
}
