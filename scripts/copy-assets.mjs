// Copies non-TypeScript assets (PowerShell scripts) next to the compiled code.
import { cpSync, existsSync } from "node:fs";
if (existsSync("src/surfaces/sapgui/ps")) cpSync("src/surfaces/sapgui/ps", "dist/surfaces/sapgui/ps", { recursive: true });
if (existsSync("src/surfaces/diag/ps")) cpSync("src/surfaces/diag/ps", "dist/surfaces/diag/ps", { recursive: true });
