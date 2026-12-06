const path = require("node:path");
const { buildSync } = require("esbuild");
const { execFileSync } = require("node:child_process");
process.chdir(path.resolve(__dirname, ".."));
buildSync({
    entryPoints: ["tests/canvas-pan-zoom-marquee.check.tsx"],
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    outfile: ".checks/canvas-pan-zoom-marquee.cjs",
});
execFileSync(
    process.execPath,
    ["--require", path.resolve("tests/channel-protocol-dom.cjs"), path.resolve(".checks/canvas-pan-zoom-marquee.cjs")],
    { stdio: "inherit" },
);
