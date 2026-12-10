// Prints raw and gzip size of the built single-file bundle.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
const file = fileURLToPath(new URL("../dist/index.html", import.meta.url));
const buf = readFileSync(file);
const gz = gzipSync(buf, { level: 9 });
const kb = (n) => `${(n / 1024).toFixed(1)} KiB`;
console.log(`dist/index.html raw ${buf.length} B (${kb(buf.length)}), gzip -9 ${gz.length} B (${kb(gz.length)})`);
