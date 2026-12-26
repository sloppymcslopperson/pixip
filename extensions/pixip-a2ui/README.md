# pixip-a2ui

One Pi tool, **`a2ui`**, that renders **typed A2UI v1.0 Basic-catalog surfaces**
in pixip's inline panel through the shared `pixip-panel` client. A required
`action` selects between two deliberately different modes:

- **`action: "show"`** (blocking): shows one surface and blocks until the user
  triggers a Button action, cancels, or dismisses the panel, then returns the
  action context as its tool result. Show surfaces are **live-only**: they are
  not written to session history and are not replayed after they are answered.
- **`action: "display"`** (non-blocking): with a required `surfaceId` and
  `operation`, shows, updates, or deletes a display surface and returns
  immediately after the hub accepts it. The surface stays visible while the
  agent keeps working, is persisted per session, and replays on attach. Button
  actions on a display surface arrive later as a normal prompt (when idle) or
  steer message (when busy), not as the tool result.

Use `questionnaire` for structured question sets (choice/text questions with
built-in answer normalization). Use `a2ui` with `action: "show"` when the next
step needs a custom interactive surface's action in the same tool call (a
blocking confirmation or choice). Use `action: "display"` for a custom surface
that should stay visible while work continues (status, draft, progress,
dashboard).

## Registration and availability

The extension registers the single `a2ui` tool on `session_start` only when a
transport exists, so plain TUI/ACP hosts without one do not get a dead tool.
The two actions resolve their own transports:

- `action: "show"` needs `hasPanelTransport(ctx)`: an injected channel, the
  direct pixip endpoint via `PIXIP_DAEMON_URL` + `PIXIP_SESSION_TOKEN`, or
  legacy `ctx.ui.panel`.
- `action: "display"` needs `hasSurfaceTransport()`: an injected surface
  channel or the direct pixip endpoint via `PIXIP_DAEMON_URL` +
  `PIXIP_SESSION_TOKEN`. There is no legacy `ctx.ui.panel` fallback for display
  surfaces.

The tool is registered when either transport exists. If a transport disappears
after registration, execution returns a clear unavailable error naming the
failing action (`action: "display"` on a legacy panel-only host points back at
`action: "show"` and `questionnaire`).

## Input

Top-level fields:

```ts
{
  action: "show" | "display",
  operation?: "show" | "update" | "delete", // required for action "display"
  surfaceId?: string,  // required for action "display"; optional for "show" (default "a2ui")
  format: "tree" | "a2ui",
  title: string,
  dataModel?: object,  // plain JSON; default {}
}
```

`surfaceId` is required and non-empty for `action: "display"` (max 128
characters, no control characters). For `action: "show"` it remains optional
and defaults to `"a2ui"`.

### Surface shapes

Both shapes are selected by the required `format` field and are shared by
`action: "show"` and the `show`/`update` operations of `action: "display"`.

Bindings accept both model-friendly and A2UI syntax anywhere a value is
dynamic: `{ path: "/answer" }` and `{ "@path": "/answer" }` both compile to
`{ "@path": "/answer" }`. Other values are JSON literals. The compiled surface
uses the official v1.0 Basic catalog id and `sendDataModel: false`.

#### `format: "tree"`

A nested, model-friendly component tree under `root`. The builder assigns
component IDs (`root`, then `c1`, `c2`, ...) unless a node supplies an optional
`id` (the root id must be `root`). Child properties are nested nodes:

```json
{
	"action": "show",
	"format": "tree",
	"title": "Deploy",
	"surfaceId": "deploy",
	"dataModel": { "env": "staging", "confirm": false, "note": "" },
	"root": {
		"component": "Column",
		"children": [
			{ "component": "Text", "text": { "path": "/env" } },
			{ "component": "TextField", "label": "Note", "value": { "path": "/note" } },
			{ "component": "CheckBox", "label": "Confirm", "value": { "path": "/confirm" } },
			{
				"component": "Row",
				"children": [
					{
						"component": "Button",
						"child": { "component": "Text", "text": "Deploy" },
						"variant": "primary",
						"action": {
							"name": "deploy",
							"context": { "env": { "path": "/env" }, "confirmed": { "path": "/confirm" } }
						}
					},
					{
						"component": "Button",
						"child": { "component": "Text", "text": "Cancel" },
						"action": { "name": "cancel" }
					}
				]
			}
		]
	}
}
```

`Row`/`Column`/`List` take `children`: an array of nodes or a dynamic template
`{ path: "/items", component: <template node> }`. `Card`/`Button` take `child`;
`Modal` takes `trigger` and `content`; `Tabs` takes `tabs: [{ title, child }]`.
All other catalog properties keep their A2UI names.

#### `format: "a2ui"`

A flat A2UI-style component list under `components` with explicit `id` and
string child references (no raw A2UI message envelopes such as `createSurface`
or `messages`). It accepts A2UI property shapes, including `{ "@path": ... }`
bindings and `{ event: { name, context? } }` actions. The list must contain a
component with id `root`; references must resolve, be reachable from root, and
be acyclic.

```json
{
	"action": "show",
	"format": "a2ui",
	"title": "Quick choice",
	"dataModel": { "choice": [], "note": "" },
	"components": [
		{ "id": "root", "component": "Column", "children": ["picker", "note", "submit"] },
		{
			"id": "picker",
			"component": "ChoicePicker",
			"label": "Pick one",
			"variant": "mutuallyExclusive",
			"options": [
				{ "value": "a", "label": "Alpha" },
				{ "value": "b", "label": "Beta" }
			],
			"value": { "@path": "/choice" }
		},
		{ "id": "note", "component": "TextField", "label": "Note", "value": { "@path": "/note" } },
		{
			"id": "submit",
			"component": "Button",
			"child": "submit_label",
			"variant": "primary",
			"action": {
				"event": { "name": "submit", "context": { "choice": { "@path": "/choice" }, "note": { "@path": "/note" } } }
			}
		},
		{ "id": "submit_label", "component": "Text", "text": "Submit" }
	]
}
```

### Components

All 18 v1.0 Basic catalog components are supported: `Text`, `Image`, `Icon`,
`Video`, `AudioPlayer`, `Row`, `Column`, `List`, `Card`, `Tabs`, `Modal`,
`Divider`, `Button`, `TextField`, `CheckBox`, `ChoicePicker`, `Slider`, and
`DateTimeInput`. Their typed properties, enums, options, checks and action
events are validated. Button actions are event actions with a non-empty `name`
and optional context; local `functionCall` actions are rejected.

The tool-level `action` is separate from a Button component's nested `action`
field: the top-level field selects blocking (`"show"`) versus non-blocking
(`"display"`), while Button actions stay inside `root` tree nodes or
`components` entries.

### Validation and limits

The tool validates shape, required properties, unknown properties, component
references, option labels/values (non-empty, unique), action names, tree/graph
cycles and reachability, and JSON serializability before sending anything. A
validation failure is a normal tool error so the model can correct itself.
Fields that belong to the other action (for example `operation` with
`action: "show"`) are rejected as unknown surface properties.

Documented limits:

- **200 components** maximum (including template components)
- **depth 20** maximum (component tree/graph and nested values/data model)
- **256 KiB** maximum serialized surface payload including the data model
- **16 display surfaces** per session for `action: "display"`

## Result

### `action: "show"` (blocking)

On success the tool blocks on `requestPanel` with the tool abort signal and
returns the user's action as:

- `content[0].text`: the action JSON string
- `details`: the parsed `{ name, surfaceId, sourceComponentId, timestamp, context }`

Clear `isError: true` tool results are returned for validation failures,
unavailable hosts, transport failures, user cancellation (including an action
named `cancel`), and a panel that closes without an answer. A tool abort is
reported as an abort error, not a dismissal.

### `action: "display"` (non-blocking)

`action: "display"` manages one display surface per `surfaceId`. Every display
call requires a non-empty `surfaceId` (max 128 characters, no control
characters) and an `operation`:

| `operation` | Behavior                                                                               |
| ----------- | -------------------------------------------------------------------------------------- |
| `"show"`    | Create or replace the surface and make it the active tab.                              |
| `"update"`  | Fully replace an existing surface; a missing id is an error (use `show` to create it). |
| `"delete"`  | Remove the surface; deleting a missing id is an idempotent success.                    |

The call returns as soon as the hub accepts the operation; it never waits for a
user action. On success:

- `content[0].text`: `{"ok":true,"operation":"show","surfaceId":"deploy"}`
- `details`: `{ ok: true, operation, surfaceId }`

Errors are normal `isError: true` tool results for validation failures,
unavailable hosts, transport failures (including an update on a missing
surface, with a hint to use operation `"show"`), and aborts.

### Display examples

Show a status surface:

```json
{
	"action": "display",
	"operation": "show",
	"surfaceId": "deploy",
	"format": "tree",
	"title": "Deploy",
	"dataModel": { "env": "staging" },
	"root": {
		"component": "Column",
		"children": [
			{ "component": "Text", "text": { "path": "/env" } },
			{
				"component": "Button",
				"child": { "component": "Text", "text": "Approve" },
				"action": { "name": "approve", "context": { "env": { "path": "/env" } } }
			}
		]
	}
}
```

Replace it (full replacement, same `surfaceId`):

```json
{
	"action": "display",
	"operation": "update",
	"surfaceId": "deploy",
	"format": "a2ui",
	"title": "Deploy (done)",
	"components": [{ "id": "root", "component": "Text", "text": "Environment staging is live" }]
}
```

Delete it (missing ids succeed):

```json
{ "action": "display", "operation": "delete", "surfaceId": "deploy" }
```

### Display actions and limits

- Clicking a Button on a display surface does **not** resolve the
  `action: "display"` call. The hub delivers the action to the agent as a prompt
  when idle or a steer message when busy, using the existing display-action
  path.
- Display surfaces are persisted per session and replayed when the client
  attaches. The hub keeps up to **16** display surfaces per session; showing a
  new id when 16 already exist fails with HTTP 409.
- The same surface limits apply as `action: "show"`: **200 components**,
  depth **20**, and **256 KiB** serialized payload.
- When no non-blocking surface transport exists (for example a host that only
  provides legacy `ctx.ui.panel`), use `action: "show"` or `questionnaire`
  instead.

## Install

```bash
pi install /path/to/pixip/extensions/pixip-a2ui
```

The package depends on the workspace `pixip-panel` package; standalone installs
must include/vendor that panel client alongside this extension for Pi to
resolve it.

## Develop

```bash
npm run check --workspace pixip-a2ui
```

`@a2ui/web_core` is a devDependency used only in tests to validate generated
messages against the official v1.0 processor and Basic catalog; the shipped
extension emits plain JSON and has no A2UI runtime dependency. The browser
check in `tools/browser-check.mjs` drives the dev-only `?panel=tool` fixture,
which is compiled from this builder, at phone and desktop widths.
