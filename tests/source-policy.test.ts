import { expect, test } from "bun:test";
import { validateSource } from "../src/http.ts";

test("all SDK hosted flag spellings enforce source restrictions", () => {
  const prior = process.env.VGI_ORCHARD_HOSTED;
  try {
    for (const flag of ["1", "true", "yes", "ON"]) {
      process.env.VGI_ORCHARD_HOSTED = flag;
      for (const source of [
        "/etc/passwd",
        "file:///etc/passwd",
        "http://127.0.0.1/feed",
        "http://169.254.169.254/",
        "https://example.org/feed",
      ])
        expect(() => validateSource(source)).toThrow();
      expect(() => validateSource("sample:schedule")).not.toThrow();
    }
  } finally {
    if (prior === undefined) delete process.env.VGI_ORCHARD_HOSTED;
    else process.env.VGI_ORCHARD_HOSTED = prior;
  }
});
