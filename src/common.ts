// 共享基础设施：memoization、宽度测量、主题颜色抽取。
// 颜色转换一律走 pi-tui 的 parseColor/colorToHex/foregroundAnsi，不做手写换算。

/* oxlint-disable no-control-regex -- this module strips ANSI/ESC sequences deliberately */
import { createHash } from 'node:crypto';
import {
  colorToHex,
  foregroundAnsi,
  type Color,
  type TerminalColorMode,
} from '@earendil-works/pi-tui';

// ---------------------------------------------------------------------------
// 缓存 — transformer 每次重绘都会跑，一切按内容哈希 memoize
// ---------------------------------------------------------------------------

const CACHE_CAP = 100;
const lineCache = new Map<string, string[] | null>();
const artifactCache = new Map<string, unknown>();

export function memoLines(key: string, compute: () => string[] | null): string[] | null {
  if (lineCache.has(key)) return lineCache.get(key) ?? null;
  const value = compute();
  lineCache.set(key, value);
  if (lineCache.size > CACHE_CAP) lineCache.delete(lineCache.keys().next().value!);
  return value;
}

export function memoArtifact<T>(key: string, compute: () => T | null): T | null {
  if (artifactCache.has(key)) return (artifactCache.get(key) ?? null) as T | null;
  const value = compute();
  artifactCache.set(key, value);
  if (artifactCache.size > CACHE_CAP) artifactCache.delete(artifactCache.keys().next().value!);
  return value;
}

export function hash(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

// ---------------------------------------------------------------------------
// 宽度测量（box-drawing 字形在本场景都是单宽）
// ---------------------------------------------------------------------------

// oxlint-disable-next-line no-control-regex -- stripping ANSI escapes is the point
const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

export function maxLineWidth(lines: string[]): number {
  return Math.max(0, ...lines.map((l) => stripAnsi(l).length));
}

// ---------------------------------------------------------------------------
// 主题颜色 — 从 pi 的 Theme.colors token 表取值
// ---------------------------------------------------------------------------

export interface MermaidColors {
  /** pi-tui Color 值，直接来自主题 token 表。 */
  tokens: Record<string, Color | undefined>;
  colorMode: TerminalColorMode;
  isDark: boolean;
}

export function colorsFromTheme(theme: unknown): MermaidColors {
  const tokens = ((theme as { colors?: Record<string, Color | undefined> } | undefined)?.colors ??
    {}) as Record<string, Color | undefined>;
  let colorMode: TerminalColorMode = 'truecolor';
  try {
    colorMode =
      (theme as { getColorMode?: () => TerminalColorMode } | undefined)?.getColorMode?.() ??
      'truecolor';
  } catch {
    // keep default
  }
  const textHex = tokenHex(tokens, 'text');
  const isDark = textHex ? luminance(textHex) > 0.5 : true;
  return { tokens, colorMode, isDark };
}

function luminance(hex: string): number {
  const m = hex.replace(/^#/, '');
  if (m.length < 6) return 0.7;
  const r = parseInt(m.slice(0, 2), 16) / 255;
  const g = parseInt(m.slice(2, 4), 16) / 255;
  const b = parseInt(m.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** token → hex（pi-tui colorToHex 处理 indexed/oklch/rgb 全形态）。 */
export function tokenHex(
  tokens: Record<string, Color | undefined>,
  name: string,
  fallback = '#888888',
): string {
  const color = tokens[name];
  if (!color) return fallback;
  try {
    return colorToHex(color);
  } catch {
    return fallback;
  }
}

/** token → SGR 参数串（"38;2;r;g;b" 或 "38;5;n"），grok-mermaid AnsiTheme 的输入形态。 */
export function tokenSgr(
  tokens: Record<string, Color | undefined>,
  name: string,
  mode: TerminalColorMode,
  fallback: string,
): string {
  const color = tokens[name];
  if (!color) return fallback;
  try {
    return foregroundAnsi(color, mode)
      .replace(/^\x1b\[/, '')
      .replace(/m$/, '');
  } catch {
    return fallback;
  }
}
