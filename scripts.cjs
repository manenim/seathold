const fs = require("node:fs");
for (const name of ["swagger-ui.css", "swagger-ui-bundle.js"])
  fs.copyFileSync("node_modules/swagger-ui-dist/" + name, "public/" + name);
if (fs.existsSync("openapi.cjs"))
  fs.writeFileSync(
    "public/openapi.json",
    JSON.stringify(require("./openapi.cjs"), null, 2),
  );
// Package an explicit source allowlist. Never ship environment files or local data.
const { zipSync } = require("fflate");
const paths = [
  "package.json",
  "package-lock.json",
  "scripts.cjs",
  "tsconfig.json",
  "telemetry.cjs",
  "openapi.cjs",
  "vercel.json",
  "Dockerfile",
  "Dockerfile.render",
  "render.yaml",
  "start-render.sh",
  ".dockerignore",
  ".gitignore",
  "compose.yaml",
  "start-local.sh",
  "README.md",
  ".github/workflows/test.yml",
  "public/style.css",
  "public/index.html",
  "public/app.js",
  "public/docs.html",
  "public/architecture.svg",
  "public/report.json",
  "public/openapi.json",
];
for (const dir of ["src", "migrations", "docs", "tests"]) {
  for (const name of fs.readdirSync(dir))
    if (/^[a-zA-Z0-9._-]+\.(ts|m?js|cjs|sql|md)$/.test(name))
      paths.push(dir + "/" + name);
}
const archive = Object.fromEntries(
  paths.map((name) => [
    "seathold/" + name,
    [
      fs.readFileSync(name),
      { os: 3, attrs: (name.endsWith(".sh") ? 0o100755 : 0o100644) << 16 },
    ],
  ]),
);
fs.writeFileSync("public/source.zip", zipSync(archive));
