# 编程题测试程序隐藏 + judgekit 结构化判题 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 普通用户在编程题页看不到测试程序与参考代码；每次提交后立即展示 per-case 通过明细与「输入/我的输出/期望输出」三文件下载链接；176 道存量测试程序一次性迁移到标准 judgekit。

**Architecture:** 新增 header-only `judgekit.h`（`src/judge/`），测试程序通过 `jk::runStudent/verdict` 或 `jk::record` 把每 case 三文件落盘到 `$JUDGE_CASE_DIR` 并写 `result.json`；judge.js 注入该环境变量、跑完读回并把内容内嵌进 `prog_submissions.cases_json`（schema v6），下载路由直接从 DB 供文件（永不过期）；`renderProg` 服务端剥离两份代码。缺 result.json 自动回退现有纯文本判题路径。

**Tech Stack:** Node 20.18.0 + Express 4 + EJS + better-sqlite3；g++ `-std=c++14`；node:test。

**Spec:** `docs/superpowers/specs/2026-12-08-prog-judgekit-hiding-design.md`（已批准，含全部口径决策）。

---

## 执行环境约定（每个任务都适用）

```sh
export PATH="$HOME/.nvm/versions/node/v20.18.0/bin:$PATH"   # node 20.18.0（默认 node 22 会挂 npm test）
cd /home/admin/git/richie_gesp/exam-system                   # 应用目录
# git 仓库根在上一级 /home/admin/git/richie_gesp，git add 路径带 exam-system/ 前缀
```

- 全套测试：`npm test`（当前基线 **96/96**，改完必须 ≥ 基线且全绿）。
- **本地 commit 随任务做；不 push**——推送等用户指令（既有惯例）。commit 消息末尾统一加：
  `Co-Authored-By: Claude Code <noreply@anthropic.com>`
- 生产 8730 服务在跑。**开发/测试期间不要动生产**；只有 Task 12 上线步骤才备份+重启。
- 判题中间产物只进 `data/judge_tmp`（judge.js 固定）与 `/tmp/kit_migration/`，严禁散落仓库。
- 题库 JSON 回写必须用 Task 7 的外科手术式替换（保字节级最小 diff），禁止整文件 re-stringify。

---

### Task 1: schema v6 — prog_submissions 新增 cases_json 列

**Files:**
- Modify: `src/services/db.js`（DDL 第 73-83 行 prog_submissions、版本注释与常量第 159-162 行、MIGRATIONS 第 184 行起）
- Test: `test/db.test.js`（追加用例）

- [ ] **Step 1: 写失败测试**（追加到 test/db.test.js 末尾，风格参照该文件现有用例；若文件顶部没有引入 helpers，按现有 require 方式补齐）

```js
test('db: schema v6 — prog_submissions 含 cases_json 列', () => {
  const { tmpDir, rmrf } = require('./helpers');
  const dir = tmpDir('db-v6-');
  const db = require('../src/services/db');
  db.init(path.join(dir, 'v6.db'));
  const cols = db.get().prepare(`PRAGMA table_info(prog_submissions)`).all().map(c => c.name);
  assert.ok(cols.includes('cases_json'), 'cases_json 列缺失: ' + cols.join(','));
  const v = db.get().prepare(`SELECT value FROM settings WHERE key='schema_version'`).get();
  assert.strictEqual(v.value, '6');
  db.close(); rmrf(dir);
});
```

注意：test/db.test.js 顶部若已 require 了 `path`/`assert`/`test` 就不要重复 require；`require('../src/services/db')` 是模块级单例，若该文件其他用例已 init 过，需沿用该文件现有的「每用例独立目录」写法（照抄文件里最近一个用例的结构）。

- [ ] **Step 2: 跑测试确认失败**

```sh
node --test test/db.test.js
```
预期：新用例 FAIL（`cases_json 列缺失`），其余用例保持通过。

- [ ] **Step 3: 实现**

db.js 三处修改：

(a) 基础 DDL（第 73-83 行 CREATE TABLE prog_submissions）在 `result_summary TEXT NOT NULL,` 之后加一行：

```sql
  cases_json TEXT,
```

（放在 `result_summary` 与 `created_at` 之间；新库直接带上该列。）

(b) 版本注释与常量（第 159-162 行）改为：

```js
// 数据库结构版本号。版本2：新增 exam_log 表。版本3：exam_attempts 新增 score_fill 列（填空题得分）。
// 版本4：新增 users / auth_sessions 表（登录与用户管理），并播种默认管理员 admin/admin123。
// 版本5：新增 exam_history 表（交卷快照），exam_attempts 新增 username 列（做题人）。
// 版本6：prog_submissions 新增 cases_json 列（judgekit 结构化 per-case 判题结果，JSON 文本，可 NULL）。
const CURRENT_SCHEMA_VERSION = 6;
```

(c) MIGRATIONS 增加键 6（放在键 5 之前，保持降序排列风格）：

```js
  6: (db) => {
    db.exec(`ALTER TABLE prog_submissions ADD COLUMN cases_json TEXT`);
  },
```

- [ ] **Step 4: 跑测试确认通过**

```sh
node --test test/db.test.js
```
预期：全部 PASS（含新用例）。再跑 `npm test` 确认 96+1 全绿（migrate.test.js 等对 schema 有断言的用例若因新列失败，修断言使其包含 cases_json——预期不会，ALTER 加列不影响既有查询）。

- [ ] **Step 5: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/src/services/db.js exam-system/test/db.test.js
git commit -m "db: schema v6 adds prog_submissions.cases_json for structured judge results

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: judgekit.h + kit 测试夹具 + judge.js 结构化收集 + verify_bank 下发

**Files:**
- Create: `src/judge/judgekit.h`
- Create: `test/fixtures/cpp/tester_kit.cpp`
- Modify: `src/services/judge.js`
- Modify: `scripts/verify_bank.js`（第 42-46 行工作目录准备处）
- Test: `test/judge.test.js`（追加 setupKit 与两个用例）

- [ ] **Step 1: 创建 judgekit.h**（完整内容如下，一字不差）

```cpp
// judgekit.h — exam-system 标准判题套件（header-only，C++14 兼容）。
// 由判题器（src/services/judge.js）与验收脚本（scripts/verify_bank.js）在编译前
// 写入测试程序同一目录；试卷 JSON 中的 test_program 只需 #include "judgekit.h"。
//
// 用法一（kit 托管运行考生程序）：
//   string out = jk::trim(jk::runStudent(argv[1], input)); // 写 case_NN_in/out.txt
//   bool ok = (out == expected);
//   jk::verdict(expected, ok);                              // 写 case_NN_exp.txt + 记录
// 用法二（测试程序自行运行考生程序）：
//   jk::record(input, actual, expected, passed);            // 自动编号，一次写齐三文件
// 收尾（main 末尾，原 return 语句之前）：
//   jk::finish();  // 写 result.json + 打印 "[judgekit] N/M passed"
//
// 环境变量 JUDGE_CASE_DIR：判题器注入的工件目录（绝对路径）；未设置时回退 ./cases，
// 保证测试程序可脱离判题器独立运行（verify_bank / 手工调试）。
#ifndef JUDGEKIT_H
#define JUDGEKIT_H

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
#include <sys/stat.h>
#include <sys/types.h>

namespace jk {

struct Rec { int idx; bool pass; };

inline const std::string& caseDir() {
    static std::string dir = [] {
        const char* e = getenv("JUDGE_CASE_DIR");
        std::string d = (e && *e) ? std::string(e) : std::string("cases");
        mkdir(d.c_str(), 0755);
        return d;
    }();
    return dir;
}

inline std::string pad2(int n) {
    char b[8];
    snprintf(b, sizeof(b), "%02d", n);
    return std::string(b);
}

inline int& cursor() { static int n = 0; return n; }
inline std::vector<Rec>& recs() { static std::vector<Rec> v; return v; }

inline void writeAll(const std::string& p, const std::string& content) {
    std::ofstream f(p.c_str());
    f << content;
}

inline std::string readAll(const std::string& p) {
    std::ifstream f(p.c_str());
    return std::string((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
}

inline std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

inline std::string caseBase(int idx) { return caseDir() + "/case_" + pad2(idx); }

// 用法一：运行考生程序（stdin 重定向，stdout+stderr 合并），落盘 in/out 两文件，返回原始输出。
inline std::string runStudent(const std::string& progPath, const std::string& input) {
    int idx = ++cursor();
    writeAll(caseBase(idx) + "_in.txt", input);
    std::string cmd = "\"" + progPath + "\" < " + caseBase(idx) + "_in.txt > "
                    + caseBase(idx) + "_out.txt 2>&1";
    int ret = system(cmd.c_str());
    (void)ret;
    return readAll(caseBase(idx) + "_out.txt");
}

// 用法一配套：为 runStudent 刚运行的当前 case 写 exp 文件并记录判定。
inline void verdict(const std::string& expected, bool passed) {
    int idx = cursor();
    if (idx < 1) return;
    writeAll(caseBase(idx) + "_exp.txt", expected);
    recs().push_back(Rec{idx, passed});
}

// 用法二：自带运行逻辑的测试程序一次性提交四元组（自动编号）。
inline void record(const std::string& input, const std::string& actual,
                   const std::string& expected, bool passed) {
    int idx = ++cursor();
    writeAll(caseBase(idx) + "_in.txt", input);
    writeAll(caseBase(idx) + "_out.txt", actual);
    writeAll(caseBase(idx) + "_exp.txt", expected);
    recs().push_back(Rec{idx, passed});
}

// 收尾：写 result.json（caseDir 内）、打印汇总。不决定进程退出码（由调用方保持原语义）。
inline void finish() {
    int passed = 0;
    for (size_t i = 0; i < recs().size(); i++) if (recs()[i].pass) passed++;
    std::string json = "{\"cases\":[";
    for (size_t i = 0; i < recs().size(); i++) {
        if (i) json += ",";
        json += "{\"i\":";
        json += std::to_string(recs()[i].idx);
        json += ",\"pass\":";
        json += recs()[i].pass ? "true" : "false";
        json += "}";
    }
    json += "],\"passed\":";
    json += std::to_string(passed);
    json += ",\"total\":";
    json += std::to_string(recs().size());
    json += "}";
    writeAll(caseDir() + "/result.json", json);
    std::cout << "[judgekit] " << passed << "/" << recs().size() << " passed" << std::endl;
}

} // namespace jk

#endif // JUDGEKIT_H
```

设计要点（不要改）：`finish()` 返回 void——**退出码语义留在各测试程序原地**（家族 B 有 `return pass == size ? 0 : 1`、fixture 有 `return failed ? 1 : 0` 等各写各的），kit 不接管，迁移零语义风险。

- [ ] **Step 2: 创建 kit 夹具 tester_kit.cpp**（`test/fixtures/cpp/tester_kit.cpp`，与旧 tester.cpp 完全同语义：两 case "1 2"→"3"、"5 7"→"12"）

```cpp
// judgekit 版最小测试程序：argv[1] = 学生可执行文件。
// 两组用例与 tester.cpp 完全一致：输入 "1 2" 期望 "3"；输入 "5 7" 期望 "12"。
#include <bits/stdc++.h>
#include "judgekit.h"
using namespace std;
int main(int argc, char** argv) {
  if (argc < 2) { cout << "用法: " << argv[0] << " <学生程序>" << endl; return 2; }
  vector<pair<string, string>> tests = { {"1 2", "3"}, {"5 7", "12"} };
  int failed = 0;
  cout << "==== 测试开始 ====" << endl;
  for (size_t i = 0; i < tests.size(); i++) {
    string actual = jk::trim(jk::runStudent(argv[1], tests[i].first));
    bool ok = actual == tests[i].second;
    jk::verdict(tests[i].second, ok);
    if (ok) cout << "用例 " << (i + 1) << " 通过" << endl;
    else { failed++; cout << "用例 " << (i + 1) << " 失败 | 输入: [" << tests[i].first
           << "] | 期望: [" << tests[i].second << "] | 实际: [" << actual << "]" << endl; }
  }
  jk::finish();
  if (failed == 0) { cout << "全部通过 (" << tests.size() << "/" << tests.size() << ")" << endl; return 0; }
  cout << "未全部通过 (" << (tests.size() - failed) << "/" << tests.size() << ")" << endl;
  return 1;
}
```

- [ ] **Step 3: 写失败测试**（追加到 test/judge.test.js；该文件 setup() 已存在，注入的是旧 tester.cpp）

```js
// judgekit 版 setup：注入 tester_kit.cpp
function setupKit() {
  const dir = tmpDir('exam-db-');
  const bank = tmpDir('exam-bank-');
  const catDir = path.join(bank, '测试分类');
  fs.mkdirSync(catDir, { recursive: true });
  let raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'bank', '测试分类', '测试卷.exam.json'), 'utf8');
  const tester = fs.readFileSync(path.join(__dirname, 'fixtures', 'cpp', 'tester_kit.cpp'), 'utf8');
  raw = raw.replace('TESTER_PLACEHOLDER_SOURCE', JSON.stringify(tester).slice(1, -1));
  fs.writeFileSync(path.join(catDir, '测试卷.exam.json'), raw);
  const db = require('../src/services/db');
  db.init(path.join(dir, 't.db'));
  require('../src/services/questionbank').scan(bank);
  return { db, dir, bank };
}

test('judge: kit 测试程序 → 结构化 cases + cases_json 落库', async () => {
  const { db, dir, bank } = setupKit();
  const judge = require('../src/services/judge');
  const fixture = n => fs.readFileSync(path.join(__dirname, 'fixtures', 'cpp', n), 'utf8');

  const ok = await judge.judge({ examId: 'test_paper_01', questionId: 'prog1', attemptId: null, code: fixture('ac.cpp') });
  assert.strictEqual(ok.status, 'ALL_PASS');
  assert.ok(Array.isArray(ok.cases) && ok.cases.length === 2, 'cases 应为 2 条');
  assert.deepStrictEqual(ok.cases.map(c => c.pass), [true, true]);
  assert.strictEqual(ok.cases[0].i, 1);
  assert.strictEqual(ok.cases[0].input, '1 2');
  assert.strictEqual(ok.cases[0].expected, '3');
  assert.strictEqual(ok.cases[0].actual.trim(), '3');
  const row = db.get().prepare('SELECT cases_json FROM prog_submissions WHERE id = ?').get(ok.submissionId);
  const parsed = JSON.parse(row.cases_json);
  assert.strictEqual(parsed.cases.length, 2);
  assert.strictEqual(parsed.passed, 2);
  assert.strictEqual(parsed.total, 2);

  const wa = await judge.judge({ examId: 'test_paper_01', questionId: 'prog1', attemptId: null, code: fixture('wa.cpp') });
  assert.strictEqual(wa.status, 'PARTIAL_PASS');
  assert.deepStrictEqual(wa.cases.map(c => c.pass), [true, false]);
  assert.strictEqual(wa.cases[1].expected, '12');
  assert.ok(wa.cases[1].actual.includes('13'), 'wa.cpp 对 5 7 输出 13');
  db.close(); rmrf(dir); rmrf(bank);
});

test('judge: 旧式测试程序（无 result.json）→ cases=null 文本回退', async () => {
  const { db, dir, bank } = setup();   // 文件里已有的旧 setup()：注入 tester.cpp
  const judge = require('../src/services/judge');
  const code = fs.readFileSync(path.join(__dirname, 'fixtures', 'cpp', 'ac.cpp'), 'utf8');
  const r = await judge.judge({ examId: 'test_paper_01', questionId: 'prog1', attemptId: null, code });
  assert.strictEqual(r.status, 'ALL_PASS');
  assert.strictEqual(r.cases, null);
  const row = db.get().prepare('SELECT cases_json FROM prog_submissions WHERE id = ?').get(r.submissionId);
  assert.strictEqual(row.cases_json, null);
  db.close(); rmrf(dir); rmrf(bank);
});
```

- [ ] **Step 4: 跑测试确认失败**

```sh
node --test test/judge.test.js
```
预期：两个新用例 FAIL（`ok.cases` 为 undefined / 断言不成立），旧用例仍 PASS。

- [ ] **Step 5: 实现 judge.js 改动**

(a) 文件头部常量区（`const CXX = ...` 附近）加：

```js
const JUDGEKIT_PATH = path.join(__dirname, '..', 'judge', 'judgekit.h');
const CASE_FIELD_CAP = 256 * 1024;      // 单文件内容截断帽
const CASES_TOTAL_CAP = 8 * 1024 * 1024; // 单提交 cases_json 总量帽
```

(b) `runCmd` 支持 env：`spawn(args[0], args.slice(1), { cwd: opts.cwd, detached: true })` 改为

```js
    const child = spawn(args[0], args.slice(1), {
      cwd: opts.cwd, detached: true,
      env: opts.env ? Object.assign({}, process.env, opts.env) : undefined
    });
```

(c) `judge()` 内写完 test.cpp 后（第 94 行 `fs.writeFileSync(path.join(workDir, 'test.cpp'), testProgram);` 之后）加：

```js
    fs.copyFileSync(JUDGEKIT_PATH, path.join(workDir, 'judgekit.h'));
```

(d) 运行测试程序的 runCmd（第 116-118 行）opts 加 env：

```js
    r = await runCmd(['bash', '-c', 'ulimit -v 512000 -u ' + NPROC_LIMIT + ' -t ' + (runT + 5) + '; exec ./tester ./student'], {
      cwd: workDir, timeout: runT * 1000 + 5000,
      env: { JUDGE_CASE_DIR: path.join(workDir, 'cases') }
    });
```

(e) judge.js 模块级新增收集函数（放在 cleanupWorkDirs 之后）：

```js
// 读取 kit 工件：cases/result.json + 每 case 三文件 → { cases, passed, total } 或 null（回退文本模式）
function collectCases(workDir) {
  const caseDir = path.join(workDir, 'cases');
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(caseDir, 'result.json'), 'utf8')); }
  catch (e) { return null; }
  if (!meta || !Array.isArray(meta.cases)) return null;
  const readOne = (i, kind) => {
    try {
      const p = path.join(caseDir, 'case_' + String(i).padStart(2, '0') + '_' + kind + '.txt');
      const s = fs.readFileSync(p, 'utf8');
      return s.length > CASE_FIELD_CAP ? s.slice(0, CASE_FIELD_CAP) + '\n[内容过大已截断]' : s;
    } catch (e) { return null; }
  };
  const cases = [];
  let bytes = 0, capped = false;
  for (const c of meta.cases) {
    const input = readOne(c.i, 'in'), actual = readOne(c.i, 'out'), expected = readOne(c.i, 'exp');
    for (const s of [input, actual, expected]) if (s) bytes += s.length;
    if (bytes > CASES_TOTAL_CAP) { capped = true; break; }
    cases.push({ i: c.i, pass: !!c.pass, input, actual, expected });
  }
  return { cases, passed: meta.passed, total: meta.total, capped };
}
```

(f) `judge()` 内状态判定完成后、`return finish();` 前收集（在 `// 3. 运行评测` 分支块末尾，即第 132 行 `}` 与第 133 行 `return finish();` 之间——注意 COMPILE_ERROR/TESTER_BUILD_ERROR 提前 return 的路径不需要收集）：

```js
    const collected = (status === 'ALL_PASS' || status === 'PARTIAL_PASS') ? collectCases(workDir) : null;
```

实现方式：把 `const collected = ...` 放在第 3 步 if/else 链之后、`return finish();` 之前；`finish()` 闭包内引用它。

(g) `finish()` 内 INSERT 增加 cases_json 列：

```js
      const info = db.get().prepare(`INSERT INTO prog_submissions
        (exam_id, question_id, attempt_id, code, compile_ok, all_passed, result_summary, cases_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        examId, questionId, attemptId || null, code,
        status === 'COMPILE_ERROR' ? 0 : 1,
        allPassed ? 1 : 0,
        (status + '\n' + detail).slice(0, 60000),
        collected ? JSON.stringify(collected) : null,
        Date.now()
      );
```

（`collected` 声明在 judge 回调作用域顶部：`let collected = null;`，与 `let status = ...` 同处，第 3 步后再赋值——避免 COMPILE_ERROR 早退路径 TDZ 报错。）

(h) finish() 返回对象追加 cases 字段：

```js
      return { status, allPassed, passed: null, total: null, detail, submissionId, logs, reason,
        cases: collected ? collected.cases : null };
```

- [ ] **Step 6: verify_bank.js 下发 judgekit.h**（第 43 行 `fs.writeFileSync(path.join(work, 'test.cpp'), ...)` 之后加）

```js
          fs.copyFileSync(path.join(__dirname, '..', 'src', 'judge', 'judgekit.h'), path.join(work, 'judgekit.h'));
```

- [ ] **Step 7: 跑测试确认通过**

```sh
node --test test/judge.test.js && npm test
```
预期：judge.test.js 5 个用例全 PASS；npm test 98/98（96+2）全绿。

- [ ] **Step 8: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/src/judge/judgekit.h exam-system/src/services/judge.js exam-system/scripts/verify_bank.js exam-system/test/fixtures/cpp/tester_kit.cpp exam-system/test/judge.test.js
git commit -m "judge: judgekit.h structured per-case artifacts + cases_json capture

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 提交详情 + 三文件下载路由（api.js）

**Files:**
- Modify: `src/routes/api.js`（`router.post('/judge', ...)` 第 277-285 行之后插入）
- Test: `test/api.test.js`（追加 setupKitBank 与一个用例）

- [ ] **Step 1: 写失败测试**（追加到 test/api.test.js；复用文件顶部已有的 setup/post/get/kidSession 基础设施。setupKitBank 与 judge.test.js 的 setupKit 同构，但要多起一个应用）

```js
// kit 夹具版 setup：注入 tester_kit.cpp 后起应用（admin cookie）
async function setupKitBank() {
  const dir = tmpDir('exam-db-');
  const bank = tmpDir('exam-bank-');
  fs.mkdirSync(path.join(bank, '测试分类'), { recursive: true });
  let raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'bank', '测试分类', '测试卷.exam.json'), 'utf8');
  const tester = fs.readFileSync(path.join(__dirname, 'fixtures', 'cpp', 'tester_kit.cpp'), 'utf8');
  raw = raw.replace('TESTER_PLACEHOLDER_SOURCE', JSON.stringify(tester).slice(1, -1));
  fs.writeFileSync(path.join(bank, '测试分类', '测试卷.exam.json'), raw);
  const db = require('../src/services/db');
  db.init(path.join(dir, 't.db'));
  require('../src/services/questionbank').scan(bank);
  const { server, base, cookie } = await startApp();
  COOKIE = cookie;
  return { dir, bank, db, server, base };
}

test('api: per-case 工件下载路由 + 提交详情', async () => {
  const { dir, bank, db, server, base } = await setupKitBank();
  const code = fs.readFileSync(path.join(__dirname, 'fixtures', 'cpp', 'wa.cpp'), 'utf8');
  const jr = await post(base, '/api/judge', { examId: 'test_paper_01', questionId: 'prog1', code });
  assert.strictEqual(jr.status, 200);
  const sid = jr.body.submissionId;
  assert.ok(Array.isArray(jr.body.cases) && jr.body.cases.length === 2);

  // 三 kind 下载
  const dl = async (i, kind) => {
    const r = await authFetch(`${base}/api/submissions/${sid}/case/${i}/${kind}`);
    return { status: r.status, cd: r.headers.get('content-disposition') || '', text: await r.text() };
  };
  const c1in = await dl(1, 'in');
  assert.strictEqual(c1in.status, 200);
  assert.strictEqual(c1in.text, '1 2');
  assert.ok(c1in.cd.includes('case_01_in.txt'), 'Content-Disposition: ' + c1in.cd);
  const c2out = await dl(2, 'out');
  assert.strictEqual(c2out.status, 200);
  assert.ok(c2out.text.includes('13'));
  const c2exp = await dl(2, 'exp');
  assert.strictEqual(c2exp.text, '12');

  // 404 家族：不存在的提交 / 越界 case / 非法 kind
  assert.strictEqual((await authFetch(base + '/api/submissions/999999/case/1/in')).status, 404);
  assert.strictEqual((await authFetch(base + `/api/submissions/${sid}/case/9/in`)).status, 404);
  assert.ok(!(await authFetch(base + `/api/submissions/${sid}/case/1/badkind`)).ok);

  // 提交详情
  const d = await get(base, '/api/submissions/' + sid);
  assert.strictEqual(d.status, 200);
  assert.deepStrictEqual(d.body.cases.map(c => c.pass), [true, false]);

  // 未登录 → 401
  assert.strictEqual((await fetch(base + `/api/submissions/${sid}/case/1/in`)).status, 401);

  server.close(); db.close(); rmrf(dir); rmrf(bank);
});
```

注意：夹具卷 prog1 的 test_program 占位符替换逻辑要与 setup() 一致；未登录断言依赖 app.js 的全站登录中间件对 /api/* 返回 401（现有行为，若实际是 302/403 按实际改断言——先跑一次看真实值）。

- [ ] **Step 2: 跑测试确认失败**

```sh
node --test --test-name-pattern='per-case 工件下载' test/api.test.js
```
预期：FAIL（下载路由 404 HTML / json 无 cases 字段——`/api/submissions/:sid` 尚不存在）。

- [ ] **Step 3: 实现 api.js 两个路由**（插在 `router.post('/judge', ...)` 块之后）

```js
// ---- 编程提交详情与 per-case 工件下载 ----
// cases_json 结构: { cases: [{i, pass, input, actual, expected}], passed, total, capped }
function loadCases(sid) {
  const row = db.get().prepare('SELECT cases_json FROM prog_submissions WHERE id = ?').get(Number(sid));
  if (!row || !row.cases_json) return null;
  try { return JSON.parse(row.cases_json); } catch (e) { return null; }
}

router.get('/submissions/:sid', asyncH(async (req, res) => {
  const row = db.get().prepare(
    'SELECT id, exam_id, question_id, attempt_id, compile_ok, all_passed, result_summary, created_at FROM prog_submissions WHERE id = ?'
  ).get(Number(req.params.sid));
  if (!row) return res.status(404).json({ error: '提交记录不存在' });
  const data = loadCases(row.id);
  res.json({ ...row, cases: data ? data.cases : null });
}));

router.get('/submissions/:sid/case/:i/:kind', asyncH(async (req, res) => {
  const kind = req.params.kind;
  if (!['in', 'out', 'exp'].includes(kind)) return res.status(404).send('非法的文件类型');
  const data = loadCases(req.params.sid);
  if (!data) return res.status(404).send('该提交无 per-case 工件记录');
  const c = (data.cases || []).find(x => String(x.i) === String(req.params.i));
  if (!c) return res.status(404).send('用例不存在');
  const field = kind === 'in' ? 'input' : kind === 'out' ? 'actual' : 'expected';
  const content = c[field];
  if (content === null || content === undefined) return res.status(404).send('该文件内容未保留');
  const fname = 'case_' + String(req.params.i).padStart(2, '0') + '_' + kind + '.txt';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + fname + '"');
  res.send(content);
}));
```

- [ ] **Step 4: 跑测试确认通过**

```sh
node --test test/api.test.js && npm test
```
预期：api.test.js 全 PASS，npm test 99/99。

- [ ] **Step 5: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/src/routes/api.js exam-system/test/api.test.js
git commit -m "api: per-case artifact download + submission detail routes

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: renderProg 角色剥离（服务端）+ 页面占位 + 夹具标记

**Files:**
- Modify: `src/routes/pages.js`（renderProg 第 129-168 行）
- Modify: `src/views/prog.ejs`（第 38-43 行题解信息栏）
- Modify: `test/fixtures/bank/测试分类/测试卷.exam.json`（prog1.answer 加标记字段）
- Test: `test/api.test.js`（追加页面角色用例）

- [ ] **Step 1: 夹具加标记**。编辑 `test/fixtures/bank/测试分类/测试卷.exam.json` 中 prog1 的 `answer` 对象：
  - `solution` 字段设为（无则新增）：`"解法：读入两个整数直接相加输出。SOLUTION_MARKER_9x7"`
  - `reference_code` 字段值**开头加一行注释**：`// REF_CODE_MARKER_9x7`（其余内容不动）
  - ⚠️ 改完先跑 `npm test` 确认既有用例不被标记破坏（ac.cpp/wa.cpp 断言不依赖 reference_code 内容；如有依赖，改用追加到末尾的方式）。

- [ ] **Step 2: 写失败测试**（追加到 test/api.test.js，复用 setup() 与 kidSession()；setup() 注入 `int main(){}` 占位 tester——为了让页面里出现可识别的测试程序标记，本用例改用 setupKitBank()）

```js
test('pages: 编程题页对普通用户隐藏测试程序/参考代码，保留题解', async () => {
  const { dir, bank, db, server, base } = await setupKitBank();
  const kid = await kidSession(base);

  const adminHtml = await (await authFetch(base + '/exam/test_paper_01/prog/prog1')).text();
  assert.ok(adminHtml.includes('jk::runStudent'), 'admin 应看到测试程序源码');
  assert.ok(adminHtml.includes('REF_CODE_MARKER_9x7'), 'admin 应看到参考代码');
  assert.ok(adminHtml.includes('SOLUTION_MARKER_9x7'), 'admin 应看到题解');

  const kidFetch = (url) => fetch(base + url, { headers: { Cookie: kid.cookie } });
  for (const url of ['/exam/test_paper_01/prog/prog1', '/prog/practice/test_paper_01/prog1']) {
    const html = await (await kidFetch(url)).text();
    assert.ok(!html.includes('jk::runStudent'), url + ' 普通用户不应拿到测试程序');
    assert.ok(!html.includes('REF_CODE_MARKER_9x7'), url + ' 普通用户不应拿到参考代码');
    assert.ok(html.includes('SOLUTION_MARKER_9x7'), url + ' 题解文字应保留');
    assert.ok(html.includes('测试程序源码对普通用户隐藏'), url + ' 应显示占位说明');
  }
  server.close(); db.close(); rmrf(dir); rmrf(bank);
});
```

- [ ] **Step 3: 跑测试确认失败**

```sh
node --test --test-name-pattern='对普通用户隐藏测试程序' test/api.test.js
```
预期：FAIL（kid 页面含 `jk::runStudent`）。

- [ ] **Step 4: 实现**

(a) pages.js renderProg：第 134-135 行 `const hit = qb.getQuestion(examId, qid);` 校验之后、`res.render('prog', ...)` 之前，构造下发题目：

```js
  // 角色剥离：普通用户不下发两份代码（测试程序/参考代码）；题解文字保留。
  // 数据在客户端出现即为泄露（页面源码可见），因此必须在服务端剥掉，不依赖前端隐藏。
  const isAdmin = !!(req.user && req.user.role === 'admin');
  let question = hit.question;
  if (!isAdmin && question.answer) {
    question = JSON.parse(JSON.stringify(question));
    delete question.answer.test_program;
    delete question.answer.reference_code;
  }
```

`res.render('prog', {...})` 中 `question: hit.question` 改为 `question`，并新增 `canSeeCode: isAdmin`。

(b) prog.ejs 题解信息栏（第 38-43 行）改为：

```ejs
      <h4 id="solutionCodeTitle">测试程序源码（判题依据）</h4>
      <div class="solution-code-wrap">
        <% if (canSeeCode) { %>
        <button class="code-copy-btn" id="solutionCodeCopy" title="复制全部代码">📋 复制代码</button>
        <% } %>
        <pre class="ref-code" id="solutionCodeBlock"><% if (question.answer && question.answer.test_program) { %><%= question.answer.test_program %><% } else if (canSeeCode) { %>（无）<% } else { %>（测试程序源码对普通用户隐藏）<% } %></pre>
      </div>
      <template id="refCodeTpl"><%= (question.answer && question.answer.reference_code) || '' %></template>
```

(c) prog.js 双击切换加守卫（第 266 行 `if (codeTitle && codeBlock) {` 改为）：

```js
  if (codeTitle && codeBlock && refCode.trim()) {
```

（普通用户 refCode 为空 → 不注册 dblclick；admin 且题目真无参考代码时也不再显示误导性的「（本题无参考代码）」切换态。）

(d) prog.js 复制按钮已有 `if (codeCopyBtn && codeBlock)` 守卫（第 283 行），按钮不渲染时自动跳过，无需改。

- [ ] **Step 5: 跑测试确认通过**

```sh
node --test test/api.test.js && npm test
```
预期：100/100 全绿（若占位文案断言因 HTML 转义不匹配，检查 EJS 输出后修正断言为实际渲染文本）。

- [ ] **Step 6: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/src/routes/pages.js exam-system/src/views/prog.ejs exam-system/src/public/js/prog.js exam-system/test/api.test.js "exam-system/test/fixtures/bank/测试分类/测试卷.exam.json"
git commit -m "pages: hide test_program/reference_code from regular users on prog page

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 前端 per-case 结果表格 + 下载链接 + 提交记录懒加载

**Files:**
- Create: `src/public/js/cases.js`（纯函数构建器，node 可 require，便于测试）
- Modify: `src/views/prog.ejs`（extraJs 引入、resultPanel 加容器）
- Modify: `src/routes/pages.js`（renderProg 的 submissions SELECT 去掉 cases_json 大字段）
- Modify: `src/public/js/prog.js`（renderResult、prependSub、历史展开）
- Modify: `src/public/css/prog.css`（表格样式）
- Test: `test/cases.test.js`（新建，纯函数断言）

- [ ] **Step 1: 写失败测试**（新建 test/cases.test.js）

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { casesHtml } = require('../src/public/js/cases.js');

test('cases.js: per-case 表格 HTML 构建', () => {
  const cases = [
    { i: 1, pass: true, input: '1 2', actual: '3', expected: '3' },
    { i: 2, pass: false, input: '5 7', actual: '13', expected: '12' },
    { i: 3, pass: false, input: null, actual: null, expected: null }
  ];
  const html = casesHtml(cases, 42);
  assert.ok(html.includes('<table class="case-table">'));
  assert.ok(html.includes('/api/submissions/42/case/1/in'), '输入下载链接');
  assert.ok(html.includes('/api/submissions/42/case/2/exp'), '期望输出下载链接');
  assert.ok(html.includes('case_02_out.txt'), '文件名两位补零');
  assert.ok(html.includes('✅') && html.includes('❌'));
  assert.ok(html.includes('<td>—</td>'), 'null 内容显示破折号且不给链接');
  assert.ok(!html.includes('/api/submissions/42/case/3/in'), 'null 不渲染链接');
  // 空/null 输入 → 空串
  assert.strictEqual(casesHtml(null, 1), '');
  assert.strictEqual(casesHtml([], 1), '');
});
```

- [ ] **Step 2: 跑测试确认失败**

```sh
node --test test/cases.test.js
```
预期：FAIL（Cannot find module cases.js）。

- [ ] **Step 3: 实现 cases.js**（完整内容）

```js
'use strict';
// per-case 判题结果表格构建器（纯函数，浏览器与 node 测试共用）。
// cases: [{i, pass, input, actual, expected}]，null 内容显示「—」不给链接。
function casesHtml(cases, submissionId) {
  if (!Array.isArray(cases) || !cases.length) return '';
  const pad = n => String(n).padStart(2, '0');
  const cell = (c, kind, field) => (c[field] === null || c[field] === undefined)
    ? '<td>—</td>'
    : '<td><a href="/api/submissions/' + submissionId + '/case/' + c.i + '/' + kind + '" download>case_' + pad(c.i) + '_' + kind + '.txt</a></td>';
  let h = '<table class="case-table"><thead><tr><th>#</th><th>状态</th><th>输入</th><th>我的输出</th><th>期望输出</th></tr></thead><tbody>';
  for (const c of cases) {
    h += '<tr><td>' + c.i + '</td><td>' + (c.pass ? '✅' : '❌') + '</td>'
      + cell(c, 'in', 'input') + cell(c, 'out', 'actual') + cell(c, 'exp', 'expected') + '</tr>';
  }
  return h + '</tbody></table>';
}
if (typeof window !== 'undefined') window.casesHtml = casesHtml;
if (typeof module !== 'undefined') module.exports = { casesHtml };
```

- [ ] **Step 4: 跑测试确认通过**

```sh
node --test test/cases.test.js
```
预期：PASS。

- [ ] **Step 5: 接线 prog.ejs / pages.js / prog.js / prog.css**

(a) pages.js renderProg：extraJs 数组 `['/js/common.js', '/js/prog.js']` 改为 `['/js/common.js', '/js/cases.js', '/js/prog.js']`。

(b) pages.js renderProg 两处 submissions 查询（第 149 与 156 行）`SELECT *` 改为显式列（**排除 cases_json 大字段**，历史提交按需走 /api/submissions/:sid 懒加载）：

```js
      page.submissions = d.prepare('SELECT id, exam_id, question_id, attempt_id, code, compile_ok, all_passed, result_summary, created_at FROM prog_submissions WHERE exam_id = ? AND question_id = ? AND attempt_id = ? ORDER BY id DESC LIMIT 100').all(examId, qid, att.id);
```
```js
    page.submissions = d.prepare('SELECT id, exam_id, question_id, attempt_id, code, compile_ok, all_passed, result_summary, created_at FROM prog_submissions WHERE exam_id = ? AND question_id = ? ORDER BY id DESC LIMIT 50').all(examId, qid);
```

(c) prog.ejs resultPanel（第 61-64 行）加表格容器：

```ejs
    <div id="resultPanel" class="result-panel" style="display:none">
      <button class="result-close" id="resultPanelClose" title="关闭">✕</button>
      <pre class="result-content" id="resultPanelContent"></pre>
      <div id="resultCases"></div>
    </div>
```

(d) prog.js `renderResult`（第 122-143 行）末尾追加一行（函数体内最后）：

```js
    document.getElementById('resultCases').innerHTML = window.casesHtml ? window.casesHtml(r.cases, r.submissionId) : '';
```

(e) prog.js `prependSub`（第 240-258 行附近）：给历史条目加懒加载展开。找到现有实现中 `div.querySelector('.sub-head').addEventListener('click', () => div.classList.toggle('open'));`，替换为：

```js
    div.querySelector('.sub-head').addEventListener('click', async () => {
      div.classList.toggle('open');
      if (div.classList.contains('open') && !div.dataset.casesLoaded && sub.id) {
        div.dataset.casesLoaded = '1';
        try {
          const r = await fetch('/api/submissions/' + sub.id, { headers: { Accept: 'application/json' } }).then(x => x.json());
          const box = document.createElement('div');
          box.innerHTML = window.casesHtml ? window.casesHtml(r.cases, sub.id) : '';
          if (box.firstChild) div.appendChild(box.firstChild);
        } catch (e) { /* 老提交无工件，静默 */ }
      }
    });
```

同时 judge 成功后的 `prependSub({...})` 调用（第 105 行）补两个字段，使新提交立即可展开表格而无需再 fetch：

```js
      prependSub({ id: r.submissionId, created_at: Date.now(), status: r.status, all_passed: r.allPassed ? 1 : 0, compile_ok: r.status === 'COMPILE_ERROR' ? 0 : 1, code, cases: r.cases });
```

prependSub 内先渲染自带 cases（在函数开头、创建 div 后）：

```js
    if (sub.cases && window.casesHtml) {
      const box = document.createElement('div');
      box.innerHTML = window.casesHtml(sub.cases, sub.id);
      if (box.firstChild) { div.appendChild(box.firstChild); div.dataset.casesLoaded = '1'; }
    }
```

（注意插入位置在 `.sub-code` 填充之后、prepend 之前；执行时以 prependSub 实际源码为准微调，保持「头部点击展开」结构不变。）

(f) prog.css 末尾追加：

```css
/* per-case 判题结果表格 */
.case-table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 13px; }
.case-table th, .case-table td { border: 1px solid var(--border, #ddd); padding: 4px 8px; text-align: left; }
.case-table th { background: rgba(0,0,0,.04); }
.case-table td a { color: var(--accent, #2b6cb0); text-decoration: none; }
.case-table td a:hover { text-decoration: underline; }
```

- [ ] **Step 6: 全套回归 + 页面冒烟**

```sh
npm test
```
预期：101/101 全绿。再手工冒烟（隔离实例，勿动生产）：

```sh
PORT=8791 EXAM_DB=/tmp/kit_migration/smoke.db node server.js &
sleep 2
curl -s -c /tmp/kit_migration/ck.txt -X POST localhost:8791/api/auth/login -H 'Content-Type: application/json' -d '{"username":"admin","password":"admin123"}'
curl -s -b /tmp/kit_migration/ck.txt localhost:8791/exam/test_paper_01/prog/prog1 | grep -c 'resultCases'   # ≥1
kill %1
```

（隔离实例会扫描真实题库目录并写 /tmp DB——只读题库，允许。test_paper_01 不在真实题库中，此步只验证页面骨架渲染含 resultCases 容器即可；per-case 全链路由 Task 12 生产前 E2E 覆盖。）

- [ ] **Step 7: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/src/public/js/cases.js exam-system/src/public/js/prog.js exam-system/src/public/css/prog.css exam-system/src/views/prog.ejs exam-system/src/routes/pages.js exam-system/test/cases.test.js
git commit -m "prog page: per-case result table with artifact download links

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 迁移前基线（verify_bank 全绿 + A/B 判题状态快照）

**Files:**
- Create: `scripts/ab_judge_snapshot.js`
- Output: `/tmp/kit_migration/baseline_verify.txt`、`/tmp/kit_migration/ab_before.json`

- [ ] **Step 1: 全量 verify_bank 基线**

```sh
mkdir -p /tmp/kit_migration
node scripts/verify_bank.js question_bank 2>&1 | tee /tmp/kit_migration/baseline_verify.txt | tail -3
```
预期：`验收完成：176/176 通过`（跳过数照抄记录；若有 FAIL，先停下修题库基线再迁移）。

- [ ] **Step 2: 写 A/B 快照脚本**（`scripts/ab_judge_snapshot.js`，完整内容）

```js
'use strict';
// 迁移语义基线：对代表性题目以 3 种考生代码跑判题，记录 status。
// 用法: node scripts/ab_judge_snapshot.js <输出json> [题库目录]
// 代表题自动选取：家族A(runProgram) 2 题、家族B(bool check) 2 题、杂型 2 题、计算期望型 2 题。
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2];
const BANK = path.resolve(process.argv[3] || path.join(__dirname, '..', 'question_bank'));
if (!OUT) { console.error('用法: node scripts/ab_judge_snapshot.js <输出json> [题库目录]'); process.exit(2); }

const db = require('../src/services/db');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-judge-'));
db.init(path.join(dir, 'ab.db'));
const qb = require('../src/services/questionbank');
qb.scan(BANK);
const judge = require('../src/services/judge');

const CODES = {
  ref: null,                                   // 用题目自带 reference_code
  noop: '#include <iostream>\nint main(){ return 0; }\n',
  ce: 'this is not valid c++'
};

function pick() {
  const all = [];
  for (const e of qb.listExams()) {
    const x = qb.getExam(e.id);
    if (!x) continue;
    for (const s of x.sections) if (s.question_type === 'programming') for (const q of s.questions) {
      const tp = (q.answer && q.answer.test_program) || '';
      if (!tp || tp.includes('TESTER_PLACEHOLDER_SOURCE') || !(q.answer.reference_code || '').trim()) continue;
      const fam = /string runProgram/.test(tp) ? 'A' : /bool check/.test(tp) ? 'B' : 'X';
      all.push({ examId: e.id, qid: q.id, fam, calc: /expected|solve\(|compute/.test(tp), ref: q.answer.reference_code });
    }
  }
  const byFam = f => all.filter(x => x.fam === f);
  const picked = [
    ...byFam('A').slice(0, 2), ...byFam('B').slice(0, 2), ...byFam('X').slice(0, 2),
    ...all.filter(x => x.calc && x.fam === 'A').slice(2, 4)
  ];
  const seen = new Set();
  return picked.filter(x => { const k = x.examId + ':' + x.qid; if (seen.has(k)) return false; seen.add(k); return true; });
}

(async () => {
  const results = [];
  for (const t of pick()) {
    for (const [name, code] of Object.entries(CODES)) {
      const src = name === 'ref' ? t.ref : code;
      let status;
      try {
        const r = await judge.judge({ examId: t.examId, questionId: t.qid, attemptId: null, code: src });
        status = r.status;
      } catch (e) { status = 'ERROR: ' + e.message; }
      results.push({ key: t.examId + ':' + t.qid, fam: t.fam, code: name, status });
      console.log(t.examId, t.qid, 'fam=' + t.fam, name, '→', status);
    }
  }
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log('快照写入', OUT, '共', results.length, '条');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
})();
```

- [ ] **Step 3: 跑基线快照**

```sh
node scripts/ab_judge_snapshot.js /tmp/kit_migration/ab_before.json
```
预期：≥18 条记录（6-8 题 × 3 代码），ref→ALL_PASS、noop→多为 PARTIAL_PASS、ce→COMPILE_ERROR。**任何 ref 不是 ALL_PASS 的题记下来**（与 verify_bank 基线交叉核对；确属题库既有问题则换题或记录豁免，不得带病迁移）。

- [ ] **Step 4: Commit（脚本入库，产物不入库）**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/scripts/ab_judge_snapshot.js
git commit -m "scripts: A/B judge status snapshot for migration baseline

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 家族 A codemod + 题库读写辅助脚本 + 迁移校验脚本

**Files:**
- Create: `scripts/get_testprog.js`、`scripts/set_testprog.js`、`scripts/migrate_kit_familyA.js`、`scripts/check_kit_migration.js`
- Modify: `question_bank/**`（codemod 写回）

- [ ] **Step 1: 写读取/写回辅助脚本**（agent 迁移与人工修错都用它们，保证 JSON 字节级最小 diff）

`scripts/get_testprog.js`：

```js
'use strict';
// 导出某题 test_program 到文件。用法: node scripts/get_testprog.js <exam.json> <qid> <out.cpp>
const fs = require('fs');
const [file, qid, out] = process.argv.slice(2);
const o = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const s of o.sections) for (const q of s.questions || []) {
  if (q.id === qid && q.type === 'programming') { fs.writeFileSync(out, q.answer.test_program); console.log('OK →', out); process.exit(0); }
}
console.error('未找到编程题', qid); process.exit(1);
```

`scripts/set_testprog.js`（外科手术式替换：把新旧字符串各自 JSON 序列化成字面量后在**原始文本**上做唯一替换，其余字节不动）：

```js
'use strict';
// 用文件内容替换某题 test_program。用法: node scripts/set_testprog.js <exam.json> <qid> <newSource.cpp>
const fs = require('fs');
const [file, qid, srcFile] = process.argv.slice(2);
const raw = fs.readFileSync(file, 'utf8');
const o = JSON.parse(raw);
let oldTp = null;
for (const s of o.sections) for (const q of s.questions || []) {
  if (q.id === qid && q.type === 'programming') oldTp = q.answer.test_program;
}
if (oldTp === null) { console.error('未找到编程题', qid); process.exit(1); }
const newTp = fs.readFileSync(srcFile, 'utf8');
const oldLit = JSON.stringify(oldTp), newLit = JSON.stringify(newTp);
const n = raw.split(oldLit).length - 1;
if (n !== 1) { console.error('旧字面量在文件中出现', n, '次（应为 1），放弃写回，请人工处理'); process.exit(1); }
fs.writeFileSync(file, raw.replace(oldLit, newLit));
console.log('OK 写回', file, qid);
```

- [ ] **Step 2: 写家族 A codemod**（`scripts/migrate_kit_familyA.js`，完整内容；默认 dry-run，`--write` 才落盘）

```js
'use strict';
// 家族 A（string runProgram 模板型）→ judgekit 保守迁移。
// 只加不改语义：runProgram 函数体换 jk 薄壳；比较点插 jk::verdict；main 末尾插 jk::finish()。
// 任一模式匹配数 ≠ 1 → 该文件不动，进人工清单。
// 用法: node scripts/migrate_kit_familyA.js [--write] [题库目录]
const fs = require('fs');
const path = require('path');
const WRITE = process.argv.includes('--write');
const BANK = path.resolve(process.argv.filter((a, i) => i > 1 && !a.startsWith('--'))[0] || path.join(__dirname, '..', 'question_bank'));

const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.exam.json')) files.push(p); } })(BANK);

const done = [], manual = [];
for (const file of files) {
  const raw = fs.readFileSync(file, 'utf8');
  const o = JSON.parse(raw);
  let changed = false, rawOut = raw;
  for (const s of o.sections) {
    if (s.question_type !== 'programming') continue;
    for (const q of s.questions || []) {
      const tp = q.answer && q.answer.test_program;
      if (!tp || tp.includes('judgekit.h')) continue;
      if (!/string\s+runProgram\s*\(/.test(tp)) { manual.push({ file, qid: q.id, why: '非家族A' }); continue; }
      const r = transform(tp);
      if (!r.ok) { manual.push({ file, qid: q.id, why: r.why }); continue; }
      // 外科手术式写回原始 JSON 文本
      const oldLit = JSON.stringify(tp), newLit = JSON.stringify(r.src);
      const n = rawOut.split(oldLit).length - 1;
      if (n !== 1) { manual.push({ file, qid: q.id, why: '字面量出现' + n + '次' }); continue; }
      rawOut = rawOut.replace(oldLit, newLit);
      changed = true;
      done.push({ file, qid: q.id });
    }
  }
  if (changed && WRITE) fs.writeFileSync(file, rawOut);
}

function transform(tp) {
  let src = tp;
  const count = (re) => (src.match(re) || []).length;

  // 1) include 注入：最后一个 #include 行之后
  if (count(/^#include/m) < 1) return { ok: false, why: '无 #include 锚点' };
  const incIdx = src.lastIndexOf('#include');
  const lineEnd = src.indexOf('\n', incIdx);
  src = src.slice(0, lineEnd + 1) + '#include "judgekit.h"\n' + src.slice(lineEnd + 1);

  // 2) runProgram 函数体 → jk 薄壳（保留原签名文本）。函数体 = 签名 { 到下一个行首 }
  const m = src.match(/string\s+runProgram\s*\(([^)]*)\)\s*\{[\s\S]*?\n\}\n/);
  if (!m || count(/string\s+runProgram\s*\(/g) !== 1) return { ok: false, why: 'runProgram 签名异常' };
  const params = m[1]; // e.g. "const string& progPath, const string& input"
  const pNames = params.split(',').map(p => p.trim().split(/\s+/).pop());
  if (pNames.length !== 2) return { ok: false, why: 'runProgram 参数异常' };
  src = src.replace(m[0],
    'string runProgram(' + params + ') {\n' +
    '    return jk::trim(jk::runStudent(' + pNames[0] + ', ' + pNames[1] + '));\n}\n');

  // 3) 比较点：if (actual == EXPR) { → 记录 verdict。EXPR 捕获到右括号前。
  const cmp = /if\s*\(\s*(\w+)\s*==\s*([^)]+?)\s*\)\s*\{/;
  if (count(new RegExp(cmp.source, 'g')) !== 1) return { ok: false, why: '比较点匹配数≠1' };
  const cm = src.match(cmp);
  src = src.replace(cmp, '{ bool jk_ok = (' + cm[1] + ' == ' + cm[2] + '); jk::verdict(' + cm[2] + ', jk_ok); }\n    if (' + cm[1] + ' == ' + cm[2] + ') {');

  // 4) main 末尾（文件最后一个 } 之前）插 jk::finish();
  const lastBrace = src.lastIndexOf('\n}');
  if (lastBrace < 0) return { ok: false, why: '找不到 main 收尾' };
  src = src.slice(0, lastBrace) + '\n    jk::finish();' + src.slice(lastBrace);

  return { ok: true, src };
}

console.log('迁移成功', done.length, '题；人工清单', manual.length, '题');
fs.mkdirSync('/tmp/kit_migration', { recursive: true });
fs.writeFileSync('/tmp/kit_migration/familyA_done.json', JSON.stringify(done, null, 2));
fs.writeFileSync('/tmp/kit_migration/manual_list.json', JSON.stringify(manual, null, 2));
if (!WRITE) console.log('（dry-run，未写盘；加 --write 生效）');
```

- [ ] **Step 3: dry-run 审视**

```sh
node scripts/migrate_kit_familyA.js
cat /tmp/kit_migration/manual_list.json | head -40
```
预期：`迁移成功 ~103 题`；人工清单 = 家族 B/杂型/模式不匹配的家族 A 变体。**若家族 A 落入人工清单超过 15 题**，先分析共同模式补 codemod 分支，再重跑 dry-run。

- [ ] **Step 4: 写盘 + 编译级快检**

```sh
node scripts/migrate_kit_familyA.js --write
node scripts/verify_bank.js question_bank 2>&1 | tail -5
```
预期：verify_bank 仍 `176/176 通过`（此时家族 B/杂型未迁移，行为不变；家族 A 已用 kit——verify_bank 会拷 judgekit.h，编译运行应全过）。任何 FAIL：用 get_testprog.js 取出该题、对照 git diff 修 codemod 或该题，修到全绿。

- [ ] **Step 5: 写迁移校验脚本**（`scripts/check_kit_migration.js`，完整内容；此任务先跑只报家族 A，Task 9 收尾时要求 176 全绿）

```js
'use strict';
// 校验已迁移题目：tester 以参考代码运行后 result.json 存在、全过、三文件齐。
// 用法: node scripts/check_kit_migration.js [题库目录] [--only <examId:qid>]
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const BANK = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || path.join(__dirname, '..', 'question_bank'));
const KIT = path.join(__dirname, '..', 'src', 'judge', 'judgekit.h');

let ok = 0, fail = 0, skip = 0;
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.exam.json')) files.push(p); } })(BANK);

for (const file of files) {
  const o = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const s of o.sections) {
    if (s.question_type !== 'programming') continue;
    for (const q of s.questions || []) {
      const tp = q.answer && q.answer.test_program;
      if (!tp || tp.includes('TESTER_PLACEHOLDER_SOURCE') || !(q.answer.reference_code || '').trim()) { skip++; continue; }
      if (!tp.includes('judgekit.h')) { skip++; continue; }  // 未迁移题目跳过
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchk-'));
      const caseDir = path.join(work, 'cases');
      try {
        fs.writeFileSync(path.join(work, 'ref.cpp'), q.answer.reference_code);
        fs.writeFileSync(path.join(work, 'test.cpp'), tp);
        fs.copyFileSync(KIT, path.join(work, 'judgekit.h'));
        execFileSync('g++', ['-O2', '-std=c++14', '-o', 'ref', 'ref.cpp'], { cwd: work });
        execFileSync('g++', ['-O2', '-std=c++14', '-o', 'tester', 'test.cpp'], { cwd: work });
        execFileSync('bash', ['-c', './tester ./ref'], { cwd: work, timeout: 60000, env: { ...process.env, JUDGE_CASE_DIR: caseDir } });
        const meta = JSON.parse(fs.readFileSync(path.join(caseDir, 'result.json'), 'utf8'));
        if (!(meta.total > 0) || meta.passed !== meta.total) throw new Error('result.json 非全过: ' + JSON.stringify(meta));
        for (const c of meta.cases) {
          for (const k of ['in', 'out', 'exp']) {
            const p = path.join(caseDir, 'case_' + String(c.i).padStart(2, '0') + '_' + k + '.txt');
            if (!fs.existsSync(p)) throw new Error('缺工件文件 case_' + c.i + '_' + k);
          }
        }
        ok++;
      } catch (e) {
        fail++;
        console.error('FAIL', path.basename(file), q.id, (e.stderr || e.message || '').toString().slice(0, 400));
      } finally { fs.rmSync(work, { recursive: true, force: true }); }
    }
  }
}
console.log(`kit 校验：${ok} 过 / ${fail} 败 / ${skip} 跳过（未迁移或占位）`);
process.exit(fail ? 1 : 0);
```

```sh
node scripts/check_kit_migration.js
```
预期：`~103 过 / 0 败 / ~73 跳过`。有败逐个修（get/set_testprog 辅助）。

- [ ] **Step 6: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/scripts/get_testprog.js exam-system/scripts/set_testprog.js exam-system/scripts/migrate_kit_familyA.js exam-system/scripts/check_kit_migration.js exam-system/question_bank/
git commit -m "bank: migrate family-A test programs (103) to judgekit + migration tooling

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 家族 B + 杂型迁移（并行 agent，73 题）

**Files:**
- Modify: `question_bank/**`（人工清单内全部题目）
- Reference: `/tmp/kit_migration/manual_list.json`（Task 7 产出 + 家族 B/杂型）

- [ ] **Step 1: 生成工作清单并分批**

```sh
export PATH="$HOME/.nvm/versions/node/v20.18.0/bin:$PATH"; cd /home/admin/git/richie_gesp/exam-system
node -e '
const fs=require("fs"),path=require("path");
const files=[];(function walk(d){for(const f of fs.readdirSync(d)){const p=path.join(d,f);if(fs.statSync(p).isDirectory())walk(p);else if(f.endsWith(".exam.json"))files.push(p);}})("question_bank");
const list=[];
for(const file of files){const o=JSON.parse(fs.readFileSync(file,"utf8"));
 for(const s of o.sections) if(s.question_type==="programming") for(const q of s.questions||[]){
  const tp=q.answer&&q.answer.test_program;
  if(!tp||tp.includes("TESTER_PLACEHOLDER_SOURCE")||!(q.answer.reference_code||"").trim())continue;
  if(tp.includes("judgekit.h"))continue;
  list.push({file,qid:q.id});}}
fs.writeFileSync("/tmp/kit_migration/unmigrated.json",JSON.stringify(list,null,1));
console.log("待迁移:",list.length);'
```

按 8-10 题/批切成 N 批（node -e 切片即可），每批一个 **general-purpose 后台 agent**（同模型），prompt 模板：

> 你在 /home/admin/git/richie_gesp/exam-system 工作。任务：把下列编程题的 test_program 迁移到 judgekit（先读 src/judge/judgekit.h 头注释了解 API）。题目清单（file + qid）：<批次清单>。
> 每题流程：
> 1. `node scripts/get_testprog.js <file> <qid> /tmp/kit_migration/w_<qid>.cpp` 取出源码；
> 2. 迁移规则（红线）：**不改任何比较逻辑、不改退出码语义、不增删测试用例**；
>    - 加 `#include "judgekit.h"`；
>    - 在每个 case 判定点拿到（输入文本, 考生实际输出, 期望输出, 是否通过）四元组处插一行 `jk::record(input, actual, expected, ok);`——输入若原本只以文件/流形式存在，用 ostringstream 重建同内容字符串；期望值若是 int 等非标量，`to_string` 之；
>    - 程序自己跑考生二进制的话**保留原运行方式**（不要用 jk::runStudent 替换）；
>    - main 所有正常出口前插 `jk::finish();`（提前 return 的错误路径如 argc<2 不用）；
> 3. 单题验证（必须过）：把改后源码放 /tmp，编译 `g++ -O2 -std=c++14 -I /home/admin/git/richie_gesp/exam-system/src/judge -o /tmp/kit_migration/t_<qid> /tmp/kit_migration/w_<qid>.cpp`，编译参考代码为 ref，`JUDGE_CASE_DIR=/tmp/kit_migration/c_<qid> /tmp/kit_migration/t_<qid> ./ref` → 退出码 0 且 result.json 全过、case 文件齐；再用一个必错代码（`int main(){}`）跑一遍 → 退出码非 0、result.json 有 fail 记录、**通过/失败分布与迁移前一致**（迁移前先跑旧版记录基线）；
> 4. 写回：`node scripts/set_testprog.js <file> <qid> /tmp/kit_migration/w_<qid>.cpp`；
> 5. 全部完成后跑 `node scripts/check_kit_migration.js --only` 不支持单题就整体跑，确认你负责的题目 0 败。
> 禁止：改动题目其他字段；把中间产物留在仓库目录；git 操作。
> 报告：每题的 case 数、迁移前后 noop/ce 状态对照表、遇到的特殊结构说明。

- [ ] **Step 2: 派发并行 agent（run_in_background: true），等 task-notification，不轮询**。批数多时分两波派发（≤6 个 agent 同时编译）。

- [ ] **Step 3: 收齐后全量校验**

```sh
node scripts/check_kit_migration.js      # 预期: 176 过 / 0 败 / 跳过=占位符数
node scripts/verify_bank.js question_bank 2>&1 | tail -3   # 预期: 176/176 通过
```

失败题：读对应 agent 报告定位，用 get/set_testprog 亲自修复后重跑两项校验。

- [ ] **Step 4: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/question_bank/
git commit -m "bank: migrate remaining 73 test programs (family B + misc) to judgekit

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: A/B 语义对照 + 全套回归

- [ ] **Step 1: A/B 对照**

```sh
node scripts/ab_judge_snapshot.js /tmp/kit_migration/ab_after.json
node -e '
const a=require("/tmp/kit_migration/ab_before.json"), b=require("/tmp/kit_migration/ab_after.json");
const kb=new Map(b.map(x=>[x.key+"|"+x.code,x.status]));
let bad=0;
for(const x of a){const s=kb.get(x.key+"|"+x.code);
 if(s!==x.status){bad++;console.log("MISMATCH",x.key,x.code,"before:",x.status,"after:",s);}}
console.log(bad?"A/B FAIL "+bad:"A/B ALL MATCH ("+a.length+")");process.exit(bad?1:0);'
```
预期：`A/B ALL MATCH`。不匹配 → 定位该题迁移改动（git diff question_bank/<file>），修正后重跑。

- [ ] **Step 2: 全套测试**

```sh
npm test
```
预期：101/101 全绿（96 基线 + db1 + judge2 + api1 + pages1 + cases1 —— 以实际新增数为准，≥101 且 0 失败）。

- [ ] **Step 3: git status 自证干净**（无散落中间产物）

```sh
git -C /home/admin/git/richie_gesp status --porcelain
```
预期：只有本任务预期的未跟踪杂项（.claude/、docs/fangtan* 等既有项），无 .cpp/可执行文件/cases 目录。

---

### Task 10: 文档与 skill 模板同步

**Files:**
- Modify: `exam-system/CLAUDE.md`
- Modify: `skills/convert-exam-to-fill/templates/fork-manual.md`（测试程序编写指引处）
- Modify: `skills/gesp-mock-exam/`（测试程序生成模板处，先 grep 定位）

- [ ] **Step 1: CLAUDE.md 更新**（两处）：
  - 「考试流」段落中判题相关描述后补：judge.js 注入 `JUDGE_CASE_DIR` 并下发 `src/judge/judgekit.h`，收集 per-case 工件内嵌 `prog_submissions.cases_json`（schema v6），下载路由 `/api/submissions/:sid/case/:i/:kind`；无 result.json 回退纯文本。
  - 「登录与用户管理」段落中**替换**「例外：编程题页（renderProg…）的【题解信息】栏（题解/参考代码/测试程序）对所有登录用户可见」为新口径：「编程题页【题解信息】栏对普通用户只保留题解文字，测试程序与参考代码服务端剥离（canSeeCode 控制占位显示），管理员全量可见」。

- [ ] **Step 2: fork-manual.md**：grep `test_program` 定位测试程序编写章节，把模板/要求改为 judgekit 写法（贴 tester_kit.cpp 全文为范例 + 红线：「必须 `#include "judgekit.h"`、判定点调用 jk::record 或 jk::runStudent+jk::verdict、main 正常出口前 jk::finish()、退出码语义自持」）。SKILL.md 的 Step 4 验证命令补一行 `node scripts/check_kit_migration.js --bank <目标目录>` 语义说明（新卷必须过 kit 校验）。

- [ ] **Step 3: gesp-mock-exam**：`grep -rn "test_program\|测试程序" skills/gesp-mock-exam/ | head` 定位模板，同样换 kit 写法。

- [ ] **Step 4: Commit**

```bash
cd /home/admin/git/richie_gesp
git add exam-system/CLAUDE.md skills/convert-exam-to-fill/ skills/gesp-mock-exam/
git commit -m "docs: sync CLAUDE.md + skill templates with judgekit conventions

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11: 隔离端到端验证（普通用户/管理员双视角）

- [ ] **Step 1: 独立应用副本 E2E**（遵守 CLAUDE.md 隔离规范：副本 + 独立 DB + 保留 question_bank 路径）

```sh
rm -rf /tmp/e2e_kit && cp -r /home/admin/git/richie_gesp/exam-system /tmp/e2e_kit
cd /tmp/e2e_kit && rm -rf data && mkdir -p data
```

写 `/tmp/e2e_kit/e2e_kit.js`（node 脚本，process.exit 收尾，不用 node:test 断言防挂死）：
1. `EXAM_DB=/tmp/e2e_kit/data/e2e.db PORT=8792 node server.js` 起隔离实例（后台 spawn）；
2. admin 登录 → 创建普通用户 kid → kid 登录；
3. 选一道已迁移的 kit 题（如 GESP_C++一级 exam_01 prog1）：
   - kid GET `/exam/<id>/prog/prog1`：断言无 `jk::` 字样、无 reference_code 标记、有占位文案、有题解文字；
   - admin GET 同页：断言含 `judgekit.h`/`jk::`；
   - kid POST `/api/judge` 提交 `int main(){}`：断言 200、status 非 ALL_PASS、`cases` 数组非空且有 fail 项；
   - kid GET 下载三 kind：断言 200 且 content-disposition 文件名正确、exp 文件内容=期望输出；
   - kid 提交该题 reference_code：断言 ALL_PASS、cases 全 pass；
4. 全过打印 `E2E ALL PASS`，任何失败打印详情 `process.exit(1)`。

- [ ] **Step 2: 跑 E2E**

```sh
cd /tmp/e2e_kit && node e2e_kit.js
```
预期：`E2E ALL PASS`。失败 → 回主仓修 → 重拷副本重跑。

---

### Task 12: 生产上线

- [ ] **Step 1: 终检**

```sh
cd /home/admin/git/richie_gesp/exam-system
npm test                                  # 全绿
node scripts/verify_bank.js question_bank 2>&1 | tail -2   # 176/176
node scripts/check_kit_migration.js       # 0 败
```

- [ ] **Step 2: DB 一致性备份**（在线 backup API，含 WAL）

```sh
node -e "require('better-sqlite3')('data/exam.db').backup('/tmp/exam-db-backup-'+Date.now()+'.db').then(()=>console.log('BACKUP OK'))"
```

- [ ] **Step 3: 重启生产 8730**（src/*.js 已改，必须重启）

```sh
kill $(ss -tlnp | grep ':8730' | grep -oP 'pid=\K[0-9]+') && sleep 1
NODE_ENV=production nohup node server.js > data/server-$(date +%Y%m%d).log 2>&1 &
sleep 3 && tail -5 data/server-$(date +%Y%m%d).log
```
预期：日志「加载 82 套，失败 0」（或当前实际套数，失败必须 0）、schema v6 迁移日志无报错。

- [ ] **Step 4: 生产冒烟**（admin 视角）

```sh
curl -s -c /tmp/kit_migration/prod_ck.txt -X POST localhost:8730/api/auth/login -H 'Content-Type: application/json' -d '{"username":"admin","password":"admin123"}'
curl -s -b /tmp/kit_migration/prod_ck.txt "localhost:8730/exam/$(curl -s -b /tmp/kit_migration/prod_ck.txt localhost:8730/api/exams | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const l=JSON.parse(s);console.log(l[0].id)})')/prog/prog1" | grep -c 'resultCases'
```
预期 ≥1。有真实普通用户账号则再用其 cookie 复核隐藏生效（没有就跳过，Task 11 已在隔离环境验证过角色逻辑）。

- [ ] **Step 5: 汇报**（不 push，等用户指令）：改动清单、测试数、迁移统计（176 = codemod N + agent M）、A/B 对照结果、生产核对输出。

---

## Self-Review 记录

- **Spec 覆盖**：§5 kit → Task 2；§6 judge/DB → Task 1+2；§7 权限 → Task 4；§8 下载路由 → Task 3；§9 前端 → Task 5；§10 迁移+门禁 → Task 6/7/8/9；§11 错误处理 → collectCases 回退（Task 2）+ 404 族（Task 3）+ null 显示（Task 5）+ 截断帽（Task 2）；§12 测试策略 → 各 Task 内嵌 + Task 11 E2E；§13 上线 → Task 12；§14 范围外 → 计划未触碰（MAX_CONCURRENCY、历史快照页、-std 均未改）。
- **占位符扫描**：无 TBD；所有代码步骤给了完整代码；Task 8 agent prompt 为完整模板。
- **类型一致性**：`cases: [{i, pass, input, actual, expected}]` 在 judge.js collectCases、api.js loadCases、cases.js casesHtml、测试断言四处字段名一致；`cases_json` 列名在 db/judge/api/pages 一致；`jk::` API 名在 judgekit.h/tester_kit.cpp/codemod/agent 规则/文档一致。
- 已知风险点（执行时注意）：① Task 4 夹具加 reference_code 标记可能影响既有用例——Step 1 有先跑 npm test 的门；② Task 7 codemod 对家族 A 变体的匹配率——Step 3 有 15 题阈值决策点；③ api.test.js 未登录状态码断言（401 vs 其他）——Step 1 注明按实际调整。
