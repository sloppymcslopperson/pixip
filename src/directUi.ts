// Direct extension-to-hub panel channel contract. The payload is opaque: only
// the HTTP envelope is validated here, never the panel content.

/** Hard cap for `POST /api/extension/ui` request bodies (1 MiB). */
export const MAX_DIRECT_UI_BODY_BYTES = 1024 * 1024;

/** Explicit HTTP failures for the direct panel endpoint. */
export class DirectUiError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "DirectUiError";
		this.status = status;
	}
}

/** Result of a direct panel HTTP call: the raw browser value or cancellation. */
export interface DirectUiResult {
	value?: unknown;
	cancelled?: true;
}
