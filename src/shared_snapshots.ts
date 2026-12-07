import { createHash } from "node:crypto";
import { BoundStorage, type FunctionStorage, functionStorage } from "@query-farm/vgi";
import type { Row } from "./data.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
const NS = enc.encode("transit-snapshots-v1");
const META = enc.encode("meta");
const LOG = enc.encode("registry");
const WINDOW = 600_000;
const CHUNK = 256 * 1024;
const scope = (value: string) =>
  new Uint8Array(createHash("sha256").update(`transit-snapshots-v1:${value}`).digest().subarray(0, 16));
interface Meta {
  owner: string;
  expires: number;
  bytes: number;
}

/** Uses the SDK's attach-sharded backend, including Orchard's Cloudflare DO service. */
export class SharedSnapshotStore {
  constructor(
    readonly shard: string,
    readonly base: FunctionStorage = functionStorage,
    readonly now = Date.now,
    readonly maxBytes = 256 * 1024 * 1024,
  ) {}
  private bound(key: string) {
    return new BoundStorage(this.base, scope(`${this.shard}:${key}`), null, this.shard);
  }
  private snapshot(id: string, owner: string) {
    return this.bound(`snapshot:${owner}:${id}`);
  }
  async sweep() {
    const epoch = Math.floor(this.now() / WINDOW);
    const index = this.bound("index");
    const saved = await index.stateGet(NS, META);
    // Registry initialization precedes every snapshot; a missing marker means a new attach.
    const first = saved ? Number(dec.decode(saved)) : epoch - 2;
    if (!Number.isSafeInteger(first)) throw new Error("Invalid snapshot registry");
    for (let bucket = first; bucket <= epoch - 2; bucket++) {
      const registry = this.bound(`bucket:${bucket}`);
      let after = -1;
      for (;;) {
        const records = await registry.stateLogScan(NS, LOG, after, 128);
        if (!records.length) break;
        for (const [sequence, bytes] of records) {
          const entry = JSON.parse(dec.decode(bytes)) as { id: string; owner: string };
          await this.snapshot(entry.id, entry.owner).executionClear();
          after = sequence;
        }
      }
      await registry.executionClear();
    }
    // A concurrent sweeper may repeat an old bucket; deletion is idempotent.
    await index.statePut(NS, META, enc.encode(String(epoch - 1)));
  }
  async create(id: string, owner: string) {
    await this.sweep();
    const created = this.now();
    await this.bound(`bucket:${Math.floor(created / WINDOW)}`).stateAppend(
      NS,
      LOG,
      enc.encode(JSON.stringify({ id, owner })),
    );
    await this.snapshot(id, owner).statePut(
      NS,
      META,
      enc.encode(JSON.stringify({ owner, expires: created + WINDOW, bytes: 0 })),
    );
  }
  private async metadata(id: string, owner: string): Promise<Meta> {
    const bytes = await this.snapshot(id, owner).stateGet(NS, META);
    if (!bytes) throw new Error("Feed snapshot expired or unavailable; restart the query");
    const meta = JSON.parse(dec.decode(bytes)) as Meta;
    if (meta.owner !== owner || meta.expires <= this.now()) {
      await this.remove(id, owner);
      throw new Error("Feed snapshot expired; restart the query");
    }
    return meta;
  }
  async append(id: string, owner: string, seq: number, rows: Row[]) {
    const meta = await this.metadata(id, owner);
    const bytes = enc.encode(JSON.stringify(rows));
    if (meta.bytes + bytes.length > this.maxBytes)
      throw new Error("Feed snapshot storage limit reached; narrow the query");
    const storage = this.snapshot(id, owner);
    const count = Math.ceil(bytes.length / CHUNK);
    for (let i = 0; i < count; i++)
      await storage.statePut(NS, enc.encode(`${seq}:${i}`), bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
    await storage.statePutMany(NS, [
      [enc.encode(`batch:${seq}`), enc.encode(String(count))],
      [META, enc.encode(JSON.stringify({ ...meta, bytes: meta.bytes + bytes.length }))],
    ]);
  }
  async read(id: string, owner: string, seq: number): Promise<Row[]> {
    await this.metadata(id, owner);
    const storage = this.snapshot(id, owner);
    const raw = await storage.stateGet(NS, enc.encode(`batch:${seq}`));
    const count = raw ? Number(dec.decode(raw)) : 0;
    if (!Number.isSafeInteger(count) || count < 1 || count > 1024) throw new Error("Invalid snapshot batch");
    const chunks = await storage.stateGetMany(
      NS,
      Array.from({ length: count }, (_, i) => enc.encode(`${seq}:${i}`)),
    );
    if (chunks.some((c) => !c)) throw new Error("Feed snapshot unavailable; restart the query");
    return JSON.parse(Buffer.concat(chunks as Uint8Array[]).toString("utf8")) as Row[];
  }
  async remove(id: string, owner: string) {
    await this.snapshot(id, owner).executionClear();
  }
}
