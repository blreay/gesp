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
