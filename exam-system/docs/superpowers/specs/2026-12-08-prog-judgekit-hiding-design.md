# 编程题测试程序隐藏 + judgekit 结构化判题结果 设计文档

日期：2026-12-08
状态：已与用户逐节确认

## 1. 背景与问题

编程题页（`renderProg`，考试/练习两种模式）的【题解信息】栏当前对**所有登录用户**下发完整题目：

- `test_program`（测试程序源码）直接展示在页面里。其中 72 题的测试程序用代码计算期望输出
  （expect_value），计算过程即题目答案，考生可据此作弊；
- 双击「测试程序源码」标题还会切换显示 `reference_code`（参考代码 = 答案本体，prog.js:268-278）。

同时，判题结果目前只有纯文本 dump：tester 把每个 case 的输入/输出写到 **/tmp 固定文件名**
（如 `/tmp/gesp_test_in.txt`），下一个 case 直接覆盖，判题中间文件天然留不下来，
无法向考生展示 per-case 明细与文件下载。

## 2. 需求（用户已确认的口径）

| 决策点 | 结论 |
|---|---|
| 详细结果可见时机 | **每次提交判题结束立即可见**（含考试进行中），per-case 明细 + 三文件下载链接 |
| 普通用户隐藏范围 | 只隐藏 **test_program 与 reference_code 两份代码**；题解文字（solution）保留可见 |
| 管理员 | 一切照旧全量可见 |
| 适用模式 | 考试模式与练习模式**统一**隐藏（都走 `renderProg`，一处改动） |
| 实现路线 | **方案一：judgekit 标准判题套件 + 176 题一次性批量迁移**（用户选定） |

已知并接受的风险：期望输出对考试中每次提交立即可见，存在"反复试错逼近答案"的神谕效应
（现状判题日志本就把失败 case 的期望值打印出来，本设计未放大该口子，用户明确选择保持即时可见）。

## 3. 现状事实（调研结论）

- 全库 82 套试卷、**176 道编程题全部带 test_program**，风格高度同质：
  - 家族 A：103 个 `string runProgram` 模板型（trim 后精确比对，stdout 打 ✅/❌ 表格）；
  - 家族 B：42 个 `bool check` 型；
  - 杂型：31 个。
- `judge.js`：串行判题（MAX_CONCURRENCY=1，原因正是 tester 写 /tmp 固定名会互踩）；
  工作目录 `data/judge_tmp/sub_*`，保留最近 20 个；status 由 tester 退出码决定
  （0=ALL_PASS，非 0=PARTIAL_PASS，另有 COMPILE_ERROR/TESTER_BUILD_ERROR/RUNTIME_ERROR）；
  返回 `logs`（各步 stdout/stderr）已在前端「判题日志」面板展示。
- 历史快照页（`/exam/:id/history/:hid`）对所有登录用户显示 reference_code，为既有有意设计，
  属交卷后场景，**本次不改**。
- `verify_bank.js` 的验收方式 = 编译 tester → 以参考代码当考生程序运行 → 期望全过，
  天然可作为迁移回归门禁。

## 4. 总体架构

```
测试程序(test.cpp) ── #include "judgekit.h" ──> 每 case 落盘 in/out/exp 三文件 + result.json
        │                                              │
judge.js：写 judgekit.h 进工作目录、注入 JUDGE_CASE_DIR   │ 跑完读回
        ▼                                              ▼
prog_submissions 新列 cases_json（每 case 通过与否 + 三文件内容内嵌，文本、带大小帽）
        ▼                                              ▼
/api/judge 响应带 cases 数组               /api/submissions/:sid/case/:i/{in|out|exp} 下载路由
```

## 5. judgekit.h（新增）

权威副本放 `src/judge/judgekit.h`；header-only，**C++14 兼容**（判题编译用 `-std=c++14`）。
judge.js 每次判题把它写入工作目录，测试程序源码里只写 `#include "judgekit.h"`，
保持试卷 JSON 自包含、不依赖仓库路径。

API（与家族 A 现有签名对齐，迁移面最小；全部在 `namespace jk` 内，不与测试程序本地符号冲突）：

- `jk::trim(s)` → 与现有家族 A 相同的去首尾空白。
- `jk::runStudent(progPath, input)` → 运行考生程序返回**原始输出**（stdout+stderr）；同时把本 case 的
  输入、实际输出写入 `$JUDGE_CASE_DIR/case_NN_in.txt` / `case_NN_out.txt`（NN 为自增 case 序号，
  每 case 独立文件名，消灭 /tmp 固定名互踩；未来可解除串行限制，本次不改 MAX_CONCURRENCY）。
- `jk::verdict(expected, passed)` → 为 `runStudent` 刚跑的当前 case 写 `case_NN_exp.txt` 并记录判定
  （kit 托管运行的题目用这条）。
- `jk::record(input, actual, expected, passed)` → 自动编号新 case、一次写齐三文件并记录
  （测试程序自己运行考生程序的（如家族 B 的 `bool check` 型）用这条）。
- `jk::finish()` → 写 `$JUDGE_CASE_DIR/result.json`
  （`{"cases":[{"i":1,"pass":true},...],"passed":N,"total":M}`）、
  打印 `[judgekit] N/M passed` 汇总行到 stdout、**保持现有退出码语义**（全过=0，否则非 0）。

回退：环境变量 `JUDGE_CASE_DIR` 未设置时（如 `verify_bank.js` 手工运行 tester），
在当前工作目录建 `cases/` 子目录落盘——测试程序脱离判题器仍可独立运行。

**比较逻辑留在各测试程序原地**（trim 精确匹配 / 逐 token 等各家语义不变），
kit 只负责运行、落盘、汇总——迁移不得改变任何判题结论。

## 6. judge.js 改动

1. spawn tester 前：把 `judgekit.h` 写入 workDir；注入环境变量 `JUDGE_CASE_DIR=<workDir>/cases`。
2. tester 结束后：若 `<workDir>/cases/result.json` 存在且合法，读回每个 case 的三个文件内容，
   组装 `cases: [{i, pass, input, actual, expected}]`。
3. **文件内容内嵌进 DB**：`prog_submissions` 新增 `cases_json TEXT` 列（schema v6，
   `db.js` 幂等迁移）。测试输入均为 KB 级文本，内嵌后历史提交结果永久可看、
   下载链接永不过期，无需磁盘归档与保留策略。大小帽：单字段 256KB 截断（存截断标记），
   单提交 cases_json 总量 8MB 封顶。
4. **文本回退**：result.json 缺失/损坏 → 维持现有纯文本路径（status 仍由退出码决定），
   cases 为 null。既是迁移期保险，也兼容未来手写的不带 kit 的测试程序。
5. 工作目录清理沿用 `MAX_KEPT_WORKDIRS=20`，不变（case 内容已进 DB）。
6. `/api/judge` 响应体新增 `cases` 数组（原 status/detail/logs/reason 字段不变）。

## 7. 权限下发（服务端 strip）

- `pages.js` `renderProg`：`req.user.role !== 'admin'` 时深拷贝题目后
  `delete answer.test_program`、`delete answer.reference_code`；`solution` 保留；
  `canSeeSolution` 维持 true（【题解信息】tab 仍在，供看题解文字）。
- `prog.ejs`：测试程序代码框对普通用户显示占位说明「测试程序源码对普通用户隐藏」
  （不渲染纯空白框）；管理员照旧全量显示 + 复制按钮。
- `prog.js`：`refCode` 为空（普通用户）时**不注册**双击切换监听，
  杜绝切出「（本题无参考代码）」的误导态。
- 其余下发路径不改：`/api/exams/:id/detail` 仅 admin；考试页/复习页已走 `stripExamForRole`。

## 8. 下载路由（api.js）

`GET /api/submissions/:sid/case/:i/:kind`，`kind ∈ {in, out, exp}`：

- 登录即可访问（与现行"考试/错题数据全局共享、不按用户隔离"口径一致）；
- 从 `prog_submissions.cases_json` 取对应内容，响应 `text/plain; charset=utf-8` +
  `Content-Disposition: attachment; filename="case_NN_in.txt"`（NN 两位补零）；
- 提交不存在 / case 序号越界 / kind 非法 / 老提交 cases_json 为 NULL → 404；
- 内容曾被截断 → 返回已存部分（截断标记随文本可见）。

## 9. 前端结果面板（prog.js / prog.ejs）

- `showResult` 新增 per-case 表格：**# | 状态 ✅/❌ | 输入 | 我的输出 | 期望输出**，
  后三列各为一个下载链接（指向第 8 节路由，文件名如 `case_03_in.txt`）。
- 表格上方保留总体判定（status + reason）；`cases` 为 null（编译错误、回退文本模式）时
  维持现有纯文本展示。
- 「提交记录」tab：新增 `GET /api/submissions/:sid` 小接口（登录可见，返回该提交的
  status/reason/cases），历史提交展开时渲染同款表格；老提交无 cases_json 保持文本。
- 「判题日志」面板（logs）原样保留。

## 10. 批量迁移（176 题）

- **家族 A（103 个）**：codemod 脚本（**保守策略：只加不改**）——加 `#include "judgekit.h"`；
  本地 `runProgram` 函数体整体替换为 `return jk::trim(jk::runStudent(progPath, input));` 薄壳
  （签名不动，调用点零改动）；主循环比较语句 `if (actual == EXPR) {` 改写为
  `bool jk_ok = (actual == EXPR); jk::verdict(EXPR, jk_ok); if (jk_ok) {`（比较语义原样保留）；
  `main` 末尾加 `jk::finish();`（不改原 return 语句，退出码语义由原程序保持）。
  每步替换计数必须 ==1，否则该文件不动、落入人工清单。
- **家族 B（42 个）**：同思路第二个 codemod。
- **杂型（31 个）**：agent 辅助逐个改（换 include、包一层落盘调用），改一个验一个。
- **门禁 1**：`verify_bank.js` 全量回归 **176/176 OK**（验证 kit 编译、tester 运行、
  参考代码全过三件事）。
- **门禁 2**：迁移校验脚本——每题断言 result.json 存在、case 总数与迁移前一致、三文件非空。
- **门禁 3**：判题结论 A/B 对照——迁移前后对代表性题目分别以
  参考代码（→ALL_PASS）、故意错代码（→PARTIAL_PASS）、语法坏代码（→COMPILE_ERROR）
  跑判题，status 必须逐一相同。
- skill 模板同步：`convert-exam-to-fill` 与 `gesp-mock-exam` 的测试程序模板改为 kit 写法，
  新题不再产生旧风格。

## 11. 错误处理汇总

| 场景 | 行为 |
|---|---|
| result.json 缺失/损坏 | 回退纯文本模式（现行行为），cases=null |
| 某 case 文件缺失 | 该 case 对应内容为 null，前端显示「—」，下载路由 404 |
| 内容超 256KB/总量超 8MB | 截断存标记；下载返回已存部分 |
| 老提交（cases_json NULL） | 提交记录保持文本展示；下载路由 404 |
| tester 编译失败（TESTER_BUILD_ERROR） | 现行行为不变（提示修题库） |

## 12. 测试策略

新增 `npm test` 用例：

1. kit fixture 卷判题后：status=ALL_PASS、cases 数组完整、cases_json 落库；
2. 下载路由：三 kind 各返回正确内容与文件名；越界/非法 kind/老提交 404；
3. 角色剥离：普通用户 GET 编程题页，HTML 不含 test_program 与 reference_code 片段、
   solution 文字在、占位说明在；admin 全量可见；考试模式与练习模式断言一致；
4. 回退：不带 kit 的测试程序（无 result.json）判题仍得正确 status、cases=null；
5. 截断：构造超大期望输出，断言截断标记与下载行为。

回归：`verify_bank.js` 全量、`npm test` 全套、隔离应用副本 E2E
（普通用户提交→看明细下载→管理员视角对照）。

## 13. 上线顺序

1. schema v6 + judge.js + judgekit.h + pages/api/prog.js/ejs 改造（含新测试）；
2. 全量迁移 176 题（codemod × 2 家族 + agent 杂型），过三道门禁；
3. skill 模板同步更新；
4. better-sqlite3 在线备份生产 DB → 重启 8730 → 生产复核
   （普通用户/管理员两视角实测 + 加载 82 套失败 0 + npm test 基线）。

## 14. 范围外（明确不做）

- 历史快照页（history_snapshot.ejs）显示 reference_code 的既有设计不改；
- MAX_CONCURRENCY 串行判题不改（kit 已消除互踩根因，并行化留作后续独立优化）;
- 判题 C++ 标准（-std=c++14）不改；
- 考试数据按用户隔离不在本次范围。
