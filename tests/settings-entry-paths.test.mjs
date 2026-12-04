import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, sep, win32 } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const {
  isLocalPackageEntry,
  resolvePackageEntry,
  normalizeRootPath,
  quarantineRecord,
} = await import("../lib/retention.ts");

test("isLocalPackageEntry accepts relative and absolute local paths", () => {
  assert.equal(isLocalPackageEntry("./packages/a"), true);
  assert.equal(isLocalPackageEntry("packages/a"), true);
  assert.equal(isLocalPackageEntry(join(tmpdir(), "abs", "packages", "a")), true);
  assert.equal(isLocalPackageEntry(win32.join(`C:${win32.sep}`, "abs", "a")), true);
});

test("isLocalPackageEntry rejects remote-style entries", () => {
  assert.equal(isLocalPackageEntry("npm:@scope/pkg"), false);
  assert.equal(isLocalPackageEntry("git:github.com/x/y"), false);
  assert.equal(isLocalPackageEntry("http://example.com/a"), false);
  assert.equal(isLocalPackageEntry("https://example.com/a"), false);
  assert.equal(isLocalPackageEntry("file:./a"), false);
  assert.equal(isLocalPackageEntry("NPM:@scope/pkg"), false);
});

test("isLocalPackageEntry rejects blank strings and non-strings", () => {
  assert.equal(isLocalPackageEntry(""), false);
  assert.equal(isLocalPackageEntry("   "), false);
  assert.equal(isLocalPackageEntry(null), false);
  assert.equal(isLocalPackageEntry(undefined), false);
  assert.equal(isLocalPackageEntry(42), false);
  assert.equal(isLocalPackageEntry({ path: "./packages/a" }), false);
  assert.equal(isLocalPackageEntry(["a"]), false);
});

test("resolvePackageEntry resolves a relative entry against the project root", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-entry-paths-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  assert.equal(
    resolvePackageEntry(`.${sep}${join("packages", "a")}`, projectRoot),
    join(projectRoot, "packages", "a"),
  );
  assert.equal(
    resolvePackageEntry(join("packages", "a"), projectRoot),
    join(projectRoot, "packages", "a"),
  );
});

test("resolvePackageEntry leaves an absolute entry untouched", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-entry-paths-"));
  const otherRoot = await mkdtemp(join(tmpdir(), "pi-retention-entry-paths-"));
  t.after(() => Promise.all([
    rm(projectRoot, { recursive: true, force: true }),
    rm(otherRoot, { recursive: true, force: true }),
  ]));

  const absoluteEntry = join(otherRoot, "packages", "a");
  assert.equal(resolvePackageEntry(absoluteEntry, projectRoot), absoluteEntry);
});

test("resolvePackageEntry returns the same path for ./a/../b and b", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-entry-paths-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const dotSpelling = [".", "a", "..", "b"].join(sep);
  assert.equal(
    resolvePackageEntry(dotSpelling, projectRoot),
    resolvePackageEntry("b", projectRoot),
  );
  assert.equal(resolvePackageEntry(dotSpelling, projectRoot), join(projectRoot, "b"));
});

test("normalizeRootPath collapses . and .. so both spellings of one root compare equal", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-entry-paths-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const plain = join(projectRoot, "packages", "a");
  const dotSpelling = [projectRoot, ".", "packages", "a"].join(sep);
  const dotDotSpelling = [projectRoot, "packages", "..", "packages", "a"].join(sep);

  // Naive string comparison would treat these spellings as different roots.
  assert.notEqual(plain, dotSpelling);
  assert.notEqual(plain, dotDotSpelling);
  assert.equal(normalizeRootPath(dotSpelling), plain);
  assert.equal(normalizeRootPath(dotDotSpelling), plain);
  assert.equal(normalizeRootPath(plain), plain);
});

test("quarantine removes a relative ./packages entry matched by its resolved absolute root", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "pi-retention-entry-paths-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));

  const packageEntry = `.${sep}${join("packages", "demo-extension")}`;
  const otherEntry = `.${sep}${join("packages", "other")}`;
  const packageRoot = join(projectRoot, "packages", "demo-extension");
  const settingsPath = join(projectRoot, ".pi", "settings.json");
  await mkdir(join(projectRoot, ".pi"), { recursive: true });
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    settingsPath,
    JSON.stringify({ packages: [packageEntry, otherEntry] }, null, 2),
    "utf8",
  );

  const record = {
    id: "demo-extension",
    kind: "extension",
    packageName: "pi-demo-extension",
    displayName: "Demo Extension",
    rootPath: packageRoot,
    ttlDays: 90,
    usageCount: 0,
    lastUsedAt: "2026-01-01T00:00:00.000Z",
    dueAt: "2026-04-01T00:00:00.000Z",
    pinned: false,
    state: "active",
    originalPackageEntry: packageEntry,
  };

  await quarantineRecord(projectRoot, record);

  const settings = JSON.parse(await readFile(settingsPath, "utf8"));
  assert.deepEqual(settings.packages, [otherEntry]);
});
