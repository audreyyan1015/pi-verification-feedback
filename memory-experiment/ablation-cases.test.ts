import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "../pi/node_modules/vitest/dist/index.js";
import { cases, correctSeedCode } from "./ablation-cases.ts";

const scorer = fileURLToPath(new URL("./score.py", import.meta.url));
const cleanEnvironment = { PATH: process.env.PATH, LANG: "C.UTF-8" };

function score(code: string): {
	passed: number;
	total: number;
	results: { id: string; passed: boolean }[];
} {
	const directory = mkdtempSync(join(tmpdir(), "pi-ablation-fixture-"));
	try {
		const candidate = join(directory, "candidate.py");
		writeFileSync(candidate, code);
		const process = spawnSync("python3", [scorer, candidate], {
			cwd: directory,
			encoding: "utf8",
			timeout: 15000,
			env: cleanEnvironment,
		});
		expect(process.error).toBeUndefined();
		expect([0, 1]).toContain(process.status);
		return JSON.parse(process.stdout);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

it("retains a real correct seed that passes the independent eighteen checks", () => {
	const report = score(correctSeedCode);
	expect(report.total).toBe(18);
	expect(report.passed).toBe(18);
});

const expectedFailures: Record<string, string[]> = {
	order: [
		"last_position_order",
		"duplicate_empty_amount",
		"all_latest_positions",
	],
	leading_zero: [
		"leading_zero",
		"distinct_text_ids",
		"extra_reordered_columns",
	],
	empty_zero: ["zero_amount", "duplicate_empty_amount"],
};

for (const fixture of cases) {
	it(`reproduces only the declared failures for ${fixture.id}`, () => {
		const report = score(fixture.code);
		expect(report.total).toBe(18);
		const failed = report.results
			.filter((item) => !item.passed)
			.map((item) => item.id);
		expect(failed).toEqual(expectedFailures[fixture.id]);
		expect(failed).toContain(fixture.publicCase.id);
		expect(report.passed).toBe(18 - expectedFailures[fixture.id].length);
	});
}

it("matches every public counterexample to the independently defined scorer case", () => {
	const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("score", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps({case["id"]: {"id": case["id"], "input": case["input"],
    "expectedOutput": module.make_csv(case["expected_rows"])} for case in module.test_cases()}, ensure_ascii=False))
`;
	const result = spawnSync("python3", ["-I", "-c", script, scorer], {
		encoding: "utf8",
		timeout: 5000,
		env: cleanEnvironment,
	});
	expect(result.error).toBeUndefined();
	expect(result.status).toBe(0);
	const canonical = JSON.parse(result.stdout);
	for (const fixture of cases)
		expect(fixture.publicCase).toEqual(canonical[fixture.publicCase.id]);
});
