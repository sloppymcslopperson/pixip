import { startShell } from "./shell.js";

const root = document.getElementById("app");
const session = new URLSearchParams(window.location.search).get("session") || "";
startShell({ root, session });
