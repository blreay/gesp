'use strict';
const express = require('express');
const path = require('path');
const router = express.Router();
const db = require('../services/db');
const qb = require('../services/questionbank');
const countdown = require('../services/countdown');
const grading = require('../services/grading');
const wrongbook = require('../services/wrongbook');
const judge = require('../services/judge');
const sessions = require('../services/examsessions');
const examlog = require('../services/examlog');
const examhistory = require('../services/examhistory');
const aicontext = require('../services/aicontext');
const aiparse = require('../services/aiparse');
const auth = require('../services/auth');

const BANK_DIR = path.join(__dirname, '..', '..', 'question_bank');
const asyncH = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function settingsObj() { return db.allSettings(); }
const COOKIE_NAME = 'exam_sid';
function sessionCookie(token, maxAgeSec) {
  return COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec;
}
const isAdmin = req => !!(req.user && req.user.role === 'admin');

// ---- 认证 ----
router.post('/auth/login', asyncH(async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: '请输入用户名和密码' });
  const r = auth.login(username, password);
  if (!r.ok) return res.status(401).json({ error: r.error });
  res.setHeader('Set-Cookie', sessionCookie(r.token, Math.floor(auth.SESSION_TTL_MS / 1000)));
  res.json({ ok: true, username: r.user.username, role: r.user.role });
}));

router.post('/auth/logout', asyncH(async (req, res) => {
  auth.destroySession(req.sessionToken);
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  res.json({ ok: true });
}));

router.get('/auth/me', asyncH(async (req, res) => {
  res.json({ username: req.user.username, role: req.user.role, note: req.user.note });
}));

// 本人修改密码（需旧密码）
router.post('/auth/password', asyncH(async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  const r = auth.changePassword(req.user.username, oldPassword, newPassword, req.sessionToken);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
}));

// ---- 用户管理（仅管理员，app.js 已做角色门禁）----
router.get('/users', asyncH(async (req, res) => {
  res.json({ users: auth.listUsers() });
}));

router.post('/users', asyncH(async (req, res) => {
  const b = req.body || {};
  try {
    const user = auth.createUser({ username: b.username, password: b.password, role: b.role, note: b.note });
    res.json({ ok: true, user });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

router.patch('/users/:id', asyncH(async (req, res) => {
  if (!Number.isInteger(Number(req.params.id))) return res.status(400).json({ error: '非法的 ID' });
  const b = req.body || {};
  try {
    const user = auth.updateUser(Number(req.params.id), { password: b.password, role: b.role, note: b.note }, req.user.username);
    res.json({ ok: true, user });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

router.delete('/users/:id', asyncH(async (req, res) => {
  if (!Number.isInteger(Number(req.params.id))) return res.status(400).json({ error: '非法的 ID' });
  try {
    auth.deleteUser(Number(req.params.id), req.user.username);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

// ---- 试卷列表（供自动化代理按标题检索试卷）----
router.get('/exams', asyncH(async (req, res) => {
  const rows = qb.listExams();
  const s = settingsObj();
  res.json(rows.map(r => ({
    id: r.id,
    title: r.title,
    subtitle: r.subtitle,
    category: r.category,
    duration_minutes: r.duration_minutes || parseInt(s.default_duration_minutes, 10),
    total_score: r.total_score,
  })));
}));

// ---- 试卷详情（完整卷面，供自动化代理读取题目）----
// 注意：返回的 JSON 含 answer/reference_code 等参考字段，是题库源数据。
// 代理若以"真实应试"为目的，应仅依据题干作答，不要直接照抄参考字段。
router.get('/exams/:examId/detail', asyncH(async (req, res) => {
  const exam = qb.getExam(req.params.examId);
  if (!exam) return res.status(404).json({ error: '试卷不存在' });
  res.json(exam);
}));

// ---- 本卷错题备注（含 AI 解析）：考试页讲评态悬停错题时展示 ----
// 可见性与错题复习页一致：所有登录用户可看（备注内容本就对全部用户在复习页展示）。
router.get('/exams/:examId/wrong-notes', asyncH(async (req, res) => {
  const rows = db.get().prepare('SELECT question_id, note, note_knowledge FROM wrong_questions WHERE exam_id = ?').all(req.params.examId);
  const notes = {};
  for (const r of rows) {
    if (r.note && String(r.note).trim()) notes[r.question_id] = { note: r.note, knowledge: r.note_knowledge || '' };
  }
  res.json({ notes });
}));

// ---- 考试流 ----
router.post('/exams/:examId/start', asyncH(async (req, res) => {
  const exam = qb.getExam(req.params.examId);
  if (!exam) return res.status(404).json({ error: '试卷不存在' });
  const existing = sessions.latestAttempt(req.params.examId);
  const durMs = countdown.durationMs(exam.exam, settingsObj());
  if (existing && existing.status === 'in_progress') {
    return res.json({ attemptId: existing.id, deadlineAt: countdown.deadlineAt(existing, durMs), durationMs: durMs, resumed: true });
  }
  const now = Date.now();
  const info = db.get().prepare(`INSERT INTO exam_attempts(exam_id, status, started_at, username) VALUES (?, 'in_progress', ?, ?)`)
    .run(req.params.examId, now, (req.user && req.user.username) || '');
  res.json({ attemptId: Number(info.lastInsertRowid), deadlineAt: now + durMs, durationMs: durMs, resumed: false });
}));

router.get('/exams/:examId/state', asyncH(async (req, res) => {
  const exam = qb.getExam(req.params.examId);
  if (!exam) return res.status(404).json({ error: '试卷不存在' });
  const s = settingsObj();
  const durMs = countdown.durationMs(exam.exam, s);
  const att = sessions.latestAttempt(req.params.examId);
  const now = Date.now();
  const payload = {
    attempt: null, deadlineAt: null, durationMs: durMs, remainingMs: durMs,
    answers: {}, lastGrade: null,
    remind: { beforeMs: parseInt(s.remind_before_minutes, 10) * 60000, intervalMs: parseInt(s.remind_interval_minutes, 10) * 60000 }
  };
  if (!att) return res.json(payload);
  payload.attempt = { id: att.id, status: att.status, startedAt: att.started_at, submittedAt: att.submitted_at, autoSubmitted: !!att.auto_submitted, totalScore: att.total_score };
  payload.deadlineAt = countdown.deadlineAt(att, durMs);
  payload.remainingMs = countdown.remainingMs(att, durMs, now);
  payload.answers = sessions.answersOf(att.id);
  if (att.status === 'graded') payload.lastGrade = sessions.makeGradePayload(exam, att);
  if (att && att.status === 'in_progress') {
    payload.progStatus = sessions.progVerdicts(req.params.examId, att.id);
  }
  res.json(payload);
}));

router.post('/attempts/:attemptId/answers', asyncH(async (req, res) => {
  const att = db.get().prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  if (!att) return res.status(404).json({ error: '考试不存在' });
  if (att.status !== 'in_progress') return res.status(400).json({ error: '考试已结束，不能继续作答' });
  const { questionId, answer } = req.body || {};
  if (!questionId || answer === undefined || answer === null) return res.status(400).json({ error: '参数缺失' });
  db.get().prepare(`INSERT INTO exam_answers(attempt_id, question_id, answer) VALUES (?, ?, ?)
    ON CONFLICT(attempt_id, question_id) DO UPDATE SET answer = excluded.answer`)
    .run(att.id, String(questionId), String(answer));
  res.json({ ok: true });
}));

// 客观题（选择/判断/填空）未作答清单；编程题不计入交卷门槛
function unansweredObjective(exam, answers) {
  const missing = [];
  for (const sec of exam.sections) {
    (sec.questions || []).forEach((q, qi) => {
      if (q.type === 'programming') return;
      const a = answers[q.id];
      if (a === undefined || a === null || a === '') {
        const label = (q.type === 'choice' ? '选择题' : q.type === 'fill' ? '填空题' : '判断题') + ' 第 ' + (qi + 1) + ' 题';
        missing.push({ qid: q.id, label });
      }
    });
  }
  return missing;
}

router.post('/attempts/:attemptId/grade', asyncH(async (req, res) => {
  const att = db.get().prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  if (!att) return res.status(404).json({ error: '考试不存在' });
  if (att.status === 'graded') return res.status(400).json({ error: '该考试已判分，不能重复判卷' });
  const exam = qb.getExam(att.exam_id);
  if (!exam) return res.status(404).json({ error: '试卷不存在' });

  // 交卷门槛：客观题必须全部作答（编程题除外）；时间到后不自动交卷，补答完仍可交。
  // 例外：管理员可随时交卷，未答客观题按"未作答"计 0 分。
  const missing = unansweredObjective(exam, sessions.answersOf(att.id));
  if (missing.length && !isAdmin(req)) {
    return res.status(400).json({
      error: '还有 ' + missing.length + ' 道客观题未作答，不能交卷',
      missing: missing.map(m => m.label)
    });
  }

  // 编程题：用该 attempt 每题最新提交再评一次
  // 注意：串行重判可能耗时较长（每题编译+运行上限约 1 分多钟）。
  // 单用户场景可接受；Node 18+ 默认请求超时 5 分钟，足以覆盖两道编程题。
  const d = db.get();
  const progQs = [];
  for (const sec of exam.sections) for (const q of sec.questions || []) if (q.type === 'programming') progQs.push(q);
  for (const q of progQs) {
    const sub = d.prepare(`SELECT * FROM prog_submissions WHERE exam_id = ? AND question_id = ? AND attempt_id = ?
      ORDER BY id DESC LIMIT 1`).get(att.exam_id, q.id, att.id);
    if (sub) await judge.judge({ examId: att.exam_id, questionId: q.id, attemptId: att.id, code: sub.code });
  }

  const payload = sessions.makeGradePayload(exam, att);
  const now = Date.now();
  const wrongAdded = [];
  for (const r of payload.results) {
    if (!r.skipped && !r.correct) { wrongbook.recordWrong(att.exam_id, r.qid, now); wrongAdded.push(r.qid); }
  }
  const autoSubmitted = !!(req.body && req.body.auto);
  const finalize = d.transaction(() => {
    d.prepare(`UPDATE exam_attempts SET status = 'graded', submitted_at = ?, auto_submitted = ?,
      score_choice = ?, score_tf = ?, score_fill = ?, score_prog = ?, total_score = ? WHERE id = ?`)
      .run(now, autoSubmitted ? 1 : 0,
        payload.scored.choice, payload.scored.tf, payload.scored.fill || 0, payload.scored.prog, payload.scored.total, att.id);
    examlog.record(att, exam, payload, now, autoSubmitted);
    // 交卷快照：固化本次试卷内容、作答与编程题最后一次提交（retake 会删 attempt，事后无法重建）
    examhistory.record(att, exam, payload, now, autoSubmitted, req.user);
  });
  finalize();
  const s = settingsObj();
  if (s.ai_auto_parse === '1' && wrongAdded.length) {
    const ids = wrongAdded.map(qid => wrongbook.getByQuestion(att.exam_id, qid)).filter(Boolean).map(w => w.id);
    aiparse.enqueue(ids);
  }
  res.json({ ...payload, wrongAdded, autoSubmitted });
}));

// ---- 预览判卷（不终局，仅管理员：预览的对错标记可被反复试错利用）----
router.post('/attempts/:attemptId/preview', asyncH(async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: '预览判卷仅管理员可用' });
  const att = db.get().prepare('SELECT * FROM exam_attempts WHERE id = ?').get(req.params.attemptId);
  if (!att) return res.status(404).json({ error: '考试不存在' });
  if (att.status === 'graded') return res.status(400).json({ error: '已交卷，无需预览判分' });
  const exam = qb.getExam(att.exam_id);
  if (!exam) return res.status(404).json({ error: '试卷不存在' });
  const payload = sessions.makeGradePayload(exam, att);
  res.json({ ...payload, preview: true });
}));

// ---- 重新考试 ----
router.post('/exams/:examId/retake', asyncH(async (req, res) => {
  const exam = qb.getExam(req.params.examId);
  if (!exam) return res.status(404).json({ error: '试卷不存在' });
  const att = sessions.latestAttempt(req.params.examId);
  const d = db.get();
  if (att) {
    d.prepare('DELETE FROM exam_answers WHERE attempt_id = ?').run(att.id);
    d.prepare('DELETE FROM prog_submissions WHERE attempt_id = ?').run(att.id);
    d.prepare('DELETE FROM exam_attempts WHERE id = ?').run(att.id);
  }
  const durMs = countdown.durationMs(exam.exam, settingsObj());
  const now = Date.now();
  const info = d.prepare(`INSERT INTO exam_attempts(exam_id, status, started_at, username) VALUES (?, 'in_progress', ?, ?)`)
    .run(req.params.examId, now, (req.user && req.user.username) || '');
  res.json({ attemptId: Number(info.lastInsertRowid), deadlineAt: now + durMs, durationMs: durMs, resumed: false, cleared: !!att });
}));

// ---- 判题 ----
router.post('/judge', asyncH(async (req, res) => {
  const { examId, questionId, attemptId, code } = req.body || {};
  if (!examId || !questionId || typeof code !== 'string' || !code.trim()) {
    return res.status(400).json({ error: '参数缺失：examId / questionId / code' });
  }
  if (code.length > 200000) return res.status(400).json({ error: '代码过长' });
  const r = await judge.judge({ examId, questionId, attemptId: attemptId || null, code });
  res.json(r);
}));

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

// ---- 错题复习 ----
const ALLOWED_SESSION_FILTER_KEYS = ['level', 'status', 'category', 'keyword', 'type', 'exam'];

router.post('/review/sessions', asyncH(async (req, res) => {
  const filter = {};
  for (const k of ALLOWED_SESSION_FILTER_KEYS) if (req.body && req.body.filter && req.body.filter[k]) filter[k] = req.body.filter[k];
  if (!filter.status) filter.status = 'active';
  const rows = wrongbook.list(filter);
  if (rows.length === 0) return res.status(400).json({ error: '当前筛选条件下没有错题' });
  const items = rows.map(w => {
    const hit = qb.getQuestion(w.exam_id, w.question_id);
    const q = hit ? hit.question : null;
    let type = 'unknown', correctAnswer = null;
    if (q) {
      type = q.type;
      // 普通用户不下发正确答案（判卷/练习页面均不显示）
      if (isAdmin(req)) {
        if (q.type === 'choice') correctAnswer = q.answer;
        else if (q.type === 'tf') correctAnswer = String(q.answer);
        else if (q.type === 'fill') correctAnswer = Array.isArray(q.answer) ? q.answer.join(' 或 ') : String(q.answer);
      }
    }
    return { wrongId: w.id, examId: w.exam_id, questionId: w.question_id, type, level: w.level, correctAnswer };
  });
  let finalItems = items;
  if (filter.type && filter.type !== 'all') finalItems = items.filter(i => i.type === filter.type);
  if (finalItems.length === 0) return res.status(400).json({ error: '当前筛选条件下没有错题' });
  const now = Date.now();
  const info = db.get().prepare('INSERT INTO review_sessions(created_at, filter_json, total) VALUES (?, ?, ?)')
    .run(now, JSON.stringify(filter), finalItems.length);
  const sessionId = Number(info.lastInsertRowid);
  const insItem = db.get().prepare('INSERT OR IGNORE INTO review_session_items(session_id, wrong_id) VALUES (?, ?)');
  for (const it of finalItems) insItem.run(sessionId, it.wrongId);
  res.json({ sessionId, total: finalItems.length, items: finalItems });
}));

// 客观题批量判分（编程题走 /review/sessions/:id/prog 单独记录）
router.post('/review/sessions/:id/grade', asyncH(async (req, res) => {
  if (!Number.isInteger(Number(req.params.id))) return res.status(400).json({ error: '非法的 ID' });
  const session = db.get().prepare('SELECT * FROM review_sessions WHERE id = ?').get(req.params.id);
  if (!session) return res.status(404).json({ error: '复习会话不存在' });
  const answers = (req.body && req.body.answers) || {};
  const d = db.get();
  const itemRows = d.prepare(`SELECT rsi.wrong_id, w.exam_id, w.question_id FROM review_session_items rsi
    JOIN wrong_questions w ON w.id = rsi.wrong_id WHERE rsi.session_id = ?`).all(session.id);
  const now = Date.now();
  const results = [];
  let correctCount = 0;
  const upAns = d.prepare(`INSERT INTO review_answers(session_id, wrong_id, answer, correct) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, wrong_id) DO UPDATE SET answer = excluded.answer, correct = excluded.correct`);
  for (const it of itemRows) {
    if (!(String(it.wrong_id) in answers)) continue; // 未答跳过
    const hit = qb.getQuestion(it.exam_id, it.question_id);
    if (!hit) continue;
    const q = hit.question;
    if (q.type === 'programming') continue; // 编程题走单独端点
    const user = String(answers[String(it.wrong_id)]);
    const correct = q.type === 'choice' ? user === q.answer
      : q.type === 'fill' ? grading.matchFill(user, q.answer)
      : grading.normalizeTf(user) === q.answer;
    upAns.run(session.id, it.wrong_id, String(user), correct ? 1 : 0);
    const updated = correct ? wrongbook.recordRight(it.wrong_id, now) : wrongbook.recordWrong(it.exam_id, it.question_id, now);
    if (correct) correctCount++;
    results.push({ wrongId: it.wrong_id, correct, newLevel: updated.level, newStatus: updated.status });
  }
  const done = d.prepare('SELECT COUNT(*) c FROM review_answers WHERE session_id = ?').get(session.id).c;
  d.prepare(`UPDATE review_sessions SET correct_count = (SELECT COUNT(*) FROM review_answers WHERE session_id = ? AND correct = 1), finished = ? WHERE id = ?`)
    .run(session.id, done >= session.total ? 1 : 0, session.id);
  res.json({ correctCount, results });
}));

// 复习中编程题判出结果后调用
router.post('/review/sessions/:id/prog', asyncH(async (req, res) => {
  if (!Number.isInteger(Number(req.params.id))) return res.status(400).json({ error: '非法的 ID' });
  const session = db.get().prepare('SELECT * FROM review_sessions WHERE id = ?').get(req.params.id);
  if (!session) return res.status(404).json({ error: '复习会话不存在' });
  const { wrongId, allPassed } = req.body || {};
  const passed = allPassed === true;
  const w = wrongbook.get(Number(wrongId));
  if (!w) return res.status(404).json({ error: '错题不存在' });
  const now = Date.now();
  db.get().prepare(`INSERT INTO review_answers(session_id, wrong_id, answer, correct) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, wrong_id) DO UPDATE SET answer = excluded.answer, correct = excluded.correct`)
    .run(session.id, w.id, 'prog:' + (passed ? 'pass' : 'fail'), passed ? 1 : 0);
  const updated = passed ? wrongbook.recordRight(w.id, now) : wrongbook.recordWrong(w.exam_id, w.question_id, now);
  const done = db.get().prepare('SELECT COUNT(*) c FROM review_answers WHERE session_id = ?').get(session.id).c;
  db.get().prepare(`UPDATE review_sessions SET correct_count = (SELECT COUNT(*) FROM review_answers WHERE session_id = ? AND correct = 1), finished = ? WHERE id = ?`)
    .run(session.id, done >= session.total ? 1 : 0, session.id);
  res.json({ ok: true, newLevel: updated.level, newStatus: updated.status });
}));

// ---- 错题管理 ----
router.patch('/wrong/:id', asyncH(async (req, res) => {
  if (!Number.isInteger(Number(req.params.id))) return res.status(400).json({ error: '非法的 ID' });
  const w = wrongbook.get(Number(req.params.id));
  if (!w) return res.status(404).json({ error: '错题不存在' });
  const b = req.body || {};
  if (b.note !== undefined || b.note_knowledge !== undefined) {
    wrongbook.setNote(w.id, b.note !== undefined ? b.note : w.note, b.note_knowledge !== undefined ? b.note_knowledge : w.note_knowledge);
  }
  if (b.status === 'mastered' || b.status === 'active') wrongbook.setStatus(w.id, b.status);
  res.json({ ok: true });
}));

router.delete('/wrong/:id', asyncH(async (req, res) => {
  if (!Number.isInteger(Number(req.params.id))) return res.status(400).json({ error: '非法的 ID' });
  const w = wrongbook.get(Number(req.params.id));
  if (!w) return res.status(404).json({ error: '错题不存在' });
  wrongbook.remove(w.id);
  res.json({ ok: true });
}));

// ---- AI解析：组装首条提示词（逻辑在 aicontext 服务，供端点与后台任务共用）----
router.get('/wrong/:id/ai-context', asyncH(async (req, res) => {
  const r = aicontext.buildMessage(req.params.id);
  if (r.error) {
    return res.status(r.error === '非法的 ID' ? 400 : 404).json({ error: r.error });
  }
  const s = db.allSettings();
  res.json({
    message: r.message,
    config: { baseUrl: s.ai_base_url, apiKey: s.ai_api_key, model: s.ai_model, showThinking: s.ai_show_thinking === '1' }
  });
}));

// ---- AI对话代理（避免前端直连 HTTP 的 liteLLM 触发混合内容拦截）----
// 前端把对话 messages 发给本端点（同源），由后端转发到 liteLLM 并以 SSE 流式回传。
router.post('/ai/chat', asyncH(async (req, res) => {
  const messages = req.body && req.body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'messages 不能为空' });
  const s = db.allSettings();
  const baseUrl = String(s.ai_base_url || '').replace(/\/$/, '');
  if (!baseUrl) return res.status(400).json({ error: '未配置 ai_base_url' });
  const showThinking = s.ai_show_thinking === '1';

  // 走 OpenAI 兼容端点（liteLLM/vLLM）。关键：用 chat_template_kwargs.enable_thinking
  // 控制 Qwen3 的思考过程——关闭则模型直接给出最终答案（不输出推理链、不截断、无冗余），
  // 开启则输出完整推理链（前端再折叠）。这是同源后端代理，避免前端直连 HTTP 的混合内容拦截。
  let upstream;
  try {
    upstream = await fetch(baseUrl + '/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + (s.ai_api_key || '')
      },
      body: JSON.stringify({
        model: s.ai_model,
        max_tokens: parseInt(s.ai_max_tokens, 10) || 8192,
        messages,
        stream: true,
        chat_template_kwargs: { enable_thinking: showThinking }
      })
    });
  } catch (e) {
    return res.status(502).json({ error: '无法连接 AI 服务：' + e.message });
  }

  // 以 SSE 流式把上游响应转发给前端
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  if (!upstream.ok || !upstream.body) {
    const txt = await upstream.text().catch(() => '');
    res.write('data: ' + JSON.stringify({ type: 'error', error: 'AI 服务返回 HTTP ' + upstream.status + (txt ? '：' + txt.slice(0, 300) : '') }) + '\n\n');
    res.end();
    return;
  }
  const reader = upstream.body.getReader();
  const dec = new TextDecoder();
  req.on('close', () => { try { reader.cancel(); } catch (e) {} });
  (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(dec.decode(value, { stream: true }));
      }
      res.end();
    } catch (e) {
      try { res.end(); } catch (e2) {}
    }
  })();
}));

// ---- AI 自动解析后台任务 ----
router.get('/ai-parse/status', asyncH(async (req, res) => {
  res.json(aiparse.status());
}));
router.post('/ai-parse/abort', asyncH(async (req, res) => {
  aiparse.abort();
  res.json({ ok: true });
}));
router.post('/ai-parse/full', asyncH(async (req, res) => {
  const rows = db.get().prepare("SELECT id FROM wrong_questions WHERE TRIM(COALESCE(note,'')) = ''").all();
  const queued = aiparse.enqueue(rows.map(r => r.id));
  res.json({ queued });
}));

// ---- 配置 ----
const SETTING_KEYS = Object.keys(db.DEFAULT_SETTINGS);

router.get('/settings', asyncH(async (req, res) => {
  res.json({ settings: db.allSettings(), allowedKeys: SETTING_KEYS });
}));

router.post('/settings', asyncH(async (req, res) => {
  const b = req.body || {};
  let changed = 0;
  for (const k of SETTING_KEYS) {
    if (!(k in b)) continue;
    const v = String(b[k]).trim();
    // ai_system_prompt 允许置空（空则由 aicontext 回退内置默认提示词）；其余键仍跳过空值
    if (v !== '' || k === 'ai_system_prompt') { db.setSetting(k, v); changed++; }
  }
  res.json({ ok: true, changed });
}));

// ---- 题库重扫 ----
router.post('/questionbank/rescan', asyncH(async (req, res) => {
  const r = qb.scan(BANK_DIR);
  res.json({ loaded: r.loaded.length, failed: r.failed.length, failedFiles: r.failed.map(f => ({ file: f.file, errors: f.errors })) });
}));

module.exports = router;
module.exports.BANK_DIR = BANK_DIR;
