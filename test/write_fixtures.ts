import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { encodeRealtime, realtimeFixture, scheduleFixture } from "../tests/fixtures.ts";

const directory = join(import.meta.dir, "fixtures");
await mkdir(directory, { recursive: true });
await Bun.write(join(directory, "schedule.zip"), scheduleFixture());
await Bun.write(join(directory, "realtime.pb"), realtimeFixture());
await Bun.write(join(directory, "large.pb"), realtimeFixture(5005));
await Bun.write(join(directory, "empty.pb"), encodeRealtime({ header: { gtfsRealtimeVersion: "2.0" } }));
