// Opt-in live API smoke test; never part of make check.
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { subprocessConnect } from "@query-farm/vgi-rpc";
import { AGENCY } from "../src/feeds.ts";

const checks = [
  ["stops", "subway"],
  ["stops", "lirr"],
  ["arrivals", "subway_1234567"],
  ["alerts", "subway_alerts"],
] as const;
const client = new VgiClient(subprocessConnect([process.execPath, "run", join(import.meta.dir, "../src/worker.ts")]));
try {
  for (const [name, feed] of checks) {
    let count = 0;
    for await (const rows of client.tableFunctionRows({
      functionName: name,
      arguments: new Arguments([feed]),
      int64: "bigint",
    }))
      count += rows.length;
    if (name === "stops" && count === 0) throw new Error(`${AGENCY}.${name}(${feed}) unexpectedly returned no stops`);
    process.stderr.write(`${AGENCY}.${name}(${feed}): ${count} rows\n`);
  }
} finally {
  client.close();
}
