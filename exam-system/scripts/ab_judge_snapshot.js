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
