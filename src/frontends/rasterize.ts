// SVG → PNG rasterization for the pele backend.
//
// pele emits SVG styled entirely with CSS custom properties (`var(--_s)` etc.),
// which rsvg-convert and ImageMagick do not resolve. resolveVars() substitutes
// the fallback literals baked into pele's own `var(--pele-x, fallback)` chain
// before rasterizing, optionally overriding the pele palette first.
//
// Rendering uses whichever rasterizer the machine has: rsvg-convert (fast,
// accurate) or ImageMagick. Both run synchronously because markdown
// transformers are synchronous; results are memoized per SVG string.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export interface PelePalette {
  bg: string;
  fg: string;
  muted: string;
  line: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  accent: string;
  font?: string;
}

const PELE_VAR: Record<keyof Omit<PelePalette, 'font'>, string> = {
  bg: '--pele-bg',
  fg: '--pele-fg',
  muted: '--pele-muted',
  line: '--pele-line',
  surface: '--pele-surface',
  surfaceAlt: '--pele-surface-alt',
  border: '--pele-border',
  accent: '--pele-accent',
};

/**
 * Substitute pele's CSS variables with concrete colors.
 *
 * pele defines `--_bg: var(--pele-bg, #fff)` style chains on the root element
 * and uses `var(--_bg)` throughout. Step one resolves every
 * `var(--pele-x, fallback)` reference: to the palette override when given,
 * otherwise to pele's own fallback literal. Step two replaces `var(--_x)` with
 * the resolved `--_x` definitions collected from the root style attribute.
 */
export function resolveVars(svg: string, palette?: PelePalette): string {
  const overrides: Record<string, string> = {};
  if (palette) {
    for (const [key, cssVar] of Object.entries(PELE_VAR)) {
      const value = palette[key as keyof Omit<PelePalette, 'font'>];
      if (value) overrides[cssVar] = value;
    }
  }
  let out = svg.replace(
    /var\((--pele-[a-z0-9-]+),([^)]*)\)/g,
    (_m, name: string, fallback: string) => overrides[name] ?? fallback,
  );
  if (palette?.font) out = out.replace(/var\(--pele-font,([^)]*)\)/g, palette.font);
  // Collect the internal --_x definitions after substitution, then resolve uses.
  const styleMatch = out.match(/style="([^"]*)"/);
  const internal: Record<string, string> = {};
  if (styleMatch) {
    for (const m of styleMatch[1].matchAll(/(--_[a-z0-9]+)\s*:\s*([^;]+)/gi)) {
      internal[m[1]] = m[2].trim();
    }
  }
  for (const [name, value] of Object.entries(internal)) {
    out = out.split(`var(${name})`).join(value);
  }
  // rx/ry are attributes in SVG, not style properties — pele emits `style="rx:var(--_r)"`,
  // which no rasterizer understands. Move it into the attributes.
  out = out.replace(/style="rx:([^"]+?)"/g, 'rx="$1" ry="$1"');
  return out;
}

// ---------------------------------------------------------------------------
// Generic SVG color flattening — needed for beautiful-mermaid output.
// rsvg-convert supports neither var() chains nor color-mix(); both are
// resolved textually here before rasterization.
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] | null {
  const m = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(m)) return null;
  return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
}

function rgbHex(r: number, g: number, b: number): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Parse `X%` or bare number as a fraction; missing means implicit remainder. */
function pct(tok: string | undefined): number | undefined {
  if (!tok) return undefined;
  const m = tok.trim().match(/^([0-9.]+)%?$/);
  return m ? parseFloat(m[1]) / 100 : undefined;
}

/**
 * Evaluate `color-mix(in srgb, A p1%, B p2%)` for hex colors — srgb linear
 * interpolation of the two stops. Percentages are normalized; a missing stop
 * takes the remainder. Alpha compositing (non-opaque mixes) is approximated
 * by interpolating straight in srgb space, which is what rasterizers need.
 */
function evalColorMix(expr: string): string | null {
  const inner = expr.slice('color-mix('.length, -1);
  // strip leading "in srgb," / "in srgb-linear,"
  const body = inner.replace(/^\s*in\s+srgb(-linear)?\s*,/i, '');
  // split top-level commas (colors here are hex or var-free; nesting depth is 0 after the strip)
  const parts = body
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const stops = parts.map((part) => {
    const tokens = part.split(/\s+/);
    const colorTok = tokens[0];
    const rgb = hexToRgb(colorTok);
    if (!rgb) return null;
    return { rgb, w: pct(tokens[1]) };
  });
  if (stops.some((s) => s === null)) return null;
  const [a, b] = stops as { rgb: [number, number, number]; w: number | undefined }[];
  let wa = a.w;
  let wb = b.w;
  if (wa === undefined && wb === undefined) {
    wa = wb = 0.5;
  } else if (wa === undefined) {
    wa = 1 - (wb ?? 0);
  } else if (wb === undefined) {
    wb = 1 - wa;
  }
  const total = (wa ?? 0.5) + (wb ?? 0.5);
  const na = (wa ?? 0.5) / total;
  const nb = (wb ?? 0.5) / total;
  return rgbHex(
    a.rgb[0] * na + b.rgb[0] * nb,
    a.rgb[1] * na + b.rgb[1] * nb,
    a.rgb[2] * na + b.rgb[2] * nb,
  );
}

/**
 * Flatten an SVG's CSS color machinery into plain hex literals:
 *  1. parse `--name: value` custom-property definitions from the root style attribute
 *     and every <style> block (iteratively — definitions may reference other vars)
 *  2. substitute every `var(--name)` / `var(--name, fallback)` use
 *  3. evaluate `color-mix()` expressions over the now-literal colors
 *  4. strip @import lines (network fetches the rasterizer cannot do; the font
 *     falls back to system sans-serif)
 * Color keywords other than hex are left as-is (rasterizers know the named ones).
 */
/**
 * Balanced-paren expression substitution: walks the string once and replaces
 * `var(--name)` / `var(--name, fallback)` and `color-mix(...)` calls, tracking
 * paren depth so nested calls inside arguments are handled correctly.
 * Innermost calls are resolved first by recursion.
 */
function substituteCssFunctions(input: string, defs: Record<string, string>): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const rest = input.slice(i);
    const varMatch = rest.match(/^var\(\s*/);
    const mixMatch = rest.match(/^color-mix\(\s*/i);
    if (!varMatch && !mixMatch) {
      out += input[i];
      i++;
      continue;
    }
    const kind = varMatch ? 'var' : 'color-mix';
    const headLen = varMatch ? varMatch[0].length : mixMatch![0].length;
    // capture the balanced body
    let depth = 1;
    let j = i + headLen;
    while (j < input.length && depth > 0) {
      if (input[j] === '(') depth++;
      else if (input[j] === ')') depth--;
      if (depth > 0) j++;
    }
    if (depth !== 0) {
      out += input[i];
      i++;
      continue;
    }
    const body = input.slice(i + headLen, j);
    const resolvedBody = substituteCssFunctions(body, defs); // innermost first
    if (kind === 'var') {
      // var(--name) or var(--name, fallback) — split at the first top-level comma
      const comma = resolvedBody.indexOf(',');
      const name = (comma < 0 ? resolvedBody : resolvedBody.slice(0, comma)).trim();
      const fallback = comma < 0 ? undefined : resolvedBody.slice(comma + 1).trim();
      const value = defs[name] ?? fallback;
      out += value ?? input.slice(i, j + 1);
    } else {
      const mixed = evalColorMix(`color-mix(${resolvedBody})`);
      out += mixed ?? input.slice(i, j + 1);
    }
    i = j + 1;
  }
  return out;
}

/**
 * Flatten an SVG's CSS color machinery into plain hex literals:
 *  1. strip @import lines (network fetches the rasterizer cannot do)
 *  2. collect `--name: value` custom-property definitions (style attributes and
 *     <style> blocks), iterating since definitions may reference other vars
 *  3. substitute every var()/color-mix() via a balanced-paren parser
 * Color keywords other than hex are left as-is (rasterizers know the named ones).
 */
export function flattenSvgColors(svg: string, vars?: Record<string, string>): string {
  let out = svg.replace(/@import[^;]*;/g, '');
  for (let round = 0; round < 6; round++) {
    const defs: Record<string, string> = { ...vars };
    for (const m of out.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;}"']+)/g)) {
      defs[m[1]] = m[2].trim();
    }
    const before = out;
    out = substituteCssFunctions(out, defs);
    if (out === before) break;
  }
  return out;
}

/** Cached rasterizer lookup. */
let rasterizer: 'rsvg' | 'magick' | null | undefined;

function detectRasterizer(): 'rsvg' | 'magick' | null {
  if (rasterizer !== undefined) return rasterizer;
  for (const [kind, bin] of [
    ['rsvg', 'rsvg-convert'],
    ['magick', 'magick'],
  ] as const) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'pipe', timeout: 5000 });
      rasterizer = kind;
      return rasterizer;
    } catch {
      // try next
    }
  }
  rasterizer = null;
  return null;
}

/** Rasterize an SVG string to PNG bytes at `scale`. Returns null when no rasterizer exists or conversion fails. */
export function rasterizeSvg(svg: string, scale = 2): Buffer | null {
  const kind = detectRasterizer();
  if (!kind) return null;
  try {
    const args =
      kind === 'rsvg'
        ? ['-z', String(scale), '-f', 'png']
        : ['svg:-', '-density', String(scale * 96), 'png:-'];
    const out = execFileSync(kind === 'rsvg' ? 'rsvg-convert' : 'magick', args, {
      input: svg,
      timeout: 3000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.length > 24 && out[0] === 0x89 && out[1] === 0x50 ? out : null;
  } catch {
    return null;
  }
}

/** Memoization keyed on the resolved SVG string. Bounded LRU. */
const rasterCache = new Map<string, Buffer | null>();

export function rasterizeCached(resolvedSvg: string, scale = 2): Buffer | null {
  const key = createHash('sha1').update(resolvedSvg).digest('hex') + `@${scale}`;
  if (rasterCache.has(key)) return rasterCache.get(key) ?? null;
  const png = rasterizeSvg(resolvedSvg, scale);
  rasterCache.set(key, png);
  if (rasterCache.size > 64) rasterCache.delete(rasterCache.keys().next().value!);
  return png;
}
