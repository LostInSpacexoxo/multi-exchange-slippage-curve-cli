import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "slippage-pack-"));
const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
const run = (bin, args, cwd = dir) =>
  execFileSync(bin, args, { cwd, encoding: "utf8", timeout: 120000 });
try {
  run("npm", ["pack", "--pack-destination", dir, "--silent"], process.cwd());
  const archive = join(dir, name + "-" + version + ".tgz");
  const files = run("tar", ["-tzf", archive]).trim().split("\n");
  const allowed =
    /^package\/(?:LICENSE|README\.md|package\.json|dist\/(?:books|cli|engine|index|journal|output|plan|private)\.(?:js|d\.ts))$/;
  const forbidden = [
    /\/workspace\b|\/home\/box\b|[A-Z]:\\Users\\/i,
    /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|AKIA)[a-zA-Z0-9_]{16,}/,
    /(?:secret|private[_-]?key|api[_-]?key|password|token|passphrase)["']?\s*[:=]\s*['"][^'"\s]{8,}/i,
    /(?:^|\n)\s*\w*(?:SECRET|PASSPHRASE|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY)=\S+/,
    /node:test|from ["']nock["']/,
  ];
  for (const path of files) {
    assert.ok(allowed.test(path), "Unexpected package file " + path);
    const data = run("tar", ["-xOzf", archive, path]);
    for (const pattern of forbidden)
      assert.ok(!pattern.test(data), "Sensitive or test content in " + path);
  }
  for (const required of [
    "LICENSE",
    "README.md",
    "dist/index.d.ts",
    "dist/cli.js",
  ])
    assert.ok(files.includes("package/" + required));
  console.log("Tarball contents passed (" + files.length + " files)");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    archive,
  ]);
  const cli = join(dir, "node_modules", ".bin", name);
  assert.match(run(cli, ["--help"]), /plan-split/);
  assert.equal(
    JSON.parse(
      run(cli, ["curve", "--fixture", "--symbol", "BTC/USDT", "--json"]),
    ).rows.length,
    132,
  );
  writeFileSync(
    join(dir, "consumer.mts"),
    `import { fetchBooks, compare, planSplit, type Plan } from '${name}';
 const {books}=await fetchBooks('BTC/USDT',{fixture:true});
 const result: number=compare(books,'buy',100).split.vwap;
 const plan:Plan=planSplit(books,'buy',50);
 if(!(result>0 && plan.orders.length>0))throw Error('Bad ESM import');
 // @ts-expect-error invalid side must not typecheck
 if(false)compare(books,'invalid',100);`,
  );
  run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--target",
    "ES2023",
    "--module",
    "NodeNext",
    "consumer.mts",
  ]);
  run(process.execPath, ["consumer.mjs"]);
  console.log(
    "Clean install, CLI help and fixtures, ESM and TypeScript passed",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
