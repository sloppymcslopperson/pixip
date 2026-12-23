// Pure state for non-blocking display surfaces. The hub sends authoritative
// reset frames on attach and incremental show/delete/active/state frames; this
// module keeps the per-session cache in MRU order and the visible active id.
// Kept DOM-free so node --test can cover the protocol transitions.

export function createDisplayState() {
	return { surfaces: [], activeId: null };
}

function isSurface(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	return (
		typeof value.surfaceId === "string" &&
		value.surfaceId.length > 0 &&
		Object.prototype.hasOwnProperty.call(value, "payload")
	);
}

function copySurface(value) {
	return {
		surfaceId: value.surfaceId,
		payload: value.payload,
		...(value.state !== undefined ? { state: value.state } : {}),
	};
}

function normalizeActive(surfaces, activeId) {
	if (typeof activeId === "string" && surfaces.some((surface) => surface.surfaceId === activeId)) return activeId;
	return surfaces[0]?.surfaceId ?? null;
}

function ensure(state) {
	if (!state || typeof state !== "object") return createDisplayState();
	if (!Array.isArray(state.surfaces)) state.surfaces = [];
	if (typeof state.activeId !== "string") state.activeId = null;
	return state;
}

/** Replace the whole cache from a `display_reset` frame. */
export function applyDisplayReset(state, frame) {
	const target = ensure(state);
	const seen = new Set();
	const surfaces = [];
	for (const item of Array.isArray(frame?.surfaces) ? frame.surfaces : []) {
		if (!isSurface(item) || seen.has(item.surfaceId)) continue;
		seen.add(item.surfaceId);
		surfaces.push(copySurface(item));
	}
	target.surfaces = surfaces;
	target.activeId = normalizeActive(surfaces, frame?.activeId);
	return target;
}

/** Apply a `display_show` frame: upsert by surfaceId and adopt activeId. */
export function applyDisplayShow(state, frame) {
	const target = ensure(state);
	const surface = frame?.surface;
	if (!isSurface(surface)) return target;
	const next = copySurface(surface);
	const index = target.surfaces.findIndex((item) => item.surfaceId === next.surfaceId);
	if (index === -1) target.surfaces.unshift(next);
	else target.surfaces[index] = next;
	// `show` of an existing id activates and moves it to MRU front; `update` of a
	// non-active surface keeps its place in the switcher.
	if (frame?.activeId === next.surfaceId && target.surfaces[0]?.surfaceId !== next.surfaceId) {
		target.surfaces = [next, ...target.surfaces.filter((item) => item.surfaceId !== next.surfaceId)];
	}
	target.activeId = normalizeActive(target.surfaces, frame?.activeId ?? target.activeId);
	return target;
}

/** Apply a `display_delete` frame and its fallback activeId. */
export function applyDisplayDelete(state, frame) {
	const target = ensure(state);
	const surfaceId = typeof frame?.surfaceId === "string" ? frame.surfaceId : "";
	if (!surfaceId) return target;
	target.surfaces = target.surfaces.filter((item) => item.surfaceId !== surfaceId);
	target.activeId = normalizeActive(target.surfaces, frame?.activeId);
	return target;
}

/** Apply a `display_active` frame from the switcher or another tab. */
export function applyDisplayActive(state, frame) {
	const target = ensure(state);
	const surfaceId = typeof frame?.surfaceId === "string" ? frame.surfaceId : "";
	const index = target.surfaces.findIndex((item) => item.surfaceId === surfaceId);
	if (index === -1) return target;
	const [picked] = target.surfaces.splice(index, 1);
	target.surfaces.unshift(picked);
	target.activeId = picked.surfaceId;
	return target;
}

/** Apply a `display_state` frame: update cached data-model state only. */
export function applyDisplayState(state, frame) {
	const target = ensure(state);
	const surfaceId = typeof frame?.surfaceId === "string" ? frame.surfaceId : "";
	if (!surfaceId) return target;
	const surface = target.surfaces.find((item) => item.surfaceId === surfaceId);
	if (!surface) return target;
	if (frame?.state === undefined) delete surface.state;
	else surface.state = frame.state;
	return target;
}

/** Apply one display frame; returns true when it affected display state. */
export function applyDisplayFrame(state, frame) {
	switch (frame?.t) {
		case "display_reset":
			applyDisplayReset(state, frame);
			return true;
		case "display_show":
			applyDisplayShow(state, frame);
			return true;
		case "display_delete":
			applyDisplayDelete(state, frame);
			return true;
		case "display_active":
			applyDisplayActive(state, frame);
			return true;
		case "display_state":
			applyDisplayState(state, frame);
			return true;
		default:
			return false;
	}
}

/** The active surface, or undefined when the cache is empty. */
export function activeDisplaySurface(state) {
	const target = ensure(state);
	return target.surfaces.find((item) => item.surfaceId === target.activeId) ?? target.surfaces[0];
}

/** Header/switcher label: payload title when present, else the surface id. */
export function displaySurfaceLabel(surface) {
	const title = surface?.payload?.title;
	if (typeof title === "string" && title.trim()) return title.trim();
	return typeof surface?.surfaceId === "string" && surface.surfaceId ? surface.surfaceId : "Display surface";
}

function cloneJson(value) {
	if (value === undefined) return undefined;
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return value;
	}
}

/** Copy for the per-session cache so live state and cached state do not alias. */
export function copyDisplayState(state) {
	const target = ensure(state);
	return {
		surfaces: target.surfaces.map((surface) => ({
			surfaceId: surface.surfaceId,
			payload: cloneJson(surface.payload),
			...(surface.state !== undefined ? { state: cloneJson(surface.state) } : {}),
		})),
		activeId: target.activeId,
	};
}
