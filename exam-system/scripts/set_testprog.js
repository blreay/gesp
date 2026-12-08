'use strict';
// 用文件内容替换某题 test_program。用法: node scripts/set_testprog.js <exam.json> <qid> <newSource.cpp>
// 外科手术式：把新旧字符串各自 JSON 序列化成字面量后在原始文本上做唯一替换，其余字节不动。
const fs = require('fs');
const [file, qid, srcFile] = process.argv.slice(2);
if (!file || !qid || !srcFile) { console.error('用法: node scripts/set_testprog.js <exam.json> <qid> <newSource.cpp>'); process.exit(2); }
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
// 必须用函数 replacer：newLit 含 $'/$&/$n 等序列时字符串 replace 会做模式展开损坏文件
fs.writeFileSync(file, raw.replace(oldLit, () => newLit));
console.log('OK 写回', file, qid);
