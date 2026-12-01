const path = require("node:path");
const { buildSync } = require("esbuild");
const { execFileSync } = require("node:child_process");

process.chdir(path.resolve(__dirname, ".."));
const outfile = path.resolve(".checks/web-channels-ui.cjs");
buildSync({
    entryPoints: ["tests/web-channels-ui.check.tsx"],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile,
    jsx: "automatic",
    alias: { "@": path.resolve("src") },
});
execFileSync(process.execPath, ["--require", path.resolve("tests/channel-protocol-dom.cjs"), outfile], {
    stdio: "inherit",
});
