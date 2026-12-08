'use strict';
// 已迁移（test_program 含 judgekit.h）题目的判题链路门禁，走真实 judge 管线：
//  - 有 reference_code：以参考代码判题，必须 ALL_PASS 且 cases 完整（每条 pass=true，input/actual/expected 三工件非空）。
//  - 无 reference_code：以 trivial 学生（int main(){return 0;}）判题，cases 必须为合法非空数组
//    （每条含 i/pass；工件字段允许为空串但不得缺 result.json → cases=null 即失败）。
// 任一失败退出码非 0。用法: node scripts/check_kit_migration.js [题库目录]
const fs = require('fs');
const path = require('path');
const os = require('os');
const BANK = path.resolve(process.argv[2] || path.join(__dirname, '..', 'question_bank'));
const NOOP = '#include <iostream>\nint main(){ return 0; }\n';
// 既有问题白名单（迁移前即存在，非 judgekit 迁移引入）：key=examId:qid → 期望的失败 status
const KNOWN_ISSUES = {
  'hd_oi_2025:p2': 'TESTER_BUILD_ERROR', // tester 依赖 boost/multiprecision 头文件，本机未安装（迁移前同样编译不过）
};

const db = require('../src/services/db');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-kit-'));
db.init(path.join(dir, 'check.db'));
const qb = require('../src/services/questionbank');
qb.scan(BANK);
const judge = require('../src/services/judge');

const targets = [];
for (const e of qb.listExams()) {
  const x = qb.getExam(e.id);
  if (!x) continue;
  for (const s of x.sections) if (s.question_type === 'programming') for (const q of s.questions) {
    const tp = (q.answer && q.answer.test_program) || '';
    if (!tp.includes('judgekit.h')) continue;
    targets.push({ examId: e.id, qid: q.id, title: q.title || q.id, ref: (q.answer.reference_code || '').trim() });
  }
}

(async () => {
  let ok = 0;
  const fails = [];
  for (const t of targets) {
    const label = t.examId + ' ' + t.qid + ' ' + t.title;
    const known = KNOWN_ISSUES[t.examId + ':' + t.qid];
    if (known) {
      // 白名单题：以 noop 判题，status 必须与既有失败模式一致，一致则计为通过（带 WARN）
      try {
        const r = await judge.judge({ examId: t.examId, questionId: t.qid, attemptId: null, code: NOOP });
        if (r.status === known) { ok++; console.log('WARN', label, '既有问题 status=' + r.status + '（白名单，迁移前后一致）'); continue; }
        fails.push(label + ' → 白名单期望 ' + known + ' 实际 ' + r.status);
        continue;
      } catch (e) { fails.push(label + ' → 白名单题异常 ' + e.message); continue; }
    }
    try {
      const code = t.ref ? t.ref : NOOP;
      const r = await judge.judge({ examId: t.examId, questionId: t.qid, attemptId: null, code });
      if (!r.cases || !Array.isArray(r.cases) || r.cases.length === 0) {
        fails.push(label + ' → cases 缺失/为空（result.json 未产出？）status=' + r.status);
        continue;
      }
      let bad = null;
      for (const c of r.cases) {
        if (typeof c.i !== 'number' || typeof c.pass !== 'boolean') { bad = 'case 字段非法 ' + JSON.stringify(c).slice(0, 80); break; }
        if (t.ref) {
          if (!c.pass) { bad = 'ref 未全过 case#' + c.i; break; }
          if (c.input == null || c.actual == null || c.expected == null) { bad = 'case#' + c.i + ' 工件缺失'; break; }
        }
      }
      if (bad) { fails.push(label + ' → ' + bad); continue; }
      if (t.ref && r.status !== 'ALL_PASS') { fails.push(label + ' → status=' + r.status + '（期望 ALL_PASS）'); continue; }
      ok++;
      console.log('OK', label, t.ref ? 'ALL_PASS ' + r.cases.length + ' cases' : 'noop cases=' + r.cases.length);
    } catch (e) {
      fails.push(label + ' → 异常 ' + e.message);
    }
  }
  console.log('\n门禁完成：' + ok + '/' + targets.length + ' 通过');
  if (fails.length) { console.log('失败清单:'); for (const f of fails) console.log(' -', f); }
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(fails.length ? 1 : 0);
})();
