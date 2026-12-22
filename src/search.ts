// Full-history message search over Pi's JSONL records. The hub keeps no
// transcript history in memory, so search streams the session file and extracts
// only text-bearing fields; nothing is rendered and nothing is retained.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

export type SearchMode = "smart" | "exact" | "regex";
export type SearchRoleFilter = "all" | "human" | "assistant" | "agent";
export type SearchSort = "relevance" | "newest";
export type SearchFieldKind = "text" | "thinking" | "tool-call" | "tool-result" | "bash" | "meta";
export type SearchEntryRole =
	"human" | "assistant" | "agent" | "tool" | "bash" | "custom" | "compaction" | "branchSummary";

export interface SearchOptions {
	query: string;
	mode?: SearchMode;
	role?: SearchRoleFilter;
	caseSensitive?: boolean;
	wholeWord?: boolean;
	includeThinking?: boolean;
	includeTools?: boolean;
	sort?: SearchSort;
	limit?: number;
}

export interface NormalizedSearchOptions {
	query: string;
	mode: SearchMode;
	role: SearchRoleFilter;
	caseSensitive: boolean;
	wholeWord: boolean;
	includeThinking: boolean;
	includeTools: boolean;
	sort: SearchSort;
	limit: number;
}

export interface SearchSnippet {
	field: SearchFieldKind;
	text: string;
	ranges: Array<[number, number]>;
}

export interface SearchResult {
	id: string | null;
	role: SearchEntryRole;
	label: string;
	timestamp: number | null;
	occurrences: number;
	score: number;
	fields: SearchFieldKind[];
	snippets: SearchSnippet[];
}

export interface SearchResponse {
	query: string;
	mode: SearchMode;
	role: SearchRoleFilter;
	results: SearchResult[];
	total: number;
	occurrences: number;
	scanned: number;
	truncated: boolean;
	tookMs: number;
	error?: string;
}

interface SearchField {
	kind: SearchFieldKind;
	text: string;
}

interface ExtractedEntry {
	id: string | null;
	role: SearchEntryRole;
	label: string;
	timestamp: number | null;
	fields: SearchField[];
}

interface CompiledMatcher {
	regex: RegExp;
}

interface CompiledSearch {
	options: NormalizedSearchOptions;
	matchers: CompiledMatcher[];
	error?: string;
}

const MAX_QUERY_LENGTH = 1000;
const MAX_RESULTS_STORED = 2000;
const MAX_MATCHES_PER_FIELD = 250;
const SNIPPET_BEFORE = 70;
const SNIPPET_AFTER = 110;
const SNIPPET_MAX = 240;

const AGENT_MARKER = /^\[pixip-agent=([A-Za-z0-9._-]+)\](?:\r?\n|$)/;

export function normalizeSearchOptions(raw: unknown): NormalizedSearchOptions {
	const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const query = typeof input["query"] === "string" ? input["query"].slice(0, MAX_QUERY_LENGTH) : "";
	const mode =
		input["mode"] === "exact" || input["mode"] === "regex" || input["mode"] === "smart" ? input["mode"] : "smart";
	const role =
		input["role"] === "human" || input["role"] === "assistant" || input["role"] === "agent" || input["role"] === "all"
			? input["role"]
			: "all";
	const sort = input["sort"] === "newest" ? "newest" : "relevance";
	const limitRaw =
		typeof input["limit"] === "number" && Number.isFinite(input["limit"]) ? Math.floor(input["limit"]) : 60;
	return {
		query,
		mode,
		role,
		caseSensitive: input["caseSensitive"] === true,
		wholeWord: input["wholeWord"] === true,
		includeThinking: input["includeThinking"] === true,
		includeTools: input["includeTools"] === true,
		sort,
		limit: Math.min(200, Math.max(1, limitRaw)),
	};
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Literal query term with whitespace runs treated as whitespace runs. */
function literalPattern(term: string, wholeWord: boolean): string {
	const body = term.split(/\s+/).filter(Boolean).map(escapeRegex).join("\\s+");
	if (!wholeWord) return body;
	return `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`;
}

/** Split smart queries into terms, keeping quoted phrases together. */
export function smartTerms(query: string): string[] {
	const terms: string[] = [];
	const pattern = /"([^"]+)"|(\S+)/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(query))) {
		const value = (match[1] ?? match[2] ?? "").trim();
		if (value) terms.push(value);
	}
	return terms;
}

export function compileSearch(rawOptions: unknown): CompiledSearch {
	const options = normalizeSearchOptions(rawOptions);
	const flags = `g${options.caseSensitive ? "" : "i"}u`;
	const query = options.query;
	if (!query.trim()) return { options, matchers: [] };

	if (options.mode === "regex") {
		const source = options.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${query})(?![\\p{L}\\p{N}_])` : query;
		try {
			return { options, matchers: [{ regex: new RegExp(source, flags) }] };
		} catch (error) {
			return { options, matchers: [], error: `invalid regex: ${(error as Error).message}` };
		}
	}

	if (options.mode === "exact") {
		const source = literalPattern(query, options.wholeWord);
		try {
			return { options, matchers: [{ regex: new RegExp(source, flags) }] };
		} catch (error) {
			return { options, matchers: [], error: `search failed: ${(error as Error).message}` };
		}
	}

	const tokens = smartTerms(query);
	if (tokens.length === 0) return { options, matchers: [] };
	try {
		return {
			options,
			matchers: tokens.map((term) => ({ regex: new RegExp(literalPattern(term, options.wholeWord), flags) })),
		};
	} catch (error) {
		return { options, matchers: [], error: `search failed: ${(error as Error).message}` };
	}
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const typed = block as Record<string, unknown>;
		if (typed["type"] === "text" && typeof typed["text"] === "string") parts.push(typed["text"]);
	}
	return parts.join("\n");
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
	if (depth > 6 || out.length > 200) return;
	if (typeof value === "string") {
		if (value) out.push(value);
		return;
	}
	if (typeof value === "number" || typeof value === "boolean") {
		out.push(String(value));
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectStrings(item, out, depth + 1);
		return;
	}
	if (value && typeof value === "object") {
		for (const item of Object.values(value as Record<string, unknown>)) collectStrings(item, out, depth + 1);
	}
}

function timestampOf(entry: Record<string, unknown>, message: Record<string, unknown> | undefined): number | null {
	if (typeof message?.["timestamp"] === "number" && Number.isFinite(message["timestamp"])) return message["timestamp"];
	if (typeof entry["timestamp"] === "number" && Number.isFinite(entry["timestamp"])) return entry["timestamp"];
	if (typeof entry["timestamp"] === "string") {
		const parsed = Date.parse(entry["timestamp"]);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

export function extractSearchEntry(
	entry: unknown,
	options: Pick<NormalizedSearchOptions, "includeThinking" | "includeTools">,
): ExtractedEntry | null {
	if (!entry || typeof entry !== "object") return null;
	const record = entry as Record<string, unknown>;
	const id = typeof record["id"] === "string" && record["id"] ? record["id"] : null;

	if (record["type"] === "compaction") {
		const text = textFromContent(record["summary"] ?? record["message"] ?? record["content"]);
		if (!text) return null;
		return {
			id,
			role: "compaction",
			label: "compaction",
			timestamp: timestampOf(record, undefined),
			fields: [{ kind: "meta", text }],
		};
	}
	if (record["type"] === "branchSummary") {
		const text = textFromContent(record["summary"] ?? record["message"] ?? record["content"]);
		if (!text) return null;
		return {
			id,
			role: "branchSummary",
			label: "branch summary",
			timestamp: timestampOf(record, undefined),
			fields: [{ kind: "meta", text }],
		};
	}
	if (record["type"] !== "message" || !record["message"] || typeof record["message"] !== "object") return null;
	const message = record["message"] as Record<string, unknown>;
	const messageRole = message["role"];
	const fields: SearchField[] = [];
	const timestamp = timestampOf(record, message);

	if (messageRole === "user") {
		const raw = textFromContent(message["content"]);
		if (!raw) return null;
		const marker = AGENT_MARKER.exec(raw);
		if (marker) {
			const body = raw.slice(marker[0].length);
			if (!body.trim()) return null;
			fields.push({ kind: "text", text: body });
			return { id, role: "agent", label: "agent message", timestamp, fields };
		}
		fields.push({ kind: "text", text: raw });
		return { id, role: "human", label: "you", timestamp, fields };
	}

	if (messageRole === "assistant") {
		const content = message["content"];
		if (Array.isArray(content)) {
			for (const block of content) {
				if (!block || typeof block !== "object") continue;
				const typed = block as Record<string, unknown>;
				if (typed["type"] === "text" && typeof typed["text"] === "string" && typed["text"]) {
					fields.push({ kind: "text", text: typed["text"] });
				} else if (
					typed["type"] === "thinking" &&
					options.includeThinking &&
					typeof typed["thinking"] === "string" &&
					typed["thinking"]
				) {
					fields.push({ kind: "thinking", text: typed["thinking"] });
				} else if (typed["type"] === "toolCall" && options.includeTools) {
					const name = typeof typed["name"] === "string" ? typed["name"] : "";
					const parts: string[] = [];
					collectStrings(typed["arguments"], parts);
					const text = [name, ...parts].filter(Boolean).join("\n");
					if (text) fields.push({ kind: "tool-call", text });
				}
			}
		} else if (typeof content === "string" && content) {
			fields.push({ kind: "text", text: content });
		}
		if (fields.length === 0 && message["stopReason"] === "error" && typeof message["errorMessage"] === "string") {
			fields.push({ kind: "text", text: message["errorMessage"] });
		}
		if (fields.length === 0) return null;
		return { id, role: "assistant", label: "pi", timestamp, fields };
	}

	if (messageRole === "toolResult") {
		if (!options.includeTools) return null;
		const toolName = typeof message["toolName"] === "string" ? message["toolName"] : "";
		const output = textFromContent(message["content"]);
		const text = [toolName, output].filter(Boolean).join("\n");
		if (!text) return null;
		fields.push({ kind: "tool-result", text });
		return { id, role: "tool", label: toolName ? `tool · ${toolName}` : "tool result", timestamp, fields };
	}

	if (messageRole === "bashExecution") {
		if (!options.includeTools) return null;
		const command = typeof message["command"] === "string" ? message["command"] : "";
		const output = typeof message["output"] === "string" ? message["output"] : textFromContent(message["content"]);
		const text = [command, output].filter(Boolean).join("\n");
		if (!text) return null;
		fields.push({ kind: "bash", text });
		return { id, role: "bash", label: "bash", timestamp, fields };
	}

	if (messageRole === "custom") {
		const text = textFromContent(message["content"]);
		if (!text) return null;
		const customType = typeof message["customType"] === "string" ? message["customType"] : "note";
		fields.push({ kind: "meta", text });
		return { id, role: "custom", label: customType, timestamp, fields };
	}

	return null;
}

function matchesRole(role: SearchEntryRole, filter: SearchRoleFilter): boolean {
	if (filter === "all") return true;
	if (filter === "human") return role === "human";
	if (filter === "agent") return role === "agent";
	return role === "assistant" || role === "tool" || role === "bash";
}

interface FieldMatch {
	field: SearchField;
	ranges: Array<[number, number]>;
	hits: number;
}

function findMatches(regex: RegExp, text: string): Array<[number, number]> {
	const out: Array<[number, number]> = [];
	const re = new RegExp(regex.source, regex.flags);
	let match: RegExpExecArray | null;
	while (out.length < MAX_MATCHES_PER_FIELD && (match = re.exec(text))) {
		const start = match.index;
		const end = start + match[0].length;
		if (end > start) out.push([start, end]);
		if (match[0].length === 0) {
			re.lastIndex += 1;
		} else if (re.lastIndex === match.index) {
			re.lastIndex += 1;
		}
	}
	return out;
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
	const sorted = [...ranges].filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const out: Array<[number, number]> = [];
	for (const [start, end] of sorted) {
		const last = out.at(-1);
		if (last && start <= last[1]) {
			if (end > last[1]) last[1] = end;
		} else {
			out.push([start, end]);
		}
	}
	return out;
}

function fieldWeight(kind: SearchFieldKind): number {
	if (kind === "text") return 4;
	if (kind === "meta") return 1;
	return 1;
}

function snippetFor(field: SearchField, ranges: Array<[number, number]>, range: [number, number]): SearchSnippet {
	const text = field.text;
	const start = Math.max(0, range[0] - SNIPPET_BEFORE);
	let end = Math.min(text.length, Math.max(range[1] + SNIPPET_AFTER, start + SNIPPET_MAX));
	if (end - start > SNIPPET_MAX) end = Math.min(text.length, start + SNIPPET_MAX);

	const slice = text.slice(start, end);
	const map = new Array<number>(slice.length + 1);
	map[0] = 0;
	let raw = "";
	let index = 0;
	while (index < slice.length) {
		const char = slice[index] ?? "";
		if (/\s/.test(char)) {
			const at = raw.length;
			while (index < slice.length && /\s/.test(slice[index] ?? "")) {
				map[index] = at;
				index += 1;
			}
			raw += " ";
			map[index] = raw.length;
		} else {
			map[index] = raw.length;
			raw += char;
			index += 1;
		}
	}
	map[slice.length] = raw.length;

	const mapped: Array<[number, number]> = [];
	for (const [rs, re] of ranges) {
		const a = Math.max(rs, start);
		const b = Math.min(re, end);
		if (b <= a) continue;
		const ms = map[a - start] ?? 0;
		const me = map[b - start] ?? raw.length;
		if (me > ms) mapped.push([ms, me]);
	}
	const merged = mergeRanges(mapped);
	const prefix = start > 0 ? "…" : "";
	const suffix = end < text.length ? "…" : "";
	return {
		field: field.kind,
		text: `${prefix}${raw}${suffix}`,
		ranges: merged.map(([rs, re]) => [rs + prefix.length, re + prefix.length] as [number, number]),
	};
}

function buildSnippets(fieldMatches: FieldMatch[]): { snippets: SearchSnippet[]; fields: SearchFieldKind[] } {
	const snippets: SearchSnippet[] = [];
	const fields: SearchFieldKind[] = [];
	for (const item of fieldMatches) {
		if (!fields.includes(item.field.kind)) fields.push(item.field.kind);
	}
	const ordered = [...fieldMatches].sort((a, b) => fieldWeight(b.field.kind) - fieldWeight(a.field.kind));
	for (const item of ordered) {
		if (snippets.length >= 2) break;
		const merged = mergeRanges(item.ranges);
		const first = merged[0];
		if (!first) continue;
		snippets.push(snippetFor(item.field, merged, first));
		const second = merged.find((range) => range[0] > first[1] + SNIPPET_MAX);
		if (second && snippets.length < 2) snippets.push(snippetFor(item.field, merged, second));
	}
	return { snippets, fields };
}

function searchExtracted(extracted: ExtractedEntry, compiled: CompiledSearch): SearchResult | null {
	const { options, matchers } = compiled;
	if (!matchesRole(extracted.role, options.role)) return null;
	if (extracted.fields.length === 0) return null;

	const fieldMatches: FieldMatch[] = [];
	const matchedMatchers = new Set<number>();
	let occurrences = 0;
	for (const field of extracted.fields) {
		let fieldRanges: Array<[number, number]> = [];
		let fieldHits = 0;
		for (let index = 0; index < matchers.length; index += 1) {
			const matcher = matchers[index];
			if (!matcher) continue;
			const found = findMatches(matcher.regex, field.text);
			if (found.length > 0) matchedMatchers.add(index);
			fieldRanges = fieldRanges.concat(found);
			fieldHits += found.length;
		}
		if (fieldHits > 0) {
			fieldMatches.push({ field, ranges: fieldRanges, hits: fieldHits });
			occurrences += fieldHits;
		}
	}
	// Smart mode is AND over terms; exact/regex have one matcher.
	if (matchedMatchers.size < matchers.length) return null;
	if (occurrences === 0) return null;

	let score = 0;
	for (const item of fieldMatches) score += item.hits * fieldWeight(item.field.kind);
	if (fieldMatches.some((item) => item.field.kind === "text")) score += 2;
	if (options.mode !== "regex") {
		const needle = options.query.trim();
		const hay = fieldMatches.map((item) => item.field.text).join("\n");
		const phrase = options.caseSensitive ? needle : needle.toLowerCase();
		const source = options.caseSensitive ? hay : hay.toLowerCase();
		if (phrase && source.includes(phrase)) score += 5;
	}
	const { snippets, fields } = buildSnippets(fieldMatches);
	if (snippets.length === 0) return null;
	return {
		id: extracted.id,
		role: extracted.role,
		label: extracted.label,
		timestamp: extracted.timestamp,
		occurrences,
		score,
		fields,
		snippets,
	};
}

function emptyResponse(options: NormalizedSearchOptions, error?: string): SearchResponse {
	return {
		query: options.query,
		mode: options.mode,
		role: options.role,
		results: [],
		total: 0,
		occurrences: 0,
		scanned: 0,
		truncated: false,
		tookMs: 0,
		...(error ? { error } : {}),
	};
}

function sortResults(
	results: SearchResult[],
	options: NormalizedSearchOptions,
	orderById: Map<SearchResult, number>,
): void {
	const time = (result: SearchResult) => result.timestamp ?? 0;
	results.sort((a, b) => {
		if (options.sort === "newest") {
			return time(b) - time(a) || (orderById.get(b) ?? 0) - (orderById.get(a) ?? 0);
		}
		return b.score - a.score || time(b) - time(a) || (orderById.get(b) ?? 0) - (orderById.get(a) ?? 0);
	});
}

function finishResponse(
	compiled: CompiledSearch,
	results: SearchResult[],
	orderById: Map<SearchResult, number>,
	total: number,
	occurrences: number,
	scanned: number,
	startedAt: number,
): SearchResponse {
	const options = compiled.options;
	sortResults(results, options, orderById);
	const limited = results.slice(0, options.limit);
	return {
		query: options.query,
		mode: options.mode,
		role: options.role,
		results: limited,
		total,
		occurrences,
		scanned,
		truncated: total > limited.length,
		tookMs: Math.max(0, Date.now() - startedAt),
	};
}

/** Search an already-parsed list of entries (tests and small in-memory cases). */
export function searchEntries(entries: unknown[], rawOptions: unknown): SearchResponse {
	const startedAt = Date.now();
	const compiled = compileSearch(rawOptions);
	const options = compiled.options;
	if (compiled.error) return { ...emptyResponse(options, compiled.error), tookMs: Date.now() - startedAt };
	if (compiled.matchers.length === 0) return { ...emptyResponse(options), tookMs: Date.now() - startedAt };

	const results: SearchResult[] = [];
	const orderById = new Map<SearchResult, number>();
	let total = 0;
	let occurrences = 0;
	let scanned = 0;
	entries.forEach((entry, index) => {
		const type = (entry as { type?: unknown } | null)?.type;
		if (type === "session" || type === "session_info") return;
		scanned += 1;
		const extracted = extractSearchEntry(entry, options);
		if (!extracted) return;
		const result = searchExtracted(extracted, compiled);
		if (!result) return;
		total += 1;
		occurrences += result.occurrences;
		if (results.length < MAX_RESULTS_STORED) {
			results.push(result);
			orderById.set(result, index);
		}
	});
	return finishResponse(compiled, results, orderById, total, occurrences, scanned, startedAt);
}

/** Stream-search one JSONL session file without loading its history into memory. */
export async function searchSessionFile(path: string, rawOptions: unknown): Promise<SearchResponse> {
	const startedAt = Date.now();
	const compiled = compileSearch(rawOptions);
	const options = compiled.options;
	if (compiled.error) return { ...emptyResponse(options, compiled.error), tookMs: Date.now() - startedAt };
	if (compiled.matchers.length === 0) return { ...emptyResponse(options), tookMs: Date.now() - startedAt };
	if (!path) return { ...emptyResponse(options), tookMs: Date.now() - startedAt };

	const results: SearchResult[] = [];
	const orderById = new Map<SearchResult, number>();
	let total = 0;
	let occurrences = 0;
	let scanned = 0;
	let order = 0;
	let readError: string | undefined;

	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({ input: stream, crlfDelay: Infinity });
	try {
		for await (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			let entry: unknown;
			try {
				entry = JSON.parse(trimmed);
			} catch {
				continue;
			}
			const type = (entry as { type?: unknown } | null)?.type;
			if (type === "session" || type === "session_info") continue;
			scanned += 1;
			const extracted = extractSearchEntry(entry, options);
			if (!extracted) {
				order += 1;
				continue;
			}
			const result = searchExtracted(extracted, compiled);
			order += 1;
			if (!result) continue;
			total += 1;
			occurrences += result.occurrences;
			if (results.length < MAX_RESULTS_STORED) {
				results.push(result);
				orderById.set(result, order);
			}
		}
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT") readError = (error as Error).message;
	} finally {
		lines.close();
		stream.destroy();
	}
	const response = finishResponse(compiled, results, orderById, total, occurrences, scanned, startedAt);
	if (readError) response.error = `search read failed: ${readError}`;
	return response;
}
