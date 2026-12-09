import { readFileSync } from "node:fs";

export interface AblationCase {
	id: "order" | "leading_zero" | "empty_zero";
	label: string;
	provenance: "observed_model_failure" | "injected";
	code: string;
	publicCase: { id: string; input: string; expectedOutput: string };
	sourcePath: string;
	mutationDescription: string;
}

export const correctSeedSourcePath = "evidence/run-01/normal/solution.py";
export const correctSeedCode = readFileSync(
	new URL(correctSeedSourcePath, import.meta.url),
	"utf8",
);
const observedFailureSourcePath = "evidence/run-02/normal/solution.py";

function replaceOnce(source: string, before: string, after: string): string {
	if (source.split(before).length !== 2) {
		throw new Error(
			"The recorded source no longer contains exactly one mutation target",
		);
	}
	return source.replace(before, after);
}

/** Two injected defects extend the actual observed failure; their provenance stays explicit. */
export const cases: readonly AblationCase[] = [
	{
		id: "order",
		label: "重复订单保留了首次位置",
		provenance: "observed_model_failure",
		code: readFileSync(
			new URL(observedFailureSourcePath, import.meta.url),
			"utf8",
		),
		publicCase: {
			id: "last_position_order",
			input: "order_id,customer,amount_cent\nA,old,1\nB,b,2\nA,new,3\nC,c,4\n",
			expectedOutput: "order_id,customer,amount_cent\nB,b,2\nA,new,3\nC,c,4\n",
		},
		sourcePath: observedFailureSourcePath,
		mutationDescription:
			"未注入错误；逐字使用第 2 轮完整历史组实际生成的失败程序。",
	},
	{
		id: "leading_zero",
		label: "订单编号丢失前导零",
		provenance: "injected",
		code: replaceOnce(
			correctSeedCode,
			"writer.writerow([oid, customer, amount_cent_clean])",
			"writer.writerow([str(int(oid)) if oid.isdigit() else oid, customer, amount_cent_clean])",
		),
		publicCase: {
			id: "leading_zero",
			input: "order_id,customer,amount_cent\n00073,A,12\n",
			expectedOutput: "order_id,customer,amount_cent\n00073,A,12\n",
		},
		sourcePath: correctSeedSourcePath,
		mutationDescription:
			"受控注入：仅修改输出记录语句，将纯数字订单号先转整数再转文本，删除其前导零。其余代码保持正确种子原文。",
	},
	{
		id: "empty_zero",
		label: "零金额被当作空金额",
		provenance: "injected",
		code: replaceOnce(
			correctSeedCode,
			"if amount_cent.strip() == '':",
			"if amount_cent.strip() in ('', '0'):",
		),
		publicCase: {
			id: "zero_amount",
			input: "order_id,customer,amount_cent\nA,a,0\n",
			expectedOutput: "order_id,customer,amount_cent\nA,a,0\n",
		},
		sourcePath: correctSeedSourcePath,
		mutationDescription:
			"受控注入：仅修改空金额判定条件，将文本 0 也送入 NA 分支。其余代码保持正确种子原文。",
	},
];
