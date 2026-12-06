// pi-mermaid: render ```mermaid diagrams inline in pi's terminal.
//
// Three backends, switchable at runtime:
//
//   pele      (default) SVG rendering via pele, rasterized (rsvg-convert or
//             ImageMagick) and shown as a Kitty/iTerm2 inline image. Falls
//             back to Unicode text art when the terminal cannot display images.
//   lovely    Unicode box-drawing art via lovely-mermaid (pi 内置同款引擎).
//   beautiful Unicode art via beautiful-mermaid.
//
// Architecture: message-level APPEND rendering (inspired by Gurpartap/pi-mermaid),
// not markdown-transformer replacement. pi 1.7+ ships a built-in mermaid transformer
// that runs before every extension transformer and consumes the ```mermaid fence,
// so a replacement-style transformer can never win that race. Instead we hook
// agent_end, extract mermaid blocks from the assistant reply, and append one
// display-only custom message per block (pi.registerMessageRenderer renders it).
// No competition with the built-in renderer, no fences lost — and the renderer
// re-runs on every invalidation, so backend switches and terminal resizes apply
// to existing diagrams immediately.
//
// Configuration:
//   PI_MERMAID_BACKEND=pele|lovely|beautiful  initial backend (default pele)
//   /mermaid [pele|lovely|beautiful]         show or switch the backend
//   PI_MERMAID_GUIDANCE=0                    do not extend the system prompt

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, MessageRenderer } from '@earendil-works/pi-coding-agent';
import { keyHint } from '@earendil-works/pi-coding-agent';
import {
  BACKENDS,
  colorsFromTheme,
  getImageProtocol,
  normalizeBackend,
  renderMermaidDiagramEx,
  type BackendName,
} from './render.ts';

const MESSAGE_TYPE = 'pi-mermaid';
const COLLAPSED_LINES = 14;
const MAX_BLOCKS = 5;

interface MermaidDetails {
  source: string;
  diagramHash: string;
}

/** Extract complete ```mermaid blocks (body text only) from a markdown document. */
export function extractMermaidBlocks(markdown: string, max = MAX_BLOCKS + 1): string[] {
  const re = /^(`{3,}|~{3,})[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/gm;
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null && blocks.length < max) {
    blocks.push(match[2]);
  }
  return blocks;
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) =>
      c && typeof c === 'object' && (c as { type?: string }).type === 'text'
        ? ((c as { text?: string }).text ?? '')
        : '',
    )
    .join('');
}

function hashOf(source: string): string {
  return createHash('sha1').update(source).digest('hex').slice(0, 12);
}

function mermaidGuidance(backend: BackendName): string {
  const backends = BACKENDS.join(', ');
  return `Mermaid diagrams written in \`\`\`mermaid code blocks are rendered inline in this terminal (active backend: ${backend}; others: ${backends} — the user switches with /mermaid). Rules for writing them:

- Prefer diagrams the terminal renders well: flowchart, stateDiagram, sequenceDiagram, classDiagram, erDiagram. ASCII backends cannot draw xychart, gitGraph, gantt, pie or mindmap well — use them only when needed.
- Keep diagrams narrow: short node labels, few parallel branches. The terminal is about 100 columns wide; wide diagrams fall back to showing the source.
- Do not paste ASCII-art or Unicode-art diagrams manually — write the mermaid source; the terminal renders it.
- The stored conversation keeps your mermaid source as written; only the display is transformed.`;
}

/**
 * Persist the backend choice across sessions. pi exposes no settings-write API for
 * extensions, so we merge `mermaid-preview.backend` into ~/.pi/agent/settings.json directly —
 * same file pi itself uses, key namespaced under `mermaid-preview` (pi's own mermaid
 * settings live under `markdown.mermaid`, no collision).
 */
function persistBackend(backend: BackendName) {
  try {
    const path = join(homedir(), '.pi', 'agent', 'settings.json');
    let settings: Record<string, unknown> = {};
    try {
      settings = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return; // missing or corrupt — don't clobber what we can't parse
    }
    const current = (settings['mermaid-preview'] as Record<string, unknown> | undefined)?.backend;
    if (current === backend) return;
    settings['mermaid-preview'] = {
      ...(settings['mermaid-preview'] as Record<string, unknown> | undefined),
      backend,
    };
    writeFileSync(path, JSON.stringify(settings, null, 2) + '\n');
  } catch {
    // best effort — persistence is a convenience, never a crash
  }
}

export default function piMermaid(pi: ExtensionAPI) {
  // 默认 auto：pele → beautiful svg → beautiful ascii → lovely 自动降级链；
  // 用户显式 /mermaid <backend> 后固定并持久化。
  let backend: BackendName = 'auto';
  let explicitBackend = false;
  let inTui = false;

  pi.on('session_start', (_event, ctx) => {
    inTui = ctx.mode === 'tui';
    // settings 只能在事件上下文里读——加载期调用 getSettings 会抛
    // "Extension runtime not initialized"，整个插件加载失败（本次事故根因）。
    if (!explicitBackend) {
      backend =
        normalizeBackend(
          (pi.getSettings() as { 'mermaid-preview'?: { backend?: string } })['mermaid-preview']
            ?.backend,
        ) ??
        normalizeBackend(process.env.PI_MERMAID_BACKEND) ??
        'auto';
    }
  });

  pi.on('before_agent_start', (event) => {
    if (!inTui || process.env.PI_MERMAID_GUIDANCE === '0') return;
    const sections = (event.systemPromptOptions.sections ??= {});
    sections.mermaid_rendering = mermaidGuidance(backend);
  });

  // ---------------------------------------------------------------------------
  // Message renderer: one custom component per diagram. The render pipeline runs
  // at display time inside render(width), so backend switches, theme changes and
  // terminal resizes all re-render existing diagrams with zero extra plumbing.
  // ---------------------------------------------------------------------------

  const renderMermaidMessage: MessageRenderer<MermaidDetails> = (message, { expanded }, theme) => {
    const source = message.details?.source;
    if (!source) return undefined;
    const inner = {
      render(width: number): string[] {
        const contentWidth = Math.max(20, width);
        const colors = colorsFromTheme(theme);
        const result = renderMermaidDiagramEx(source, backend, contentWidth, colors);
        const lines = result?.lines ?? null;
        const engineLabel = backend === 'auto' && result ? `auto→${result.engine}` : backend;
        const label = theme.fg(
          'customMessageLabel',
          theme.bold(`[Mermaid Preview - ${engineLabel}]`),
        );
        if (!lines) {
          return [
            label,
            theme.fg(
              'warning',
              '(diagram could not be rendered with this backend — try /mermaid lovely)',
            ),
          ];
        }
        const isImage = lines.some((l) => l.includes('\x1b_G') || l.includes('\x1b]1337;File='));
        // Collapsing applies to text art only: a half-drawn kitty image is worse than a tall one.
        if (isImage || lines.length <= COLLAPSED_LINES || expanded) {
          return [label, ...lines];
        }
        const hidden = lines.length - COLLAPSED_LINES;
        return [
          label,
          ...lines.slice(0, COLLAPSED_LINES),
          theme.fg(
            'muted',
            `... (${hidden} more lines, ${keyHint('app.tools.expand', 'to expand')})`,
          ),
        ];
      },
      invalidate() {},
    };
    return inner as never;
  };

  pi.registerMessageRenderer(MESSAGE_TYPE, renderMermaidMessage);

  // ---------------------------------------------------------------------------
  // Append one custom message per mermaid block after each assistant reply.
  // triggerTurn:false → display-only append, no model call. The content the model
  // sees is a one-line marker; the diagram source lives in details for rendering.
  // ---------------------------------------------------------------------------

  pi.on('agent_end', (event, ctx) => {
    if (!inTui) return;
    let assistantText = '';
    for (let i = event.messages.length - 1; i >= 0; i--) {
      const msg = event.messages[i];
      if (msg.role !== 'assistant') continue;
      assistantText = extractText(msg.content);
      if (assistantText.trim()) break;
    }
    if (!assistantText.includes('mermaid')) return;
    const blocks = extractMermaidBlocks(assistantText);
    if (blocks.length === 0) return;
    if (blocks.length > MAX_BLOCKS && ctx.hasUI) {
      ctx.ui.notify(
        `Found ${blocks.length} mermaid blocks, rendering first ${MAX_BLOCKS}.`,
        'warning',
      );
    }
    for (const block of blocks.slice(0, MAX_BLOCKS)) {
      const trimmed = block.trimEnd();
      if (!trimmed.trim()) continue;
      try {
        pi.sendMessage(
          {
            customType: MESSAGE_TYPE,
            display: true,
            content: `[pi-mermaid rendered diagram ${hashOf(trimmed)} — inline above; do not re-explain it unless asked]`,
            details: { source: trimmed, diagramHash: hashOf(trimmed) } satisfies MermaidDetails,
          },
          { triggerTurn: false },
        );
      } catch {
        // best effort — never break the session over a diagram
      }
    }
  });

  pi.registerCommand('mermaid', {
    description: `Show or switch the mermaid backend (${BACKENDS.join(' | ')})`,
    handler: async (args, ctx) => {
      const next = normalizeBackend(args);
      if (next) {
        backend = next;
        explicitBackend = true;
        persistBackend(next);
      } else if (args.trim()) {
        ctx.ui.notify(
          `Unknown backend "${args.trim()}" — use one of: ${BACKENDS.join(', ')}`,
          'warning',
        );
        return;
      }
      const protocol = getImageProtocol();
      const imageNote = protocol
        ? `images via ${protocol}`
        : 'no inline-image terminal detected — pele falls back to text art';
      ctx.ui.notify(`Mermaid backend: ${backend} (${imageNote})`, 'info');
    },
  });
}

// Re-exports kept for tests and external consumers of the render pipeline.
export { colorsFromTheme, renderMermaidDiagram } from './render.ts';
export type { BackendName, MermaidColors } from './render.ts';
