// kitty-image 前端：SVG 产物 → PNG → Kitty/iTerm2 内联图像行。
//
// 协议编码、cell 几何、能力检测全部走 pi-tui（pi 本体共享的渲染库）；
// 本地只有 markdown 适配：ST 终止符替换、ANSI-only 占位行。
// 栅格化经 rasterize.ts（rsvg-convert 或 ImageMagick）；pele 的 CSS 变量
// 在这里按 pi 主题实例化——主题感知是前端职责。

/* oxlint-disable no-control-regex -- matching the ESC\ terminator is the point */
import {
  allocateImageId,
  encodeKitty,
  getCapabilities,
  getPngDimensions,
  renderImage,
  setCapabilityOverrides,
  type ImageProtocol,
} from '@earendil-works/pi-tui';
import { hash, memoLines, tokenHex } from '../common.ts';
import { flattenSvgColors, rasterizeCached, resolveVars, type PelePalette } from './rasterize.ts';
import type { FrontendRenderContext, MermaidFrontend, RenderArtifact } from '../types.ts';

export type { ImageProtocol };

/** pi 视角的内联图像协议（pi-tui 检测，含 PI_IMAGE_PROTOCOL 覆盖）。 */
export function detectImageProtocol(): ImageProtocol {
  return getCapabilities().images;
}

let imageProtocolOverride: ImageProtocol | undefined;

/**
 * 测试钩子：强制协议检测结果（undefined 恢复真实检测）。
 * pi-tui 的 renderImage 内部自己跑 getCapabilities()，所以只覆盖本模块的入口判断
 * 不够——必须同步驱动 pi-tui 的环境级检测（PI_IMAGE_PROTOCOL + resetCapabilities）。
 */
export function setImageProtocolForTests(protocol: ImageProtocol | undefined) {
  imageProtocolOverride = protocol;
  // pi-tui 的 renderImage 内部自己跑 getCapabilities()——env 来不及生效时
  //（进程已跑过检测），用显式 override 才能同步。
  setCapabilityOverrides({ images: protocol === undefined ? undefined : protocol } as never);
}

function currentProtocol(): ImageProtocol {
  return imageProtocolOverride !== undefined ? imageProtocolOverride : detectImageProtocol();
}

/**
 * kitty 序列重编码：`\x1b\\` 终止符换成 ST(`\x9c`)。序列要穿过 pi 的
 * markdown inline 解析，末尾转义反斜杠会被吃掉；ST 是协议允许的等价终止符。
 */
function encodeKittySt(base64Data: string, options: Parameters<typeof encodeKitty>[1]): string {
  return encodeKitty(base64Data, options).replace(/\x1b\\/g, '\x9c');
}

/**
 * PNG → markdown 替换行数组 [图像行, 占位行, ...]。
 *
 * 这些行必须以单换行接成一个 markdown 段落——跨空行时 markdown 会丢弃尾部。
 * 占位行是 ANSI-only 行（`\x1b[0m`）而不是空串：pi 的 Markdown 组件会折叠
 * 段内真正的空行，但保留任何有内容的行，而这个 escape 渲染不可见。
 *
 * 几何、协议分支、kitty 元数据注册交给 pi-tui 的 renderImage。
 */
export function buildImageLines(
  png: Buffer,
  dims: { widthPx: number; heightPx: number },
  availableWidthCells: number,
): string[] | null {
  const protocol = currentProtocol();
  if (!protocol) return null;
  const base64 = png.toString('base64');
  // 固定让边：左右各留 PI_MERMAID_IMAGE_MARGIN 列（默认 4），不用百分比——
  // 百分比缩放会压缩像素、文字发虚。
  const marginRaw = Number(process.env.PI_MERMAID_IMAGE_MARGIN);
  const margin = Number.isFinite(marginRaw) && marginRaw >= 0 ? Math.floor(marginRaw) : 4;
  const maxWidth = Math.max(1, availableWidthCells - margin * 2);
  // 不放大：pi-tui 的 renderImage 会把小图撑到 maxWidthCells（scale 无上限），
  // 这里把 maxWidthCells 压到不超过图像自然宽度对应的列数，scale 封顶 1。
  // 终端单元格默认 9px 宽（pi-tui calculateImageCellSize 同款假设），
  // 无法查询真实值时这是通用近似；超宽图仍按 maxWidth 缩小（不可避免）。
  const CELL_WIDTH_PX = 9;
  const naturalColumns = Math.ceil(dims.widthPx / CELL_WIDTH_PX);
  const cappedWidth = Math.max(1, Math.min(maxWidth, naturalColumns));
  const result = renderImage(base64, dims, {
    maxWidthCells: cappedWidth,
    imageId: protocol === 'kitty' ? allocateImageId() : undefined,
    moveCursor: false,
  });
  if (!result) return null;
  if (protocol === 'iterm2') {
    const rowOffset = Math.max(0, result.rows - 1);
    const moveUp = rowOffset > 0 ? `\x1b[${rowOffset}A` : '';
    return [...Array.from({ length: rowOffset }, () => '\x1b[0m'), moveUp + result.sequence];
  }
  const sequence = encodeKittySt(base64, {
    columns: result.columns,
    rows: result.rows,
    imageId: result.imageId,
    moveCursor: false,
  });
  return [sequence, ...Array.from({ length: Math.max(0, result.rows - 1) }, () => '\x1b[0m')];
}

// ---------------------------------------------------------------------------
// pele SVG 的主题化：pele 的 CSS 变量在这里按 pi 主题实例化
// ---------------------------------------------------------------------------

function pelePalette(context: FrontendRenderContext): PelePalette {
  const dark = context.colors.isDark;
  const { tokens } = context.colors;
  return {
    bg: dark ? '#1e1e1e' : '#ffffff',
    fg: tokenHex(tokens, 'text', dark ? '#d4d4d4' : '#1f1f1f'),
    muted: tokenHex(tokens, 'muted', dark ? '#909090' : '#6e6e6e'),
    line: tokenHex(tokens, 'text', dark ? '#d4d4d4' : '#1f1f1f'),
    surface: tokenHex(tokens, 'selectedBg', dark ? '#2a2a2a' : '#f3f3f3'),
    surfaceAlt: dark ? '#333333' : '#e6e6e6',
    border: tokenHex(tokens, 'border', dark ? '#5a5a5a' : '#8a8a8a'),
    accent: tokenHex(tokens, 'accent', dark ? '#569cd6' : '#5b7bd5'),
    font: 'monospace',
  };
}

export class KittyImageFrontend implements MermaidFrontend {
  readonly name = 'kitty-image';
  readonly input = 'svg' as const;

  consume(artifact: RenderArtifact, context: FrontendRenderContext): string[] | null {
    if (artifact.kind !== 'svg') return null;
    if (!currentProtocol()) return null;
    const key = `kitty|${hash(artifact.svg)}|${context.widthCells}|${context.colors.isDark}`;
    return memoLines(key, () => this.consumeUncached(artifact, context));
  }

  private consumeUncached(
    artifact: Extract<RenderArtifact, { kind: 'svg' }>,
    context: FrontendRenderContext,
  ): string[] | null {
    try {
      // pele 的变量链实例化（对非 pele 的 SVG 是无害的 no-op）；
      // 通用扁平化（var/color-mix→hex）处理 beautiful-mermaid 等引擎的输出。
      const resolved = flattenSvgColors(resolveVars(artifact.svg, pelePalette(context)));
      const png = rasterizeCached(resolved, 1);
      if (!png) return null;
      const dims = getPngDimensions(png.toString('base64'));
      if (!dims) return null;
      return buildImageLines(png, dims, context.widthCells);
    } catch {
      return null;
    }
  }
}
