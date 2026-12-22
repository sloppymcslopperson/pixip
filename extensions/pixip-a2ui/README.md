# pixip-a2ui

An `a2ui_show` tool for Pi that renders a **typed A2UI v1.0 Basic-catalog
surface** in pixip's inline panel through the shared `pixip-panel` client. The
tool blocks until the user triggers a Button action, cancels, or dismisses the
panel, then returns the action context as its tool result.

Use `questionnaire` for structured question sets (choice/text questions with
built-in answer normalization). Use `a2ui_show` when the task needs a custom
interactive surface: a specific layout, multiple actions, typed inputs and
actions with custom context bindings. Surfaces are **live-only**: they are not
written to session history and are not replayed after they are answered.

## Registration and availability

The extension registers `a2ui_show` on `session_start` only when
`hasPanelTransport(ctx)` is true from the shared panel client (injected channel,
direct pixip endpoint via `PIXIP_DAEMON_URL` + `PIXIP_SESSION_TOKEN`, or legacy
`ctx.ui.panel`). Plain TUI/ACP hosts without a panel transport do not get a
dead tool. If a transport disappears after registration, execution returns a
clear unavailable tool error.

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
