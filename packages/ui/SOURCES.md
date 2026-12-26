# Where this package's copied code comes from

AI Elements are copied in, not installed, so nothing updates them behind our back. This file is
their version: the upstream commit and the blob of each file, so a later copy can be diffed against
the same source.

Upstream: [shadcn-ui/ui](https://github.com/shadcn-ui/ui) at
`28ec0d7ad085fac9a03605318684cc8faa29917b` (2026-12-05), the Base UI base.

| Here                           | Upstream                                                | Blob                                       |
| ------------------------------ | ------------------------------------------------------- | ------------------------------------------ |
| `src/collapsible.tsx`          | `apps/v4/registry/bases/base/ui/collapsible.tsx`        | `488fb33af5107a94791ef3235ee58861e3ed6855` |
| `src/trace.tsx`                | `apps/v4/registry/bases/base/ui/trace.tsx`              | `dd8676567bd72d32ba695470e797eaf8c66af900` |
| class hooks in `src/trace.tsx` | `apps/v4/registry/styles/style-rhea.css` (`.cn-trace*`) | `ba7a77d4545ba48adf9de409512e9e10492fd1c9` |

Changes made on copying:

- The style's `cn-trace-*` class hooks are written out inline from `style-rhea.css`, since this app
  has no shadcn style layer.
- The icon placeholder is lucide's `ChevronRight`, the app's icon set.
- The running shimmer (a utility of the shadcn site) is a `motion-safe:animate-pulse`.
- Formatting follows this repository's Biome settings.

The patterns in `src/patterns/` (Tool, Subagent, Plan, Task, Test Results, Confirmation, Message)
are ours, composed from Trace as the AI Elements docs at the same commit describe. Confirmation only
displays a PulseGate receipt: `allow() === true` is never authorisation, the redeemed receipt is.

## What a model may draw

`src/catalog.tsx` is the whole list. A model's call is `{ component, props }`. The name must be a
catalog entry and the props must pass that entry's strict schema. Anything else is shown as plain
text: a call is never rendered as HTML, and no schema has a style or class field, so colors, type
and spacing come only from the app's theme file through semantic Tailwind classes.

A chat reply may draw fewer of them (`CHAT_CATALOG_NAMES`): Plan, Task, Figures and Choices. The
others would look like a real tool call, check, approval or message there. A part never acts: a
choice only puts its text into the message box, and the person sends it. An agent learns the parts
from `packages/model/src/chat-parts.ts`.
