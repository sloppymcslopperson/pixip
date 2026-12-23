# pixip-a2ui

Two Pi tools that render **typed A2UI v1.0 Basic-catalog surfaces** in pixip's
inline panel through the shared `pixip-panel` client:

- **`a2ui_show`** (blocking): shows one surface and blocks until the user
  triggers a Button action, cancels, or dismisses the panel, then returns the
  action context as its tool result. `a2ui_show` surfaces are **live-only**: they
  are not written to session history and are not replayed after they are answered.
- **`a2ui_display`** (non-blocking): shows, updates, or deletes a display
  surface by `surfaceId` and returns immediately after the hub accepts it. The
  surface stays visible while the agent keeps working, is persisted per session,
  and replays on attach. Button actions on a display surface arrive later as a
  normal prompt (when idle) or steer message (when busy), not as the
  tool result.

Use `questionnaire` for structured question sets (choice/text questions with
built-in answer normalization). Use `a2ui_show` when the next step needs a
custom interactive surface's action in the same tool call (a blocking
confirmation or choice). Use `a2ui_display` for a custom surface that should
stay visible while work continues (status, draft, progress, dashboard).

## Registration and availability

The extension registers each tool on `session_start` only when its transport
exists:

- `a2ui_show` is registered when `hasPanelTransport(ctx)` is true (injected
  channel, direct pixip endpoint via `PIXIP_DAEMON_URL` +
  `PIXIP_SESSION_TOKEN`, or legacy `ctx.ui.panel`).
- `a2ui_display` is registered when `hasSurfaceTransport()` is true (injected
  surface channel or direct pixip endpoint via `PIXIP_DAEMON_URL` +
  `PIXIP_SESSION_TOKEN`). There is no legacy `ctx.ui.panel` fallback for
  display surfaces.

Plain TUI/ACP hosts without a transport do not get a dead tool. If a transport
disappears after registration, execution returns a clear unavailable tool
error.

## Input

Both shapes are selected by the required `format` field. Common fields:

```ts
{
  format: "tree" | "a2ui",
  title: string,
  surfaceId?: string,      // default "a2ui"
  dataModel?: object,      // plain JSON; default {}
}
```

Bindings accept both model-friendly and A2UI syntax anywhere a value is
dynamic: `{ path: "/answer" }` and `{ "@path": "/answer" }` both compile to
`{ "@path": "/answer" }`. Other values are JSON literals. The compiled surface
uses the official v1.0 Basic catalog id and `sendDataModel: false`.

### `format: "tree"`

A nested, model-friendly component tree under `root`. The builder assigns
component IDs (`root`, then `c1`, `c2`, ...) unless a node supplies an optional
`id` (the root id must be `root`). Child properties are nested nodes:

```json
{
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

### `format: "a2ui"`

A flat A2UI-style component list under `components` with explicit `id` and
string child references (no raw A2UI message envelopes such as `createSurface`
or `messages`). It accepts A2UI property shapes, including `{ "@path": ... }`
bindings and `{ event: { name, context? } }` actions. The list must contain a
component with id `root`; references must resolve, be reachable from root, and
be acyclic.

```json
{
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

### Validation and limits

The tool validates shape, required properties, unknown properties, component
references, option labels/values (non-empty, unique), action names, tree/graph
cycles and reachability, and JSON serializability before sending anything. A
validation failure is a normal tool error so the model can correct itself.

Documented limits:

- **200 components** maximum (including template components)
- **depth 20** maximum (component tree/graph and nested values/data model)
- **256 KiB** maximum serialized surface payload including the data model

## Result

On success the tool blocks on `requestPanel` with the tool abort signal and
returns the user's action as:

- `content[0].text`: the action JSON string
- `details`: the parsed `{ name, surfaceId, sourceComponentId, timestamp, context }`

Clear `isError: true` tool results are returned for validation failures,
unavailable hosts, transport failures, user cancellation (including an action
named `cancel`), and a panel that closes without an answer. A tool abort is
reported as an abort error, not a dismissal.

## `a2ui_display`

`a2ui_display` manages one non-blocking display surface per `surfaceId`. Every
call requires a non-empty `surfaceId` (max 128 characters, no control
characters). Show and update accept the same `format`, `title`, `dataModel`,
`root`/`components` surface fields as `a2ui_show` and reuse the same compiler
and validation.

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
surface), and aborts.

### Display examples

Show a status surface:

```json
{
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
	"operation": "update",
	"surfaceId": "deploy",
	"format": "a2ui",
	"title": "Deploy (done)",
	"components": [{ "id": "root", "component": "Text", "text": "Environment staging is live" }]
}
```

Delete it (missing ids succeed):

```json
{ "operation": "delete", "surfaceId": "deploy" }
```

### Display actions and limits

- Clicking a Button on a display surface does **not** resolve the `a2ui_display`
  call. The hub delivers the action to the agent as a prompt when idle or a
  steer message when busy, using the existing display-action path.
- Display surfaces are persisted per session and replayed when the client
  attaches. The hub keeps up to **16** display surfaces per session; showing a
  new id when 16 already exist fails with HTTP 409.
- The same surface limits apply as `a2ui_show`: **200 components**, depth **20**,
  and **256 KiB** serialized payload.
- When no non-blocking surface transport exists (for example a host that only
  provides legacy `ctx.ui.panel`), use `a2ui_show` or `questionnaire` instead.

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
