#!/usr/bin/env python3
"""Export lint metadata and measure the protocol required by Orchard."""
import json
import os
from pathlib import Path
import subprocess

import haybarn

root = Path(__file__).resolve().parents[1]
spec = json.loads((root / "vgi-worker.json").read_text())
worker = str(root / spec["worker"][0])
out = root / "validation"
out.mkdir(exist_ok=True)
fixture = subprocess.Popen(["bun", "run", "test/fixture_env.ts"], cwd=root, stdout=subprocess.PIPE, text=True)
import atexit
atexit.register(fixture.terminate)
fixture_env = json.loads(fixture.stdout.readline())
env = {**os.environ, **fixture_env}
os.environ.update(fixture_env)
subprocess.run(["vgi-lint", "dump", worker, "--output", str(out / "catalog.json")],
               cwd=root, env=env, check=True)
# vgi-lint 2.x does not always include this field. Read it from the worker;
# never infer protocol compatibility from a package or extension version.

with haybarn.connect() as con:
    con.execute("INSTALL vgi FROM community; LOAD vgi")
    engine = con.sql("SELECT version()").fetchall()[0][0]
    protocols = con.sql(
        "SELECT protocol_name, protocol_version FROM vgi_protocols(?)",
        params=[worker],
    ).fetchall()
versions = [v for name, v in protocols if name == "vgi.v3"]
if engine != "v2.0.1" or len(versions) != 1 or versions[0].split(".")[:2] != ["3", "4"]:
    raise RuntimeError(f"Orchard runtime mismatch: {engine}, {protocols}")
document = json.loads((out / "catalog.json").read_text())
if document["environment"]["engine_version"] != engine:
    raise RuntimeError("Catalog dump and protocol measurement used different engines")
document["environment"]["protocol_version"] = versions[0]
document["protocol_measurement"] = {
    "sql": "SELECT protocol_name, protocol_version FROM vgi_protocols(?)",
    "location": worker, "engine_version": engine, "rows": protocols,
}
(out / "catalog.json").write_text(json.dumps(document, indent=2) + "\n")
print(f"Catalog exported: engine {engine}, VGI protocol {versions[0]}")
