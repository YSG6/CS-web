/**
 * app.js - 前端逻辑（纯前端版，无需后端服务器）
 * 数据全部存储在 localStorage，直接用浏览器打开 index.html 即可使用
 */

// ─────────────────────────────────────────────
//  localStorage 数据层（模拟数据库）
// ─────────────────────────────────────────────
const DB = {
  get(key) {
    try { return JSON.parse(localStorage.getItem('att_' + key)) || []; } catch { return []; }
  },
  set(key, val) { localStorage.setItem('att_' + key, JSON.stringify(val)); },
  getObj(key, def = null) {
    try { const v = localStorage.getItem('att_' + key); return v ? JSON.parse(v) : def; } catch { return def; }
  },
  setObj(key, val) { localStorage.setItem('att_' + key, JSON.stringify(val)); }
};

// 初始化内置账号（仅首次运行）
function initSeedData() {
  if (DB.get('users').length > 0) return;
  DB.set('users', [
    { id: 1, username: 'admin',    password: 'admin123', name: '系统管理员', role: 'admin',    department: '管理部', work_start: '09:00', work_end: '18:00', created_at: today() },
    { id: 2, username: 'zhangsan', password: '123456',   name: '张三',       role: 'employee', department: '技术部', work_start: '09:00', work_end: '18:00', created_at: today() },
    { id: 3, username: 'lisi',     password: '123456',   name: '李四',       role: 'employee', department: '市场部', work_start: '09:30', work_end: '18:30', created_at: today() },
  ]);
  DB.set('attendance', []);
  DB.set('leave_requests', []);
  DB.set('overtime_requests', []);
}

// 自增 ID
function nextId(key) {
  const rows = DB.get(key);
  return rows.length === 0 ? 1 : Math.max(...rows.map(r => r.id)) + 1;
}

// ─────────────────────────────────────────────
//  全局状态
// ─────────────────────────────────────────────
let token   = localStorage.getItem('att_token') || null;
let curUser = null;  // { id, name, role, department }

// ─────────────────────────────────────────────
//  工具函数
// ─────────────────────────────────────────────
function today() {
  return new Date().toLocaleDateString('sv');
}
function nowTime() {
  return new Date().toLocaleTimeString('en-GB');
}
function toMinutes(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}
function calcStatus(clockIn, clockOut, workStart, workEnd) {
  const LATE_THRESHOLD  = 5;
  const EARLY_THRESHOLD = 5;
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
//  本地 API（替代 fetch，直接操作 localStorage）
// ─────────────────────────────────────────────
const localAPI = {

  // ── Auth ──────────────────────────────────
  login(username, password) {
    const users = DB.get('users');
    const user  = users.find(u => u.username === username && u.password === password);
    if (!user) throw new Error('账号或密码错误');
    return { token: btoa(JSON.stringify({ id: user.id, ts: Date.now() })),
             user:  { id: user.id, name: user.name, role: user.role, department: user.department } };
  },
  me(userId) {
    const u = DB.get('users').find(u => u.id === userId);
    if (!u) throw new Error('用户不存在');
    const { password, ...safe } = u;
    return safe;
  },

  // ── Attendance ────────────────────────────
  clockIn(userId) {
    const users = DB.get('users');
    const user  = users.find(u => u.id === userId);
    const att   = DB.get('attendance');
    const d     = today();
    let rec = att.find(r => r.user_id === userId && r.date === d);
    if (rec?.clock_in) throw new Error('今日已打卡签到');
    const clockIn = nowTime();
    const status  = calcStatus(clockIn, null, user.work_start, user.work_end);
    if (rec) {
      rec.clock_in = clockIn; rec.status = status;
    } else {
      att.push({ id: nextId('attendance'), user_id: userId, date: d, clock_in: clockIn,
                 clock_out: null, status, is_overtime: 0, overtime_minutes: 0, note: '' });
    }
    DB.set('attendance', att);
    const lateMin = Math.max(0, toMinutes(clockIn.slice(0,5)) - toMinutes(user.work_start));
    return { message: status === 'late' ? `签到成功，迟到 ${lateMin} 分钟` : '签到成功', clockIn, status };
  },
  clockOut(userId) {
    const users = DB.get('users');
    const user  = users.find(u => u.id === userId);
    const att   = DB.get('attendance');
    const d     = today();
    const rec   = att.find(r => r.user_id === userId && r.date === d);
    if (!rec?.clock_in) throw new Error('尚未签到，无法签退');
    if (rec.clock_out)  throw new Error('今日已打卡签退');
    const clockOut = nowTime();
    const status   = calcStatus(rec.clock_in, clockOut, user.work_start, user.work_end);
    const outMin   = toMinutes(clockOut.slice(0, 5));
    const endMin   = toMinutes(user.work_end);
    const otMinutes = outMin > endMin + 30 ? outMin - endMin : 0;
    rec.clock_out = clockOut; rec.status = status;
    rec.is_overtime = otMinutes > 0 ? 1 : 0;
    rec.overtime_minutes = otMinutes;
    DB.set('attendance', att);
    const msg = `签退成功${status === 'early_departure' ? '（早退）' : ''}${otMinutes ? '，加班 ' + otMinutes + ' 分钟' : ''}`;
    return { message: msg, clockOut, status, overtimeMinutes: otMinutes };
  },
  todayRecord(userId) {
    return DB.get('attendance').find(r => r.user_id === userId && r.date === today()) || null;
  },
  monthly(userId, year, month) {
    const prefix = `${year}-${String(month).padStart(2,'0')}`;
    const rows = DB.get('attendance').filter(r => r.user_id === userId && r.date.startsWith(prefix))
                                     .sort((a,b) => b.date.localeCompare(a.date));
    return {
      total: rows.length,
      normal: rows.filter(r => r.status === 'normal').length,
      late:   rows.filter(r => r.status === 'late' || r.status === 'late_and_early').length,
      earlyDeparture: rows.filter(r => r.status === 'early_departure' || r.status === 'late_and_early').length,
      absent: rows.filter(r => r.status === 'absent').length,
      overtime: rows.filter(r => r.is_overtime).length,
      totalOTMinutes: rows.reduce((s, r) => s + (r.overtime_minutes || 0), 0),
      rows
    };
  },
  adminAttendance(date) {
    const users = DB.get('users');
    return DB.get('attendance').filter(r => r.date === date).map(r => {
      const u = users.find(u => u.id === r.user_id) || {};
      return { ...r, name: u.name, department: u.department };
    });
  },

  // ── Leave ─────────────────────────────────
  submitLeave(userId, { start_date, end_date, leave_type, reason }) {
    if (!start_date || !end_date || !leave_type) throw new Error('缺少必填字段');
    if (start_date > end_date) throw new Error('开始日期不能晚于结束日期');
    const leaves = DB.get('leave_requests');
    const id = nextId('leave_requests');
    leaves.push({ id, user_id: userId, start_date, end_date, leave_type,
                  reason: reason || '', status: 'pending', approved_by: null,
                  created_at: today() });
    DB.set('leave_requests', leaves);
    return { message: '请假申请已提交，等待审批', id };
  },
  myLeave(userId) {
    return DB.get('leave_requests').filter(r => r.user_id === userId)
             .sort((a,b) => b.created_at.localeCompare(a.created_at));
  },
  allLeave() {
    const users = DB.get('users');
    return DB.get('leave_requests').map(r => {
      const u = users.find(u => u.id === r.user_id) || {};
      return { ...r, name: u.name, department: u.department };
    }).sort((a,b) => b.created_at.localeCompare(a.created_at));
  },
  approveLeave(id, status, approverId) {
    const leaves = DB.get('leave_requests');
    const leave  = leaves.find(r => r.id === id);
    if (!leave) throw new Error('申请不存在');
    if (leave.status !== 'pending') throw new Error('该申请已处理');
    leave.status = status; leave.approved_by = approverId; leave.approved_at = today();
    if (status === 'approved') {
      const att = DB.get('attendance');
      let cur = new Date(leave.start_date);
      const end = new Date(leave.end_date);
      while (cur <= end) {
        const d = cur.toLocaleDateString('sv');
        const existing = att.find(r => r.user_id === leave.user_id && r.date === d);
        if (existing) { existing.status = 'leave'; existing.note = '请假'; }
        else { att.push({ id: nextId('attendance'), user_id: leave.user_id, date: d,
                          clock_in: null, clock_out: null, status: 'leave',
                          is_overtime: 0, overtime_minutes: 0, note: '请假' }); }
        cur.setDate(cur.getDate() + 1);
      }
      DB.set('attendance', att);
    }
    DB.set('leave_requests', leaves);
    return { message: `申请已${status === 'approved' ? '批准' : '拒绝'}` };
  },

  // ── Overtime ──────────────────────────────
  submitOT(userId, { date, planned_start, planned_end, reason }) {
    if (!date || !planned_start || !planned_end) throw new Error('缺少必填字段');
    const rows = DB.get('overtime_requests');
    const id = nextId('overtime_requests');
    rows.push({ id, user_id: userId, date, planned_start, planned_end,
                reason: reason || '', status: 'pending', approved_by: null, created_at: today() });
    DB.set('overtime_requests', rows);
    return { message: '加班申请已提交', id };
  },
  myOT(userId) {
    return DB.get('overtime_requests').filter(r => r.user_id === userId)
             .sort((a,b) => b.created_at.localeCompare(a.created_at));
  },
  allOT() {
    const users = DB.get('users');
    return DB.get('overtime_requests').map(r => {
      const u = users.find(u => u.id === r.user_id) || {};
      return { ...r, name: u.name, department: u.department };
    }).sort((a,b) => b.created_at.localeCompare(a.created_at));
  },
  approveOT(id, status, approverId) {
    const rows = DB.get('overtime_requests');
    const ot   = rows.find(r => r.id === id);
    if (!ot) throw new Error('申请不存在');
    if (ot.status !== 'pending') throw new Error('该申请已处理');
    ot.status = status; ot.approved_by = approverId;
    DB.set('overtime_requests', rows);
    return { message: `加班申请已${status === 'approved' ? '批准' : '拒绝'}` };
  },

  // ── Admin users ───────────────────────────
  getUsers() {
    return DB.get('users').map(({ password, ...u }) => u);
  },
  addUser({ username, password, name, department, work_start, work_end }) {
    if (!username || !password || !name) throw new Error('缺少必填字段');
    const users = DB.get('users');
    if (users.find(u => u.username === username)) throw new Error('用户名已存在');
    const id = nextId('users');
    users.push({ id, username, password, name, role: 'employee',
                 department: department || '', work_start: work_start || '09:00',
                 work_end: work_end || '18:00', created_at: today() });
    DB.set('users', users);
    return { message: '员工添加成功', id };
  }
};

// ─────────────────────────────────────────────
//  工具：状态标签
// ─────────────────────────────────────────────
const STATUS_MAP = {
  normal:          ['正常', 'normal'],
  late:            ['迟到', 'late'],
  early_departure: ['早退', 'early'],
  late_and_early:  ['迟到+早退', 'late_and_early'],
  leave:           ['请假', 'leave'],
  absent:          ['缺勤', 'absent'],
  pending:         ['待审批', 'pending'],
  approved:        ['已批准', 'approved'],
  rejected:        ['已拒绝', 'rejected'],
};

function statusBadge(s) {
  const [label, cls] = STATUS_MAP[s] || [s, ''];
  return `<span class="badge badge-${cls}">${label}</span>`;
}

const LEAVE_TYPE = { annual:'年假', sick:'病假', personal:'事假', other:'其他' };

// ─────────────────────────────────────────────
//  实时时钟
// ─────────────────────────────────────────────
function startClock() {
  const el = document.getElementById('cur-time');
  if (!el) return;
  function tick() {
    el.textContent = new Date().toLocaleString('zh-CN', { hour12: false });
  }
  tick();
  setInterval(tick, 1000);
}

// ─────────────────────────────────────────────
//  登录 / 登出
// ─────────────────────────────────────────────
function login() {
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl    = document.getElementById('login-error');
  errEl.textContent = '';
  try {
    const data = localAPI.login(username, password);
    token   = data.token;
    curUser = data.user;
    localStorage.setItem('att_token', token);
    showMain();
  } catch (e) {
    errEl.textContent = e.message;
  }
}

function logout() {
  token   = null;
  curUser = null;
  localStorage.removeItem('att_token');
  showPage('login-page');
}

// Enter 键触发登录
document.getElementById('login-password')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') login();
});
document.getElementById('login-username')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('login-password')?.focus();
});

// ─────────────────────────────────────────────
//  页面切换
// ─────────────────────────────────────────────
function showPage(id) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById(id)?.classList.add('active');
}

function showMain() {
  // 从 token 中解出 userId，再查本地用户信息
  try {
    const payload = JSON.parse(atob(token));
    curUser = localAPI.me(payload.id);
  } catch {
    logout();
    return;
  }
  showPage('main-page');
  document.getElementById('user-info').textContent = `${curUser.name}（${curUser.department}）`;

  // 管理员才显示"管理后台"标签
  const adminTab = document.querySelector('.admin-tab');
  adminTab.style.display = curUser.role === 'admin' ? '' : 'none';

  startClock();
  initTabs();
  loadTodayStatus();

  // 设置月份查询默认值
  const now = new Date();
  document.getElementById('hist-year').value  = now.getFullYear();
  document.getElementById('hist-month').value = now.getMonth() + 1;
  document.getElementById('admin-date').value = now.toLocaleDateString('sv');
}

// ─────────────────────────────────────────────
//  Tab 切换
// ─────────────────────────────────────────────
function initTabs() {
  // 主 tab
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const tab = document.getElementById(btn.dataset.tab);
      if (tab) tab.classList.add('active');

      // 进入对应 tab 时加载数据
      switch(btn.dataset.tab) {
        case 'tab-history':  loadMonthly(); break;
        case 'tab-leave':    loadLeaveList(); break;
        case 'tab-overtime': loadOvertimeList(); break;
        case 'tab-admin':
          loadAdminAttendance();
          loadAdminLeave();
          loadAdminOvertime();
          loadUserList();
          break;
      }
    });
  });

  // 管理后台子 tab
  document.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sub-tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.sub-tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.stab)?.classList.add('active');
    });
  });
}

// ─────────────────────────────────────────────
//  打卡
// ─────────────────────────────────────────────
function loadTodayStatus() {
  const rec = localAPI.todayRecord(curUser.id);
  document.getElementById('s-clock-in').textContent  = rec?.clock_in  || '--';
  document.getElementById('s-clock-out').textContent = rec?.clock_out || '--';
  document.getElementById('s-overtime').textContent  =
    rec?.is_overtime ? `${rec.overtime_minutes} 分钟` : '--';
  const statusEl = document.getElementById('s-status');
  statusEl.innerHTML = rec ? statusBadge(rec.status) : '<span class="badge">未打卡</span>';
}

function clockIn() {
  setMsg('punch-msg', '');
  try {
    const r = localAPI.clockIn(curUser.id);
    setMsg('punch-msg', r.message, r.status === 'late' ? 'red' : 'green');
    loadTodayStatus();
  } catch (e) { setMsg('punch-msg', e.message, 'red'); }
}

function clockOut() {
  setMsg('punch-msg', '');
  try {
    const r = localAPI.clockOut(curUser.id);
    setMsg('punch-msg', r.message);
    loadTodayStatus();
  } catch (e) { setMsg('punch-msg', e.message, 'red'); }
}

// ─────────────────────────────────────────────
//  考勤历史（月统计）
// ─────────────────────────────────────────────
function loadMonthly() {
  const year  = document.getElementById('hist-year').value;
  const month = document.getElementById('hist-month').value;
  const data  = localAPI.monthly(curUser.id, year, month);
  document.getElementById('monthly-stat').innerHTML = `
    <div class="stat-box"><div class="s-num">${data.total}</div><div class="s-lbl">出勤天数</div></div>
    <div class="stat-box"><div class="s-num" style="color:#34a853">${data.normal}</div><div class="s-lbl">正常</div></div>
    <div class="stat-box"><div class="s-num" style="color:#ea4335">${data.late}</div><div class="s-lbl">迟到</div></div>
    <div class="stat-box"><div class="s-num" style="color:#f57c00">${data.earlyDeparture}</div><div class="s-lbl">早退</div></div>
    <div class="stat-box"><div class="s-num" style="color:#1a73e8">${data.absent}</div><div class="s-lbl">缺勤</div></div>
    <div class="stat-box"><div class="s-num" style="color:#8e24aa">${data.overtime}</div><div class="s-lbl">加班天数</div></div>
    <div class="stat-box"><div class="s-num" style="color:#8e24aa">${data.totalOTMinutes}</div><div class="s-lbl">加班总分</div></div>
  `;
  document.getElementById('hist-body').innerHTML = data.rows.map(r => `
    <tr>
      <td>${r.date}</td>
      <td>${r.clock_in  || '--'}</td>
      <td>${r.clock_out || '--'}</td>
      <td>${statusBadge(r.status)}</td>
      <td>${r.overtime_minutes || '--'}</td>
      <td>${r.note || '--'}</td>
    </tr>
  `).join('');
}

// ─────────────────────────────────────────────
//  请假申请
// ─────────────────────────────────────────────
function submitLeave() {
  const body = {
    start_date: document.getElementById('leave-start').value,
    end_date:   document.getElementById('leave-end').value,
    leave_type: document.getElementById('leave-type').value,
    reason:     document.getElementById('leave-reason').value,
  };
  try {
    const r = localAPI.submitLeave(curUser.id, body);
    setMsg('leave-msg', r.message);
    loadLeaveList();
  } catch(e) { setMsg('leave-msg', e.message, 'red'); }
}

function loadLeaveList() {
  const rows = localAPI.myLeave(curUser.id);
  document.getElementById('leave-list').innerHTML = rows.map(r => `
    <tr>
      <td>${r.created_at}</td>
      <td>${r.start_date}</td>
      <td>${r.end_date}</td>
      <td>${LEAVE_TYPE[r.leave_type] || r.leave_type}</td>
      <td>${r.reason || '--'}</td>
      <td>${statusBadge(r.status)}</td>
    </tr>
  `).join('');
}

// ─────────────────────────────────────────────
//  加班申请
// ─────────────────────────────────────────────
function submitOvertime() {
  const body = {
    date:          document.getElementById('ot-date').value,
    planned_start: document.getElementById('ot-start').value,
    planned_end:   document.getElementById('ot-end').value,
    reason:        document.getElementById('ot-reason').value,
  };
  try {
    const r = localAPI.submitOT(curUser.id, body);
    setMsg('ot-msg', r.message);
    loadOvertimeList();
  } catch(e) { setMsg('ot-msg', e.message, 'red'); }
}

function loadOvertimeList() {
  const rows = localAPI.myOT(curUser.id);
  document.getElementById('ot-list').innerHTML = rows.map(r => `
    <tr>
      <td>${r.created_at}</td>
      <td>${r.date}</td>
      <td>${r.planned_start} ~ ${r.planned_end}</td>
      <td>${r.reason || '--'}</td>
      <td>${statusBadge(r.status)}</td>
    </tr>
  `).join('');
}

// ─────────────────────────────────────────────
//  管理后台 — 今日出勤
// ─────────────────────────────────────────────
function loadAdminAttendance() {
  const date = document.getElementById('admin-date').value;
  const rows = localAPI.adminAttendance(date);
  document.getElementById('admin-att-body').innerHTML = rows.map(r => `
    <tr>
      <td>${r.name || '--'}</td>
      <td>${r.department || '--'}</td>
      <td>${r.clock_in  || '--'}</td>
      <td>${r.clock_out || '--'}</td>
      <td>${statusBadge(r.status)}</td>
      <td>${r.overtime_minutes || '--'}</td>
    </tr>
  `).join('');
}

// ─────────────────────────────────────────────
//  管理后台 — 请假审批
// ─────────────────────────────────────────────
function loadAdminLeave() {
  const rows = localAPI.allLeave();
  document.getElementById('admin-leave-body').innerHTML = rows.map(r => `
    <tr>
      <td>${r.name}</td>
      <td>${r.department}</td>
      <td>${r.start_date}</td>
      <td>${r.end_date}</td>
      <td>${LEAVE_TYPE[r.leave_type] || r.leave_type}</td>
      <td>${r.reason || '--'}</td>
      <td>${statusBadge(r.status)}</td>
      <td>
        ${r.status === 'pending' ? `
          <button class="btn btn-sm btn-success" onclick="approveLeave(${r.id},'approved')">批准</button>
          <button class="btn btn-sm btn-danger"  onclick="approveLeave(${r.id},'rejected')">拒绝</button>
        ` : '--'}
      </td>
    </tr>
  `).join('');
}

function approveLeave(id, status) {
  try {
    const r = localAPI.approveLeave(id, status, curUser.id);
    alert(r.message);
    loadAdminLeave();
  } catch(e) { alert(e.message); }
}

// ─────────────────────────────────────────────
//  管理后台 — 加班审批
// ─────────────────────────────────────────────
function loadAdminOvertime() {
  const rows = localAPI.allOT();
  document.getElementById('admin-ot-body').innerHTML = rows.map(r => `
    <tr>
      <td>${r.name}</td>
      <td>${r.department}</td>
      <td>${r.date}</td>
      <td>${r.planned_start} ~ ${r.planned_end}</td>
      <td>${r.reason || '--'}</td>
      <td>${statusBadge(r.status)}</td>
      <td>
        ${r.status === 'pending' ? `
          <button class="btn btn-sm btn-success" onclick="approveOT(${r.id},'approved')">批准</button>
          <button class="btn btn-sm btn-danger"  onclick="approveOT(${r.id},'rejected')">拒绝</button>
        ` : '--'}
      </td>
    </tr>
  `).join('');
}

function approveOT(id, status) {
  try {
    const r = localAPI.approveOT(id, status, curUser.id);
    alert(r.message);
    loadAdminOvertime();
  } catch(e) { alert(e.message); }
}

// ─────────────────────────────────────────────
//  管理后台 — 员工管理
// ─────────────────────────────────────────────
function loadUserList() {
  const rows = localAPI.getUsers();
  document.getElementById('users-body').innerHTML = rows.map(r => `
    <tr>
      <td>${r.id}</td>
      <td>${r.username}</td>
      <td>${r.name}</td>
      <td>${r.department}</td>
      <td>${r.work_start}</td>
      <td>${r.work_end}</td>
      <td>${r.created_at}</td>
    </tr>
  `).join('');
}

function addUser() {
  const body = {
    username:   document.getElementById('nu-username').value.trim(),
    password:   document.getElementById('nu-password').value,
    name:       document.getElementById('nu-name').value.trim(),
    department: document.getElementById('nu-dept').value.trim(),
    work_start: document.getElementById('nu-start').value,
    work_end:   document.getElementById('nu-end').value,
  };
  try {
    const r = localAPI.addUser(body);
    setMsg('user-msg', r.message);
    loadUserList();
  } catch(e) { setMsg('user-msg', e.message, 'red'); }
}

// ─────────────────────────────────────────────
//  工具：设置提示消息
// ─────────────────────────────────────────────
function setMsg(id, msg, color = 'green') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.style.color = color;
  // 3 秒后自动清除
  if (msg) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 3000);
}

// ─────────────────────────────────────────────
//  启动：初始化种子数据，若已有 token 直接进入主页
// ─────────────────────────────────────────────
(function init() {
  initSeedData();  // 首次运行写入默认账号
  if (token) {
    showMain();
  } else {
    showPage('login-page');
  }
})();
