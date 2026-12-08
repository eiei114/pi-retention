import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const { addDays, packageAliases, syncRecordUsage } = await import("../lib/retention.ts");

const NOW = "2026-06-14T08:00:00.000Z";

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-retention-sync-usage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeRecord(root, overrides = {}) {
  return {
    id: "alpha-toolkit",
    kind: "extension",
    packageName: "pi-Alpha-Toolkit",
    displayName: "Alpha Helper",
    rootPath: join(root, "Alpha_Root"),
    ttlDays: 37,
    usageCount: 4,
    lastUsedAt: "2026-02-01T12:30:00.000Z",
    dueAt: "2026-03-10T12:30:00.000Z",
    pinned: false,
    state: "active",
    ...overrides,
  };
}

function makeManifest(records) {
  return {
    version: 1,
    updatedAt: "2026-02-01T12:30:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records,
  };
}

// One record whose four alias sources are all distinct: the full package
// name, the pi--stripped short name, the slugified display name, and the
// lowercased (not slugified) root basename.
const EXPECTED_ALIASES = ["pi-alpha-toolkit", "alpha-toolkit", "alpha-helper", "alpha_root"];

test("packageAliases keeps every alias source syncRecordUsage relies on", async (t) => {
  const record = makeRecord(await tempRoot(t));
  assert.deepEqual(packageAliases(record), EXPECTED_ALIASES);
});

for (const alias of EXPECTED_ALIASES) {
  test(`syncRecordUsage matches the exact alias ${alias} case-insensitively`, async (t) => {
    const manifest = makeManifest([makeRecord(await tempRoot(t))]);

    const matched = await syncRecordUsage(manifest, alias.toUpperCase(), NOW);

    assert.equal(matched, manifest.records[0]);
    assert.equal(matched.usageCount, 5);
  });
}

for (const toolName of ["Alpha-Toolkit:run", "alpha-toolkit/run"]) {
  test(`syncRecordUsage matches the prefixed tool name ${toolName}`, async (t) => {
    const manifest = makeManifest([makeRecord(await tempRoot(t))]);

    const matched = await syncRecordUsage(manifest, toolName, NOW);

    assert.equal(matched, manifest.records[0]);
    assert.equal(matched.usageCount, 5);
  });
}

for (const toolName of ["alpha-toolkitx", "alpha-toolkit-tool", "pi-alpha-toolkitx", "pi-alpha-toolkit-tool"]) {
  test(`syncRecordUsage rejects ${toolName} without a : or / separator`, async (t) => {
    const manifest = makeManifest([makeRecord(await tempRoot(t))]);
    const before = JSON.stringify(manifest);

    const matched = await syncRecordUsage(manifest, toolName, NOW);

    assert.equal(matched, undefined);
    assert.equal(JSON.stringify(manifest), before);
  });
}

test("syncRecordUsage bumps usage and recomputes lastUsedAt and dueAt from the fixed clock", async (t) => {
  const record = makeRecord(await tempRoot(t));
  const manifest = makeManifest([record]);

  const matched = await syncRecordUsage(manifest, "alpha-toolkit:run", NOW);

  assert.equal(matched, record);
  assert.equal(matched.usageCount, 5);
  assert.equal(matched.lastUsedAt, NOW);
  assert.equal(matched.dueAt, addDays(NOW, record.ttlDays));
  assert.equal(matched.state, "active");
});

test("syncRecordUsage returns undefined for a quarantined match and leaves the manifest unchanged", async (t) => {
  const manifest = makeManifest([makeRecord(await tempRoot(t), { state: "quarantined" })]);
  const before = JSON.stringify(manifest);

  const matched = await syncRecordUsage(manifest, "alpha-toolkit:run", NOW);

  assert.equal(matched, undefined);
  assert.equal(JSON.stringify(manifest), before);
});

test("syncRecordUsage returns undefined for an unmatched tool name and leaves the manifest unchanged", async (t) => {
  const manifest = makeManifest([makeRecord(await tempRoot(t))]);
  const before = JSON.stringify(manifest);

  const matched = await syncRecordUsage(manifest, "unrelated-tool:run", NOW);

  assert.equal(matched, undefined);
  assert.equal(JSON.stringify(manifest), before);
});
