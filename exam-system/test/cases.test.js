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
