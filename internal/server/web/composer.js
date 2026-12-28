// The always-open prompt composer. Always sends the normalized `prompt`
// command; capability-gated steering arrives in a later slice.

import { html } from "/vendor/lit-html.js";

export function composerTemplate(onPrompt) {
  return html`
    <form
      class="composer"
      @submit=${(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.prompt;
        const text = input.value;
        if (text.trim() === "") return;
        if (onPrompt(text)) input.value = "";
      }}
    >
      <input name="prompt" type="text" placeholder="Prompt…" autocomplete="off" aria-label="Prompt" />
      <button type="submit">Send</button>
    </form>
  `;
}
