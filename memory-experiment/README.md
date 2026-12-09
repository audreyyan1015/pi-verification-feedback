# 验证反馈驱动的编程智能体自我纠错

主项目为 Pi v1.6.0，提交 `faac585884ae2c013a6b1400f3e9e77f10b34bac`。改造 `submit_code` 的验收流程：保存程序后执行公开样例，失败反馈进入 Pi 的下一轮模型请求，模型修改后再次提交。

## 已完成的三组实验

| 组别 | 初始代码 | 验证与后续行动 | 独立评分 |
|---|---|---|---:|
| 正常 | 真实模型生成的正确代码 | 原提交方式，保存即结束 | 18/18 |
| 故障 | 真实模型生成的错误代码 | 原提交方式，保存即结束 | 15/18 |
| 修复 | 与故障组同一份代码 | 验证失败后自动调用模型 1 次，再次提交通过 | 18/18 |

初始回复来自已保存的真实 API 输出，三组运行时固定重放。修复组后续回复为新 API 调用，使用 `gpt-4.1-mini-2025-04-14`、温度 0。故障与修复组输入和首回复的哈希相同，详见 `evidence/verification-run01/protocol.json`。本次三组使用原始 Pi agent-loop.ts，源码 SHA-256 为 `a2c7dc92644bae8655a263e1f5b6ecca6a0d3057002f978e709ed27ec8dd5a92`。

任务要求：清洗订单 CSV，保留文本订单号、重复订单最后一条记录，按最后出现位置排序；空金额变为 NA，0 仍是 0，其他金额保持原文；正确处理 CSV 特殊字符和输出列。故障程序保留了最后内容，却沿用首次位置，因此输入 A,B,A,C 错误输出 A,B,C。验证器返回实际 A,B,C 与预期 B,A,C，模型随后改为按最后索引排序。

## 三类故障与反馈方式对照

在原三组实验基础上，新增三类错误 × 三种处理方式 × 三次重复，共 27 组流程。顺序错误取自真实模型输出；前导零丢失和零金额误判为空来自正确程序中的单处受控变异。每类的首次代码固定，两个反馈组具有相同的检查和修正机会。

| 错误类型 | 直接结束 | 笼统失败 | 具体反例 |
|---|---:|---:|---:|
| 顺序错误 | 0/3 | 0/3 | 3/3 |
| 前导零丢失 | 0/3 | 3/3 | 3/3 |
| 零金额误判为空 | 0/3 | 3/3 | 3/3 |
| 合计 | 0/9 | 6/9 | 9/9 |

表内为通过全部 18 项检查的次数。新增 18 次真实模型调用，两个反馈组各 9 次；每次产生一次修正提交。顺序错误在笼统反馈后三次均保留原执行逻辑，具体反例则三次都修复成功。其他两类错误在两种反馈下都修复成功。三次重复用于观察同一任务、固定错误和温度 0 条件下的一致性。

`补充实验方案.md` 记录运行前的对照设计；`补充实验结果.md` 和 `补充实验逐次结果.csv` 列出全部运行。`evidence/ablation-run01` 保存原始请求、回复、代码、评分与差异。

## 无 API 的提交核验与新条件验证

在本目录运行 `python3 self_check.py`（Windows 可用 `python self_check.py`）。脚本重新评分正常、故障、修复三份已保存代码，并按订单 A、B、C、更新后的 B 的顺序输入四条记录；默认只输出 JSON，不覆盖原实验记录。需要保存时使用 `--output evidence/self-check-new.json`，已有文件不会被覆盖。该入口不要求安装 Pi、Node.js 或模型密钥，也不代替完整 Pi 回归。

2026 年 12 月 9 日的辅助复核保存在 `evidence/review-20261209.json`：正常 18/18、故障 15/18、修复 18/18。新输入下，故障程序输出订单 A、B、C，修复程序输出 A、C、B；两者都保留 B 最后一条记录中的客户名“new”和金额 4，但只有修复程序将 B 排到最后。记录包含本次实际环境和源码哈希；它是辅助核验，不是本人演示的录屏，也未重跑 TypeScript。个人完成情况及 20/20 自评由本人确认，见报告末页。

## 运行入口

完整 Pi 实验需要 Python 3.10+、Node.js 22.19+、npm、Git，并需联网准备依赖。在解压后的 `memory-experiment` 目录运行：

```bash
python3 setup.py
python3 run.py
```

`setup.py` 获取并核对固定 Pi 版本，安装锁定依赖，还原该发布版本的模型目录。Pi 位于同级 `pi` 目录。无参 `run.py` 运行离线检查：34 项通过，实时 API 实验默认跳过。其中验证工具 16 项、故障夹具 5 项、两个实验入口各 1 项、前期压缩机制 11 项。两项实时实验默认跳过。另有 40 项官方 agent-loop 测试全部通过。

把 API 项目密钥放在 `PI_EXPERIMENT_API_KEY` 环境变量中，使用已提供的无密钥配置：

```bash
python3 run.py --verify model-config.json --output evidence/verification-new
```

该命令运行正常、故障、修复三组；仅修复组的后续请求使用 API。最多 2 次实时请求、2 次提交。每次使用新的输出目录。一次验证的 Python 执行限时 3 秒，API 单次限时 120 秒。发生模型调用或执行错误时，先查看 status.json 和 calls.json。

运行补充实验时，使用新的输出目录：

```bash
python3 run.py --ablate model-config.json --output evidence/ablation-new
```

该命令运行 27 组流程，最多新增 36 次模型调用；本次保存的实验实际调用 18 次。首份代码固定重放，反馈后的修正通过 API 生成。每组最多两次提交，已有输出目录不能重复使用，失败结果保留在汇总中。

核验已保存的补充实验、重新生成逐次表格和代码差异，无需密钥：

```bash
python3 analyze_ablation.py
```

只查看和重新评分已保存结果，无需模型密钥：

```bash
python3 score.py evidence/verification-run01/normal/solution.py
python3 score.py evidence/verification-run01/fault/solution.py
python3 score.py evidence/verification-run01/fixed/solution.py
```

故障评分命令返回退出码 1，并列出 3 项失败。这是要复现的结果。

## 文件入口

| 路径 | 内容 |
|---|---|
| `verification-gate.ts` | 提交工具、公开验证、反馈和最多两次提交的控制 |
| `verification-gate.test.ts` | 16 项回归检查，含真实 Pi 循环验证 |
| `verification-flow.test.ts` | 三组集成实验，区分回复重放和真实 API 请求 |
| `ablation-cases.ts`、`ablation-cases.test.ts` | 三类错误、变异来源及 5 项夹具检查 |
| `ablation-flow.test.ts` | 27 组对照、真实续接与结果汇总 |
| `evidence/ablation-run01/summary.json`、`results.json` | 按类型汇总与 27 组原始记录 |
| `analyze_ablation.py` | 无 API 的证据核验、逐次表格和代码差异生成 |
| `snapshots/verification-gate-v1.ts` | 原三组实验使用的提交工具版本 |
| `score.py` | 18 项外部任务检查；每类仅将选定的一个公开用例放入反馈 |
| `evidence/verification-run01/status.json` | 三组结果、相同输入与首回复的核验 |
| `evidence/verification-run01/fixed/02-live-request.json` | 模型实际收到的失败反馈 |
| `evidence/verification-run01/fixed/submission-01`、`submission-02` | 修改前后代码及每次验证 |
| `evidence/verification-run01/*/events.json` | Pi 运行事件与工具反馈 |
| `evidence/verification-upstream-tests.json` | 40 项官方循环测试结果 |
| `个人演示与代码导航.md` | 约 4 分钟演示、新条件命令、个人自评 |
| `patches/verification-gate.patch` | 新提交工具的完整补丁，解压后源码已包含此改造 |

原三组实验使用一个公开顺序用例；补充实验为每类错误分别配置一个公开用例。最终任务是否完成由独立 18 项检查决定。回归测试还构造了“公开顺序用例通过、订单前导零损坏”的反例，验证这两个结论分别记录。

## 前期实验

`实验记录.md`、`前期压缩实验说明.md`、`evidence/run-01` 至 `run-03` 保留压缩实验的完整结果：原版压缩组三次均通过，未复现压缩遗忘。`evidence/recovery-run02-normal` 是随后人工提供单个反例的实际修复。主实验 `verification-run01` 将检查和反馈接入了自动执行流程。

前期入口仍可使用：`--live model-config.json` 运行压缩对照，`--recover model-config.json` 运行手动反例续接。它们与本次 `--verify` 的提交验证实验分别记录。

`vendor/` 保留 Pi 官方发布归档和 MIT 许可证；`judge/` 为评分器自检材料。API 认证通过环境变量读取，提交包不保存密钥。
