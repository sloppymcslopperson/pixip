/**
 * `a2ui_show`: show a typed A2UI v1.0 Basic-catalog surface through the shared
 * `pixip-panel` client and return the user's action context as a blocking tool
 * result. `a2ui_display`: show/update/delete a non-blocking display surface by
 * `surfaceId` and return immediately after the hub accepts it.
 *
 * Each tool is registered on `session_start` only when its transport exists.
 * Plain TUI/ACP sessions without one never see a tool that cannot work; if a
 * transport disappears later, execution returns a clear unavailable error.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hasPanelTransport, hasSurfaceTransport, type PanelContext } from "pixip-panel";

import { createA2uiDisplayTool } from "./display.ts";
import { createA2uiTool } from "./tool.ts";

export {
	A2UI_DISPLAY_TOOL_NAME,
	createA2uiDisplayTool,
	executeA2uiDisplay,
	type A2uiDisplayDetails,
	type A2uiDisplayOperation,
	type A2uiDisplaySuccess,
} from "./display.ts";
export { A2UI_TOOL_NAME, createA2uiTool, decodeActionValue, executeA2uiShow } from "./tool.ts";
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
	let showRegistered = false;
	let displayRegistered = false;
	pi.on("session_start", (_event, ctx) => {
		if (!showRegistered && hasPanelTransport(ctx as unknown as PanelContext)) {
			showRegistered = true;
			pi.registerTool(createA2uiTool());
		}
		if (!displayRegistered && hasSurfaceTransport()) {
			displayRegistered = true;
			pi.registerTool(createA2uiDisplayTool());
		}
	});
}
