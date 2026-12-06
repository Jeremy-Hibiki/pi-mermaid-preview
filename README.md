# pi-mermaid-preview

Render ` ```mermaid ` diagrams inline in [pi](https://github.com/earendil-works/pi)'s terminal. An `auto` backend (default) picks the best rendering the terminal can do, or pin one explicitly:

| Backend            | Rendering                                                                                                                                  | Needs                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **auto** (default) | fallback chain: pele → beautiful SVG → beautiful text art → lovely — best available wins per diagram                                       | whatever the winning engine needs                                                                                                            |
| **pele**           | SVG via [pele](https://github.com/obsidianmd/pele), rasterized to PNG and drawn as a Kitty/iTerm2 inline image                             | a Kitty-graphics or iTerm2 terminal (kitty, Ghostty, WezTerm, Konsole, iTerm2), plus `rsvg-convert` or ImageMagick (`magick`) on the machine |
| **beautiful**      | SVG (image terminals) or Unicode art via [beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid)                                | any terminal; SVG needs the same rasterizer as pele                                                                                          |
| **lovely**         | Unicode box-drawing art via [lovely-mermaid](https://github.com/xl0/lovely-mermaid) (the same engine pi's own renderer uses), ANSI-colored | any terminal                                                                                                                                 |

pele covers every Mermaid diagram type and produces the best-looking output; when the terminal cannot display inline images (or no rasterizer is installed), the chain degrades automatically. lovely and beautiful draw flowchart, state, sequence, class, ER and more as terminal art; diagrams that are too wide for the window degrade to a framed source box, and unparseable input keeps the original fence untouched.

## Install

```bash
pi install npm:@jeremy-hibiki/pi-mermaid-preview
```

or point pi at a checkout:

```bash
pi -e /path/to/pi-mermaid-preview/src/index.ts
```

## Coexists with pi's built-in mermaid rendering

pi 1.7+ ships its own mermaid transformer (Unicode art inside the reply). pi-mermaid-preview does not compete with it: instead of replacing the fence in markdown, it **appends** one custom message per diagram right after the assistant reply. Both renderers can be active — you get the built-in inline art plus pi-mermaid-preview's richer rendering (Kitty/iTerm2 inline images) below the reply. To use pi-mermaid-preview as the only renderer, turn the built-in off in `/settings` → Mermaid rendering.

## Use

Write mermaid in a fenced code block as usual — each diagram appears below the reply in a `[Mermaid Preview - <engine>]` message. The stored conversation and copied/exported text keep the original mermaid source; only the display is added. The label shows the engine that actually rendered the diagram (`auto→pele` etc.), so fallback is never silent.

```
/mermaid            show the active backend
/mermaid lovely     pin a backend (auto | pele | lovely | beautiful)
/mermaid auto       return to the automatic fallback chain
```

The pinned backend persists across sessions (`mermaid-preview.backend` in `~/.pi/agent/settings.json`).

Environment:

- `PI_MERMAID_BACKEND=auto|pele|lovely|beautiful` — initial backend when nothing is pinned (default `auto`)
- `PI_MERMAID_GUIDANCE=0` — don't extend the system prompt with diagram-writing guidance
- `PI_MERMAID_IMAGE_MARGIN` — cells of margin left/right of inline images (default 4)
- `PI_IMAGE_PROTOCOL=kitty|iterm2|none` — pi's own override, also honored here for image detection

## How it works

The plugin is split into two decoupled layers joined by a typed artifact (SVG text, or semantic text-art rows):

```
backend (mermaid engine)          artifact        frontend (rendering technology)
┌─────────────┐                                 ┌──────────────┐
│ pele        │ ── svg ───────────────────────▶ │ kitty-image  │ PNG inline image
│ lovely      │ ── textArt (styled spans) ────▶ │ ansi-text    │ theme-colored ANSI
│ beautiful   │ ── textArt + svg ─────────────▶ │ plain-text   │ uncolored text
└─────────────┘                                 └──────────────┘
```

- **Backends** (`src/backends/`) own parsing and layout only. pele emits raw SVG; lovely emits semantic spans; beautiful can do both. They know nothing about terminals.
- **Frontends** (`src/frontends/`) own everything terminal-shaped: theme colors (pi-tui's `colorToHex`/`foregroundAnsi`), protocol encoding (pi-tui's `renderImage`/`encodeKitty`), cell geometry, SVG rasterization (`rsvg-convert`/`magick`), and SVG color flattening — a balanced-paren parser resolves `var()` chains and evaluates `color-mix()` mathematically, because rsvg-convert supports neither (beautiful-mermaid derives its whole palette through color-mix).
- **Dispatch** (`src/render.ts`) combines them by artifact type, plus the `auto` fallback chain: pele → beautiful SVG (image terminals only) → beautiful text art → lovely.

Injection is message-level: on `agent_end` the plugin extracts ` ```mermaid ` blocks from the assistant reply and appends one display-only custom message per block (`triggerTurn:false` — no extra model call; the model sees only a one-line marker). `pi.registerMessageRenderer` renders it in a custom component that runs the backend×frontend pipeline at display time inside `render(width)` — so backend switches, theme changes and terminal resizes re-render existing diagrams with zero extra plumbing. Architecture inspired by [Gurpartap/pi-mermaid](https://github.com/Gurpartap/pi-mermaid); the rendering pipeline here adds the backend/frontend layering, pele and beautiful SVG→Kitty inline images, and theme-aware coloring.

## Development

```bash
vp install
vp test     # unit tests
vp check    # format + lint + typecheck
vp pack     # build dist/
```

Publishing is automated: push a `v*` tag (or dispatch the workflow) and GitHub Actions runs check + test and publishes to npm with provenance.
