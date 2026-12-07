import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FunctionStorageSqlite } from "@query-farm/vgi";
import { SharedSnapshotStore } from "../src/shared_snapshots.ts";
import { SnapshotStore } from "../src/snapshots.ts";

test("shared snapshots survive another worker, isolate attaches/owners, chunk large batches and clean completion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "transit-shared-"));
  const a = new FunctionStorageSqlite(join(dir, "state.sqlite"));
  const b = new FunctionStorageSqlite(join(dir, "state.sqlite"));
  // SQLite doesn't route attach shards; distinct snapshot scopes also include the shard.
  const first = new SharedSnapshotStore("att-one", a);
  const second = new SharedSnapshotStore("att-one", b);
  const other = new SharedSnapshotStore("att-two", b);
  try {
    await first.create("snapshot", "owner");
    const rows = [{ id: "001", text: "x".repeat(600_000) }];
    await first.append("snapshot", "owner", 0, rows);
    expect(await second.read("snapshot", "owner", 0)).toEqual(rows);
    await expect(second.read("snapshot", "other-owner", 0)).rejects.toThrow(/unavailable/);
    await expect(other.read("snapshot", "owner", 0)).rejects.toThrow(/unavailable/);
    await second.remove("snapshot", "owner");
    await expect(first.read("snapshot", "owner", 0)).rejects.toThrow(/unavailable/);
  } finally {
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shared snapshot expiry and abandoned-scan reclamation use persisted registry across workers", async () => {
  const base = new FunctionStorageSqlite(":memory:");
  let now = 0;
  const first = new SharedSnapshotStore("att-expiry", base, () => now, 1000);
  const later = new SharedSnapshotStore("att-expiry", base, () => now, 1000);
  try {
    await first.create("abandoned", "owner");
    await first.append("abandoned", "owner", 0, [{ id: "001" }]);
    now = 1_200_001;
    await later.sweep();
    await expect(first.read("abandoned", "owner", 0)).rejects.toThrow(/unavailable/);
    await later.create("limit", "owner");
    await expect(later.append("limit", "owner", 0, [{ x: "x".repeat(1001) }])).rejects.toThrow(/storage limit/);
    await later.remove("limit", "owner");
  } finally {
    base.close();
  }
});

test("local snapshot capacity, cross-execution isolation and expiry remain bounded", () => {
  let now = 0;
  const store = new SnapshotStore(":memory:", 100, 100, () => now);
  try {
    store.create("one", "owner");
    store.append("one", "owner", 0, [{ id: "001" }]);
    expect(() => store.read("one", "other", 0)).toThrow(/unavailable/);
    expect(() => store.append("one", "owner", 1, [{ x: "x".repeat(100) }])).toThrow(/storage limit/);
    now = 101;
    store.sweep();
    expect(store.db.query("SELECT count(*) AS n FROM batches").get()).toEqual({ n: 0 });
  } finally {
    store.close();
  }
});
