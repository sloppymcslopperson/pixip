// Typed A2UI v1.0 surface description and compiler.
//
// This module is pure: no Pi, DOM, panel transport or A2UI runtime imports.
// It accepts a model-friendly nested tree or a flat A2UI-style component list,
// validates the whole description, and compiles it to one createSurface message
// for the official v1.0 Basic catalog. Tests validate compiled payloads against
// @a2ui/web_core (a devDependency only).

/** Official v1.0 Basic catalog id; pixip renders only this catalog. */
export const CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const DEFAULT_SURFACE_ID = "a2ui";

export const MAX_COMPONENTS = 200;
export const MAX_DEPTH = 20;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

export const COMPONENT_NAMES = [
	"Text",
	"Image",
	"Icon",
	"Video",
	"AudioPlayer",
	"Row",
	"Column",
	"List",
	"Card",
	"Tabs",
	"Modal",
	"Divider",
	"Button",
	"TextField",
	"CheckBox",
	"ChoicePicker",
	"Slider",
	"DateTimeInput",
] as const;

export type ComponentName = (typeof COMPONENT_NAMES)[number];

const ICON_NAMES = [
	"accountCircle",
	"add",
	"arrowBack",
	"arrowForward",
	"attachFile",
	"calendarToday",
	"call",
	"camera",
	"check",
	"close",
	"delete",
	"download",
	"edit",
	"event",
	"error",
	"fastForward",
	"favorite",
	"favoriteOff",
	"folder",
	"help",
	"home",
	"info",
	"locationOn",
	"lock",
	"lockOpen",
	"mail",
	"menu",
	"moreVert",
	"moreHoriz",
	"notificationsOff",
	"notifications",
	"pause",
	"payment",
	"person",
	"phone",
	"photo",
	"play",
	"print",
	"refresh",
	"rewind",
	"search",
	"send",
	"settings",
	"share",
	"shoppingCart",
	"skipNext",
	"skipPrevious",
	"star",
	"starHalf",
	"starOff",
	"stop",
	"upload",
	"visibility",
	"visibilityOff",
	"volumeDown",
	"volumeMute",
	"volumeOff",
	"volumeUp",
	"warning",
] as const;

const UAX31_IDENTIFIER = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;
// Mirrors the protocol's relaxed JSON Pointer syntax: absolute or relative
// paths with RFC 6901 escaping.
const PATH_PATTERN = /^(?:(?:\/(?:[^~/]|~[01])*)*|(?:[^~/]|~[01])+(?:\/(?:[^~/]|~[01])*)*)$/;

export interface PanelPayload {
	title: string;
	mode: "a2ui";
	surfaceId: string;
	messages: unknown[];
}

export interface CompiledSurface {
	payload: PanelPayload;
	surfaceId: string;
}

export type SurfaceResult = { ok: true; surface: CompiledSurface } | { ok: false; error: string };

type Rule =
	| { kind: "dynamic-string" }
	| { kind: "dynamic-boolean" }
	| { kind: "dynamic-number" }
	| { kind: "dynamic-string-list" }
	| { kind: "enum"; values: readonly string[] }
	| { kind: "boolean" }
	| { kind: "number"; integer?: boolean; min?: number; positive?: boolean }
	| { kind: "weight" }
	| { kind: "icon-name" }
	| { kind: "child" }
	| { kind: "child-list" }
	| { kind: "tabs" }
	| { kind: "action" }
	| { kind: "options" }
	| { kind: "checks" }
	| { kind: "accessibility" }
	| { kind: "metadata" };

interface ComponentSpec {
	props: Record<string, Rule>;
	required: readonly string[];
}

const DS: Rule = { kind: "dynamic-string" };
const DB: Rule = { kind: "dynamic-boolean" };
const DN: Rule = { kind: "dynamic-number" };
const DSL: Rule = { kind: "dynamic-string-list" };
const WEIGHT: Rule = { kind: "weight" };

function enumRule(...values: string[]): Rule {
	return { kind: "enum", values };
}

const COMPONENT_SPECS: Record<ComponentName, ComponentSpec> = {
	Text: {
		props: { text: DS, variant: enumRule("caption", "body") },
		required: ["text"],
	},
	Image: {
		props: {
			url: DS,
			description: DS,
			fit: enumRule("contain", "cover", "fill", "none", "scaleDown"),
			variant: enumRule("icon", "avatar", "smallFeature", "mediumFeature", "largeFeature", "header"),
		},
		required: ["url"],
	},
	Icon: {
		props: { name: { kind: "icon-name" } },
		required: ["name"],
	},
	Video: {
		props: { url: DS, posterUrl: DS },
		required: ["url"],
	},
	AudioPlayer: {
		props: { url: DS, description: DS },
		required: ["url"],
	},
	Row: {
		props: {
			children: { kind: "child-list" },
			justify: enumRule("center", "end", "spaceAround", "spaceBetween", "spaceEvenly", "start", "stretch"),
			align: enumRule("start", "center", "end", "stretch"),
		},
		required: ["children"],
	},
	Column: {
		props: {
			children: { kind: "child-list" },
			justify: enumRule("start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly", "stretch"),
			align: enumRule("center", "end", "start", "stretch"),
		},
		required: ["children"],
	},
	List: {
		props: {
			children: { kind: "child-list" },
			direction: enumRule("vertical", "horizontal"),
			align: enumRule("start", "center", "end", "stretch"),
		},
		required: ["children"],
	},
	Card: {
		props: { child: { kind: "child" } },
		required: ["child"],
	},
	Tabs: {
		props: { tabs: { kind: "tabs" } },
		required: ["tabs"],
	},
	Modal: {
		props: { trigger: { kind: "child" }, content: { kind: "child" } },
		required: ["trigger", "content"],
	},
	Divider: {
		props: { axis: enumRule("horizontal", "vertical") },
		required: [],
	},
	Button: {
		props: {
			child: { kind: "child" },
			variant: enumRule("default", "primary", "borderless"),
			action: { kind: "action" },
			checks: { kind: "checks" },
		},
		required: ["child", "action"],
	},
	TextField: {
		props: {
			label: DS,
			value: DS,
			placeholder: DS,
			variant: enumRule("longText", "number", "shortText", "obscured"),
			checks: { kind: "checks" },
		},
		required: ["label"],
	},
	CheckBox: {
		props: {
			label: DS,
			value: DB,
			checks: { kind: "checks" },
		},
		required: ["label", "value"],
	},
	ChoicePicker: {
		props: {
			label: DS,
			variant: enumRule("multipleSelection", "mutuallyExclusive"),
			options: { kind: "options" },
			value: DSL,
			displayStyle: enumRule("checkbox", "chips"),
			filterable: { kind: "boolean" },
			checks: { kind: "checks" },
		},
		required: ["options", "value"],
	},
	Slider: {
		props: {
			label: DS,
			min: { kind: "number" },
			max: { kind: "number" },
			value: DN,
			steps: { kind: "number", integer: true, positive: true },
			checks: { kind: "checks" },
		},
		required: ["value", "max"],
	},
	DateTimeInput: {
		props: {
			value: DS,
			enableDate: { kind: "boolean" },
			enableTime: { kind: "boolean" },
			min: DS,
			max: DS,
			label: DS,
			checks: { kind: "checks" },
		},
		required: ["value"],
	},
};

const COMMON_RULES: Record<string, Rule> = {
	weight: WEIGHT,
	accessibility: { kind: "accessibility" },
	metadata: { kind: "metadata" },
};

class ValidationError extends Error {}

function fail(message: string): never {
	throw new ValidationError(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value) as object | null;
	return proto === Object.prototype || proto === null;
}

function assertPlainObject(value: unknown, path: string): Record<string, unknown> {
	if (!isPlainObject(value)) fail(`${path} must be an object.`);
	return value;
}

function assertNoUnknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, path: string): void {
	for (const key of Object.keys(value)) {
		if (!allowed.has(key)) fail(`${path} has unsupported property "${key}".`);
	}
}

function assertIdentifier(value: unknown, path: string, allowLeadingAt = false): string {
	if (typeof value !== "string" || !value.trim()) fail(`${path} must be a non-empty string.`);
	const id = value.trim();
	if (id.length > 128) fail(`${path} is too long (max 128 characters).`);
	const candidate = allowLeadingAt && id.startsWith("@") ? id.slice(1) : id;
	if (!UAX31_IDENTIFIER.test(candidate)) {
		fail(`${path} "${id}" is not a valid A2UI identifier.`);
	}
	return id;
}

function hasControlCharacters(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function assertPath(value: unknown, path: string): string {
	if (typeof value !== "string" || !value.trim()) fail(`${path} must be a non-empty string path.`);
	const candidate = value.trim();
	if (!PATH_PATTERN.test(candidate)) fail(`${path} "${candidate}" is not a valid data-model path.`);
	return candidate;
}

interface WalkContext {
	seen: WeakSet<object>;
}

function enter(ctx: WalkContext, value: object, path: string): void {
	if (ctx.seen.has(value)) fail(`${path} contains a cycle.`);
	ctx.seen.add(value);
}

function leave(ctx: WalkContext, value: object): void {
	ctx.seen.delete(value);
}

function checkDepth(depth: number, path: string): void {
	if (depth > MAX_DEPTH) fail(`${path} exceeds the maximum nesting depth of ${MAX_DEPTH}.`);
}

function isBindingCandidate(value: Record<string, unknown>): boolean {
	return (
		Object.prototype.hasOwnProperty.call(value, "path") ||
		Object.prototype.hasOwnProperty.call(value, "@path") ||
		Object.prototype.hasOwnProperty.call(value, "call") ||
		Object.prototype.hasOwnProperty.call(value, "@call")
	);
}

function normalizeBinding(value: Record<string, unknown>, path: string): { "@path": string } {
	assertNoUnknownKeys(value, new Set(["path", "@path"]), path);
	const atPath = value["@path"];
	const plainPath = value["path"];
	if (atPath !== undefined && plainPath !== undefined && atPath !== plainPath) {
		fail(`${path} specifies both path and @path with different values.`);
	}
	const raw = atPath !== undefined ? atPath : plainPath;
	return { "@path": assertPath(raw, `${path}.path`) };
}

function normalizeFunctionCall(value: Record<string, unknown>, path: string, depth: number, ctx: WalkContext) {
	assertNoUnknownKeys(value, new Set(["call", "@call", "args"]), path);
	const atCall = value["@call"];
	const plainCall = value["call"];
	if (atCall !== undefined && plainCall !== undefined && atCall !== plainCall) {
		fail(`${path} specifies both call and @call with different values.`);
	}
	const name = assertIdentifier(atCall !== undefined ? atCall : plainCall, `${path}.call`, true);
	const normalized: Record<string, unknown> = { "@call": name };
	if (value["args"] !== undefined) {
		const args = assertPlainObject(value["args"], `${path}.args`);
		normalized["args"] = normalizeDynamicValue(args, `${path}.args`, depth + 1, ctx);
	}
	return normalized;
}

function normalizeDynamicValue(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	checkDepth(depth, path);
	if (value === null) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) fail(`${path} must be a finite number.`);
		return value;
	}
	if (Array.isArray(value)) {
		enter(ctx, value, path);
		const out = value.map((entry, index) => normalizeDynamicValue(entry, `${path}[${index}]`, depth + 1, ctx));
		leave(ctx, value);
		return out;
	}
	if (!isPlainObject(value)) {
		fail(`${path} must be a JSON value, a {path} binding, or a function call.`);
	}
	enter(ctx, value, path);
	try {
		if (isBindingCandidate(value)) {
			if (Object.prototype.hasOwnProperty.call(value, "call") || Object.prototype.hasOwnProperty.call(value, "@call")) {
				return normalizeFunctionCall(value, path, depth, ctx);
			}
			return normalizeBinding(value, path);
		}
		const out: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value)) {
			out[key] = normalizeDynamicValue(entry, `${path}.${key}`, depth + 1, ctx);
		}
		return out;
	} finally {
		leave(ctx, value);
	}
}

function isBinding(value: unknown): value is { "@path": string } {
	return isPlainObject(value) && Object.keys(value).length === 1 && typeof value["@path"] === "string";
}

function isFunctionCall(value: unknown): value is Record<string, unknown> {
	return isPlainObject(value) && typeof value["@call"] === "string";
}

function normalizeDynamicString(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const normalized = normalizeDynamicValue(value, path, depth, ctx);
	if (typeof normalized === "string" || isBinding(normalized) || isFunctionCall(normalized)) return normalized;
	fail(`${path} must be a string, a {path} binding, or a function call.`);
}

function normalizeDynamicBoolean(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const normalized = normalizeDynamicValue(value, path, depth, ctx);
	if (typeof normalized === "boolean" || isBinding(normalized) || isFunctionCall(normalized)) return normalized;
	fail(`${path} must be a boolean, a {path} binding, or a function call.`);
}

function normalizeDynamicNumber(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const normalized = normalizeDynamicValue(value, path, depth, ctx);
	if (typeof normalized === "number" || isBinding(normalized) || isFunctionCall(normalized)) return normalized;
	fail(`${path} must be a number, a {path} binding, or a function call.`);
}

function normalizeDynamicStringList(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const normalized = normalizeDynamicValue(value, path, depth, ctx);
	if (isBinding(normalized) || isFunctionCall(normalized)) return normalized;
	if (Array.isArray(normalized) && normalized.every((entry) => typeof entry === "string")) return normalized;
	fail(`${path} must be a string array, a {path} binding, or a function call.`);
}

function normalizeMetadata(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const metadata = assertPlainObject(value, path);
	assertNoUnknownKeys(metadata, new Set(["extensions"]), path);
	enter(ctx, metadata, path);
	try {
		const out: Record<string, unknown> = {};
		if (metadata["extensions"] !== undefined) {
			const extensions = assertPlainObject(metadata["extensions"], `${path}.extensions`);
			const normalized: Record<string, unknown> = {};
			for (const [key, entry] of Object.entries(extensions)) {
				if (!UAX31_IDENTIFIER.test(key)) {
					fail(`${path}.extensions key "${key}" is not a valid UAX31 identifier.`);
				}
				normalized[key] = normalizeDynamicValue(entry, `${path}.extensions.${key}`, depth + 1, ctx);
			}
			out["extensions"] = normalized;
		}
		return out;
	} finally {
		leave(ctx, metadata);
	}
}

function normalizeAccessibility(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const accessibility = assertPlainObject(value, path);
	assertNoUnknownKeys(accessibility, new Set(["label", "description", "live", "hidden"]), path);
	enter(ctx, accessibility, path);
	try {
		const out: Record<string, unknown> = {};
		if (accessibility["label"] !== undefined) {
			out["label"] = normalizeDynamicString(accessibility["label"], `${path}.label`, depth + 1, ctx);
		}
		if (accessibility["description"] !== undefined) {
			out["description"] = normalizeDynamicString(accessibility["description"], `${path}.description`, depth + 1, ctx);
		}
		if (accessibility["live"] !== undefined) {
			out["live"] = assertEnum(accessibility["live"], ["off", "polite", "assertive"], `${path}.live`);
		}
		if (accessibility["hidden"] !== undefined) {
			out["hidden"] = normalizeDynamicBoolean(accessibility["hidden"], `${path}.hidden`, depth + 1, ctx);
		}
		return out;
	} finally {
		leave(ctx, accessibility);
	}
}

function assertEnum<T extends string>(value: unknown, values: readonly T[], path: string): T {
	if (typeof value !== "string" || !values.includes(value as T)) {
		fail(`${path} must be one of ${values.join(", ")}.`);
	}
	return value as T;
}

function normalizeChecks(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	if (!Array.isArray(value)) fail(`${path} must be an array.`);
	enter(ctx, value, path);
	try {
		return value.map((entry, index) => {
			const checkPath = `${path}[${index}]`;
			const check = assertPlainObject(entry, checkPath);
			assertNoUnknownKeys(check, new Set(["condition", "message"]), checkPath);
			enter(ctx, check, checkPath);
			try {
				if (check["condition"] === undefined) fail(`${checkPath}.condition is required.`);
				const rawCondition = assertPlainObject(check["condition"], `${checkPath}.condition`);
				let condition: unknown;
				if (
					Object.prototype.hasOwnProperty.call(rawCondition, "call") ||
					Object.prototype.hasOwnProperty.call(rawCondition, "@call")
				) {
					condition = normalizeFunctionCall(rawCondition, `${checkPath}.condition`, depth + 1, ctx);
				} else {
					condition = normalizeBinding(rawCondition, `${checkPath}.condition`);
				}
				const out: Record<string, unknown> = { condition };
				if (check["message"] !== undefined) {
					if (typeof check["message"] !== "string") fail(`${checkPath}.message must be a string.`);
					out["message"] = check["message"];
				}
				return out;
			} finally {
				leave(ctx, check);
			}
		});
	} finally {
		leave(ctx, value);
	}
}

function normalizeOptions(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	if (!Array.isArray(value) || value.length === 0) fail(`${path} must be a non-empty array of options.`);
	enter(ctx, value, path);
	try {
		const seen = new Set<string>();
		return value.map((entry, index) => {
			const optionPath = `${path}[${index}]`;
			const option = assertPlainObject(entry, optionPath);
			assertNoUnknownKeys(option, new Set(["label", "value"]), optionPath);
			enter(ctx, option, optionPath);
			try {
				const rawValue = option["value"];
				if (typeof rawValue !== "string" || !rawValue.trim()) {
					fail(`${optionPath}.value must be a non-empty string.`);
				}
				const optionValue = rawValue.trim();
				if (seen.has(optionValue)) fail(`${path} has duplicate option value "${optionValue}".`);
				seen.add(optionValue);
				if (option["label"] === undefined) fail(`${optionPath}.label is required.`);
				const label = normalizeDynamicString(option["label"], `${optionPath}.label`, depth + 1, ctx);
				return { label, value: optionValue };
			} finally {
				leave(ctx, option);
			}
		});
	} finally {
		leave(ctx, value);
	}
}

function normalizeIconName(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	if (isPlainObject(value)) {
		enter(ctx, value, path);
		try {
			if (isBindingCandidate(value)) {
				if (
					Object.prototype.hasOwnProperty.call(value, "call") ||
					Object.prototype.hasOwnProperty.call(value, "@call")
				) {
					fail(`${path} cannot be a function call.`);
				}
				return normalizeBinding(value, path);
			}
			assertNoUnknownKeys(value, new Set(["svgPath"]), path);
			if (value["svgPath"] === undefined) fail(`${path}.svgPath is required.`);
			return {
				svgPath: normalizeDynamicString(value["svgPath"], `${path}.svgPath`, depth + 1, ctx),
			};
		} finally {
			leave(ctx, value);
		}
	}
	return assertEnum(value, ICON_NAMES, path);
}

function normalizeAction(value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	const action = assertPlainObject(value, path);
	enter(ctx, action, path);
	try {
		if (Object.prototype.hasOwnProperty.call(action, "functionCall")) {
			fail(`${path}: functionCall actions are not supported; use an event action with a name.`);
		}
		let eventRaw: Record<string, unknown>;
		if (Object.prototype.hasOwnProperty.call(action, "event")) {
			assertNoUnknownKeys(action, new Set(["event"]), path);
			eventRaw = assertPlainObject(action["event"], `${path}.event`);
		} else {
			assertNoUnknownKeys(action, new Set(["name", "userMessage", "context"]), path);
			eventRaw = action;
		}
		const eventPath = Object.prototype.hasOwnProperty.call(action, "event") ? `${path}.event` : path;
		const rawName = eventRaw["name"];
		if (typeof rawName !== "string" || !rawName.trim()) fail(`${eventPath}.name must be a non-empty string.`);
		const name = rawName.trim();
		if (name.length > 200) fail(`${eventPath}.name is too long (max 200 characters).`);
		if (hasControlCharacters(name)) fail(`${eventPath}.name must not contain control characters.`);
		const event: Record<string, unknown> = { name };
		if (eventRaw["userMessage"] !== undefined) {
			event["userMessage"] = normalizeDynamicString(
				eventRaw["userMessage"],
				`${eventPath}.userMessage`,
				depth + 1,
				ctx,
			);
		}
		if (eventRaw["context"] !== undefined) {
			const context = assertPlainObject(eventRaw["context"], `${eventPath}.context`);
			enter(ctx, context, `${eventPath}.context`);
			try {
				const out: Record<string, unknown> = {};
				for (const [key, entry] of Object.entries(context)) {
					if (!key) fail(`${eventPath}.context has an empty key.`);
					out[key] = normalizeDynamicValue(entry, `${eventPath}.context.${key}`, depth + 1, ctx);
				}
				event["context"] = out;
			} finally {
				leave(ctx, context);
			}
		}
		return { event };
	} finally {
		leave(ctx, action);
	}
}

function normalizeNormalNumber(rule: Extract<Rule, { kind: "number" }>, value: unknown, path: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) fail(`${path} must be a finite number.`);
	if (rule.integer && !Number.isInteger(value)) fail(`${path} must be an integer.`);
	if (rule.min !== undefined && value < rule.min) fail(`${path} must be at least ${rule.min}.`);
	if (rule.positive && value <= 0) fail(`${path} must be greater than zero.`);
	return value;
}

function normalizeRuleProp(rule: Rule, value: unknown, path: string, depth: number, ctx: WalkContext): unknown {
	switch (rule.kind) {
		case "dynamic-string":
			return normalizeDynamicString(value, path, depth, ctx);
		case "dynamic-boolean":
			return normalizeDynamicBoolean(value, path, depth, ctx);
		case "dynamic-number":
			return normalizeDynamicNumber(value, path, depth, ctx);
		case "dynamic-string-list":
			return normalizeDynamicStringList(value, path, depth, ctx);
		case "enum":
			return assertEnum(value, rule.values, path);
		case "boolean":
			if (typeof value !== "boolean") fail(`${path} must be a boolean.`);
			return value;
		case "number":
			return normalizeNormalNumber(rule, value, path);
		case "weight":
			if (typeof value !== "number" || !Number.isFinite(value)) fail(`${path} must be a finite number.`);
			return value;
		case "icon-name":
			return normalizeIconName(value, path, depth, ctx);
		case "action":
			return normalizeAction(value, path, depth, ctx);
		case "options":
			return normalizeOptions(value, path, depth, ctx);
		case "checks":
			return normalizeChecks(value, path, depth, ctx);
		case "accessibility":
			return normalizeAccessibility(value, path, depth, ctx);
		case "metadata":
			return normalizeMetadata(value, path, depth, ctx);
		case "child":
		case "child-list":
		case "tabs":
			fail(`${path} is a child reference and must be compiled by the surface builder.`);
	}
}

/** Validate a plain data model and return a detached JSON copy. */
function normalizeDataModel(value: unknown): Record<string, unknown> {
	const root = assertPlainObject(value, "dataModel");
	const ctx: WalkContext = { seen: new WeakSet() };

	function clone(entry: unknown, path: string, depth: number): unknown {
		checkDepth(depth, path);
		if (entry === null) return null;
		if (typeof entry === "string" || typeof entry === "boolean") return entry;
		if (typeof entry === "number") {
			if (!Number.isFinite(entry)) fail(`${path} must be a finite number.`);
			return entry;
		}
		if (Array.isArray(entry)) {
			enter(ctx, entry, path);
			try {
				return entry.map((item, index) => clone(item, `${path}[${index}]`, depth + 1));
			} finally {
				leave(ctx, entry);
			}
		}
		if (!isPlainObject(entry)) fail(`${path} must contain only plain JSON values.`);
		enter(ctx, entry, path);
		try {
			const out: Record<string, unknown> = {};
			for (const [key, item] of Object.entries(entry)) {
				out[key] = clone(item, `${path}.${key}`, depth + 1);
			}
			return out;
		} finally {
			leave(ctx, entry);
		}
	}

	return clone(root, "dataModel", 1) as Record<string, unknown>;
}

function normalizeSurfaceId(value: unknown): string {
	if (value === undefined) return DEFAULT_SURFACE_ID;
	if (typeof value !== "string" || !value.trim()) fail("surfaceId must be a non-empty string when provided.");
	const id = value.trim();
	if (id.length > 128) fail("surfaceId is too long (max 128 characters).");
	if (hasControlCharacters(id)) fail("surfaceId must not contain control characters.");
	return id;
}

function normalizeTitle(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) fail("title must be a non-empty string.");
	const title = value.trim();
	if (title.length > 512) fail("title is too long (max 512 characters).");
	return title;
}

function componentRules(name: ComponentName): Record<string, Rule> {
	return { ...COMMON_RULES, ...COMPONENT_SPECS[name].props };
}

function componentRequired(name: ComponentName): readonly string[] {
	return COMPONENT_SPECS[name].required;
}

function isComponentName(value: unknown): value is ComponentName {
	return typeof value === "string" && (COMPONENT_NAMES as readonly string[]).includes(value);
}

interface CompileState {
	components: Array<Record<string, unknown>>;
	usedIds: Set<string>;
	nextAutoId: number;
}

function allocateAutoId(state: CompileState): string {
	for (;;) {
		const candidate = `c${state.nextAutoId}`;
		state.nextAutoId += 1;
		if (!state.usedIds.has(candidate)) {
			state.usedIds.add(candidate);
			return candidate;
		}
	}
}

function reserveId(state: CompileState, rawId: unknown, path: string): string {
	const id = assertIdentifier(rawId, `${path}.id`);
	if (state.usedIds.has(id)) fail(`${path}.id "${id}" duplicates another component id.`);
	if (state.components.length >= MAX_COMPONENTS) {
		fail(`surface has more than the maximum ${MAX_COMPONENTS} components.`);
	}
	state.usedIds.add(id);
	return id;
}

interface TreeCompileContext {
	state: CompileState;
	ctx: WalkContext;
}

function compileTreeChildList(raw: unknown, path: string, depth: number, compile: TreeCompileContext): unknown {
	if (Array.isArray(raw)) {
		if (depth > MAX_DEPTH) fail(`${path} exceeds the maximum tree depth of ${MAX_DEPTH}.`);
		return raw.map((entry, index) => compileTreeNode(entry, `${path}[${index}]`, depth, compile));
	}
	const template = assertPlainObject(raw, path);
	assertNoUnknownKeys(template, new Set(["path", "component"]), path);
	if (template["path"] === undefined) fail(`${path}.path is required in a dynamic child template.`);
	if (template["component"] === undefined) fail(`${path}.component is required in a dynamic child template.`);
	const templatePath = assertPath(template["path"], `${path}.path`);
	const componentId = compileTreeNode(template["component"], `${path}.component`, depth, compile);
	return { path: templatePath, componentId };
}

function compileTreeTabs(raw: unknown, path: string, depth: number, compile: TreeCompileContext): unknown {
	if (!Array.isArray(raw) || raw.length === 0) fail(`${path} must be a non-empty array of tabs.`);
	enter(compile.ctx, raw, path);
	try {
		return raw.map((entry, index) => {
			const tabPath = `${path}[${index}]`;
			const tab = assertPlainObject(entry, tabPath);
			assertNoUnknownKeys(tab, new Set(["title", "child"]), tabPath);
			if (tab["title"] === undefined) fail(`${tabPath}.title is required.`);
			if (tab["child"] === undefined) fail(`${tabPath}.child is required.`);
			return {
				title: normalizeDynamicString(tab["title"], `${tabPath}.title`, depth + 1, compile.ctx),
				child: compileTreeNode(tab["child"], `${tabPath}.child`, depth, compile),
			};
		});
	} finally {
		leave(compile.ctx, raw);
	}
}

function compileTreeNode(raw: unknown, path: string, depth: number, compile: TreeCompileContext): string {
	checkDepth(depth, path);
	const node = assertPlainObject(raw, path);
	enter(compile.ctx, node, path);
	try {
		const name = node["component"];
		if (!isComponentName(name)) fail(`${path}.component must be one of ${COMPONENT_NAMES.join(", ")}.`);
		const isRoot = path === "root";
		let id: string;
		if (node["id"] !== undefined) {
			id = reserveId(compile.state, node["id"], path);
			if (isRoot && id !== "root") fail(`${path}.id must be "root" for the surface root component.`);
		} else if (isRoot) {
			if (compile.state.usedIds.has("root")) fail(`${path}.id "root" is already used.`);
			if (compile.state.components.length >= MAX_COMPONENTS) {
				fail(`surface has more than the maximum ${MAX_COMPONENTS} components.`);
			}
			id = "root";
			compile.state.usedIds.add(id);
		} else {
			id = allocateAutoId(compile.state);
		}

		const rules = componentRules(name);
		const allowed = new Set(["component", "id", ...Object.keys(rules)]);
		assertNoUnknownKeys(node, allowed, path);

		const out: Record<string, unknown> = { id, component: name };
		// Reserve the slot before recursing so parent components stay in pre-order.
		compile.state.components.push(out);

		for (const required of componentRequired(name)) {
			if (node[required] === undefined) fail(`${path} (${name}) is missing required property "${required}".`);
		}
		for (const [prop, rule] of Object.entries(rules)) {
			const value = node[prop];
			if (value === undefined) continue;
			const propPath = `${path}.${prop}`;
			if (rule.kind === "child") {
				out[prop] = compileTreeNode(value, propPath, depth + 1, compile);
			} else if (rule.kind === "child-list") {
				out[prop] = compileTreeChildList(value, propPath, depth + 1, compile);
			} else if (rule.kind === "tabs") {
				out[prop] = compileTreeTabs(value, propPath, depth + 1, compile);
			} else {
				out[prop] = normalizeRuleProp(rule, value, propPath, depth + 1, compile.ctx);
			}
		}
		return id;
	} finally {
		leave(compile.ctx, node);
	}
}

function compileTreeFormat(root: unknown): CompileState {
	if (root === undefined) fail('root is required when format is "tree".');
	const state: CompileState = { components: [], usedIds: new Set(), nextAutoId: 1 };
	const compile: TreeCompileContext = { state, ctx: { seen: new WeakSet() } };
	compileTreeNode(root, "root", 1, compile);
	return state;
}

function validateFlatReferences(components: Array<Record<string, unknown>>): void {
	const byId = new Map<string, Record<string, unknown>>();
	for (const component of components) {
		const id = String(component["id"]);
		if (byId.has(id)) fail(`duplicate component id "${id}".`);
		byId.set(id, component);
	}
	if (!byId.has("root")) fail('components must include a component with id "root".');

	const edges = new Map<string, string[]>();
	for (const [id, component] of byId) {
		const children: string[] = [];
		const addRef = (raw: unknown, path: string) => {
			if (typeof raw !== "string" || !raw.trim()) fail(`${path} must reference a component id.`);
			const ref = raw.trim();
			if (!byId.has(ref)) fail(`${path} references unknown component id "${ref}".`);
			children.push(ref);
		};
		const componentName = component["component"] as ComponentName;
		const spec = COMPONENT_SPECS[componentName];
		for (const [prop, rule] of Object.entries(spec.props)) {
			const value = component[prop];
			if (value === undefined) continue;
			const path = `${id}.${prop}`;
			if (rule.kind === "child") {
				addRef(value, path);
			} else if (rule.kind === "child-list") {
				if (Array.isArray(value)) {
					for (const [index, entry] of value.entries()) addRef(entry, `${path}[${index}]`);
				} else {
					const template = assertPlainObject(value, path);
					assertNoUnknownKeys(template, new Set(["path", "componentId"]), path);
					addRef(template["componentId"], `${path}.componentId`);
				}
			} else if (rule.kind === "tabs") {
				if (!Array.isArray(value)) fail(`${path} must be an array.`);
				for (const [index, entry] of value.entries()) {
					const tab = assertPlainObject(entry, `${path}[${index}]`);
					assertNoUnknownKeys(tab, new Set(["title", "child"]), `${path}[${index}]`);
					addRef(tab["child"], `${path}[${index}].child`);
				}
			}
		}
		edges.set(id, children);
	}

	const visiting = new Set<string>();
	const visited = new Set<string>();
	const walk = (id: string, depth: number): void => {
		if (depth > MAX_DEPTH) {
			fail(`component tree exceeds the maximum depth of ${MAX_DEPTH} at component "${id}".`);
		}
		if (visiting.has(id)) fail(`component references contain a cycle through "${id}".`);
		if (visited.has(id)) return;
		visiting.add(id);
		for (const child of edges.get(id) ?? []) walk(child, depth + 1);
		visiting.delete(id);
		visited.add(id);
	};
	walk("root", 1);
	for (const id of byId.keys()) {
		if (!visited.has(id)) fail(`component "${id}" is unreachable from root.`);
	}
}

function compileFlatFormat(rawComponents: unknown): CompileState {
	if (!Array.isArray(rawComponents) || rawComponents.length === 0) {
		fail('components must be a non-empty array when format is "a2ui".');
	}
	if (rawComponents.length > MAX_COMPONENTS) {
		fail(`surface has ${rawComponents.length} components; the maximum is ${MAX_COMPONENTS}.`);
	}
	const state: CompileState = { components: [], usedIds: new Set(), nextAutoId: 1 };
	const ctx: WalkContext = { seen: new WeakSet() };
	const seenIds = new Set<string>();

	for (const [index, raw] of rawComponents.entries()) {
		const path = `components[${index}]`;
		const node = assertPlainObject(raw, path);
		enter(ctx, node, path);
		try {
			if (node["id"] === undefined) fail(`${path}.id is required.`);
			const id = assertIdentifier(node["id"], `${path}.id`);
			if (seenIds.has(id)) fail(`${path}.id "${id}" duplicates another component id.`);
			seenIds.add(id);
			const name = node["component"];
			if (!isComponentName(name)) fail(`${path}.component must be one of ${COMPONENT_NAMES.join(", ")}.`);
			const rules = componentRules(name);
			assertNoUnknownKeys(node, new Set(["id", "component", ...Object.keys(rules)]), path);
			const out: Record<string, unknown> = { id, component: name };
			for (const required of componentRequired(name)) {
				if (node[required] === undefined) fail(`${path} (${name}) is missing required property "${required}".`);
			}
			for (const [prop, rule] of Object.entries(rules)) {
				const value = node[prop];
				if (value === undefined) continue;
				const propPath = `${path}.${prop}`;
				if (rule.kind === "child") {
					if (typeof value !== "string" || !value.trim()) fail(`${propPath} must be a component id string.`);
					out[prop] = value.trim();
				} else if (rule.kind === "child-list") {
					if (Array.isArray(value)) {
						if (value.length === 0) out[prop] = [];
						else
							out[prop] = value.map((entry, childIndex) => {
								if (typeof entry !== "string" || !entry.trim()) {
									fail(`${propPath}[${childIndex}] must be a component id string.`);
								}
								return entry.trim();
							});
					} else {
						const template = assertPlainObject(value, propPath);
						assertNoUnknownKeys(template, new Set(["path", "componentId"]), propPath);
						if (template["path"] === undefined) fail(`${propPath}.path is required.`);
						if (template["componentId"] === undefined) fail(`${propPath}.componentId is required.`);
						if (typeof template["componentId"] !== "string" || !template["componentId"].trim()) {
							fail(`${propPath}.componentId must be a component id string.`);
						}
						out[prop] = {
							path: assertPath(template["path"], `${propPath}.path`),
							componentId: template["componentId"].trim(),
						};
					}
				} else if (rule.kind === "tabs") {
					if (!Array.isArray(value) || value.length === 0) {
						fail(`${propPath} must be a non-empty array of tabs.`);
					}
					out[prop] = value.map((entry, tabIndex) => {
						const tabPath = `${propPath}[${tabIndex}]`;
						const tab = assertPlainObject(entry, tabPath);
						assertNoUnknownKeys(tab, new Set(["title", "child"]), tabPath);
						if (tab["title"] === undefined) fail(`${tabPath}.title is required.`);
						if (tab["child"] === undefined) fail(`${tabPath}.child is required.`);
						if (typeof tab["child"] !== "string" || !tab["child"].trim()) {
							fail(`${tabPath}.child must be a component id string.`);
						}
						return {
							title: normalizeDynamicString(tab["title"], `${tabPath}.title`, 1, ctx),
							child: tab["child"].trim(),
						};
					});
				} else {
					out[prop] = normalizeRuleProp(rule, value, propPath, 1, ctx);
				}
			}
			state.components.push(out);
			state.usedIds.add(id);
		} finally {
			leave(ctx, node);
		}
	}
	validateFlatReferences(state.components);
	return state;
}

function buildPayload(
	title: string,
	surfaceId: string,
	dataModel: Record<string, unknown>,
	components: Array<Record<string, unknown>>,
): CompiledSurface {
	const payload: PanelPayload = {
		title,
		mode: "a2ui",
		surfaceId,
		messages: [
			{
				version: "1.0",
				createSurface: {
					surfaceId,
					catalogId: CATALOG_ID,
					sendDataModel: false,
					dataModel,
					components,
				},
			},
		],
	};
	let serialized: string;
	try {
		serialized = JSON.stringify(payload);
	} catch (error) {
		fail(`surface could not be serialized: ${error instanceof Error ? error.message : String(error)}`);
	}
	const bytes = Buffer.byteLength(serialized, "utf8");
	if (bytes > MAX_PAYLOAD_BYTES) {
		fail(
			`surface payload is ${bytes} bytes; the maximum is ${MAX_PAYLOAD_BYTES} bytes (${MAX_PAYLOAD_BYTES / 1024} KiB).`,
		);
	}
	return { payload, surfaceId };
}

/**
 * Validate and compile a typed surface description into the panel payload
 * `{title, mode:"a2ui", surfaceId, messages:[createSurface]}`. Errors are
 * returned (not thrown) with model-facing messages.
 */
export function compileSurface(raw: unknown): SurfaceResult {
	try {
		const input = assertPlainObject(raw, "input");
		const format = input["format"];
		if (format !== "tree" && format !== "a2ui") {
			fail('format is required and must be "tree" or "a2ui".');
		}
		if (input["messages"] !== undefined || input["createSurface"] !== undefined) {
			fail("raw A2UI message envelopes are not accepted; pass a typed surface description instead.");
		}
		const allowedTop =
			format === "tree"
				? new Set(["format", "title", "surfaceId", "dataModel", "root"])
				: new Set(["format", "title", "surfaceId", "dataModel", "components"]);
		assertNoUnknownKeys(input, allowedTop, "input");
		const title = normalizeTitle(input["title"]);
		const surfaceId = normalizeSurfaceId(input["surfaceId"]);
		const dataModel = input["dataModel"] === undefined ? {} : normalizeDataModel(input["dataModel"]);
		const state = format === "tree" ? compileTreeFormat(input["root"]) : compileFlatFormat(input["components"]);
		if (state.components.length > MAX_COMPONENTS) {
			fail(`surface has ${state.components.length} components; the maximum is ${MAX_COMPONENTS}.`);
		}
		const surface = buildPayload(title, surfaceId, dataModel, state.components);
		return { ok: true, surface };
	} catch (error) {
		if (error instanceof ValidationError) return { ok: false, error: `Error: ${error.message}` };
		throw error;
	}
}
