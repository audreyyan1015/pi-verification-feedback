#!/usr/bin/env python3
"""Recheck archived results and one new input without API calls.

Run from memory-experiment with Python 3.10 or newer. No dependency installation
is required. The default output is JSON on stdout; --output writes a new file.
This is an assisted evidence check, not proof of the student's personal demo.
"""

from __future__ import annotations

import argparse
import csv
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import locale
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import time


NEW_INPUT = "order_id,customer,amount_cent\nA,a,1\nB,old,2\nC,c,3\nB,new,4\n"
EXPECTED_COUNTS = {"normal": 18, "fault": 15, "fixed": 18}
EXPECTED_ORDERS = {"fault": ["A", "B", "C"], "fixed": ["A", "C", "B"]}
SAFE_ENV_KEYS = {"PATH", "LANG", "LC_ALL", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"}
WORKER = r'''
import contextlib, importlib.util, io, json, sys
sys.dont_write_bytecode = True
case = json.load(sys.stdin)
capture = io.StringIO()
with contextlib.redirect_stdout(capture), contextlib.redirect_stderr(capture):
    spec = importlib.util.spec_from_file_location("candidate", sys.argv[1])
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    result = module.clean_csv(case["input"])
if not isinstance(result, str):
    raise TypeError("clean_csv must return a string")
print(json.dumps({"output": result, "captured_output": capture.getvalue()}, ensure_ascii=True))
'''


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def decode(data: bytes) -> str:
    system_encoding = (locale.getencoding() if hasattr(locale, "getencoding")
                       else locale.getpreferredencoding(False))
    for encoding in dict.fromkeys(("utf-8", system_encoding, "gb18030")):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    return data.decode("utf-8", errors="replace")


def version(command: str) -> dict:
    executable = shutil.which(command)
    if executable is None:
        return {"available": False}
    try:
        result = subprocess.run([executable, "--version"], capture_output=True, timeout=15)
        return {"available": True, "executable": executable,
                "exit_code": result.returncode,
                "version_output": decode(result.stdout or result.stderr).strip()}
    except (OSError, subprocess.TimeoutExpired) as error:
        return {"available": True, "executable": executable, "error": str(error)}


def check(root: Path) -> dict:
    start = time.perf_counter()
    result = {
        "schema_version": 1,
        "executed_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "timezone": "Asia/Shanghai",
        "verification_role": "assistant-assisted local verification; not the student's personal demonstration",
        "scope": {
            "rescored_archived_programs": True,
            "new_input_executed": True,
            "api_calls": 0,
            "typescript_tests_rerun": False,
            "original_experiment_environment_reconstructed": False,
            "method": "Run byte-identical copies of the original score.py and archived programs in a temporary directory.",
        },
        "current_verification_environment": {
            "os": platform.platform(), "machine": platform.machine(),
            "python": sys.version, "python_executable": sys.executable,
            "node": version("node"), "npm": version("npm"), "git": version("git"),
        },
        "source_hashes": {"score.py": sha256(root / "score.py")},
        "rescoring": {},
        "new_condition": {"input": NEW_INPUT, "predicted_orders": EXPECTED_ORDERS,
                          "predicted_last_b": {"customer": "new", "amount_cent": "4"},
                          "results": {}},
    }
    safe_environment = {k: v for k, v in os.environ.items() if k in SAFE_ENV_KEYS}
    with tempfile.TemporaryDirectory(prefix="pi-submission-self-check-") as directory:
        temporary = Path(directory)
        scorer = temporary / "score.py"
        shutil.copyfile(root / "score.py", scorer)
        for group, expected in EXPECTED_COUNTS.items():
            relative = f"evidence/verification-run01/{group}/solution.py"
            source = root / relative
            result["source_hashes"][relative] = sha256(source)
            candidate = temporary / f"{group}.py"
            shutil.copyfile(source, candidate)
            process = subprocess.run(
                [sys.executable, str(scorer), str(candidate)], cwd=temporary,
                env=safe_environment, capture_output=True, timeout=120,
            )
            score = json.loads(decode(process.stdout))
            failures = [item["id"] for item in score["results"] if not item["passed"]]
            result["rescoring"][group] = {
                "source": relative, "candidate_sha256": score["candidate_sha256"],
                "exit_code": process.returncode, "passed": score["passed"],
                "total": score["total"], "failed_ids": failures,
                "matches_archived_claim": score["passed"] == expected and score["total"] == 18
                and process.returncode == (0 if expected == 18 else 1)
                and score["candidate_sha256"] == result["source_hashes"][relative],
                "assertions": score["results"],
            }
            if group in EXPECTED_ORDERS:
                replay = subprocess.run(
                    [sys.executable, "-I", "-X", "utf8", "-c", WORKER, str(candidate)],
                    input=json.dumps({"input": NEW_INPUT}).encode("ascii"),
                    cwd=temporary, env=safe_environment, capture_output=True, timeout=10,
                )
                if replay.returncode != 0:
                    raise RuntimeError(f"New input failed for {group}: {decode(replay.stderr)}")
                output = json.loads(replay.stdout.decode("utf-8"))["output"]
                rows = list(csv.DictReader(io.StringIO(output)))
                order = [row["order_id"] for row in rows]
                b_rows = [row for row in rows if row["order_id"] == "B"]
                matches = (order == EXPECTED_ORDERS[group] and len(b_rows) == 1
                           and b_rows[0]["customer"] == "new" and b_rows[0]["amount_cent"] == "4")
                result["new_condition"]["results"][group] = {
                    "actual_output": output, "actual_order": order,
                    "rows": rows, "matches_prediction": matches,
                }
    result["all_checks_matched"] = (
        all(item["matches_archived_claim"] for item in result["rescoring"].values())
        and all(item["matches_prediction"] for item in result["new_condition"]["results"].values())
    )
    result["duration_seconds"] = round(time.perf_counter() - start, 3)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    default_root = Path(__file__).resolve().parent
    if not (default_root / "score.py").is_file():
        default_root = Path.cwd()
    parser.add_argument("--experiment-root", type=Path, default=default_root,
                        help="Directory containing score.py and evidence/")
    parser.add_argument("--output", type=Path,
                        help="Write JSON to a new file; existing files are not overwritten")
    args = parser.parse_args()
    if args.output and args.output.exists():
        parser.error(f"Output already exists: {args.output}. Choose a new filename.")
    try:
        report = check(args.experiment_root.resolve())
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        report = {"all_checks_matched": False, "error": str(error),
                  "verification_role": "assistant-assisted check; not a personal demonstration"}
    encoded = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open("x", encoding="utf-8") as destination:
            destination.write(encoded)
    else:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        sys.stdout.write(encoded)
    return 0 if report["all_checks_matched"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
