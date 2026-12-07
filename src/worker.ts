import { buildCatalog } from "./catalog.ts";
import { serve } from "./cli.ts";
import { AGENCY } from "./feeds.ts";
import { SEMANTICS, VERSION } from "./meta.ts";

if (import.meta.main) {
  if (process.argv.includes("--http")) process.env.TRANSIT_RESTRICT_SOURCES ??= "1";
  try {
    serve(buildCatalog(AGENCY), { version: VERSION, doc: SEMANTICS });
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}
