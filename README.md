# Pi Verification Feedback

基于 Pi 的智能体系统代码研读与改造：提交验证、反馈驱动修复、对照实验与复现材料。

本项目在 Pi v1.6.0 的工具接口中增加提交验证：保存生成程序后执行公开检查，将失败反馈送入后续模型请求，并限制最多一次修正。Pi 核心循环保持固定版本 `faac585884ae2c013a6b1400f3e9e77f10b34bac`。

## 阅读入口

- [完整报告](report.md)：代码路径、正常与故障实验、改造与回归、架构比较、个人取舍及自评。
- [复现说明](memory-experiment/README.md)：完整环境准备、离线检查和实时 API 实验。
- [最小补丁](memory-experiment/patches/verification-gate.patch)与[回归测试](memory-experiment/verification-gate.test.ts)。
- [主实验](memory-experiment/evidence/verification-run01)与[27 组反馈对照](memory-experiment/evidence/ablation-run01)。
- [个人代码导航与新条件](memory-experiment/个人演示与代码导航.md)。

报告引用的证据固定版本：[3060f49](https://github.com/audreyyan1015/pi-verification-feedback/tree/3060f4960cb0b4effeb6b3a0712178abd35ec3b6)。课程系统上传用 Markdown 与公开报告正文一致，另保留课程所需身份信息。

## 无 API 的快速核验

需要 Python 3.10+；在仓库根目录执行：

```bash
cd memory-experiment
python self_check.py
```

脚本重新评分三份已保存程序，并验证订单 A、B、C、更新后的 B 这一新输入，无需模型密钥或 Node.js。预期结果为正常 18/18、故障 15/18、修复 18/18；新输入下故障程序输出 A、B、C，修复程序输出 A、C、B。此检查不代替完整 Pi 回归。

完整实验需要 Node.js 22.19+、npm、Git，并按复现说明获取依赖。模型密钥仅通过 `PI_EXPERIMENT_API_KEY` 环境变量提供。

## 结果与范围

主实验的首次回复固定重放；修复阶段新增一次真实 API 请求。补充实验为三个固定故障 × 三种反馈方式 × 三次重复，共 27 组流程、18 次新增 API 请求。通过全部检查的次数分别为直接结束 0/9、笼统反馈 6/9、具体反例 9/9。这些结果来自同一任务的三个故障，不代表跨任务通用成功率。

34 项离线测试及 40 项官方循环测试有保存记录。2026 年 12 月 9 日仅重评分保存的程序并执行新输入，未重跑 TypeScript 或实时 API 实验；[辅助核验记录](memory-experiment/evidence/review-20261209.json)明确区分这一范围。

## 公开副本与文件校验

公开报告去掉姓名学号。日志中非必要的绝对机器路径规范化为相对路径；输入、回复、程序源码、断言、分数及对应内容哈希保留不变。具体文件变更与原始/公开哈希见 [PUBLICATION_MANIFEST.json](PUBLICATION_MANIFEST.json)，当前文件哈希见 [SHA256SUMS](SHA256SUMS)。完整原始提交包保留在本地。

`memory-experiment/vendor` 保留 Pi 官方发布包及其 MIT 许可证；仓库未包含 API 密钥、依赖安装目录或完整私人对话。
