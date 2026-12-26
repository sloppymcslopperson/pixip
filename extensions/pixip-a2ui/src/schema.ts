// Model-facing TypeBox parameter schema for the merged `a2ui` tool.
//
// The schema documents both input shapes and every Basic-catalog component
// property. Runtime compilation and validation live in surface.ts so semantic
// failures come back as model-correctable tool errors rather than raw schema
// rejections.
import { Type } from "typebox";

import { COMPONENT_NAMES } from "./surface.ts";

const componentLiterals = COMPONENT_NAMES.map((name) => Type.Literal(name));
const ComponentNameSchema = Type.Union(
	componentLiterals as [ReturnType<typeof Type.Literal>, ...ReturnType<typeof Type.Literal>[]],
	{
		description: `Basic catalog component: one of ${COMPONENT_NAMES.join(", ")}.`,
	},
);

const Binding = Type.Object(
	{
		path: Type.Optional(Type.String({ description: "JSON Pointer path into dataModel" })),
		"@path": Type.Optional(Type.String({ description: "A2UI-style JSON Pointer path into dataModel" })),
	},
	{ description: 'Data-model binding; use either {path: "/x"} or {"@path": "/x"}.' },
);

const DynamicString = Type.Any({
	description: 'String, {path}/{"@path"} binding, or Basic catalog function call.',
});
const DynamicBoolean = Type.Any({ description: "Boolean, binding, or Basic catalog function call." });
const DynamicValue = Type.Any({
	description: "JSON literal (nested strings/numbers/booleans/null/arrays/objects), binding, or function call.",
});

const OptionSchema = Type.Object(
	{
		label: DynamicString,
		value: Type.String({ description: "Stable non-empty option value" }),
	},
	{ description: "ChoicePicker option" },
);

const TabBaseFields = {
	title: DynamicString,
};

const ActionSchema = Type.Object(
	{
		name: Type.Optional(Type.String({ description: "Event action name (shorthand form)" })),
		userMessage: Type.Optional(DynamicString),
		context: Type.Optional(
			Type.Record(Type.String(), DynamicValue, { description: "Key-value action context returned to the agent" }),
		),
		event: Type.Optional(
			Type.Object(
				{
					name: Type.String({ description: "Event action name" }),
					userMessage: Type.Optional(DynamicString),
					context: Type.Optional(
						Type.Record(Type.String(), DynamicValue, {
							description: "Key-value action context returned to the agent",
						}),
					),
				},
				{ description: "A2UI event action form: {event:{name,context?}}" },
			),
		),
	},
	{
		description:
			"Button event action. Accepts {name, userMessage?, context?} or A2UI {event:{name, userMessage?, context?}}; functionCall actions are not supported.",
	},
);

const CheckSchema = Type.Object(
	{
		condition: DynamicValue,
		message: Type.Optional(Type.String()),
	},
	{ description: "Checkable validation rule" },
);

const AccessibilitySchema = Type.Object(
	{
		label: Type.Optional(DynamicString),
		description: Type.Optional(DynamicString),
		live: Type.Optional(Type.Union([Type.Literal("off"), Type.Literal("polite"), Type.Literal("assertive")])),
		hidden: Type.Optional(DynamicBoolean),
	},
	{ description: "Optional accessibility attributes" },
);

const MetadataSchema = Type.Object(
	{
		extensions: Type.Optional(Type.Record(Type.String(), DynamicValue)),
	},
	{ description: "Optional A2UI component metadata" },
);

function commonProps() {
	return {
		weight: Type.Optional(Type.Number({ description: "Relative weight within a Row/Column" })),
		accessibility: Type.Optional(AccessibilitySchema),
		metadata: Type.Optional(MetadataSchema),
	};
}

function basicProps() {
	return {
		text: Type.Optional(DynamicString),
		url: Type.Optional(DynamicString),
		description: Type.Optional(DynamicString),
		posterUrl: Type.Optional(DynamicString),
		fit: Type.Optional(
			Type.Union([
				Type.Literal("contain"),
				Type.Literal("cover"),
				Type.Literal("fill"),
				Type.Literal("none"),
				Type.Literal("scaleDown"),
			]),
		),
		variant: Type.Optional(Type.String({ description: "Component-specific variant hint" })),
		name: Type.Optional(DynamicString),
		justify: Type.Optional(Type.String()),
		align: Type.Optional(Type.String()),
		direction: Type.Optional(Type.Union([Type.Literal("vertical"), Type.Literal("horizontal")])),
		axis: Type.Optional(Type.Union([Type.Literal("horizontal"), Type.Literal("vertical")])),
		label: Type.Optional(DynamicString),
		placeholder: Type.Optional(DynamicString),
		value: Type.Optional(DynamicValue),
		options: Type.Optional(Type.Array(OptionSchema, { description: "ChoicePicker options" })),
		displayStyle: Type.Optional(Type.Union([Type.Literal("checkbox"), Type.Literal("chips")])),
		filterable: Type.Optional(Type.Boolean()),
		min: Type.Optional(DynamicValue),
		max: Type.Optional(DynamicValue),
		steps: Type.Optional(Type.Number({ description: "Slider discrete step count (positive integer)" })),
		enableDate: Type.Optional(Type.Boolean()),
		enableTime: Type.Optional(Type.Boolean()),
		checks: Type.Optional(Type.Array(CheckSchema)),
		action: Type.Optional(ActionSchema),
		...commonProps(),
	};
}

function treeNodeSchema() {
	const NodeRef = Type.Ref("Node");
	return Type.Cyclic(
		{
			Node: Type.Object(
				{
					id: Type.Optional(
						Type.String({
							description: 'Optional component id (root must be "root"; others are auto-assigned when omitted)',
						}),
					),
					component: ComponentNameSchema,
					...basicProps(),
					child: Type.Optional(NodeRef),
					children: Type.Optional(
						Type.Union([
							Type.Array(NodeRef, { description: "Nested child nodes" }),
							Type.Object(
								{
									path: Type.String({ description: "Data-model list path" }),
									component: NodeRef,
								},
								{ description: "Dynamic child template" },
							),
						]),
					),
					tabs: Type.Optional(
						Type.Array(
							Type.Object({
								...TabBaseFields,
								child: NodeRef,
							}),
						),
					),
					trigger: Type.Optional(NodeRef),
					content: Type.Optional(NodeRef),
				},
				{ description: "Nested typed surface node" },
			),
		},
		"Node",
	);
}

function flatComponentSchema() {
	return Type.Object(
		{
			id: Type.String({ description: 'Unique component id; the root component must use id "root"' }),
			component: ComponentNameSchema,
			...basicProps(),
			child: Type.Optional(Type.String({ description: "Child component id" })),
			children: Type.Optional(
				Type.Union([
					Type.Array(Type.String(), { description: "Child component ids" }),
					Type.Object(
						{
							path: Type.String({ description: "Data-model list path" }),
							componentId: Type.String({ description: "Template component id" }),
						},
						{ description: "Dynamic child list template" },
					),
				]),
			),
			tabs: Type.Optional(
				Type.Array(
					Type.Object({
						...TabBaseFields,
						child: Type.String({ description: "Tab child component id" }),
					}),
				),
			),
			trigger: Type.Optional(Type.String({ description: "Modal trigger component id" })),
			content: Type.Optional(Type.String({ description: "Modal content component id" })),
		},
		{ description: "Flat A2UI-style component entry with id references" },
	);
}

const TreeSurface = Type.Object({
	format: Type.Literal("tree"),
	title: Type.String({ description: "Surface header title" }),
	surfaceId: Type.Optional(Type.String({ description: 'Optional unique surface id (default "a2ui")' })),
	dataModel: Type.Optional(
		Type.Record(Type.String(), Type.Any(), {
			description: "Plain JSON object used by bindings; returned context resolves @path values",
		}),
	),
	root: treeNodeSchema(),
});

const FlatSurface = Type.Object({
	format: Type.Literal("a2ui"),
	title: Type.String({ description: "Surface header title" }),
	surfaceId: Type.Optional(Type.String({ description: 'Optional unique surface id (default "a2ui")' })),
	dataModel: Type.Optional(
		Type.Record(Type.String(), Type.Any(), {
			description: "Plain JSON object used by bindings; returned context resolves @path values",
		}),
	),
	components: Type.Array(flatComponentSchema(), {
		description: "Flat A2UI-style component list with child id references",
		minItems: 1,
	}),
});

export const A2UI_SHOW_PARAMS = Type.Union([TreeSurface, FlatSurface], {
	description:
		'Typed A2UI v1.0 Basic-catalog surface. Use format "tree" with root for nested nodes, or format "a2ui" with a flat components array. Maximum 200 components, tree depth 20, and 256 KiB serialized surface payload.',
});

const DisplaySurfaceId = Type.String({
	minLength: 1,
	description: "Non-empty unique display surface id (max 128 characters).",
});

const DisplayShowUpdateBase = Type.Object({
	operation: Type.Union([Type.Literal("show"), Type.Literal("update")], {
		description:
			'"show" creates or replaces and activates a surface; "update" fully replaces an existing surface (missing id is an error).',
	}),
	surfaceId: DisplaySurfaceId,
});

const DisplayDelete = Type.Object({
	operation: Type.Literal("delete"),
	surfaceId: DisplaySurfaceId,
});

export const A2UI_DISPLAY_PARAMS = Type.Union(
	[Type.Intersect([DisplayShowUpdateBase, A2UI_SHOW_PARAMS]), DisplayDelete],
	{
		description:
			'Non-blocking A2UI display surface operation by surfaceId. show/update take the same typed surface fields as action "show"; delete removes a surface (missing id is an idempotent success). Maximum 200 components, depth 20, 256 KiB payload, and 16 display surfaces per session.',
	},
);

const ToolShowAction = Type.Object({
	action: Type.Literal("show", {
		description:
			"Blocking surface: shows one surface and waits until the user triggers a Button action, cancels, or dismisses the panel.",
	}),
});

const ToolDisplayAction = Type.Object({
	action: Type.Literal("display", {
		description:
			"Non-blocking display surface: creates/replaces, updates, or deletes one persistent surface by surfaceId and returns immediately.",
	}),
});

export const A2UI_PARAMS = Type.Union(
	[
		Type.Intersect([ToolShowAction, TreeSurface], { description: "Blocking show of a nested tree surface" }),
		Type.Intersect([ToolShowAction, FlatSurface], { description: "Blocking show of a flat A2UI-style surface" }),
		Type.Intersect([ToolDisplayAction, DisplayShowUpdateBase, TreeSurface], {
			description: "Non-blocking display show/update of a nested tree surface",
		}),
		Type.Intersect([ToolDisplayAction, DisplayShowUpdateBase, FlatSurface], {
			description: "Non-blocking display show/update of a flat A2UI-style surface",
		}),
		Type.Intersect([ToolDisplayAction, DisplayDelete], {
			description: "Non-blocking display delete by surfaceId (missing id is an idempotent success)",
		}),
	],
	{
		description:
			'One A2UI v1.0 Basic-catalog surface tool with two modes. action:"show" (blocking) waits for the user action and returns it as this call\'s result; action:"display" (non-blocking) requires operation "show"|"update"|"delete" and surfaceId, returns immediately, and delivers Button actions later as prompt/steer messages. Both surface shapes use format "tree" with root or "a2ui" with a flat components array. Maximum 200 components, depth 20, 256 KiB serialized surface payload, and 16 display surfaces per session.',
	},
);

export { Binding, DynamicString };
