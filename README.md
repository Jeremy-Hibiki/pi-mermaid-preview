# pi-mermaid

Render ` ```mermaid ` diagrams inline in [pi](https://github.com/earendil-works/pi)'s terminal. Three backends, switchable at runtime:

| Backend            | Rendering                                                                                                      | Needs                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **pele** (default) | SVG via [pele](https://github.com/obsidianmd/pele), rasterized to PNG and drawn as a Kitty/iTerm2 inline image | a Kitty-graphics or iTerm2 terminal (kitty, Ghostty, WezTerm, Konsole, iTerm2), plus `rsvg-convert` or ImageMagick (`magick`) on the machine |
| **grok**           | Unicode box-drawing art via [grok-mermaid](https://github.com/xl0/grok-mermaid), ANSI-colored                  | any terminal                                                                                                                                 |
| **beautiful**      | Unicode art via [beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid)                             | any terminal                                                                                                                                 |

pele covers every Mermaid diagram type and produces the best-looking output; when the terminal cannot display inline images (or no rasterizer is installed), it falls back to the ASCII path automatically. lovely and beautiful draw flowchart, state, sequence, class, ER and more as terminal art; diagrams that are too wide for the window degrade to a framed source box, and unparseable input keeps the original fence untouched.

## Install

```bash
pi install npm:@jeremy-hibiki/pi-mermaid
```

or point pi at a checkout:

```bash
pi -e /path/to/pi-mermaid/src/index.ts
```

## Coexists with pi's built-in mermaid rendering

pi 1.7+ ships its own mermaid transformer (Unicode art inside the reply). pi-mermaid does not compete with it: instead of replacing the fence in markdown, it **appends** one custom message per diagram right after the assistant reply. Both renderers can be active — you get the built-in inline art plus pi-mermaid's richer rendering (Kitty/iTerm2 inline images with pele) below the reply. To use pi-mermaid as the only renderer, turn the built-in off in `/settings` → Mermaid rendering.

## Use

Write mermaid in a fenced code block as usual — it renders inline in the terminal. The stored conversation and copied/exported text keep the original mermaid source; only the display is transformed.

```
/mermaid            show the active backend
/mermaid lovely     switch backend (pele | lovely | beautiful)
```

Environment:

- `PI_MERMAID_BACKEND=pele|lovely|beautiful` — initial backend (default `pele`)
- `PI_MERMAID_GUIDANCE=0` — don't extend the system prompt with diagram-writing guidance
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
- **Frontends** (`src/frontends/`) own everything terminal-shaped: theme colors (pi-tui's `colorToHex`/`foregroundAnsi`), protocol encoding (pi-tui's `renderImage`/`encodeKitty`), cell geometry, SVG rasterization (`rsvg-convert`/`magick`), and the markdown adaptation — ANSI-only spacer lines so markdown's blank-line collapsing can't eat the rows an image covers, and ST (`\x9c`) sequence terminators instead of `\x1b\\` because markdown's inline parser strips trailing escape backslashes.
- **Dispatch** (`src/render.ts`) combines them by artifact type: pele → kitty-image, degrading to lovely/beautiful → ansi-text when the terminal can't display images or the engine can't draw the diagram.

Injection is message-level: on `agent_end` the plugin extracts ` ```mermaid ` blocks from the assistant reply and appends one display-only custom message per block (`triggerTurn:false` — no extra model call; the model sees only a one-line marker). `pi.registerMessageRenderer` renders it in a custom component that runs the backend×frontend pipeline at display time inside `render(width)` — so backend switches, theme changes and terminal resizes re-render existing diagrams with zero extra plumbing. Architecture inspired by [Gurpartap/pi-mermaid](https://github.com/Gurpartap/pi-mermaid); the rendering pipeline here adds the backend/frontend layering, pele SVG→Kitty inline images, and theme-aware coloring.

## Development

```bash
vp install
vp test     # unit tests
vp check    # format + lint + typecheck
vp pack     # build dist/
```
