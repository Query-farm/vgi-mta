import { fixtureServer } from "../tests/fixtures.ts";

const { server } = fixtureServer();
process.stdout.write(`PORT:${server.port}\n`);
