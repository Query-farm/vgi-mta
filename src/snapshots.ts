import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BoundStorage } from "@query-farm/vgi";
import type { Row } from "./data.ts";
import { SharedSnapshotStore } from "./shared_snapshots.ts";

/** Query snapshots shared by worker processes on one host. No SDK statePut payloads. */
export class SnapshotStore {
  readonly db: Database;
  private timer: ReturnType<typeof setInterval>;

  constructor(
    path: string,
    readonly ttlMs = 600_000,
    readonly maxBytes = 256 * 1024 * 1024,
    readonly now = Date.now,
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=4194304;
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL, bytes INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS batches (
        id TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id,seq)
      );`);
    this.sweep();
    this.timer = setInterval(
      () => {
        try {
          this.sweep();
        } catch {
          /* A busy peer will retry cleanup on its next operation. */
        }
      },
      Math.min(30_000, ttlMs),
    );
    this.timer.unref();
  }

  sweep() {
    this.db.query("DELETE FROM snapshots WHERE expires <= ?").run(this.now());
  }

  create(id: string, owner: string) {
    this.db
      .transaction(() => {
        this.sweep();
        const count = this.db.query<{ n: number }, []>("SELECT count(*) AS n FROM snapshots").get()?.n ?? 0;
        if (count >= 128) throw new Error("Too many concurrent feed snapshots; retry later");
        this.db.query("INSERT INTO snapshots(id,owner,expires) VALUES (?,?,?)").run(id, owner, this.now() + this.ttlMs);
      })
      .immediate();
  }

  append(id: string, owner: string, seq: number, rows: Row[]) {
    const value = JSON.stringify(rows);
    const bytes = Buffer.byteLength(value);
    this.db
      .transaction(() => {
        this.sweep();
        const snapshot = this.db
          .query<{ bytes: number }, [string, string]>("SELECT bytes FROM snapshots WHERE id=? AND owner=?")
          .get(id, owner);
        if (!snapshot) throw new Error("Feed snapshot expired; restart the query");
        const total =
          this.db.query<{ bytes: number }, []>("SELECT coalesce(sum(bytes),0) AS bytes FROM snapshots").get()?.bytes ??
          0;
        if (total + bytes > this.maxBytes)
          throw new Error("Feed snapshot storage limit reached; narrow the query or retry later");
        this.db.query("INSERT INTO batches VALUES (?,?,?)").run(id, seq, value);
        this.db.query("UPDATE snapshots SET bytes=bytes+? WHERE id=?").run(bytes, id);
      })
      .immediate();
  }

  read(id: string, owner: string, seq: number): Row[] {
    this.sweep();
    const row = this.db
      .query<{ value: string }, [string, string, number]>(
        "SELECT value FROM batches JOIN snapshots USING(id) WHERE id=? AND owner=? AND seq=?",
      )
      .get(id, owner, seq);
    if (!row) throw new Error("Feed snapshot expired or unavailable; restart the query");
    return JSON.parse(row.value) as Row[];
  }

  remove(id: string, owner: string) {
    this.db.query("DELETE FROM snapshots WHERE id=? AND owner=?").run(id, owner);
  }

  close() {
    clearInterval(this.timer);
    this.db.close();
  }
}

let store: SnapshotStore | undefined;
export function snapshotStore(storage?: BoundStorage): SnapshotStore | SharedSnapshotStore {
  if (process.env.VGI_WORKER_SHARED_STORAGE === "cloudflare-do" || process.env.TRANSIT_SNAPSHOT_BACKEND === "shared") {
    if (!storage) throw new Error("Shared snapshot storage requires a VGI execution context");
    return new SharedSnapshotStore(storage.shardKey);
  }
  store ??= new SnapshotStore(
    process.env.TRANSIT_SNAPSHOT_DB ?? join(tmpdir(), `vgi-mta-${process.getuid?.() ?? "user"}`, "snapshots.sqlite"),
  );
  return store;
}
