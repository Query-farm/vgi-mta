"""Stock DuckDB and optional isolated standalone artifact verification."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent.parent
verifier = root / "ci/verify-worker.py"
artifact = "--artifact" in sys.argv
with tempfile.TemporaryDirectory(prefix="vgi-mta-verify-") as directory:
    temp = Path(directory)
    project = root
    if artifact:
        binary = root / "dist/vgi-mta-worker"
        binary.parent.mkdir(exist_ok=True)
        subprocess.run(["bun", "build", "src/worker.ts", "--compile", "--outfile", str(binary)], cwd=root, check=True)
        project = temp / "standalone"
        project.mkdir()
        shutil.copy2(binary, project / binary.name)
        shutil.copytree(root / "test/fixtures", project / "test/fixtures")
        manifest = json.loads((root / "vgi-worker.json").read_text())
        manifest["worker"] = [str(project / binary.name)]
        (project / "vgi-worker.json").write_text(json.dumps(manifest))
    env = {**os.environ, "TRANSIT_SNAPSHOT_DB": str(temp / "snapshots.sqlite"), "VGI_WORKER_SQLITE_PATH": str(temp / "sdk.sqlite")}
    subprocess.run(["uv", "run", "--no-project", "--with", "duckdb==2.0.1", "python", str(verifier), "--project", str(project),
                    "--output", str(root / ("verification-artifact.json" if artifact else "verification.json"))], env=env, check=True)
    import sqlite3
    with sqlite3.connect(env["TRANSIT_SNAPSHOT_DB"]) as db:
        assert db.execute("SELECT count(*) FROM snapshots").fetchone()[0] == 0, "completed SQL scans retained snapshots"
        assert db.execute("SELECT count(*) FROM batches").fetchone()[0] == 0, "completed SQL scans retained batches"
    print("Snapshot cleanup after stock DuckDB scans: passed")
