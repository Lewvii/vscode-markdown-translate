import * as esbuild from "esbuild";

const production = process.argv.includes("--production");

// Language data makes up most of the code. Keep it in its own file so activation does not have to parse it.
const loadLanguageDetectionOnDemand = {
  name: "load-language-detection-on-demand",
  setup(build) {
    build.onResolve({ filter: /^\.\/languageDetection\.mjs$/ }, () => ({ path: "./languageDetection.js", external: true }));
  },
};

const options = {
  entryPoints: ["src/extension.ts", "src/languageDetection.mts"],
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  charset: "utf8",
  external: ["vscode"],
  plugins: [loadLanguageDetectionOnDemand],
  supported: { "dynamic-import": false },
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

if (process.argv.includes("--watch")) {
  const context = await esbuild.context(options);
  await context.watch();
} else {
  await esbuild.build(options);
}
