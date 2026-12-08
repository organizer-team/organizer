// Copies the built single-file editor (editor/dist/index.html) to mobile/assets/editor.html.
import { copyFileSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const src = fileURLToPath(new URL("../../editor/dist/index.html", import.meta.url));
const dst = fileURLToPath(new URL("../assets/editor.html", import.meta.url));
if (!existsSync(src)) {
  console.error(`missing ${src}: run the editor build first (pnpm build at prototypes/editor-webview)`);
  process.exit(1);
}
copyFileSync(src, dst);
const md5 = createHash("md5").update(readFileSync(dst)).digest("hex");
console.log(`copied editor bundle -> assets/editor.html (${statSync(dst).size} B, md5 ${md5})`);
