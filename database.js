/**
 * database.js - 数据库初始化与种子数据
 * 使用 SQLite 轻量级数据库，通过 better-sqlite3 驱动
 */
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');

// 在项目根目录创建 attendance.db 数据库文件
const db = new Database(path.join(__dirname, 'attendance.db'));

// WAL 模式提升并发读写性能；启用外键约束
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ========== 建表 ==========
db.exec(`
  -- 用户表
  CREATE TABLE IF NOT EXISTS users (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    username     TEXT UNIQUE NOT NULL,
    password     TEXT NOT NULL,              -- bcrypt 散列
    name         TEXT NOT NULL,
    role         TEXT NOT NULL DEFAULT 'employee', -- 'admin' | 'employee'
    department   TEXT DEFAULT '',
    work_start   TEXT DEFAULT '09:00',       -- 上班时间 HH:MM
    work_end     TEXT DEFAULT '18:00',       -- 下班时间 HH:MM
    created_at   TEXT DEFAULT (datetime('now','localtime'))
  );

  -- 考勤记录表（每人每天一条）
  CREATE TABLE IF NOT EXISTS attendance (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL,
    date             TEXT NOT NULL,           -- YYYY-MM-DD
    clock_in         TEXT,                   -- HH:MM:SS
    clock_out        TEXT,                   -- HH:MM:SS
    status           TEXT DEFAULT 'normal',  -- normal|late|early_departure|late_and_early|leave|absent
    is_overtime      INTEGER DEFAULT 0,
    overtime_minutes INTEGER DEFAULT 0,
    note             TEXT DEFAULT '',
    FOREIGN KEY (user_id) REFERENCES users(id),
    UNIQUE(user_id, date)
  );

  -- 请假申请表
  CREATE TABLE IF NOT EXISTS leave_requests (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    start_date  TEXT NOT NULL,               -- YYYY-MM-DD
    end_date    TEXT NOT NULL,
    leave_type  TEXT NOT NULL,               -- annual|sick|personal|other
    reason      TEXT DEFAULT '',
    status      TEXT DEFAULT 'pending',      -- pending|approved|rejected
    approved_by INTEGER,
    approved_at TEXT,
    created_at  TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  -- 加班申请表
  CREATE TABLE IF NOT EXISTS overtime_requests (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL,
    date          TEXT NOT NULL,
    planned_start TEXT NOT NULL,             -- HH:MM
    planned_end   TEXT NOT NULL,             -- HH:MM
    reason        TEXT DEFAULT '',
    status        TEXT DEFAULT 'pending',    -- pending|approved|rejected
    approved_by   INTEGER,
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

// ========== 种子数据（首次运行时插入默认账户）==========
const adminExists = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
if (!adminExists) {
  const seed = db.transaction(() => {
    const hash = (pw) => bcrypt.hashSync(pw, 10);
    db.prepare(`INSERT INTO users (username,password,name,role,department,work_start,work_end)
                VALUES (?,?,?,?,?,?,?)`)
      .run('admin',    hash('admin123'), '系统管理员', 'admin',    '管理部', '09:00', '18:00');
    db.prepare(`INSERT INTO users (username,password,name,role,department,work_start,work_end)
                VALUES (?,?,?,?,?,?,?)`)
      .run('zhangsan', hash('123456'),   '张三',       'employee', '技术部', '09:00', '18:00');
    db.prepare(`INSERT INTO users (username,password,name,role,department,work_start,work_end)
                VALUES (?,?,?,?,?,?,?)`)
      .run('lisi',     hash('123456'),   '李四',       'employee', '市场部', '09:30', '18:30');
  });
  seed();
  console.log('已初始化默认账户：admin/admin123, zhangsan/123456, lisi/123456');
}

module.exports = db;
