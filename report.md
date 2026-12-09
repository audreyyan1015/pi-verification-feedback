# 验证反馈驱动的编程智能体自我纠错

基于 Pi 的代码分析与对照实验


## 代码与实验材料

公开仓库：[pi-verification-feedback](https://github.com/audreyyan1015/pi-verification-feedback)。本文代码与证据固定于提交 [3060f49](https://github.com/audreyyan1015/pi-verification-feedback/tree/3060f4960cb0b4effeb6b3a0712178abd35ec3b6)，重跑说明见 [实验 README](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/README.md)。

公开副本仅规范化日志中的机器路径；程序、模型输入与回复、断言和分数保留不变，变更记录见 [公开材料清单](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/PUBLICATION_MANIFEST.json)。

## 摘要

编程智能体生成的程序即使能够成功保存和运行，也可能违反任务要求。当系统在提交代码后直接结束时，后续测试发现的错误无法参与本轮修正。本文以开源智能体框架 Pi 为对象，研究执行验证反馈接入提交阶段后的修复效果。首先，沿官方测试追踪参数校验、工具执行、结果写入和循环终止路径，定位一例订单清洗程序的顺序错误；随后，在提交工具中加入可执行检查，将失败输入、实际输出和预期输出送入后续模型请求，并设置一次修正机会。正常、故障、修复三组实验分别通过 18、15、18 项任务检查。在三个固定故障上进一步开展三种处理方式、各三次重复的 27 次流程运行，直接结束、笼统失败通知和具体反例条件下，通过全部检查的次数分别为 0/9、6/9 和 9/9。差异集中在顺序故障：笼统反馈后的三份代码均保留原有执行逻辑，具体反例后的三份代码均修改顺序规则并通过检查。结果表明，在本案例相同修正预算下，具体输出差异改善了顺序故障的修复结果。本文同时结合其他智能体系统的反馈接入方式，分析验证内容与循环控制之间的关系。

**关键词**：编程智能体；执行反馈；代码修复；工具调用；Pi

## 1 引言

编程智能体通过模型生成代码，并借助工具完成文件写入、程序执行和结果检查。上述动作承担不同职责：文件写入确认源码已保存，程序执行产生实际输出，测试比较才判断输出是否满足要求。如果系统把写入成功作为结束条件，任务层面的错误便可能留在最终产物中。因而，代码修复既取决于模型能否生成有效修改，也取决于系统能否在结束前发现错误，并把错误交给模型。

基于反馈的迭代改进已形成多种研究路径。Self-Refine 使用模型生成的反馈指导后续修改；Reflexion 将任务反馈转化为语言形式的反思，并用于后续尝试 [1–2]。这些工作表明，反馈可以参与生成过程。落实到具体智能体系统时，还需要说明反馈从何处产生、如何进入模型上下文，以及系统何时允许继续执行。

本文选择订单 CSV 清洗任务，从一次真实生成的顺序错误出发，研究两个问题：第一，将测试与反馈接入提交工具，能否使原先结束的错误提交进入修正流程；第二，在初始代码和修正次数相同的条件下，提供具体反例相较于仅通知失败，会产生怎样的代码变化与检查结果。围绕这两个问题，本文完成 Pi 执行路径分析、提交验证工具实现，以及正常、故障、修复和反馈条件对照实验，形成从输入、工具结果到最终程序的可复核记录。


## 2 任务定义与故障分析

### 2.1 订单清洗任务

任务要求生成 Python 函数 `clean_csv(text: str) -> str`，读取并清洗 CSV 文本。CSV 是用逗号分隔各列的文本表格；本任务输出订单编号、客户和金额三列，处理要求见表 1。

表 1 订单清洗任务要求

| 处理对象 | 要求 |
|---|---|
| 订单编号 | 按文本处理，保留 00073 的前导零，并区分 0012 与 12 |
| 重复订单 | 保留每个订单最后一条记录，按各订单最后出现的位置输出 |
| 金额 | 空白金额转为 NA，金额 0 仍为 0，其他金额保持原文 |
| CSV 格式 | 保持中文、引号、逗号和换行等内容；只有表头时仍输出表头 |

重复订单的处理同时涉及内容和位置。依次读入 A/old/1、B/b/2、A/new/3、C/c/4 后，应删除早先的 A，输出 B/b/2、A/new/3、C/c/4，即保留 A 的新内容并将其放到 B 之后。

### 2.2 真实故障及首个状态偏差

一次真实模型调用生成的[故障程序](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01/fault/solution.py)使用字典 `order_map` 保存内容，使用列表 `order_pos` 保存输出顺序。其关键代码如下：

```python
if order_id not in order_map:
    order_pos.append(order_id)
order_map[order_id] = filtered_row
```

前两行只在首次遇到订单时更新顺序列表，第三行则在每次读入时更新内容。由此，重复订单能够覆盖旧内容，但不能更新输出位置。表 2 展示了这一错误如何随输入累积。

表 2 故障程序的状态变化

| 读入记录 | 字典变化 | 顺序列表 |
|---|---|---|
| A/old/1 | 保存 A 的旧内容 | A |
| B/b/2 | 增加 B | A、B |
| A/new/3 | 用新内容覆盖 A | A、B，仍保留旧位置 |
| C/c/4 | 增加 C | A、B、C |

首个偏差出现在第三条记录：A 的内容更新，位置却未变。按列表读取字典后，内容正确而 A、B 位置错误。正常程序先删除重复编号的旧位置，再追加到末尾，故此处将 A、B 更新为 B、A，最终输出 B、A、C。

### 2.3 代码错误与流程结束的关系

原实验配置的 `submit_code` 工具只将源码写入文件，随后返回保存成功和结束标记。该工具被执行，并不意味着其中保存的 `clean_csv` 函数也已执行。最终评分器在流程结束后运行代码，发现三个涉及最后出现位置的检查失败，得分为 15/18。

因此，顺序规则导致错误输出，检查前结束则使错误无法反馈给模型。本文在完整源码产生后、循环结束前执行检查，让错误进入后续修正流程。


## 3 Pi 执行机制分析

### 3.1 代码基线与入口定位

研究对象为 Pi v1.6.0，提交号为 `faac585`，完整版本信息列于参考文献 [3]。代码研读从贡献说明、包清单、锁文件和测试配置开始，再以官方 `agent-loop.test.ts` 中的 `should handle tool calls and results` 用例作为入口。该用例安排模型调用 echo 工具，检查执行事件、工具结果和消息记录，覆盖一次请求返回到后续循环的最小路径 [4]。

本实验沿用这一执行机制，将工具替换为 `submit_code`。`runAgentLoopContinue` 读取已有任务消息并进入 `runLoop`；模型给出工具名称、参数和调用编号后，系统查找工具并校验参数。入口会拒绝空历史或以助手消息结尾的历史。参数 code 通过字符串校验，只能说明调用结构符合接口要求；其中的 Python 程序是否满足订单规则，仍需要执行验证。

### 3.2 工具调用与反馈传递

表 3 按实际调用顺序列出核心函数。循环实现位于 `packages/agent/src/agent-loop.ts`，参数检查还使用 `packages/ai/src/utils/validation.ts` [3,5]。

表 3 工具请求到后续模型请求的代码路径

| 函数 | 输入与处理 | 输出或异常分支 |
|---|---|---|
| prepareToolCall | 按名称查找工具并检查参数 | 产生可执行调用；工具缺失或参数错误时返回错误结果 |
| executePreparedToolCall | 调用工具的 execute 方法 | 接收反馈和结束标记；执行异常转成错误结果 |
| createToolResultMessage | 将工具返回值转成结果消息 | 保留原 toolCallId，使反馈对应本次提交 |
| shouldTerminateToolBatch 与 runLoop | 汇总结束条件并更新历史 | 写入工具结果；未终止时组织后续请求 |

Pi 将结果封装为 `toolResult` 并加入消息历史。如果循环继续，下一次模型请求就会包含原始要求、上次提交的源码和工具反馈。调用编号使反馈与相应代码保持对应，消息历史则把执行结果带回生成过程。图 1 展示本文改造后复用的循环。

![提交验证与修正的执行过程](https://raw.githubusercontent.com/audreyyan1015/pi-verification-feedback/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/assets/verification-path.png)

图 1 提交验证与修正的执行过程



## 4 基于执行验证的反馈方法

### 4.1 提交阶段验证

本文通过 Pi 的工具接口实现 [verification-gate.ts](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/verification-gate.ts)，保留提交工具名称及 code 参数，并在源码保存后增加 Python 执行检查。工具启动独立 Python 进程，加载保存的模块，调用 `clean_csv`，再将实际输出与预期输出均解析为 CSV 表格并逐行比较。这样可以判断记录内容与顺序，同时避免仅因文本换行符不同而判错。

顺序故障使用第 2 节的四条记录作为公开检查。这里的公开检查指其失败输入与输出可以提供给模型。对故障程序，实际结果为 A/new/3、B/b/2、C/c/4，预期结果为 B/b/2、A/new/3、C/c/4。两份结果保留了相同的新内容，差异位于排列顺序，因此反馈能够直接呈现被违反的任务要求。

### 4.2 反馈内容与终止控制

工具通过 `content` 返回文本反馈，通过 `isError` 标记本次结果失败，通过 `terminate` 参与循环终止判断。失败标记本身不会触发重试。首次检查失败时，工具同时写入错误信息并设置 `terminate: false`，使 Pi 在追加工具结果后继续请求模型；后续生成的源码再由同一个工具接收和检查。

表 4 给出完整控制规则。每次流程最多接受两份代码，即初次提交和一次修正提交。统一提交次数使不同反馈条件具有相同的修改机会；达到上限后停止，也使持续失败的流程具有明确出口。

表 4 提交验证的控制规则

| 条件 | 记录状态 | 后续动作 |
|---|---|---|
| 验证关闭 | saved_unverified | 保存源码后结束，作为原提交方式的对照 |
| 公开检查通过 | verified | 保存检查结果并结束 |
| 首次检查失败 | continue | 返回失败反馈，允许一次修正 |
| 第二次检查仍失败 | budget_exhausted | 保留失败结果并结束 |

具体反馈包括本次输入、实际输出、预期输出和重新提交完整代码的指令。实验中的笼统反馈条件保留失败通知及相同的重新提交指令，去掉输入和输出差异，用于比较反馈信息的作用。两种条件均保留原任务要求和首次代码。语法错误、返回值不是文本、执行超时等情况同样记为检查失败；单次程序执行限时为 3 秒。

### 4.3 过程验证与最终评价

工具中的公开检查决定当前流程是否继续，最终评价由独立运行的 [score.py](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/score.py) 完成。评分器执行 18 项检查，覆盖顺序、订单编号、金额和 CSV 格式；其中一项对应公开样例，另外 17 项不放入修复反馈。单次检查项通过数记为程序评分，以最终程序通过全部 18 项检查作为本实验的成功判据。

这两个判定承担不同作用。例如，顺序样例 A、B、A、C 不含前导零；一个把数字编号错误转成整数的程序也可能通过该样例。因此，公开检查通过只表示程序在该公开样例上的输出符合预期，仍需完整评分检查其他要求。实现为每份代码分别保存源码、验证结果和终止决定，使检查发现、反馈传递和代码变化能够逐一对应。


## 5 实验设计

### 5.1 实验设置与研究问题

实验于 2026 年 11 月 30 日完成，采用 `gpt-4.1-mini-2025-04-14`，温度设为 0，单次输出上限为 4,096 tokens。主实验和补充实验使用同一模型配置、同一订单任务和同一套 18 项最终检查。Pi 核心循环保持固定版本，改动集中于任务提交工具及实验入口。

第一阶段回答研究问题 RQ1：加入提交验证后，原先结束的错误提交是否能够进入修正流程，并改善最终检查结果。第二阶段回答 RQ2：在初始代码、验证用例和修正预算相同的条件下，具体反例与笼统失败通知产生怎样的结果差异。两阶段分别保存结果，主实验新增 1 次真实模型调用，补充实验新增 18 次。

### 5.2 主实验分组与首轮重放

如果每组都重新生成初稿，最终差异会同时受到初稿质量和提交机制影响。因此，三组实验首先重放前期保存的真实模型回复，固定初次代码；之后的 Pi 参数校验、工具执行、文件写入和测试均实际运行。正常组使用已通过检查的回复，故障组和修复组使用同一份失败回复。

表 5 三组主实验的处理条件

| 组别 | 初始程序 | 提交工具行为 |
|---|---|---|
| 正常 | 真实模型生成的正确程序 | 保存后结束 |
| 故障 | 真实模型生成的顺序错误程序 | 保存后结束 |
| 修复 | 与故障组逐字相同 | 检查失败后发送具体反例，允许一次修正 |

故障组与修复组还保留相同的原任务消息和先前文件检查消息，首次提交前的输入一致。修复组收到失败反馈后的第二份代码通过新的 API 请求生成。根据前述机制，预期正常组能够通过检查，故障组保留排序错误，修复组在首次验证失败后得到修改机会。最终结果同时记录检查分数、实际提交次数和新增模型调用次数。

### 5.3 补充故障的构造

为考察不同任务要求下的修复表现，第二阶段保留真实顺序故障，并从正常程序分别修改一处语句，构造前导零丢失与零金额误判两类故障。各类均使用固定初稿，从而使两种反馈条件从相同错误出发。三类故障及公开检查见表 6。

表 6 故障来源及对应检查

| 故障类型 | 来源与错误机制 | 初始评分 | 公开检查 |
|---|---|---:|---|
| 顺序错误 | 真实生成；更新内容后仍使用首次位置 | 15/18 | A、B、A、C 应输出 B、A、C |
| 前导零丢失 | 单处修改；数字编号转为整数后写回文本 | 15/18 | 00073 应保持为 00073 |
| 零金额误判 | 单处修改；把字符串 0 加入空金额分支 | 16/18 | 金额 0 应保持为 0 |

一处错误可影响多项检查，因此三类故障分别造成 3、3、2 项失败。两类受控故障均仅修改所述语句，其余处理沿用正常种子程序；对故障来源及初始评分的检查在修复实验之前完成。


### 5.4 反馈条件与控制变量

每类故障均设置直接结束、笼统失败和具体反例三种条件，见表 7。直接结束组作为保留原错误的参照；两个反馈组都执行同一公开检查，并都允许一次修正，仅改变返回给模型的反馈内容。

表 7 补充实验的反馈条件

| 条件 | 修正机会 | 新增工具反馈 |
|---|---|---|
| 直接结束 | 无 | 保存成功，流程结束 |
| 笼统失败 | 允许一次修正 | 检查未通过，并要求修改后重新提交 |
| 具体反例 | 同样允许一次修正 | 相同指令，加测试输入、实际输出和预期输出 |

直接结束与任一反馈组的差异反映整套验证修正流程的变化，包括检查、失败通知和修改机会。笼统失败与具体反例的对比则固定了修改机会，能够考察输入输出差异信息带来的增量变化。由此，两类比较分别对应流程接入效果与反馈内容效果。执行入口还限制每次流程最多新增两次模型请求；本次各反馈流程均使用一次请求完成修正提交。

为保持比较一致，每次运行都从该故障的固定首份代码和原始任务历史开始，上一次修复不会带入下一次。两类模型请求都保留原任务要求和首次代码。发送前移除额外验证详情字段，使笼统条件的新增工具消息只含失败通知与重新提交指令；具体条件才包含测试输入与输出。验证详情另行保存于本地日志。

每类故障在每种条件下重复三次，共形成 3 类故障 × 3 种条件 × 3 次重复，即 27 次流程运行。三次重复用于观察固定错误、相同配置下的结果一致性。实验单位是一轮提交与修正流程；27 次运行对应同一任务中的三个固定故障。

### 5.5 评价指标与证据记录

本文使用两层指标。第一层为单份程序的检查项通过数，例如 15/18 表示通过 18 项中的 15 项。第二层为每个条件下通过全部检查的运行次数，例如 3/3 表示三次最终程序均通过 18 项。第二层指标用于汇总修复结果，第一层指标用于定位仍然失败的任务要求。

结果汇总保留所有运行。若第二份代码仍未通过公开检查，流程以 `budget_exhausted` 结束，并按失败计入固定分母。除最终评分外，还记录实际提交次数、新增模型调用次数、工具消息、每次验证结果和生成代码，以检查结果差异是否伴随实现逻辑的变化。

代码变化分析比较修正前后的语句，并使用 Python 抽象语法树区分执行结构变化与注释、空白变化。抽象语法树保留程序语法结构而忽略普通注释和排版，因此可用于判断第二份代码是否只做了表面改写。对已改变的顺序处理，再通过具体输入推导其输出，并与实际检查结果核对。

各阶段证据依次回答四个问题：首次输入与代码是否一致，检查发现了什么差异，哪些反馈进入了后续请求，以及最终代码通过了哪些检查。主实验协议、请求与评分存于 [evidence/verification-run01](https://github.com/audreyyan1015/pi-verification-feedback/tree/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01)；27 次运行及逐次汇总存于 [evidence/ablation-run01](https://github.com/audreyyan1015/pi-verification-feedback/tree/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/ablation-run01)。复现入口见附录 A。


## 6 实验结果与分析

### 6.1 主实验结果

表 8 给出三组主实验结果。正常程序通过全部检查，说明原提交方式能够保存正确产物。故障程序以相同方式结束，最终保留三项失败；修复组增加一次模型调用后通过全部检查。

表 8 三组主实验结果

| 观测项 | 正常组 | 故障组 | 修复组 |
|---|---:|---:|---:|
| 实际提交次数 | 1 | 1 | 2 |
| 本阶段新增模型调用 | 0 | 0 | 1 |
| 最终检查项通过数 | 18/18 | 15/18 | 18/18 |

故障组与修复组的第一处流程差异发生在首次保存源码之后：前者终止，后者运行检查并发送反馈。修复模型随后改为记录每个订单最后出现的索引，再按索引排序。对 A、B、A、C，从 0 开始的最后索引为 A=2、B=1、C=3；按索引排序便得到 B、A、C，同时从各订单最后一行读取内容。原有三项失败因此消失，其余 15 项也保持通过。对应[修正代码](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01/fixed/submission-02/code.py)与[修改差异](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01/model-generated-repair.diff)可逐项复查。

### 6.2 不同反馈条件的结果

表 9 中的分子表示最终通过全部 18 项检查的运行次数。27 次流程均已完成；直接结束组没有新模型请求，两个反馈组各产生 9 次真实请求，每次均提交一份修正代码；[逐次结果](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/%E8%A1%A5%E5%85%85%E5%AE%9E%E9%AA%8C%E9%80%90%E6%AC%A1%E7%BB%93%E6%9E%9C.csv)与[汇总记录](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/ablation-run01/summary.json)一并公开。

表 9 三类故障在不同反馈条件下的修复结果

| 故障类型 | 直接结束 | 笼统失败 | 具体反例 |
|---|---:|---:|---:|
| 顺序错误 | 0/3 | 0/3 | 3/3 |
| 前导零丢失 | 0/3 | 3/3 | 3/3 |
| 零金额误判 | 0/3 | 3/3 | 3/3 |
| 合计 | 0/9 | 6/9 | 9/9 |

直接结束组保留初始错误，因而全部未通过完整检查。两个反馈条件的差异集中在顺序错误，其余两类故障在两种反馈下均完成修复。具体反例相较笼统通知多修复的三次，全部来自同一顺序故障的重复运行。

### 6.3 反馈与代码变化的对应关系

顺序故障在笼统反馈后三次均生成第二份代码，但只改变注释和空行，抽象语法树保持不变。决定输出的规则仍是首次记录位置、后续只覆盖内容，因此再次输入 A、B、A、C 后仍得到 A、B、C，评分保持 15/18。再次生成发生了，错误逻辑却没有改变，这是三次修复失败的直接代码原因。

具体反例同时展示输入、实际输出和预期输出：两份输出都保留 A 的新内容，区别仅在 A 与 B 的相对位置。随后三份代码均修改顺序规则，分别采用移动重复编号到末尾、逆序收集后反转、记录最后索引再排序，均得到 B、A、C 并通过全部检查。反馈中可观察的顺序差异，与后续代码中实际发生的顺序规则修改相对应。

另外两类故障在笼统通知下也得到修复：前导零故障恢复了文本编号的保留，零金额故障恢复了仅将空白金额转换为 NA 的判断。这表明本案例中反馈信息的额外作用随故障类型不同而变化，结果差异并非由修改次数不同造成。


## 7 架构比较与讨论

### 7.1 验证反馈的系统接入位置

共同问题是：验证失败如何进入后续请求，并避免过早结束？表 10 比较接入位置、实际检查范围及取舍。Pi 的“保存后结束”是本实验工具配置；改造通过已有接口实现，核心循环保持原版本。

表 10 验证反馈的接入位置与检查范围

| 系统 | 文件与符号（固定版本见文献） | 检查范围与取舍 |
|---|---|---|
| Pi | agent-loop.ts：runLoop；verification-gate.ts：createVerifiedSubmitTool [3] | 实际运行及回归。工具内验证复用反馈循环，检查与提交工具绑定。 |
| OpenClaw | tool-call-outcome.ts：finalizeExecutedToolCall、afterToolCall [6] | 静态对读。后处理统一改写结果，需联查错误与结束标记。 |
| DeepSeek Harness | pipeline.ts、agent.ts：tools/post-execute、agent/turn-stopping [7] | 静态对读。插件分离验证与工具，需联查纠正输入和停止条件。 |
| Claude Code | 历史版本 src/query.ts；Stop hook、TaskCompleted [8–9] | 历史代码及文档对读，未实跑。结束检查面向任务验收，结论限于所引版本和接口。 |

课堂对读切口对应 L6 第 189 页（012/17）的“定位入口和停止”：该页列出《Claude Code 源码深度分析》《Dive into Claude Code》，区分 QueryEngine.ts 会话包装与 query.ts 实际迭代。本文 Stop hook 的具体判断依据文献 [8–9]；其余系统不据静态阅读推断实际运行效果。

### 7.2 回归检查与结果解释

提交工具的 16 项测试覆盖正确提交结束、首次失败继续、第二次失败停止，以及语法错误、超时等分支。另有 5 项故障构造检查确认正确种子与三类错误符合预定条件。完整离线检查为 34 项通过，Pi 官方相关循环测试为 40 项通过，类型与格式检查均通过。回归用例还包含公开顺序样例通过、前导零要求失败的程序，用于核对过程验证与最终评价能够分别记录。

本文将模型生成、程序执行和测试比较连接起来，观察智能体在固定任务中的修复过程。实验结果覆盖一个任务、三个固定故障和一个模型配置；三次重复反映这些条件下的运行一致性。进一步研究可增加独立任务和自然生成故障，并比较不同修正预算下的反馈作用，以考察本次观察是否在更广范围内保持。

## 8 结论

本文以 Pi 为对象，沿官方测试追踪工具执行与结果回传路径，并针对真实订单排序故障实现提交阶段验证。正常、故障、修复三组实验分别通过 18、15、18 项检查，表明错误提交在获得执行反馈和继续修改机会后完成了修复。27 次补充运行中，笼统通知与具体反例分别有 6/9、9/9 次通过全部检查；额外改善集中在顺序故障，并对应可观察的顺序规则修改。该案例说明，执行反馈的内容和循环的继续条件共同影响修复过程，而具体反例的作用需要结合故障类型与实际代码变化分析。


## 参考文献

[1] MADAAN A, TANDON N, GUPTA P, et al. Self-Refine: Iterative Refinement with Self-Feedback[C]//Advances in Neural Information Processing Systems. 2023, 36.

https://proceedings.neurips.cc/paper_files/paper/2023/hash/91edff07232fb1b55a505a9e9f6c0ff3-Abstract-Conference.html

[2] SHINN N, CASSANO F, GOPINATH A, et al. Reflexion: Language Agents with Verbal Reinforcement Learning[C]//Advances in Neural Information Processing Systems. 2023, 36.

https://proceedings.neurips.cc/paper_files/paper/2023/hash/1b44b878bb782e6954cd888628510e90-Abstract-Conference.html

[3] EARENDIL WORKS. Pi v1.6.0: Agent Loop[CP/OL]. 提交 faac585884ae2c013a6b1400f3e9e77f10b34bac[2026-11-30].

https://github.com/earendil-works/pi/blob/faac585884ae2c013a6b1400f3e9e77f10b34bac/packages/agent/src/agent-loop.ts

[4] EARENDIL WORKS. Pi v1.6.0: Agent Loop Tests[CP/OL]. 与文献 [3] 同一提交[2026-11-30].

https://github.com/earendil-works/pi/blob/faac585884ae2c013a6b1400f3e9e77f10b34bac/packages/agent/test/agent-loop.test.ts

[5] EARENDIL WORKS. Pi v1.6.0: Tool Parameter Validation[CP/OL]. 与文献 [3] 同一提交[2026-11-30].

https://github.com/earendil-works/pi/blob/faac585884ae2c013a6b1400f3e9e77f10b34bac/packages/ai/src/utils/validation.ts

[6] OPENCLAW. OpenClaw v2026.11.7: Tool Call Outcome[CP/OL]. 提交 e31bbf056de321127988ec5c1a36ff1b59297de0[2026-11-30].

https://github.com/openclaw/openclaw/blob/e31bbf056de321127988ec5c1a36ff1b59297de0/packages/agent-core/src/tool-call-outcome.ts

[7] DEEPSEEK. DeepSeek Harness dsh-v0.2.3-alpha.2: Tool Pipeline and Agent Loop[CP/OL]. 提交 4b399c39a6d1479cd84ca591b4d7c88e24d38a96[2026-11-30].

https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/core/tools/src/pipeline.ts

https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/core/agent-loop/src/agent.ts

[8] PM-SHAWN. Claude Code v2.1.88 公开历史代码镜像[CP/OL]. 提交 ae56bff1abdb503b2673122e23060c08bafd7bbb[2026-11-30].

https://github.com/PM-Shawn/claude-code-source/blob/ae56bff1abdb503b2673122e23060c08bafd7bbb/src/query.ts

[9] ANTHROPIC. Hooks Reference[EB/OL]. Stop 与 TaskCompleted[2026-11-30].

https://code.claude.com/docs/en/hooks


## 附录 A 复现入口与证据索引

进入 memory-experiment 后运行以下命令。首条仅核验已存代码，无需模型密钥；完整 Pi 实验的依赖和配置见[实验 README](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/README.md)。Windows 可将 python3 换成 python。

```bash
python3 self_check.py
python3 setup.py
python3 run.py
python3 run.py --verify model-config.json --output evidence/verification-new
python3 run.py --ablate model-config.json --output evidence/ablation-new
```

后两条通过环境变量 PI_EXPERIMENT_API_KEY 读取密钥，使用新输出目录。辅助核验见[review-20261209.json](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/review-20261209.json)；记录本次实际环境，未重跑 TypeScript。

表 A1 实验记录索引（均指向固定提交）

| 证据内容 | 文件入口 |
|---|---|
| 复现环境与核验 | [README](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/README.md)；[离线核验脚本](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/self_check.py)；[辅助核验结果](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/review-20261209.json) |
| 主实验与故障定位 | [固定输入协议](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01/protocol.json)；[三组记录](https://github.com/audreyyan1015/pi-verification-feedback/tree/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01)；[首次失败](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01/fixed/submission-01/verifier.json)；[反馈后的请求](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-run01/fixed/02-live-request.json) |
| 改造与回归 | [最小补丁](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/patches/verification-gate.patch)；[验证工具](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/verification-gate.ts)；[回归测试](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/verification-gate.test.ts)；[官方测试记录](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/verification-upstream-tests.json) |
| 反馈对照与个人记录 | [27 组对照](https://github.com/audreyyan1015/pi-verification-feedback/tree/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/ablation-run01)；[实验方案](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/%E8%A1%A5%E5%85%85%E5%AE%9E%E9%AA%8C%E6%96%B9%E6%A1%88.md)；[个人代码导航](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/%E4%B8%AA%E4%BA%BA%E6%BC%94%E7%A4%BA%E4%B8%8E%E4%BB%A3%E7%A0%81%E5%AF%BC%E8%88%AA.md) |

## 附录 B 个人分工、关键取舍与自评

本项目由本人完成代码导航与新条件验证；模型辅助核对要求、定位证据和起草说明，实验模型生成摘要、初稿与修正代码。以下取舍均依据已保存材料。

①修正问题判断：原先预计压缩会丢失约束，但原版压缩组三次均为 18/18，摘要也保留关键要求。因此舍弃“本例已复现压缩遗忘”的判断，转向可复现的顺序错误与验证反馈。证据：[实验记录第 1、4、7 节](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/%E5%AE%9E%E9%AA%8C%E8%AE%B0%E5%BD%95.md)。

②限定改动边界：在已有提交工具接口中接入检查，保留 Pi 核心循环。以首次失败继续、通过结束及预算耗尽停止的测试核对行为；保存成功与任务完成分别记录。证据：[验证工具](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/verification-gate.ts)及[同名测试](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/verification-gate.test.ts)。

③控制比较条件：固定初稿、公开检查和一次修正机会，仅改变反馈内容，并从请求中去掉额外 details 字段。结论限定于同一任务的三个固定故障，27 次运行不视为 27 个独立任务。证据：[补充实验方案](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/%E8%A1%A5%E5%85%85%E5%AE%9E%E9%AA%8C%E6%96%B9%E6%A1%88.md)、[条件一致性核验](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/evidence/ablation-run01/audit.json)。

新测试输入依次包含订单 A、B、C，以及一条更新后的订单 B。重复订单应保留最后一条记录，并按最后出现的位置排序，因此正确顺序为 A、C、B。实际核验中，故障程序仍输出 A、B、C，修复程序输出 A、C、B；两者均将 B 的客户更新为“new”、金额更新为 4，差异在于输出位置。源码定位与命令见[个人演示附件](https://github.com/audreyyan1015/pi-verification-feedback/blob/3060f4960cb0b4effeb6b3a0712178abd35ec3b6/memory-experiment/%E4%B8%AA%E4%BA%BA%E6%BC%94%E7%A4%BA%E4%B8%8E%E4%BB%A3%E7%A0%81%E5%AF%BC%E8%88%AA.md)。

本人已完成代码导航与新条件验证。自评 20/20，确认日期为 2026 年 12 月 9 日。依据：完成代码定位、预测与运行核对，并解释顺序偏差和反馈修复机制。
