import { expect, test } from "bun:test";
import { commuterSampleBytes, isCommuterSample } from "../src/commuter_samples.ts";
import { validateSource } from "../src/http.ts";
import { sampleBytes } from "../src/samples.ts";
import { commuterSamples } from "./commuter_fixture.ts";

test("commuter fixtures are bundled reproducibly and hosted sources use an exact whitelist", () => {
  const prior = process.env.VGI_ORCHARD_HOSTED;
  try {
    process.env.VGI_ORCHARD_HOSTED = "true";
    for (const [name, bytes] of Object.entries(commuterSamples())) {
      expect(sampleBytes(name)).toEqual(bytes);
      expect(commuterSampleBytes(name)).toEqual(bytes);
      expect(() => validateSource(name)).not.toThrow();
    }
    for (const source of [
      "sample:commuter-unknown",
      "sample:commuter-schedule/../../private",
      "https://example.org/feed",
      "/etc/passwd",
    ]) {
      expect(isCommuterSample(source)).toBe(false);
      expect(() => validateSource(source)).toThrow();
    }
  } finally {
    if (prior === undefined) delete process.env.VGI_ORCHARD_HOSTED;
    else process.env.VGI_ORCHARD_HOSTED = prior;
  }
});
