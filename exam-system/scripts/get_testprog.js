'use strict';
// 导出某题 test_program 到文件。用法: node scripts/get_testprog.js <exam.json> <qid> <out.cpp>
const fs = require('fs');
const [file, qid, out] = process.argv.slice(2);
if (!file || !qid || !out) { console.error('用法: node scripts/get_testprog.js <exam.json> <qid> <out.cpp>'); process.exit(2); }
const o = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const s of o.sections) for (const q of s.questions || []) {
  if (q.id === qid && q.type === 'programming') { fs.writeFileSync(out, q.answer.test_program); console.log('OK →', out); process.exit(0); }
}
console.error('未找到编程题', qid); process.exit(1);
