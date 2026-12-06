// pi-mermaid 的两层架构：后端（Mermaid 引擎）× 前端（渲染技术）。
//
// 后端只负责把 Mermaid 源码变成一种类型化产物（artifact）：
//   svg      引擎布局后的 SVG 文本（pele、beautiful 支持）
//   textArt  终端文本图，行内分语义段（border/text/edge/…），供前端上色
//
// 前端只负责把某种产物变成 markdown transformer 能用的替换行：
//   kitty-image  svg → PNG 栅格化 → Kitty/iTerm2 内联图像序列
//   ansi-text    textArt → 语义段按 pi 主题上色的 ANSI 行
//   plain-text   textArt → 去色纯文本行
//
// 两层通过产物类型解耦：后端声明 outputs，前端声明 input，dispatch 按类型组合。

/** 一段带语义类别的文本（终端文本图的组成单位）。 */
export interface StyledSpan {
  text: string;
  cls: SpanClass;
}

/** 语义类别，与 grok-mermaid 的 Cls 对齐；beautiful 的命名在适配层映射过来。 */
export type SpanClass = 'border' | 'text' | 'edge' | 'edgeLabel' | 'title' | 'none';

/** 后端产物：SVG 文本，或按行组织的语义文本图。 */
export type RenderArtifact =
  | { kind: 'svg'; svg: string; widthPx?: number; heightPx?: number }
  | { kind: 'textArt'; rows: StyledSpan[][]; widthCells: number };

export type ArtifactKind = RenderArtifact['kind'];

/** 后端一次渲染需要知道的东西。 */
export interface BackendRenderContext {
  /** 终端可用内容宽度（单元格列数）。 */
  widthCells: number;
  /** 是否暗色主题（引擎端主题决策用，例如 SVG 配色）。 */
  isDark: boolean;
  /** 调度层提示：终端支持内联图像时双产物引擎应优先 SVG。 */
  prefer?: 'svg' | 'textArt';
}

/**
 * Mermaid 引擎后端。render() 返回类型化产物，null 表示该引擎画不了这张图
 * （不支持的类型、语法错误到无法恢复、布局过大等）——由调度层走回退链。
 */
export interface MermaidEngineBackend {
  readonly name: string;
  /** 该引擎能产出哪些产物类型。 */
  readonly outputs: readonly ArtifactKind[];
  render(source: string, context: BackendRenderContext): RenderArtifact | null;
}

/** 前端一次渲染需要知道的东西。 */
export interface FrontendRenderContext {
  /** 终端可用内容宽度（单元格列数）。 */
  widthCells: number;
  colors: import('./common.ts').MermaidColors;
}

/**
 * 渲染技术前端。consume() 返回 markdown transformer 的最终替换行，
 * null 表示此前端处理不了该产物（比如无内联图像能力），由调度层回退。
 */
export interface MermaidFrontend {
  readonly name: string;
  /** 此前端消费的产物类型。 */
  readonly input: ArtifactKind;
  consume(artifact: RenderArtifact, context: FrontendRenderContext): string[] | null;
}

/** 后端 × 前端的天然兼容：产物类型匹配即可组合。 */
export function compatible(backend: MermaidEngineBackend, frontend: MermaidFrontend): boolean {
  return backend.outputs.includes(frontend.input);
}
