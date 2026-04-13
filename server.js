/**
 * server.js - Express REST API 服务
 * 所有 API 路由均以 /api 开头
 */
const express = require('express');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const path    = require('path');
const db      = require('./database');

const app    = express();
const PORT   = 3000;
const SECRET = 'attendance_jwt_secret_2024'; // 生产环境应从环境变量读取

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));  // 托管前端静态文件

// ─────────────────────────────────────────────
//  工具函数
// ─────────────────────────────────────────────

/** 将 HH:MM 转为当天分钟数，方便比较 */
function toMinutes(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** 获取今日本地日期字符串 YYYY-MM-DD */
function today() {
  return new Date().toLocaleDateString('sv'); // sv 地区格式即 YYYY-MM-DD
}

/** 获取当前本地时间 HH:MM:SS */
function nowTime() {
  return new Date().toLocaleTimeString('en-GB');
}

/**
 * 根据打卡时间计算考勤状态
 * @param {string} clockIn   HH:MM:SS
 * @param {string} clockOut  HH:MM:SS | null
 * @param {string} workStart HH:MM
 * @param {string} workEnd   HH:MM
 */
function calcStatus(clockIn, clockOut, workStart, workEnd) {
  const LATE_THRESHOLD  = 5;  // 迟到宽限 5 分钟
  const EARLY_THRESHOLD = 5;  // 早退宽限 5 分钟

  const inMin  = toMinutes(clockIn?.slice(0, 5));
  const outMin = clockOut ? toMinutes(clockOut.slice(0, 5)) : null;
  const startMin = toMinutes(workStart);
  const endMin   = toMinutes(workEnd);

  const late  = inMin  > startMin + LATE_THRESHOLD;
  const early = outMin !== null && outMin < endMin - EARLY_THRESHOLD;

  if (late && early)  return 'late_and_early';
  if (late)           return 'late';
  if (early)          return 'early_departure';
  return 'normal';
}

// ─────────────────────────────────────────────
//  JWT 中间件
// ─────────────────────────────────────────────
function auth(req, res, next) {
  const header = req.headers['authorization'];
  if (!header) return res.status(401).json({ error: '未提供 Token' });
  const token = header.split(' ')[1];
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Token 无效或已过期' });
  }
}

/** 仅管理员可访问 */
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: '权限不足' });
  next();
}

// ─────────────────────────────────────────────
//  AUTH 路由
// ─────────────────────────────────────────────

/** POST /api/auth/login  用户登录 */
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: '账号和密码不能为空' });

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !bcrypt.compareSync(password, user.password))
    return res.status(401).json({ error: '账号或密码错误' });

  const token = jwt.sign(
    { id: user.id, username: user.username, name: user.name, role: user.role },
    SECRET,
    { expiresIn: '8h' }
  );
  res.json({ token, user: { id: user.id, name: user.name, role: user.role, department: user.department } });
});

/** GET /api/auth/me  获取当前用户信息 */
app.get('/api/auth/me', auth, (req, res) => {
  const user = db.prepare('SELECT id,username,name,role,department,work_start,work_end FROM users WHERE id=?')
                 .get(req.user.id);
  res.json(user);
});

// ─────────────────────────────────────────────
//  ATTENDANCE（打卡）路由
// ─────────────────────────────────────────────

/** POST /api/attendance/clock-in  上班打卡 */
app.post('/api/attendance/clock-in', auth, (req, res) => {
  const date = today();
  const user = db.prepare('SELECT work_start, work_end FROM users WHERE id=?').get(req.user.id);
  const existing = db.prepare('SELECT * FROM attendance WHERE user_id=? AND date=?').get(req.user.id, date);

  if (existing?.clock_in) return res.status(400).json({ error: '今日已打卡签到' });

  const clockIn = nowTime();
  if (existing) {
    db.prepare('UPDATE attendance SET clock_in=? WHERE id=?').run(clockIn, existing.id);
  } else {
    db.prepare('INSERT INTO attendance (user_id,date,clock_in) VALUES (?,?,?)').run(req.user.id, date, clockIn);
  }

  // 判断是否迟到
  const status = calcStatus(clockIn, null, user.work_start, user.work_end);
  db.prepare("UPDATE attendance SET status=? WHERE user_id=? AND date=?").run(status, req.user.id, date);

  const lateMin = Math.max(0, toMinutes(clockIn.slice(0,5)) - toMinutes(user.work_start));
  res.json({ message: status === 'late' ? `签到成功，迟到 ${lateMin} 分钟` : '签到成功', clockIn, status });
});

/** POST /api/attendance/clock-out  下班打卡 */
app.post('/api/attendance/clock-out', auth, (req, res) => {
  const date = today();
  const user    = db.prepare('SELECT work_start, work_end FROM users WHERE id=?').get(req.user.id);
  const record  = db.prepare('SELECT * FROM attendance WHERE user_id=? AND date=?').get(req.user.id, date);

  if (!record?.clock_in) return res.status(400).json({ error: '尚未签到，无法签退' });
  if (record.clock_out)  return res.status(400).json({ error: '今日已打卡签退' });

  const clockOut = nowTime();
  const status   = calcStatus(record.clock_in, clockOut, user.work_start, user.work_end);

  // 计算加班分钟（超出下班时间部分）
  const outMin  = toMinutes(clockOut.slice(0, 5));
  const endMin  = toMinutes(user.work_end);
  const OT_MIN  = 30; // 至少超出 30 分钟才算加班
  const otMinutes = outMin > endMin + OT_MIN ? outMin - endMin : 0;
  const isOT    = otMinutes > 0 ? 1 : 0;

  db.prepare(`UPDATE attendance SET clock_out=?, status=?, is_overtime=?, overtime_minutes=? WHERE id=?`)
    .run(clockOut, status, isOT, otMinutes, record.id);

  const msg = [
    '签退成功',
    status === 'early_departure' ? '（早退）' : '',
    isOT ? `，加班 ${otMinutes} 分钟` : ''
  ].join('');
  res.json({ message: msg, clockOut, status, overtimeMinutes: otMinutes });
});

/** GET /api/attendance/today  查看今日出勤 */
app.get('/api/attendance/today', auth, (req, res) => {
  const record = db.prepare('SELECT * FROM attendance WHERE user_id=? AND date=?').get(req.user.id, today());
  res.json(record || null);
});

/** GET /api/attendance/history?page=1&pageSize=20  历史记录（本人） */
app.get('/api/attendance/history', auth, (req, res) => {
  const page     = Math.max(1, parseInt(req.query.page)     || 1);
  const pageSize = Math.min(100, parseInt(req.query.pageSize) || 20);
  const offset   = (page - 1) * pageSize;

  const total = db.prepare('SELECT COUNT(*) as c FROM attendance WHERE user_id=?').get(req.user.id).c;
  const rows  = db.prepare('SELECT * FROM attendance WHERE user_id=? ORDER BY date DESC LIMIT ? OFFSET ?')
                  .all(req.user.id, pageSize, offset);
  res.json({ total, page, pageSize, rows });
});

/** GET /api/attendance/monthly?year=2024&month=4  本月统计 */
app.get('/api/attendance/monthly', auth, (req, res) => {
  const now   = new Date();
  const year  = req.query.year  || now.getFullYear();
  const month = req.query.month || (now.getMonth() + 1);
  const prefix = `${year}-${String(month).padStart(2,'0')}`;

  const rows = db.prepare("SELECT * FROM attendance WHERE user_id=? AND date LIKE ? ORDER BY date")
                 .all(req.user.id, `${prefix}%`);

  const stat = {
    total:           rows.length,
    normal:          rows.filter(r => r.status === 'normal').length,
    late:            rows.filter(r => r.status === 'late' || r.status === 'late_and_early').length,
    earlyDeparture:  rows.filter(r => r.status === 'early_departure' || r.status === 'late_and_early').length,
    absent:          rows.filter(r => r.status === 'absent').length,
    overtime:        rows.filter(r => r.is_overtime).length,
    totalOTMinutes:  rows.reduce((s, r) => s + (r.overtime_minutes || 0), 0),
    rows
  };
  res.json(stat);
});

// ─────────────────────────────────────────────
//  LEAVE（请假）路由
// ─────────────────────────────────────────────

/** POST /api/leave  提交请假申请 */
app.post('/api/leave', auth, (req, res) => {
  const { start_date, end_date, leave_type, reason } = req.body;
  if (!start_date || !end_date || !leave_type)
    return res.status(400).json({ error: '缺少必填字段' });
  if (start_date > end_date)
    return res.status(400).json({ error: '开始日期不能晚于结束日期' });

  const id = db.prepare(
    'INSERT INTO leave_requests (user_id,start_date,end_date,leave_type,reason) VALUES (?,?,?,?,?)'
  ).run(req.user.id, start_date, end_date, leave_type, reason || '').lastInsertRowid;

  res.json({ message: '请假申请已提交，等待审批', id });
});

/** GET /api/leave  查看本人请假记录 */
app.get('/api/leave', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM leave_requests WHERE user_id=? ORDER BY created_at DESC').all(req.user.id);
  res.json(rows);
});

/** GET /api/leave/all  [管理员] 查看所有请假申请 */
app.get('/api/leave/all', auth, adminOnly, (req, res) => {
  const rows = db.prepare(`
    SELECT lr.*, u.name, u.department
    FROM leave_requests lr
    JOIN users u ON u.id = lr.user_id
    ORDER BY lr.created_at DESC
  `).all();
  res.json(rows);
});

/** PUT /api/leave/:id/approve  [管理员] 审批请假 */
app.put('/api/leave/:id/approve', auth, adminOnly, (req, res) => {
  const { status } = req.body; // 'approved' | 'rejected'
  if (!['approved', 'rejected'].includes(status))
    return res.status(400).json({ error: '无效状态' });

  const leave = db.prepare('SELECT * FROM leave_requests WHERE id=?').get(req.params.id);
  if (!leave) return res.status(404).json({ error: '申请不存在' });
  if (leave.status !== 'pending') return res.status(400).json({ error: '该申请已处理' });

  db.prepare("UPDATE leave_requests SET status=?, approved_by=?, approved_at=datetime('now','localtime') WHERE id=?")
    .run(status, req.user.id, req.params.id);

  // 审批通过：在考勤表中自动标记请假状态
  if (status === 'approved') {
    const user = db.prepare('SELECT work_start,work_end FROM users WHERE id=?').get(leave.user_id);
    let cur = new Date(leave.start_date);
    const end = new Date(leave.end_date);
    while (cur <= end) {
      const d = cur.toLocaleDateString('sv');
      const exists = db.prepare('SELECT id FROM attendance WHERE user_id=? AND date=?').get(leave.user_id, d);
      if (exists) {
        db.prepare("UPDATE attendance SET status='leave', note='请假' WHERE id=?").run(exists.id);
      } else {
        db.prepare("INSERT OR IGNORE INTO attendance (user_id,date,status,note) VALUES (?,?,'leave','请假')")
          .run(leave.user_id, d);
      }
      cur.setDate(cur.getDate() + 1);
    }
  }

  res.json({ message: `申请已${status === 'approved' ? '批准' : '拒绝'}` });
});

// ─────────────────────────────────────────────
//  OVERTIME（加班）路由
// ─────────────────────────────────────────────

/** POST /api/overtime  提交加班申请 */
app.post('/api/overtime', auth, (req, res) => {
  const { date, planned_start, planned_end, reason } = req.body;
  if (!date || !planned_start || !planned_end)
    return res.status(400).json({ error: '缺少必填字段' });

  const id = db.prepare(
    'INSERT INTO overtime_requests (user_id,date,planned_start,planned_end,reason) VALUES (?,?,?,?,?)'
  ).run(req.user.id, date, planned_start, planned_end, reason || '').lastInsertRowid;

  res.json({ message: '加班申请已提交', id });
});

/** GET /api/overtime  本人加班记录 */
app.get('/api/overtime', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM overtime_requests WHERE user_id=? ORDER BY created_at DESC').all(req.user.id);
  res.json(rows);
});

/** GET /api/overtime/all  [管理员] 所有加班申请 */
app.get('/api/overtime/all', auth, adminOnly, (req, res) => {
  const rows = db.prepare(`
    SELECT o.*, u.name, u.department
    FROM overtime_requests o
    JOIN users u ON u.id = o.user_id
    ORDER BY o.created_at DESC
  `).all();
  res.json(rows);
});

/** PUT /api/overtime/:id/approve  [管理员] 审批加班 */
app.put('/api/overtime/:id/approve', auth, adminOnly, (req, res) => {
  const { status } = req.body;
  if (!['approved', 'rejected'].includes(status))
    return res.status(400).json({ error: '无效状态' });

  const ot = db.prepare('SELECT * FROM overtime_requests WHERE id=?').get(req.params.id);
  if (!ot)              return res.status(404).json({ error: '申请不存在' });
  if (ot.status !== 'pending') return res.status(400).json({ error: '该申请已处理' });

  db.prepare('UPDATE overtime_requests SET status=?, approved_by=? WHERE id=?')
    .run(status, req.user.id, req.params.id);

  res.json({ message: `加班申请已${status === 'approved' ? '批准' : '拒绝'}` });
});

// ─────────────────────────────────────────────
//  ADMIN（管理员）路由
// ─────────────────────────────────────────────

/** GET /api/admin/users  获取所有员工 */
app.get('/api/admin/users', auth, adminOnly, (req, res) => {
  const rows = db.prepare('SELECT id,username,name,role,department,work_start,work_end,created_at FROM users').all();
  res.json(rows);
});

/** POST /api/admin/users  新增员工 */
app.post('/api/admin/users', auth, adminOnly, (req, res) => {
  const { username, password, name, department, work_start, work_end } = req.body;
  if (!username || !password || !name) return res.status(400).json({ error: '缺少必填字段' });
  try {
    const id = db.prepare(
      'INSERT INTO users (username,password,name,role,department,work_start,work_end) VALUES (?,?,?,?,?,?,?)'
    ).run(username, bcrypt.hashSync(password, 10), name, 'employee', department||'', work_start||'09:00', work_end||'18:00').lastInsertRowid;
    res.json({ message: '员工添加成功', id });
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: '用户名已存在' });
    throw e;
  }
});

/** GET /api/admin/attendance  查看全员今日出勤 */
app.get('/api/admin/attendance', auth, adminOnly, (req, res) => {
  const date = req.query.date || today();
  const rows = db.prepare(`
    SELECT a.*, u.name, u.department
    FROM attendance a
    JOIN users u ON u.id = a.user_id
    WHERE a.date = ?
    ORDER BY u.department, u.name
  `).all(date);
  res.json(rows);
});

// 兜底：所有未匹配路由返回 index.html（SPA 支持）
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`考勤系统运行中: http://localhost:${PORT}`);
});
