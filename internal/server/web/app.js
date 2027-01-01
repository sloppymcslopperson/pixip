import { startShell } from "./shell.js";

const root = document.getElementById("app");
const params = new URLSearchParams(window.location.search);
const session = params.get("session") || "";
const screen = params.get("screen") || "";
startShell({ root, session, screen });
