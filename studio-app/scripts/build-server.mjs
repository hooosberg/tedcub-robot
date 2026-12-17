import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const prototypeDir = path.resolve(__dirname, "..");
const entryPoint = path.join(prototypeDir, "packages/server/src/index.ts");
const outfile = path.join(prototypeDir, "packages/server/dist/server.mjs");

const externalizeThirdPartyPlugin = {
  name: "externalize-third-party",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
      if (
        args.kind === "entry-point" ||
        path.isAbsolute(args.path) ||
        args.path.startsWith("@chat-sop/") ||
        args.path.startsWith("node:")
      ) {
        return null;
      }
      return { path: args.path, external: true };
    });
  },
};

fs.mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [entryPoint],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  minify: false,
  logLevel: "info",
  plugins: [externalizeThirdPartyPlugin],
});

console.log(`[build-server] Wrote ${path.relative(prototypeDir, outfile)}`);
