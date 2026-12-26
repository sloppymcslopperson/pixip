/**
 * `a2ui`: one tool for typed A2UI v1.0 Basic-catalog surfaces.
 * `action: "show"` shows a surface through the shared `pixip-panel` client and
 * blocks until the user's action context comes back as the tool result.
 * `action: "display"` shows, updates, or deletes a non-blocking display surface
 * by `surfaceId` and returns immediately after the hub accepts it.
 *
 * The tool is registered on `session_start` only when a panel or display
 * transport exists. Plain TUI/ACP sessions without one never see a tool that
 * cannot work; if a transport disappears later, execution returns a clear
 * unavailable error for that action.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hasPanelTransport, hasSurfaceTransport, type PanelContext } from "pixip-panel";

import { createA2uiTool } from "./tool.ts";

export {
	executeA2uiDisplay,
	type A2uiDisplayDetails,
	type A2uiDisplayOperation,
	type A2uiDisplaySuccess,
	type ExecuteA2uiDisplayOptions,
} from "./display.ts";
export {
	A2UI_TOOL_NAME,
	createA2uiTool,
	decodeActionValue,
	executeA2ui,
	executeA2uiShow,
	type A2uiAction,
	type ExecuteA2uiShowOptions,
	type ExecuteA2uiToolOptions,
} from "./tool.ts";
export {
	CATALOG_ID,
	COMPONENT_NAMES,
	DEFAULT_SURFACE_ID,
	MAX_COMPONENTS,
	MAX_DEPTH,
	MAX_PAYLOAD_BYTES,
	compileSurface,
} from "./surface.ts";

export default function pixipA2ui(pi: ExtensionAPI) {
	let registered = false;
	pi.on("session_start", (_event, ctx) => {
		if (registered) return;
		if (hasPanelTransport(ctx as unknown as PanelContext) || hasSurfaceTransport()) {
			registered = true;
			pi.registerTool(createA2uiTool());
		}
	});
}
