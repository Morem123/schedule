// Собирает папку dist/ только с нужными для сайта файлами.
// Удобно для Netlify Drop / любого статического хостинга.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");

const FILES = ["index.html", "widget.html", "styles.css", "app.js", "sw.js", "manifest.webmanifest"];
const DIRS = ["data", "vendor", "icons"];

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

for (const file of FILES) {
  fs.copyFileSync(path.join(ROOT, file), path.join(DIST, file));
}
for (const dir of DIRS) {
  fs.cpSync(path.join(ROOT, dir), path.join(DIST, dir), { recursive: true });
}

const size = (p) =>
  fs.statSync(p).isDirectory()
    ? fs.readdirSync(p).reduce((n, f) => n + size(path.join(p, f)), 0)
    : fs.statSync(p).size;

console.log(`dist/ готова, ${(size(DIST) / 1024).toFixed(0)} КБ`);
console.log("Можно закинуть папку dist на Netlify Drop или любой хостинг.");
