import { commuterSamples } from "../tests/commuter_fixture.ts";

const encoded = Object.fromEntries(
  Object.entries(commuterSamples()).map(([name, bytes]) => [name, Buffer.from(bytes).toString("base64")]),
);
await Bun.write(
  new URL("../src/commuter_samples.ts", import.meta.url),
  "// Fictional fixtures. Regenerate with bun run test/write_commuter_samples.ts.\n" +
    `const samples: Record<string, string> = ${JSON.stringify(encoded, null, 2)};\n` +
    "export const isCommuterSample = (source: string): boolean => Object.hasOwn(samples, source);\n" +
    "export function commuterSampleBytes(source: string): Uint8Array | undefined {\n" +
    "  return isCommuterSample(source) ? Buffer.from(samples[source] as string, 'base64') : undefined;\n}\n",
);
