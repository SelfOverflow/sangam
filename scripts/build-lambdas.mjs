import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ZIP_EPOCH = new Date("1980-01-01T00:00:00Z");
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const apiDir = path.join(repoRoot, "apps", "api");
const handlerGroups = ["http", "ws"];

const requireFromApi = createRequire(path.join(apiDir, "package.json"));
const esbuild = requireFromApi("esbuild");

for (const group of handlerGroups) {
  const srcDir = path.join(apiDir, "src", group);
  if (!fs.existsSync(srcDir)) continue;

  const distDir = path.join(apiDir, "dist", group);
  const entries = fs
    .readdirSync(srcDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".spec.ts") &&
        !entry.name.endsWith(".d.ts"),
    )
    .map((entry) => entry.name)
    .sort();

  if (entries.length === 0) {
    throw new Error(`No Lambda handler files found in ${srcDir}`);
  }

  for (const file of entries) {
    const name = file.slice(0, -3);
    const outDir = path.join(distDir, name);
    const outFile = path.join(outDir, "index.js");
    const zipFile = path.join(distDir, `${name}.zip`);

    fs.mkdirSync(outDir, { recursive: true });
    esbuild.buildSync({
      entryPoints: [path.join(srcDir, file)],
      bundle: true,
      platform: "node",
      target: "node24",
      format: "cjs",
      outfile: outFile,
    });

    // Pin mtime to ZIP epoch so unchanged handlers keep deterministic hashes in CI.
    fs.utimesSync(outFile, ZIP_EPOCH, ZIP_EPOCH);
    fs.rmSync(zipFile, { force: true });
    execFileSync("zip", ["-j", "-q", "-X", zipFile, outFile], {
      env: { ...process.env, TZ: "UTC" },
    });
  }
}
