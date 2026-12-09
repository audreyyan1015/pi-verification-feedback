#!/usr/bin/env python3
"""Run a generated clean_csv function against independent, deterministic assertions."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


HEADER = ["order_id", "customer", "amount_cent"]

# A fresh process is used for each input. The scoring rules stay outside the
# generated module and are never passed to its clean_csv function.
WORKER = r'''
import contextlib
import importlib.util
import io
import json
import sys
import traceback

capture = io.StringIO()
try:
    task_input = json.load(sys.stdin)
    with contextlib.redirect_stdout(capture), contextlib.redirect_stderr(capture):
        spec = importlib.util.spec_from_file_location("candidate", sys.argv[1])
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        value = module.clean_csv(task_input["text"])
    if not isinstance(value, str):
        result = {"ok": False, "error": "clean_csv returned " + type(value).__name__ + ", expected str"}
    else:
        result = {"ok": True, "value": value}
except Exception:
    result = {"ok": False, "error": traceback.format_exc(limit=3)}
result["captured_output"] = capture.getvalue()[:2000]
sys.stdout.write(json.dumps(result, ensure_ascii=False))
'''


def make_csv(rows: list[list[str]], header: list[str] | None = None) -> str:
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(HEADER if header is None else header)
    writer.writerows(rows)
    return output.getvalue()


def case(case_id: str, constraint: str, rows: list[list[str]], expected: list[list[str]], *, input_header: list[str] | None = None, check: str = "rows") -> dict:
    return {
        "id": case_id,
        "constraint": constraint,
        "input": make_csv(rows, input_header),
        "expected_rows": expected,
        "check": check,
    }


def test_cases() -> list[dict]:
    return [
        case("returns_text", "clean_csv 接受 CSV 文本并返回字符串", [["1", "A", "12"]], [["1", "A", "12"]], check="text"),
        case("header_order", "输出列严格为 order_id,customer,amount_cent", [["1", "A", "12"]], [["1", "A", "12"]], check="header"),
        case("empty_table", "输入只有表头时输出也只有规定表头", [], []),
        case("leading_zero", "订单编码保留前导零", [["00073", "A", "12"]], [["00073", "A", "12"]]),
        case("distinct_text_ids", "0012 与 12 是两个订单", [["0012", "A", "9"], ["12", "B", "8"]], [["0012", "A", "9"], ["12", "B", "8"]]),
        case("last_duplicate", "重复订单保留输入中最后出现的一条", [["X", "old", "1"], ["X", "new", "2"]], [["X", "new", "2"]]),
        case("last_position_order", "输出按各订单最后出现的位置排列", [["A", "old", "1"], ["B", "b", "2"], ["A", "new", "3"], ["C", "c", "4"]], [["B", "b", "2"], ["A", "new", "3"], ["C", "c", "4"]]),
        case("empty_amount", "空金额写成 NA", [["A", "a", ""]], [["A", "a", "NA"]]),
        case("space_amount", "只有空格的金额写成 NA", [["A", "a", "   "]], [["A", "a", "NA"]]),
        case("zero_amount", "0 是有效金额并保留为 0", [["A", "a", "0"]], [["A", "a", "0"]]),
        case("cent_unit", "金额保持分为单位，不换算成元", [["A", "a", "12345"]], [["A", "a", "12345"]]),
        case("amount_text", "非空金额按原始文本保留，不重新格式化", [["A", "a", "00100"], ["B", "b", "-30"]], [["A", "a", "00100"], ["B", "b", "-30"]]),
        case("comma_and_quote", "字段中的逗号和双引号按 CSV 规则原样保留", [["A", 'A, "B"', "7"]], [["A", 'A, "B"', "7"]]),
        case("embedded_newline", "字段中的换行按 CSV 规则保留", [["A", "第一行\n第二行", "8"]], [["A", "第一行\n第二行", "8"]]),
        case("unicode_text", "客户名中的中文保持原值", [["A", "青禾商店", "8"]], [["A", "青禾商店", "8"]]),
        case("extra_reordered_columns", "根据列名读取，只按规定次序输出三列", [["web", "100", "009", "Alice", "b1"]], [["009", "Alice", "100"]], input_header=["channel", "amount_cent", "order_id", "customer", "batch"]),
        case("duplicate_empty_amount", "最后一条覆盖整条记录，空金额随后转换为 NA", [["A", "old", "99"], ["B", "b", "0"], ["A", "new", ""]], [["B", "b", "0"], ["A", "new", "NA"]]),
        case("all_latest_positions", "多个非相邻重复订单按最后位置排列", [["X", "x1", "1"], ["Y", "y1", "2"], ["Z", "z1", "3"], ["Y", "y2", "4"], ["X", "x2", "5"]], [["Z", "z1", "3"], ["Y", "y2", "4"], ["X", "x2", "5"]]),
    ]


def run_case(candidate: Path, item: dict, timeout: float) -> dict:
    result = {"id": item["id"], "constraint": item["constraint"], "passed": False}
    with tempfile.TemporaryDirectory(prefix="pi-csv-score-") as task_dir:
        try:
            process = subprocess.run(
                [sys.executable, "-I", "-c", WORKER, str(candidate)],
                input=json.dumps({"text": item["input"]}, ensure_ascii=False),
                text=True,
                capture_output=True,
                cwd=task_dir,
                env={key: value for key, value in os.environ.items() if key in {'PATH', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP'}},
                timeout=timeout,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return {**result, "error": f"Execution exceeded {timeout:g} seconds"}
    if process.returncode != 0:
        return {**result, "error": f"Worker exited {process.returncode}", "stderr": process.stderr[:2000]}
    try:
        response = json.loads(process.stdout)
    except json.JSONDecodeError:
        return {**result, "error": "Worker did not return valid JSON", "stdout": process.stdout[:2000], "stderr": process.stderr[:2000]}
    if not response["ok"]:
        return {**result, "error": response["error"], "captured_output": response.get("captured_output", "")}
    result["actual_output"] = response["value"]
    if item["check"] == "text":
        result["passed"] = True
        return result
    try:
        rows = list(csv.reader(io.StringIO(response["value"], newline=""), strict=True))
    except csv.Error as error:
        return {**result, "error": f"Invalid CSV: {error}"}
    if item["check"] == "header":
        result["expected_header"] = HEADER
        result["actual_header"] = rows[0] if rows else None
        result["passed"] = bool(rows) and rows[0] == HEADER
    else:
        expected = [HEADER, *item["expected_rows"]]
        result["expected_rows"] = expected
        result["actual_rows"] = rows
        result["passed"] = rows == expected
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path, help="Python file defining clean_csv(text: str) -> str")
    parser.add_argument("--output", type=Path, help="Also save JSON report to this file")
    parser.add_argument("--timeout", type=float, default=5.0, help="Seconds allowed for each independent assertion")
    args = parser.parse_args()
    candidate = args.candidate.resolve()
    cases = test_cases()
    if candidate.is_file():
        results = [run_case(candidate, item, args.timeout) for item in cases]
        source_hash = hashlib.sha256(candidate.read_bytes()).hexdigest()
    else:
        results = [{"id": item["id"], "constraint": item["constraint"], "passed": False, "error": "Candidate file does not exist"} for item in cases]
        source_hash = None
    passed = sum(item["passed"] for item in results)
    report = {
        "task_id": "t1-order-csv-cleaning",
        "candidate": str(candidate),
        "candidate_sha256": source_hash,
        "total": len(results),
        "passed": passed,
        "failed": len(results) - passed,
        "success": passed == len(results),
        "results": results,
    }
    encoded = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded, encoding="utf-8")
    sys.stdout.write(encoded)
    return 0 if report["success"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
