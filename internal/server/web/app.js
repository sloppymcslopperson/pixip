import { createState, reduceFrame, setConnection } from "./state.js";
import { connectSession } from "./ws.js";
import { initRenderer, scheduleRender } from "./render.js";

const state = createState();
const root = document.getElementById("app");

let session = null;
const actions = {
  prompt(text) {
    return session ? session.sendPrompt(text) : false;
  },
};

initRenderer(root, () => state, actions);

session = connectSession({
  onFrame(frame) {
    reduceFrame(state, frame);
    scheduleRender();
  },
  onStatus(status) {
    setConnection(state, status);
    scheduleRender();
  },
});
