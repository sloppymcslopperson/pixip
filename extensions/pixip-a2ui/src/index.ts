/**
 * `a2ui_show`: show a typed A2UI v1.0 Basic-catalog surface through the shared
 * `pixip-panel` client and return the user's action context as a blocking tool
 * result.
 *
 * The tool is registered on `session_start` only when the host exposes a panel
 * transport. Plain TUI/ACP sessions without one never see a tool that cannot
 * work; if the transport disappears later, execution returns a clear
 * unavailable error.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hasPanelTransport, type PanelContext } from "pixip-panel";

import { createA2uiTool } from "./tool.ts";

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
	let registered = false;
	pi.on("session_start", (_event, ctx) => {
		if (registered) return;
		if (!hasPanelTransport(ctx as unknown as PanelContext)) return;
		registered = true;
		pi.registerTool(createA2uiTool());
	});
}
