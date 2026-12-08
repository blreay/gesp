'use strict';
// 家族 A（runProgram 模板型）→ judgekit 保守迁移（Strategy 2：不改 runProgram，只在比较点插 jk::record）。
// 这样完整保留各变体的运行/重定向语义（2>&1 vs 2>/dev/null、/tmp 命名等），不改变任何判题结论。
// 三步变换：① 最后一个 #include 后插 judgekit.h；② 比较点 if(<actual>==<exp>) 前插
//   bool jk_ok=(...); jk::record(<input>,<actual>,<exp>,jk_ok); 并把 if 条件换成 jk_ok（body/else 原样保留）；
//   ③ main 最后一个 return 前插 jk::finish();
// 任一步匹配数 ≠ 1 → 该题不动，进人工清单。JSON 用字面量唯一替换回写（保原格式）。
// 用法: node scripts/migrate_kit_familyA.js [--write] [题库目录]
const fs = require('fs');
const path = require('path');
const WRITE = process.argv.includes('--write');
const BANK = path.resolve(process.argv.filter((a, i) => i > 1 && !a.startsWith('--'))[0] || path.join(__dirname, '..', 'question_bank'));

// ---- 迷你解析器 ----
// 从 src[openIdx]=='(' 起返回匹配 ')' 的下标（处理字符串/字符字面量与嵌套）。找不到返回 -1。
function matchParen(src, openIdx) {
  let depth = 0, inStr = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}
// 在 cond 中找顶层 '=='（排除 !=、<=、>=、===），返回下标或 -1。
function topLevelEq(cond) {
  let depth = 0, inStr = null;
  for (let i = 0; i < cond.length; i++) {
    const ch = cond[i];
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && ch === '=' && cond[i + 1] === '=') {
      const prev = cond[i - 1], next2 = cond[i + 2];
      if (prev === '!' || prev === '=' || prev === '<' || prev === '>') continue;
      if (next2 === '=') continue; // ===
      return i;
    }
  }
  return -1;
}
// 顶层逗号分割实参
function splitArgs(s) {
  const out = []; let depth = 0, inStr = null, cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { cur += ch; if (ch === '\\') { cur += s[++i]; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') { depth++; cur += ch; continue; }
    if (ch === ')' || ch === ']') { depth--; cur += ch; continue; }
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map(x => x.trim());
}

function transform(tp) {
  let src = tp;

  // ① include 注入
  if (!/^#include/m.test(src)) return { ok: false, why: '无 #include 锚点' };
  const incIdx = src.lastIndexOf('#include');
  const lineEnd = src.indexOf('\n', incIdx);
  if (lineEnd < 0) return { ok: false, why: '#include 行无换行' };
  src = src.slice(0, lineEnd + 1) + '#include "judgekit.h"\n' + src.slice(lineEnd + 1);

  // ② 定位 runProgram 调用点：`<actualVar> = runProgram(<path>, <input>);`
  //    LHS 允许数组下标形式（如 actualOutputs[i]）
  const callRe = /(\w+(?:\s*\[[^\]]*\])?)\s*=\s*runProgram\s*\(/g;
  let cm, calls = [];
  while ((cm = callRe.exec(src))) calls.push({ actualVar: cm[1], openParen: cm.index + cm[0].length - 1 });
  if (calls.length !== 1) return { ok: false, why: 'runProgram 调用点数=' + calls.length };
  const call = calls[0];
  const closeParen = matchParen(src, call.openParen);
  if (closeParen < 0) return { ok: false, why: 'runProgram 实参括号不匹配' };
  const args = splitArgs(src.slice(call.openParen + 1, closeParen));
  if (args.length !== 2) return { ok: false, why: 'runProgram 实参数=' + args.length + '（非2，可能带timeout）' };
  const inputExpr = args[1];
  const actualVar = call.actualVar.replace(/\s+/g, '');

  // ③ 定位比较 if：条件为顶层 ==，且恰有一侧操作数含 actualVar（词边界；允许 normalize(actual) 这类包裹）
  const baseName = actualVar.split('[')[0];
  const varRe = new RegExp('\\b' + baseName + '\\b');
  const ifRe = /\bif\s*\(/g;
  let im, hits = [];
  while ((im = ifRe.exec(src))) {
    const op = im.index + im[0].length - 1;
    const cp = matchParen(src, op);
    if (cp < 0) continue;
    const cond = src.slice(op + 1, cp);
    const eq = topLevelEq(cond);
    if (eq < 0) continue;
    const lhs = cond.slice(0, eq).trim(), rhs = cond.slice(eq + 2).trim();
    const lHas = varRe.test(lhs), rHas = varRe.test(rhs);
    if (lHas === rHas) continue; // 0 侧或 2 侧含变量都跳过
    const actualSide = lHas ? lhs : rhs;
    const expected = lHas ? rhs : lhs;
    hits.push({ ifStart: im.index, condEnd: cp, cond, actualSide, expected });
  }
  if (hits.length !== 1) return { ok: false, why: '比较 if 匹配数=' + hits.length };
  const h = hits[0];
  const replacement =
    'bool jk_ok = (' + h.cond.trim() + '); ' +
    'jk::record(' + inputExpr + ', ' + h.actualSide + ', ' + h.expected + ', jk_ok); ' +
    'if (jk_ok)';
  // 只替换 if 头（保留其后 body/else 原样）；在同一处替换
  src = src.slice(0, h.ifStart) + replacement + src.slice(h.condEnd + 1);
  // jk_ok 声明需与后续 if 在同作用域；上面已把三者写在原 if 位置，缩进保留 leadIndent（原样在 slice 中）

  // ④ main 最后一个 return 前插 jk::finish();
  const lastBrace = src.lastIndexOf('\n}');
  if (lastBrace < 0) return { ok: false, why: '找不到 main 收尾' };
  const before = src.slice(0, lastBrace);
  const lastReturn = before.lastIndexOf('return ');
  if (lastReturn < 0) return { ok: false, why: 'main 无 return' };
  const retLineStart = before.lastIndexOf('\n', lastReturn) + 1;
  const retIndent = before.slice(retLineStart, lastReturn).match(/^\s*/)[0];
  src = before.slice(0, retLineStart) + retIndent + 'jk::finish();\n' + before.slice(retLineStart) + src.slice(lastBrace);

  return { ok: true, src };
}

const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.exam.json')) files.push(p); } })(BANK);

const done = [], manual = [];
for (const file of files) {
  const raw = fs.readFileSync(file, 'utf8');
  const o = JSON.parse(raw);
  let rawOut = raw, changed = false;
  for (const s of o.sections) {
    if (s.question_type !== 'programming') continue;
    for (const q of s.questions || []) {
      const tp = q.answer && q.answer.test_program;
      if (!tp || tp.includes('TESTER_PLACEHOLDER_SOURCE')) continue;
      if (tp.includes('judgekit.h')) continue;
      if (!/runProgram\s*\(/.test(tp)) { manual.push({ file, qid: q.id, why: '非家族A(无runProgram)' }); continue; }
      const r = transform(tp);
      if (!r.ok) { manual.push({ file, qid: q.id, why: r.why }); continue; }
      const oldLit = JSON.stringify(tp), newLit = JSON.stringify(r.src);
      const n = rawOut.split(oldLit).length - 1;
      if (n !== 1) { manual.push({ file, qid: q.id, why: '字面量出现' + n + '次' }); continue; }
      rawOut = rawOut.replace(oldLit, () => newLit); // 函数 replacer：避免 newLit 中 $'/$&/$n 被当替换模式展开
      changed = true;
      done.push({ file, qid: q.id });
    }
  }
  if (changed && WRITE) fs.writeFileSync(file, rawOut);
}

console.log('迁移成功', done.length, '题；人工清单', manual.length, '题');
fs.mkdirSync('/tmp/kit_migration', { recursive: true });
fs.writeFileSync('/tmp/kit_migration/familyA_done.json', JSON.stringify(done, null, 2));
fs.writeFileSync('/tmp/kit_migration/manual_list.json', JSON.stringify(manual, null, 2));
const byWhy = {};
for (const x of manual) byWhy[x.why] = (byWhy[x.why] || 0) + 1;
console.log('人工原因分布:', JSON.stringify(byWhy, null, 1));
if (!WRITE) console.log('（dry-run，未写盘；加 --write 生效）');
else console.log('（已写盘）');
