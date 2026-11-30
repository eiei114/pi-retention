import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

const {
  addDays,
  formatReport,
  packageAliases,
  recordStats,
  selectOldestExpiredRecord,
} = await import("../lib/retention.ts");

const REPORT_NOW = "2026-02-01T00:00:00.000Z";

function reportRecord(overrides = {}) {
  return {
    id: "a",
    kind: "extension",
    packageName: "pi-a",
    displayName: "A",
    rootPath: "C:/a",
    ttlDays: 10,
    usageCount: 1,
    lastUsedAt: "2026-01-01T00:00:00.000Z",
    dueAt: "2026-01-11T00:00:00.000Z",
    pinned: false,
    state: "active",
    ...overrides,
  };
}

test("addDays keeps utc math", () => {
  assert.equal(addDays("2026-06-14T00:00:00.000Z", 30), "2026-07-14T00:00:00.000Z");
});

const aliasCases = [
  {
    name: "normalizes a scoped identifier, display name, and local folder",
    record: {
      packageName: "@Example/Pi-Toolkit",
      displayName: "  Developer Toolkit  ",
      rootPath: join("packages", "Local-Toolkit"),
    },
    expected: ["@example/pi-toolkit", "developer-toolkit", "local-toolkit"],
  },
  {
    name: "deduplicates overlapping aliases in first-occurrence order",
    record: {
      packageName: "pi-Toolkit",
      displayName: "Toolkit",
      rootPath: join("packages", "PI-TOOLKIT"),
    },
    expected: ["pi-toolkit", "toolkit"],
  },
];

for (const { name, record, expected } of aliasCases) {
  test(`packageAliases ${name}`, () => {
    assert.deepEqual(packageAliases(record), expected);
  });
}

test("selectOldestExpiredRecord skips pinned records", () => {
  const candidate = selectOldestExpiredRecord([
    {
      id: "a",
      kind: "extension",
      packageName: "pi-a",
      displayName: "A",
      rootPath: "C:/a",
      ttlDays: 10,
      usageCount: 1,
      lastUsedAt: "2026-01-01T00:00:00.000Z",
      dueAt: "2026-01-11T00:00:00.000Z",
      pinned: true,
      state: "active",
    },
    {
      id: "b",
      kind: "extension",
      packageName: "pi-b",
      displayName: "B",
      rootPath: "C:/b",
      ttlDays: 10,
      usageCount: 1,
      lastUsedAt: "2026-01-02T00:00:00.000Z",
      dueAt: "2026-01-12T00:00:00.000Z",
      pinned: false,
      state: "active",
    },
  ], "2026-02-01T00:00:00.000Z");

  assert.equal(candidate?.id, "b");
});

test("recordStats counts active, quarantined, due, and protected", () => {
  const stats = recordStats([
    {
      id: "a",
      kind: "extension",
      packageName: "pi-a",
      displayName: "A",
      rootPath: "C:/a",
      ttlDays: 10,
      usageCount: 1,
      lastUsedAt: "2026-01-01T00:00:00.000Z",
      dueAt: "2026-01-11T00:00:00.000Z",
      pinned: false,
      state: "active",
    },
    {
      id: "b",
      kind: "extension",
      packageName: "pi-b",
      displayName: "B",
      rootPath: "C:/b",
      ttlDays: 10,
      usageCount: 1,
      lastUsedAt: "2026-01-02T00:00:00.000Z",
      dueAt: "2026-01-12T00:00:00.000Z",
      pinned: false,
      state: "quarantined",
    },
  ]);

  assert.equal(stats.total, 2);
  assert.equal(stats.active, 1);
  assert.equal(stats.quarantined, 1);
});

test("formatReport renders rows", () => {
  const text = formatReport({
    version: 1,
    updatedAt: "2026-06-14T00:00:00.000Z",
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [
      {
        id: "a",
        kind: "extension",
        packageName: "pi-a",
        displayName: "A",
        rootPath: "C:/a",
        ttlDays: 10,
        usageCount: 1,
        lastUsedAt: "2026-01-01T00:00:00.000Z",
        dueAt: "2026-01-11T00:00:00.000Z",
        pinned: false,
        state: "active",
      },
    ],
  });

  assert.match(text, /Retention report/);
  assert.match(text, /A/);
});

test("formatReport preserves default output when due filter is omitted", () => {
  const manifest = {
    version: 1,
    updatedAt: REPORT_NOW,
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [
      reportRecord({ id: "due", displayName: "Due Item" }),
      reportRecord({ id: "future", displayName: "Future Item", dueAt: "2026-03-01T00:00:00.000Z" }),
    ],
  };

  const defaultText = formatReport(manifest, REPORT_NOW);
  const explicitDefaultText = formatReport(manifest, REPORT_NOW, { dueOnly: false });

  assert.equal(explicitDefaultText, defaultText);
  assert.match(defaultText, /Due Item/);
  assert.match(defaultText, /Future Item/);
  assert.doesNotMatch(defaultText, /due today:/);
});

test("formatReport filters due rows and appends a summary footer", () => {
  const text = formatReport({
    version: 1,
    updatedAt: REPORT_NOW,
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [
      reportRecord({ id: "due", displayName: "Due Item" }),
      reportRecord({ id: "future", displayName: "Future Item", dueAt: "2026-03-01T00:00:00.000Z" }),
      reportRecord({ id: "pinned", displayName: "Pinned Item", pinned: true }),
      reportRecord({ id: "quarantined", displayName: "Quarantined Item", state: "quarantined" }),
    ],
  }, REPORT_NOW, { dueOnly: true });

  assert.match(text, /Retention report: 1 due of 4 tracked/);
  assert.match(text, /Due Item/);
  assert.doesNotMatch(text, /Future Item/);
  assert.doesNotMatch(text, /Pinned Item/);
  assert.doesNotMatch(text, /Quarantined Item/);
  assert.match(text, /due today: 1$/);
});

test("formatReport keeps an empty due filter stable without deleting records", () => {
  const manifest = {
    version: 1,
    updatedAt: REPORT_NOW,
    defaults: { skillTtlDays: 30, extensionTtlDays: 90 },
    records: [
      reportRecord({ id: "future", displayName: "Future Item", dueAt: "2026-03-01T00:00:00.000Z" }),
      reportRecord({ id: "pinned", displayName: "Pinned Item", pinned: true }),
      reportRecord({ id: "quarantined", displayName: "Quarantined Item", state: "quarantined" }),
    ],
  };
  const recordsBefore = structuredClone(manifest.records);

  const text = formatReport(manifest, REPORT_NOW, { dueOnly: true });

  assert.equal(
    text,
    [
      "Retention report: 0 due of 3 tracked",
      "active=2 quarantined=1 due=0 protected=1",
      "status: A=active !=due P=pinned Q=quarantined",
      "",
      "(no due roots tracked)",
      "",
      "due today: 0",
    ].join("\n"),
  );
  assert.deepEqual(manifest.records, recordsBefore);
});
