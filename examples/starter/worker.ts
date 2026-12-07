/**
 * The worker entry point.
 *
 *   bin/vgi-mta-worker                      # stdio: what DuckDB launches by default
 *   bin/vgi-mta-worker --http --port 8000   # HTTP: for Docker / hosted deploys
 *   bin/vgi-mta-worker --help
 *
 * Attach it from DuckDB:
 *
 *   ATTACH 'nyc_transit' (TYPE vgi, LOCATION '/abs/path/to/bin/vgi-mta-worker');
 */

import { serve } from "../../src/cli.ts";
import { CATALOG } from "./catalog.ts";
import { CATALOG_DOC_LLM, SOURCE_URL, VERSION } from "./meta.ts";

if (import.meta.main) {
  serve(CATALOG, { version: VERSION, doc: CATALOG_DOC_LLM, repositoryUrl: SOURCE_URL });
}
