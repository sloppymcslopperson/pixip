// The always-open prompt composer. Capability gating only decides which
// command (prompt or steer) a send uses, or disables sending mid-turn when the
// driver has no mid-turn affordance; the input itself always stays editable.

import { html } from "/vendor/lit-html.js";

export function composerAffordance(state) {
  const canSteer = state.affordances && state.affordances.has("mid-turn-steer");
  if (!state.agentBusy) {
    return {
      command: "prompt",
      enabled: true,
      placeholder: canSteer ? "Prompt… (steer available while running)" : "Prompt…",
    };
  }
  if (canSteer) {
    return {
      command: "steer",
      enabled: true,
      placeholder: "Steer the running turn…",
    };
  }
  return {
    command: null,
    enabled: false,
    placeholder: "Turn running — send available when it finishes",
  };
}

export function composerTemplate(affordance, onSend) {
  const { command, enabled, placeholder } = affordance;
  return html`
    <form
      class="composer"
      @submit=${(event) => {
        event.preventDefault();
        if (!enabled) return;
        const input = event.currentTarget.elements.prompt;
        const text = input.value;
        if (text.trim() === "") return;
        if (onSend(text, command)) input.value = "";
      }}
    >
      <input
        name="prompt"
        type="text"
        placeholder=${placeholder}
        autocomplete="off"
        aria-label="Prompt"
      />
      <button type="submit" ?disabled=${!enabled}>Send</button>
    </form>
  `;
}
