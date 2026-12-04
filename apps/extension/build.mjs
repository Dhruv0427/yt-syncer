import { build, context } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");
const opts = {
  entryPoints: {
    background: "src/background/index.ts",
    content: "src/content/index.ts",
    options: "src/options.ts",
  },
  outdir: "dist", bundle: true, format: "esm", target: "chrome116", sourcemap: true,
};
mkdirSync("dist", { recursive: true });
cpSync("manifest.json", "dist/manifest.json");
cpSync("options.html", "dist/options.html");
cpSync("options.css", "dist/options.css");
if (watch) { const ctx = await context(opts); await ctx.watch(); console.log("watching…"); }
else { await build(opts); console.log("extension built -> apps/extension/dist"); }
