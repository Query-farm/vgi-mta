# New York MTA VGI worker

An independent **TypeScript** project for NYC subway schedules and realtime feeds, six bus schedule datasets, Bus Time realtime, LIRR, and service alerts. Source, lockfile, launcher, Docker configuration, and tests live in this directory. There are no imports, symlinks, or runtime dependencies on sibling transit projects.

Queries fetch current data **on demand** from official APIs: GTFS ZIP archives for schedules and GTFS-Realtime protobuf feeds for predictions, vehicles, and alerts. They do not poll in the background. A `source` override can read a local fixture instead.

## Build and query

Requires Bun 1.3+, uv, and make. The worker runs in Bun; Python is used only for test tooling.

```sh
cd /Users/rusty/Development/vgi-mta
make build
```

Use DuckDB 2.0.1+ with the signed Query Farm VGI extension:

```sql
CREATE EXTENSION REPOSITORY IF NOT EXISTS query.farm;
INSTALL AND LOAD vgi FROM query.farm;
ATTACH 'mta' (TYPE vgi,
  LOCATION '/Users/rusty/Development/vgi-mta/bin/vgi-mta-worker');

SELECT feed_id, kind, products, auth FROM mta.main.feeds ORDER BY feed_id;
SELECT stop_id, stop_name FROM mta.main.stops('subway') LIMIT 10;
SELECT route_id, stop_id, to_timestamp(arrival_time) AS predicted_arrival
FROM mta.main.arrivals('subway_1234567')
WHERE arrival_time IS NOT NULL ORDER BY arrival_time LIMIT 20;
```

In subsequent sessions, use `LOAD vgi FROM query.farm`. Haybarn 2.0.1+ uses `INSTALL vgi FROM community; LOAD vgi;` with the same ATTACH. Discovery does not require credentials or download feeds. Update the absolute path if you move the checkout.

## SQL interface

This catalog has a `main.feeds` reference table and these functions. For functions that take `feed`, it is a required ID from that catalog's directory; incompatible feeds are rejected before fetching. `subway_status()` selects subway alerts automatically.

| Function | Content | Optional exact filters |
| --- | --- | --- |
| `agencies(feed)` | Agency name and schedule timezone | — |
| `stops(feed)` | Stops, stations, coordinates, parent station, accessibility | — |
| `routes(feed)` | Route names, mode, colors | — |
| `trips(feed)` | Trip, route, service ID, destination, direction | `route_id` |
| `stop_times(feed)` | Scheduled arrivals/departures and stop order | `trip_id`, `stop_id` |
| `calendar(feed)` | Weekly service calendar | — |
| `calendar_dates(feed)` | Service additions/removals by date | — |
| `trip_updates(feed)` | Trip status, cancellation, delay, update time | `route_id`, `trip_id` |
| `arrivals(feed)` | Individual stop predictions and delays | `route_id`, `trip_id`, `stop_id` |
| `vehicles(feed)` | Position, speed, status, occupancy | `route_id`, `trip_id` |
| `alerts(feed)` | Text, translations, affected entities, active periods | — |
| `subway_status()` | Per-line status from active subway alerts, with feed freshness and supporting details | `route_id` |

Filters are named arguments, e.g. `stop_id := '101N'`. All data functions also take `source := ''`: an empty string uses the official endpoint, while `sample:schedule` and `sample:realtime` read bundled synthetic snapshots. Local files and arbitrary HTTP(S) overrides are available only in trusted local mode; HTTP serving and Orchard hosted mode reject them. **No API credentials are sent to a `source` override.** NULL arguments are rejected; empty filters select all rows.

## Subway status by line

```sql
SELECT route_id, status, active_alert_count, data_status,
       to_timestamp(feed_timestamp) AS feed_updated
FROM mta.main.subway_status()
ORDER BY route_id;

SELECT status, header_text, alerts_json
FROM mta.main.subway_status(route_id := 'A');
```

This function fetches the public `subway_alerts` feed once per query, without an API key. It returns the 29 GTFS routes in the bundled subway directory, including separate `6X`, `7X`, and `FX` express variants; the `GS`, `FS`, and `H` shuttles; and `SI` (Staten Island Railway). These are route identifiers, not a claim that every route is operating now. The directory was checked against MTA's official schedule on December 7, 2026.

The highest [MTA Mercury per-line priority](https://raw.githubusercontent.com/OneBusAway/onebusaway-gtfs-realtime-api/master/src/main/proto/com/google/transit/realtime/gtfs-realtime-service-status.proto) among active alerts determines `status`. For example, `Delays`, `Part Suspended`, and `Suspended` remain distinct. MTA's alert type, then standard GTFS effects, provide fallbacks when priorities are unavailable. No status is guessed from alert wording. Ties use alert entity ID. Each alert counts once per line even if it lists several affected stops.

`alerts_json` retains the supporting alert IDs, text, URLs, active periods, route/stop/trip/direction selectors, and MTA sort orders. A status describes an alert affecting the line; read its scope before treating it as applying to every train. Standard `NO_SERVICE` fallback is labeled `No service alert` because it may affect only one station or trip. Alerts scoped only to a stop or an unidentified trip cannot be mapped without schedule reconciliation. `unmapped_alert_count` exposes these and unknown route IDs, and prevents a `No active alerts` result when coverage is incomplete.

Only active periods count: start is inclusive, end exclusive, missing endpoints are unbounded, and no periods means active while present in the feed. Future planned work is excluded. `as_of := 0` (default) uses query time; an explicit Unix timestamp evaluates the fetched snapshot at that time. It does not retrieve historical data or determine scheduled operating hours.

`data_status` reports `fresh`, `stale`, `missing_timestamp`, `future_timestamp`, or `empty_feed`. Missing timestamps, empty alert feeds, timestamps more than 60 seconds ahead, and feeds older than `max_age_seconds := 600` produce `Unknown`. The freshness threshold accepts 1–86,400 seconds. Supporting alerts remain visible on stale results. HTTP and decoding errors fail the query. `No active alerts` means precisely that; it is not a guarantee of good service.

The fixed directory bounds the result to 29 rows in one Arrow batch; total alert JSON is limited to 16 MiB. This function needs no stored continuation snapshot. It follows the same source and hosted access restrictions as the other readers. For a deterministic offline example:

```sql
SELECT route_id, status, active_alert_count
FROM mta.main.subway_status(source := 'sample:subway-status', as_of := 1796580000)
WHERE route_id IN ('A', 'C', 'G') ORDER BY route_id;
-- A: Delays (2); C: Part Suspended (1); G: No active alerts (0)
```


## Credentials

Public subway and LIRR feeds need no key. Bus Time uses a DuckDB secret of type `mta_bus` with `API_KEY`, or `MTA_BUS_API_KEY`. The secret takes precedence. Bus Time sends the key as a query parameter.

Set environment variables before starting the worker. Credentials are never committed or included in error messages. Endpoint overrides use `<CATALOG>_<FEED_ID>_URL`, uppercased, and retain the provider's authentication behavior; use only trusted URLs. By contrast, a `source` override receives no credentials.

## Data semantics and limits

- Every data row includes `agency`, `feed_id`, and `dataset_id`. IDs can collide across feeds. Use agency and dataset when joining schedules to realtime. Bus Time spans the six MTA bus datasets; it does not assign a borough dataset to each row.
- GTFS schedule times are strings such as `25:10:00`, interpreted relative to a service day and the agency timezone. Dates remain `YYYYMMDD`. Apply `calendar` **and** `calendar_dates` to determine operating service; a missing optional calendar file returns zero rows.
- Realtime times are nullable `BIGINT` Unix seconds UTC. A reported zero delay remains zero; an absent delay stays NULL. Delay-only predictions do not become invented timestamps. Missing enum fields remain NULL even where GTFS specifies a default.
- Skipped stops and `NO_DATA` updates remain visible. `trip_updates` preserves cancelled trips without predictions. Alerts retain every translation, time range, and affected selector in JSON text columns.
- Raw feed readers expose standard GTFS and GTFS-Realtime fields. `subway_status` additionally decodes Mercury 1.0 alert types and per-line priorities; other MTA extensions such as track/platform information remain unsupported. Differential realtime feeds are rejected because they require a persistent merge with earlier messages.
- This is a feed reader, not a journey planner. It does not reconcile schedule IDs with realtime IDs, calculate operating trips for a date, or infer missing data. Feed freshness is visible in `feed_timestamp`; historical or stale predictions are not silently removed.
- Raw feed scans download one snapshot, parse one selected ZIP member, and stage bounded chunks in VGI execution storage. They emit at most 2,048 rows per Arrow batch. Continuation calls read the same snapshot rather than fetching a changing feed again. Configure shared VGI storage before running multiple HTTP replicas. `subway_status()` emits its bounded summary directly in one batch.
- Limits: 128 MiB download, 512 MiB selected uncompressed ZIP member, 1 MiB CSV record, 30-second request timeout, three HTTP attempts. 429 and 5xx responses retry with backoff; numeric and HTTP-date `Retry-After` values are honored up to the retry budget. Redirects are rejected. Requests requiring a wait above 30 seconds fail for later retry.
- Downloads are not cached across queries. Materialize tables for repeated schedule analysis. An initial scan stages its selected result before emitting the first batch, so a SQL `LIMIT` does not avoid the upstream download.


## Run as a service

```sh
bin/vgi-mta-worker --http --host 127.0.0.1 --port 8000
```

The entry point always serves `mta`. No agency selector is needed. Stdio, Unix sockets, HTTP, and `--debug` are supported. Docker builds this worker alone. Versioned binaries and container images are published through the release workflows. See [ORCHARD.md](ORCHARD.md) for managed hosting requirements.

## Tests

```sh
make check       # format, TypeScript, unit tests, all three SQL transports, metadata
make test-stock  # stock DuckDB 2.0.1, including per-line status; writes verification.json
make test-live   # opt-in live API requests
make lint-ai     # LLM documentation review and 15 analyst tasks; requires the Claude CLI
```

Agent questions are public catalog metadata from `src/agent_tasks.ts`. Their private SQL graders live in `vgi-agent-tests.yaml` and `test/agent/mta.yaml` and are not exposed to the analyst. The questions specify result columns and ordering and use explicit synthetic sources for repeatability. Three questions exercise subway status: per-line summaries, stale-feed handling, and active-period boundaries. `make check` validates metadata and executable SQL examples (L2); `make lint-ai` additionally runs the LLM analyst suite and documentation review (L3).

All routine checks use local fixtures, including metadata examples and authenticated request formats. Link checks can access official documentation. Tests cover NULL versus zero, cancellations, skipped stops, overnight times, optional calendars, malformed data, authentication, retries, and multi-batch scans. The starter examples remain under `examples/starter` and retain their tests.

The SQL suite uses Haybarn **2.0.1rc3** with VGI **9773130dde** over stdio, launch/Unix socket, and HTTP. Stock DuckDB **2.0.1** uses signed VGI **a94777f6cb** from `query_farm`. `make test-stock` uses the bundled verifier in `ci/verify-worker.py`; no installed agent skill is needed. The manifest is [vgi-worker.json](vgi-worker.json).

Bus Time live access remains unverified without your key; fixture tests cover authentication.

## Provenance and sources

Adapted from [Query-farm/vgi-starter-typescript](https://github.com/Query-farm/vgi-starter-typescript), template **1.4.1**, revision **ef552bb3d0df47616d1fea140eb6a9efbd8af594**. SDK **@query-farm/vgi 0.52.1**, RPC **0.30.1**, Arrow **21.1.1**; the existing dependency pins and `bun.lock` are preserved. The starter baseline passed before adaptation. Use `make template-diff` when reviewing SDK updates.

Data sources: [MTA developer resources](https://www.mta.info/developers), [Bus Time](https://bustime-classic.mta.info/wiki/Developers/GTFSRt), [NJ Transit developer portal](https://developer.njtransit.com/registration), [rail API reference](https://developer.njtransit.com/doc/NJTRANSIT_Rail_GTFSRT_V1.pdf), [bus API reference](https://pcsdata.njtransit.com/swagger/index.html?urls.primaryName=GTFSG2). Formats: [GTFS](https://gtfs.org/documentation/schedule/reference/) and [GTFS-Realtime](https://gtfs.org/documentation/realtime/reference/).

Code license: [0BSD](LICENSE). Agency data remains subject to its provider's terms.


See [Orchard readiness](ORCHARD.md) for hosted restrictions, snapshot lifecycle, validation commands and release steps.

## Support

Source and releases: [vgi-mta](https://github.com/Query-farm/vgi-mta). Report defects through [GitHub issues](https://github.com/Query-farm/vgi-mta/issues) with the worker version, query, and redacted diagnostics. Provider credentials and API access are managed by the provider. Maintenance is best effort; no response-time SLA is offered. For deployment and verification details, see [ORCHARD.md](ORCHARD.md).

## Commuter agent validation

Ten commuter questions supplement the feed-reader checks. They cover station/platform lookup, the next two boardable departures in the requested direction, cancellation, unknown and delay-only predictions, calendar exceptions, overnight service, active route/station/agency alerts, stale feeds, empty live feeds, and a train's scheduled stops. The data is fictional; these tests do not assert that any particular real agency trip is running.

The exact bundled sources are `sample:commuter-schedule`, `sample:commuter-realtime`, `sample:commuter-stale`, and `sample:commuter-empty`. They work in hosted mode without credentials and do not authorize any additional URLs or files. Regenerate them with `bun run test/write_commuter_samples.ts`. Source scenarios are in `tests/commuter_fixture.ts`; questions are public in `src/commuter_tasks.ts`, while reference SQL and expected results remain in private test files.

Run `make check test-stock` for deterministic unit and SQL checks, and `make lint-ai` for fresh LLM questions and documentation review (cached AI verdicts are disabled). The agent has up to 24 discovery/query steps and one attempt per question; graders compare results with private reference SQL, and every question must pass. `vgi-lint simulate bin/vgi-mta-worker --verify-references` checks the grader queries independently. Commuter SQL assertions also run on the isolated standalone artifact with `make test-artifact`.

These workers expose the data an LLM can query. They do not provide a transfer-routing engine, guarantee connections, infer live service from an empty feed, or establish current elevator accessibility from static stop fields. Synthetic IDs match deliberately; live schedule/realtime joins must use compatible datasets, identifiers and service dates.
