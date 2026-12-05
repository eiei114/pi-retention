import assert from "node:assert/strict";
import test from "node:test";

const {
  DEFAULT_SKILL_TTL_DAYS,
  DEFAULT_EXTENSION_TTL_DAYS,
  applyPin,
  getKindDefaults,
} = await import("../lib/retention.ts");

const NOW = "2026-03-01T00:00:00.000Z";

function pinRecord(overrides = {}) {
  return {
    id: "demo",
    kind: "skill",
    packageName: "pi-demo",
    displayName: "pi-demo",
    rootPath: "C:/packages/demo",
    ttlDays: 30,
    usageCount: 1,
    lastUsedAt: "2026-01-15T12:34:56.789Z",
    dueAt: "2026-02-14T12:34:56.789Z",
    pinned: false,
    state: "active",
    ...overrides,
  };
}

test("getKindDefaults returns the exported TTL constants for each kind", () => {
  assert.equal(getKindDefaults("skill"), DEFAULT_SKILL_TTL_DAYS);
  assert.equal(getKindDefaults("extension"), DEFAULT_EXTENSION_TTL_DAYS);
});

test("applyPin pins non-active records back to active without touching dueAt", () => {
  // `RetentionState` declares only "active" | "quarantined"; "expired" stands in for any
  // non-active value so the forced reset is asserted beyond the declared union.
  for (const state of ["quarantined", "expired"]) {
    const record = pinRecord({ state, dueAt: "2026-01-01T00:00:00.000Z" });
    const dueBefore = record.dueAt;

    const returned = applyPin(record, true, NOW);

    assert.equal(returned, record);
    assert.equal(record.pinned, true);
    assert.equal(record.state, "active");
    assert.equal(record.dueAt, dueBefore);
  }
});

test("applyPin unpin recomputes dueAt from lastUsedAt plus ttlDays", () => {
  const record = pinRecord({ pinned: true });

  const returned = applyPin(record, false, NOW);

  assert.equal(returned, record);
  assert.equal(record.pinned, false);
  assert.equal(record.state, "active");
  // 2026-01-15T12:34:56.789Z + 30 UTC days, independent of the wall clock.
  assert.equal(record.dueAt, "2026-02-14T12:34:56.789Z");
});

test("applyPin unpin falls back to now when lastUsedAt is empty", () => {
  const record = pinRecord({ pinned: true, lastUsedAt: "", ttlDays: 90 });

  applyPin(record, false, NOW);

  assert.equal(record.pinned, false);
  // NOW + 90 UTC days: the `lastUsedAt || now` fallback, exact ISO output.
  assert.equal(record.dueAt, "2026-05-30T00:00:00.000Z");
});
