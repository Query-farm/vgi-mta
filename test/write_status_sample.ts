import { STATUS_ALERTS, statusFixture } from "../tests/subway_fixture.ts";

const encoded = Buffer.from(statusFixture(STATUS_ALERTS)).toString("base64");
await Bun.write(
  new URL("../src/subway_status_sample.ts", import.meta.url),
  `// Synthetic Mercury alerts; regenerate with bun run test/write_status_sample.ts.\nexport const SUBWAY_STATUS_SAMPLE =\n  "${encoded}";\n`,
);
