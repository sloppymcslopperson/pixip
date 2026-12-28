import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type TranscriptContext,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type ScriptResponse = {
  text?: string[];
  thinking?: string[];
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  error?: string;
  delayMs?: number;
};

const responses: ScriptResponse[] = JSON.parse(process.env.PIXIP_PI_SCRIPT || "[]");
let next = 0;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function makeStream(model: Model<string>, options?: SimpleStreamOptions): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const script = responses[next++] ?? { text: ["default"] };
  queueMicrotask(async () => {
    const base: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "pending",
      timestamp: Date.now(),
    };
    const partial: AssistantMessage = { ...base, content: [] };
    stream.push({ type: "start", partial: { ...partial } });
    const abort = () => {
      const aborted: AssistantMessage = { ...partial, stopReason: "aborted", errorMessage: "aborted" };
      stream.push({ type: "error", reason: "aborted", error: aborted });
      stream.end(aborted);
    };
    if (options?.signal?.aborted) { abort(); return; }
    options?.signal?.addEventListener("abort", abort, { once: true });
    for (const chunk of script.thinking ?? []) {
      await sleep(script.delayMs ?? 0, options?.signal);
      if (options?.signal?.aborted) return;
      const idx = partial.content.length;
      partial.content = [...partial.content, { type: "thinking", thinking: "" }];
      stream.push({ type: "thinking_start", contentIndex: idx, partial: { ...partial } });
      (partial.content[idx] as { type: "thinking"; thinking: string }).thinking += chunk;
      stream.push({ type: "thinking_delta", contentIndex: idx, delta: chunk, partial: { ...partial } });
      stream.push({ type: "thinking_end", contentIndex: idx, content: chunk, partial: { ...partial } });
    }
    for (const chunk of script.text ?? []) {
      await sleep(script.delayMs ?? 0, options?.signal);
      if (options?.signal?.aborted) return;
      const idx = partial.content.length;
      partial.content = [...partial.content, { type: "text", text: "" }];
      stream.push({ type: "text_start", contentIndex: idx, partial: { ...partial } });
      (partial.content[idx] as TextContent).text += chunk;
      stream.push({ type: "text_delta", contentIndex: idx, delta: chunk, partial: { ...partial } });
      stream.push({ type: "text_end", contentIndex: idx, content: chunk, partial: { ...partial } });
    }
    for (const call of script.toolCalls ?? []) {
      await sleep(script.delayMs ?? 0, options?.signal);
      if (options?.signal?.aborted) return;
      const idx = partial.content.length;
      partial.content = [...partial.content, { type: "toolCall", id: call.id, name: call.name, arguments: {} }];
      stream.push({ type: "toolcall_start", contentIndex: idx, partial: { ...partial } });
      const args = JSON.stringify(call.arguments);
      (partial.content[idx] as { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }).arguments = call.arguments;
      stream.push({ type: "toolcall_delta", contentIndex: idx, delta: args, partial: { ...partial } });
      stream.push({ type: "toolcall_end", contentIndex: idx, toolCall: { type: "toolCall", id: call.id, name: call.name, arguments: call.arguments }, partial: { ...partial } });
    }
    if (script.error) {
      const err: AssistantMessage = { ...base, content: partial.content, stopReason: "error", errorMessage: script.error };
      stream.push({ type: "error", reason: "error", error: err });
      stream.end(err);
      return;
    }
    const final: AssistantMessage = { ...base, content: partial.content, stopReason: (script.toolCalls?.length ?? 0) > 0 ? "toolUse" : "stop" };
    stream.push({ type: "done", reason: final.stopReason as "stop" | "toolUse", message: final });
    stream.end(final);
  });
  return stream;
}

export default function (pi: ExtensionAPI) {
  pi.registerProvider("pixip-scripted", {
    name: "Pixip Scripted",
    baseUrl: "http://localhost:0",
    apiKey: "scripted",
    api: "pixip-scripted",
    models: [{
      type: "chat",
      id: "scripted-1",
      name: "Scripted 1",
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 100000,
      maxTokens: 4096,
    }],
    streamSimple: (model, _context, options) => makeStream(model as Model<string>, options),
  });
};
