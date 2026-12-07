# Orchard readiness

This standalone TypeScript worker has a prepared Orchard inventory entry and schema-validated local catalog record in `query-farm-astro/scripts/vgi-workers/transit`. Public listing waits for an actual public repository and versioned release; no release or hosted deployment is asserted by these local records.

## Runtime contract

- Engine: DuckDB/Haybarn 2.0.1; measured VGI protocol 3.4.0; SDK 0.52.1.
- HTTP serving enables source restrictions. Every SDK spelling of hosted mode (`1`, `true`, `yes`, `on`) enforces them even when the local restriction flag is disabled.
- GTFS hosted sources must be operator-configured HTTP(S) names; agency hosted sources must be official feed IDs. Explicit synthetic samples are safe in either mode. Operators control endpoint overrides and outbound network policy.
- Credentials remain outside cursors, snapshots and error bodies. Authenticating to Orchard and authenticating to an upstream provider are separate operations.
- Local snapshot storage uses `TRANSIT_SNAPSHOT_DB`: 256 MiB aggregate payload limit, 128 active snapshots, ten-minute expiry, completion/error cleanup and periodic expiry sweeping.
- Orchard's `VGI_WORKER_SHARED_STORAGE=cloudflare-do` selects shared snapshot storage through the SDK's authenticated attach shard. Each snapshot uses a separate derived execution scope; cleanup cannot erase the SDK's control state. Stored chunks are at most 256 KiB; per-snapshot payload limit is 256 MiB. Deployment-wide quotas are the storage service's responsibility.
- Shared cursors expire after ten minutes. A persisted bucket registry reclaims abandoned snapshots on later queries once their ten-minute bucket is fully expired (between ten and twenty minutes after creation). Successful and failed scans clear their payloads immediately. When no further calls arrive, Orchard's attach storage inactivity policy reclaims them. Small registry records remain until their bucket is swept.
- The two-worker test alternates individual HTTP requests between processes, with different local snapshot paths and a common SDK backend. It verifies continuation across processes, token validation, early LIMIT and source restrictions. The deployed Cloudflare storage service is not part of this local test.
- The Docker test runs the actual image with Orchard hosted mode and an ephemeral ES256 issuer, then executes real stock DuckDB queries. Missing, expired and wrong-audience passes fail; unauthenticated HEAD /health remains available.

## Repeatable checks

```sh
make check
make test-stock
make test-artifact
make test-hosted
make test-docker
make export-catalog
```

`make check` covers formatting, strict TypeScript, unit tests, SQL over stdio/Unix/HTTP, and metadata. Stock and compiled-artifact checks assert snapshot cleanup after completed queries. The binary is copied out of the checkout before testing. Source restrictions, ownership, oversized snapshots and expired/abandoned snapshots have regressions. CI includes artifact, hosted and Docker checks before its release gates can pass.

Local evidence is written to `validation/` and `verification*.json`. These generated reports are ignored by Git; CI uploads the reports as artifacts. Catalog examples use explicit synthetic samples so inspection requires no agency credentials. MTA Bus and NJ Transit production credentials have not been used for live validation.

## Release and registration

Source: [vgi-mta](https://github.com/Query-farm/vgi-mta). Signed executables and multi-architecture container images are built from version tags through the CI-gated release workflows. The image is `ghcr.io/query-farm/vgi-mta-worker`.

Verify anonymous installation of each release, harvest its actual artifacts through Orchard's inventory/from_dump/merge pipeline, and run the hosted image smoke test before registering the release in the provisioner. Generate the site's hostability data from the provisioner; never copy local executable paths into the public catalog.

## Support

Report defects through [GitHub issues](https://github.com/Query-farm/vgi-mta/issues) with the query, worker version and redacted diagnostics. Maintenance is best effort with no response-time SLA. Provider credentials and agency API access remain the provider's responsibility.
