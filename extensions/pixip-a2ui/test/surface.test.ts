import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";

import {
	CATALOG_ID,
	COMPONENT_NAMES,
	MAX_COMPONENTS,
	MAX_DEPTH,
	MAX_PAYLOAD_BYTES,
	compileSurface,
	type PanelPayload,
} from "../src/surface.ts";

function compiled(raw: unknown): PanelPayload {
	const result = compileSurface(raw);
	assert.equal(result.ok, true, result.ok ? "" : result.error);
	return result.ok ? result.surface.payload : assert.fail("compile failed");
}

function errorOf(raw: unknown): string {
	const result = compileSurface(raw);
	assert.equal(result.ok, false, "expected validation error");
	return result.ok ? "" : result.error;
}

function createSurface(payload: PanelPayload): Record<string, unknown> {
	const message = payload.messages[0] as { createSurface?: Record<string, unknown> };
	assert.ok(message.createSurface);
	return message.createSurface;
}

function assertValidWithWebCore(payload: PanelPayload): void {
	const processor = new MessageProcessor([basicCatalog]);
	const errors = processor.processMessagesWithErrors(payload.messages, {
		validationConfig: STRICT_VALIDATION,
	});
	assert.deepEqual(errors, []);
	assert.ok(processor.getSurface(payload.surfaceId), "surface is created");
}

const ALL_COMPONENTS_TREE = {
	format: "tree",
	title: "All components",
	surfaceId: "all",
	dataModel: {
		form: { name: "Ada", agree: true, picks: ["a"], amount: 12, when: "2026-06-01T10:00:00Z" },
	},
	root: {
		component: "Column",
		children: [
			{ component: "Text", text: "All components", variant: "body" },
			{ component: "Image", url: "/img.png", description: "Example", fit: "cover", variant: "smallFeature" },
			{ component: "Icon", name: "home" },
			{ component: "Video", url: "https://example.com/v.mp4", posterUrl: "https://example.com/poster.png" },
			{ component: "AudioPlayer", url: "https://example.com/a.mp3", description: "Example audio" },
			{
				component: "Row",
				justify: "spaceBetween",
				align: "center",
				children: [
					{ component: "Text", text: "Row child" },
					{
						component: "Button",
						variant: "primary",
						child: { component: "Text", text: "Submit" },
						action: {
							name: "submit",
							context: {
								name: { path: "/form/name" },
								agree: { "@path": "/form/agree" },
								literal: "ok",
							},
						},
					},
				],
			},
			{
				component: "Column",
				justify: "start",
				align: "stretch",
				children: [
					{ component: "Divider", axis: "horizontal" },
					{
						component: "List",
						direction: "vertical",
						align: "start",
						children: [
							{
								component: "Card",
								child: { component: "Text", text: "Inside a card" },
							},
						],
					},
				],
			},
			{
				component: "Tabs",
				tabs: [
					{ title: "One", child: { component: "Text", text: "Tab one" } },
					{ title: { path: "/tabTitle" }, child: { component: "Text", text: "Tab two" } },
				],
			},
			{
				component: "Modal",
				trigger: {
					component: "Button",
					child: { component: "Text", text: "Open" },
					action: { name: "open" },
				},
				content: { component: "Text", text: "Modal content" },
			},
			{
				component: "TextField",
				label: "Name",
				placeholder: "Your name",
				value: { path: "/form/name" },
				variant: "shortText",
				checks: [{ condition: { call: "required", args: { value: { path: "/form/name" } } }, message: "Required" }],
			},
			{ component: "CheckBox", label: "Agree", value: { path: "/form/agree" } },
			{
				component: "ChoicePicker",
				label: "Pick",
				variant: "multipleSelection",
				options: [
					{ value: "a", label: "Alpha" },
					{ value: "b", label: "Beta" },
				],
				value: { path: "/form/picks" },
				displayStyle: "checkbox",
				filterable: true,
			},
			{
				component: "Slider",
				label: "Amount",
				min: 0,
				max: 10,
				value: { path: "/form/amount" },
				steps: 1,
			},
			{
				component: "DateTimeInput",
				label: "When",
				value: { path: "/form/when" },
				enableDate: true,
				enableTime: true,
				min: "2026-01-01",
				max: "2026-12-31",
			},
		],
	},
};

describe("compileSurface tree format", () => {
	it("compiles all 18 Basic components into one createSurface for the Basic catalog", () => {
		const payload = compiled(ALL_COMPONENTS_TREE);
		assert.equal(payload.mode, "a2ui");
		assert.equal(payload.title, "All components");
		assert.equal(payload.surfaceId, "all");
		assert.equal(payload.messages.length, 1);
		const create = createSurface(payload);
		assert.equal(create["surfaceId"], "all");
		assert.equal(create["catalogId"], CATALOG_ID);
		assert.equal(create["sendDataModel"], false);
		const components = create["components"] as Array<Record<string, unknown>>;
		assert.equal(components.length > 0, true);
		assert.equal(components[0]?.["id"], "root");
		assert.equal(components[0]?.["component"], "Column");
		const used = new Set(components.map((component) => component["component"]));
		for (const name of COMPONENT_NAMES) {
			assert.ok(used.has(name), `expected component ${name}`);
		}
		const submit = components.find((component) => component["component"] === "Button");
		assert.ok(submit);
		const action = submit["action"] as { event?: Record<string, unknown> };
		assert.deepEqual(action, {
			event: {
				name: "submit",
				context: {
					name: { "@path": "/form/name" },
					agree: { "@path": "/form/agree" },
					literal: "ok",
				},
			},
		});
		const textField = components.find((component) => component["component"] === "TextField");
		assert.deepEqual(textField?.["checks"], [
			{ condition: { "@call": "required", args: { value: { "@path": "/form/name" } } }, message: "Required" },
		]);
		assertValidWithWebCore(payload);
	});

	it("assigns deterministic ids and honors explicit descendant ids", () => {
		const payload = compiled({
			format: "tree",
			title: "IDs",
			root: {
				component: "Column",
				children: [
					{ component: "Text", text: "auto" },
					{
						component: "Button",
						id: "go",
						child: { component: "Text", id: "go_label", text: "Go" },
						action: { event: { name: "go" } },
					},
				],
			},
		});
		const components = createSurface(payload)["components"] as Array<Record<string, unknown>>;
		assert.deepEqual(
			components.map((component) => component["id"]),
			["root", "c1", "go", "go_label"],
		);
		assert.deepEqual(components[0]?.["children"], ["c1", "go"]);
		assert.equal(components[2]?.["child"], "go_label");
	});

	it("compiles a dynamic child template and normalizes bindings", () => {
		const payload = compiled({
			format: "tree",
			title: "Template",
			root: {
				component: "List",
				children: {
					path: "/items",
					component: { component: "Image", url: { path: "url" } },
				},
			},
		});
		const components = createSurface(payload)["components"] as Array<Record<string, unknown>>;
		assert.deepEqual(components[0]?.["children"], { path: "/items", componentId: "c1" });
		assert.deepEqual(components[1]?.["url"], { "@path": "url" });
		assertValidWithWebCore(payload);
	});

	it("rejects unknown components, missing required props, bad enums and bad bindings", () => {
		assert.match(errorOf({ format: "tree", title: "Bad", root: { component: "Widget" } }), /component must be one of/);
		assert.match(
			errorOf({ format: "tree", title: "Bad", root: { component: "Text" } }),
			/missing required property "text"/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: { component: "Text", text: "x", variant: "huge" },
			}),
			/must be one of caption, body/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: { component: "Text", text: { path: "bad~2" } },
			}),
			/not a valid data-model path/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: { component: "Text", text: "x", bogus: 1 },
			}),
			/unsupported property "bogus"/,
		);
	});

	it("rejects conflicting bindings, bad options and unsupported actions", () => {
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: { component: "Text", text: { path: "/a", "@path": "/b" } },
			}),
			/different values/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: {
					component: "ChoicePicker",
					options: [
						{ value: "a", label: "A" },
						{ value: "a", label: "Again" },
					],
					value: { path: "/picks" },
				},
			}),
			/duplicate option value/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: {
					component: "ChoicePicker",
					options: [{ value: "", label: "A" }],
					value: { path: "/picks" },
				},
			}),
			/non-empty string/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: {
					component: "Button",
					child: { component: "Text", text: "Go" },
					action: { functionCall: { call: "openUrl" } },
				},
			}),
			/functionCall actions are not supported/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: {
					component: "Button",
					child: { component: "Text", text: "Go" },
					action: { event: { name: " " } },
				},
			}),
			/non-empty string/,
		);
	});

	it("rejects a root with a non-root id, missing parts, cycles and wrong shapes", () => {
		assert.match(
			errorOf({ format: "tree", title: "Bad", root: { component: "Text", id: "main", text: "x" } }),
			/must be "root"/,
		);
		assert.match(errorOf({ format: "tree", title: "Bad" }), /root is required/);
		assert.match(
			errorOf({ format: "tree", title: "Bad", root: { component: "Row", children: ["x"] } }),
			/must be an object/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "Bad",
				root: {
					component: "Modal",
					trigger: { component: "Button", child: { component: "Text", text: "x" }, action: { name: "go" } },
				},
			}),
			/missing required property "content"/,
		);
	});
});

describe("compileSurface flat a2ui format", () => {
	it("compiles a flat component list and accepts both binding syntaxes", () => {
		const payload = compiled({
			format: "a2ui",
			title: "Flat",
			surfaceId: "flat-surface",
			dataModel: { choice: ["a"], note: "hello" },
			components: [
				{ id: "root", component: "Column", children: ["picker", "note", "submit"] },
				{
					id: "picker",
					component: "ChoicePicker",
					label: "Pick",
					variant: "mutuallyExclusive",
					options: [
						{ value: "a", label: "Alpha" },
						{ value: "b", label: "Beta" },
					],
					value: { "@path": "/choice" },
				},
				{ id: "note", component: "TextField", label: "Note", value: { path: "/note" } },
				{
					id: "submit",
					component: "Button",
					child: "submit_label",
					variant: "primary",
					action: {
						event: {
							name: "submit",
							context: {
								choice: { "@path": "/choice" },
								note: { path: "/note" },
								fixed: 42,
							},
						},
					},
				},
				{ id: "submit_label", component: "Text", text: "Submit" },
			],
		});
		const create = createSurface(payload);
		assert.equal(create["catalogId"], CATALOG_ID);
		assert.equal(create["sendDataModel"], false);
		const components = create["components"] as Array<Record<string, unknown>>;
		assert.deepEqual(components[0], {
			id: "root",
			component: "Column",
			children: ["picker", "note", "submit"],
		});
		const submit = components.find((component) => component["id"] === "submit");
		assert.deepEqual(submit?.["action"], {
			event: {
				name: "submit",
				context: {
					choice: { "@path": "/choice" },
					note: { "@path": "/note" },
					fixed: 42,
				},
			},
		});
		assertValidWithWebCore(payload);
	});

	it("compiles flat dynamic child templates", () => {
		const payload = compiled({
			format: "a2ui",
			title: "Flat template",
			dataModel: { items: [{ url: "/a.png" }] },
			components: [
				{ id: "root", component: "List", children: { path: "/items", componentId: "item" } },
				{ id: "item", component: "Image", url: { "@path": "url" } },
			],
		});
		const create = createSurface(payload);
		assert.deepEqual((create["components"] as Array<Record<string, unknown>>)[0]?.["children"], {
			path: "/items",
			componentId: "item",
		});
		assertValidWithWebCore(payload);
	});

	it("rejects duplicate, dangling, cyclic, orphan and missing-root references", () => {
		assert.match(
			errorOf({
				format: "a2ui",
				title: "Bad",
				components: [
					{ id: "root", component: "Text", text: "a" },
					{ id: "root", component: "Text", text: "b" },
				],
			}),
			/duplicates another component id/,
		);
		assert.match(
			errorOf({
				format: "a2ui",
				title: "Bad",
				components: [{ id: "root", component: "Card", child: "missing" }],
			}),
			/references unknown component id "missing"/,
		);
		assert.match(
			errorOf({
				format: "a2ui",
				title: "Bad",
				components: [
					{ id: "root", component: "Row", children: ["a"] },
					{ id: "a", component: "Row", children: ["root"] },
				],
			}),
			/cycle/,
		);
		assert.match(
			errorOf({
				format: "a2ui",
				title: "Bad",
				components: [
					{ id: "root", component: "Text", text: "root" },
					{ id: "orphan", component: "Text", text: "orphan" },
				],
			}),
			/unreachable from root/,
		);
		assert.match(
			errorOf({
				format: "a2ui",
				title: "Bad",
				components: [{ id: "main", component: "Text", text: "x" }],
			}),
			/must include a component with id "root"/,
		);
	});

	it("rejects missing or unknown format and raw message envelopes", () => {
		assert.match(errorOf({ title: "x", root: { component: "Text", text: "x" } }), /format is required/);
		assert.match(errorOf({ format: "raw", title: "x" }), /format is required/);
		assert.match(
			errorOf({ format: "tree", title: "x", messages: [], root: { component: "Text", text: "x" } }),
			/raw A2UI message envelopes are not accepted/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "x",
				createSurface: {},
				root: { component: "Text", text: "x" },
			}),
			/raw A2UI message envelopes are not accepted/,
		);
		assert.match(errorOf({ format: "a2ui", title: "x", components: [] }), /non-empty array/);
		assert.match(errorOf({ format: "a2ui", title: " ", components: [] }), /title/);
	});

	it("rejects invalid data models", () => {
		assert.match(
			errorOf({
				format: "tree",
				title: "x",
				dataModel: [],
				root: { component: "Text", text: "x" },
			}),
			/dataModel must be an object/,
		);
		assert.match(
			errorOf({
				format: "tree",
				title: "x",
				dataModel: { bad: Number.NaN },
				root: { component: "Text", text: "x" },
			}),
			/finite number/,
		);
		const cyclic: Record<string, unknown> = {};
		cyclic["self"] = cyclic;
		assert.match(
			errorOf({
				format: "tree",
				title: "x",
				dataModel: cyclic,
				root: { component: "Text", text: "x" },
			}),
			/cycle/,
		);
		let deep: Record<string, unknown> = { value: "leaf" };
		for (let i = 0; i < MAX_DEPTH + 1; i += 1) deep = { nested: deep };
		assert.match(
			errorOf({
				format: "tree",
				title: "x",
				dataModel: deep,
				root: { component: "Text", text: "x" },
			}),
			/maximum nesting depth/,
		);
	});
});

describe("compileSurface limits", () => {
	it("rejects more than the component cap", () => {
		const children = Array.from({ length: MAX_COMPONENTS }, (_, index) => ({
			component: "Text",
			text: `item ${index}`,
		}));
		const message = errorOf({
			format: "tree",
			title: "Too many",
			root: { component: "Column", children },
		});
		assert.match(message, new RegExp(String(MAX_COMPONENTS)));
	});

	it("rejects trees deeper than the depth cap", () => {
		let node: Record<string, unknown> = { component: "Text", text: "leaf" };
		for (let i = 1; i < MAX_DEPTH + 1; i += 1) {
			node = { component: "Column", children: [node] };
		}
		assert.match(
			errorOf({ format: "tree", title: "Too deep", root: node }),
			new RegExp(`maximum tree depth of ${MAX_DEPTH}`),
		);
	});

	it("rejects a serialized payload above the byte cap", () => {
		const payload = {
			format: "tree",
			title: "Huge",
			root: { component: "Text", text: "x".repeat(MAX_PAYLOAD_BYTES + 1) },
		};
		assert.match(errorOf(payload), /maximum is 262144 bytes/);
	});
});
