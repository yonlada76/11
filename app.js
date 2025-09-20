// app.js (ESM)
import express from 'express';
import path from 'path';
import pkg from 'pg';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import QRCode from 'qrcode';
import session from 'express-session';

const { Pool } = pkg;

// ---- helper: หา member จาก id หรือ qr_code_value / student_id / citizen_id ----
async function findMemberByAny(code) {
  if (!code) return null;
  const sql = `
    SELECT id, full_name
      FROM users
     WHERE id::text = $1
        OR qr_code_value = $1
        OR student_id    = $1
        OR citizen_id    = $1
     LIMIT 1
  `;
  const r = await pool.query(sql, [code]);
  return r.rowCount ? r.rows[0] : null;
}

// __dirname สำหรับ ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

const app = express();
const PORT = 3000;

// ---------- View Engine ----------
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// ---------- Static & Body Parser ----------
app.use('/public', express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// ---------- Session ----------
app.use(session({
  secret: 'CHANGE_ME_SECRET',        // ⚠️ เปลี่ยนเป็นค่าเฉพาะโปรเจค
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000*60*60*24*7 }  // session อยู่ได้ 7 วัน
}));

// ---------- Middleware ตรวจสิทธิ์ ----------
function isStaff(req, res, next) {
  if (req.session?.user && req.session.user.role === "staff") return next();
  return res.redirect("/staff-login");
}

// ---------- หน้า Login เจ้าหน้าที่ (ตัวอย่างง่าย) ----------
app.get("/staff-login", (req, res) => res.render("staff-login"));

app.post("/staff-login", (req, res) => {
  const { username, password } = req.body;
  // TODO: ตรวจ DB จริง ๆ ตรงนี้เป็นตัวอย่าง
  if (username === "staff" && password === "1234") {
    req.session.user = { id: 1, name: "เจ้าหน้าที่", role: "staff" };
    return res.redirect("/staff-home");
  }
  return res.render("staff-login", { error: "รหัสผ่านไม่ถูกต้อง" });
});


// ---------- DB ----------
const pool = new Pool({
  user: 'postgres',
  host: 'localhost',
  database: 'postgres',
  password: '0994150630',
  port: 5432,
});

// ---------- Middlewares ----------
function requireMember(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  next();
}

function redirectIfLoggedIn(req, res, next) {
  if (req.session.user) {
    const type = req.session.user.type;
    return res.redirect(type === 'student' ? '/student-home' : '/external-home');
  }
  next();
}

// ---------- Basic Pages ----------
app.get('/', redirectIfLoggedIn, (req, res) => res.render('index'));
app.get('/register/student',  redirectIfLoggedIn, (req, res) => res.render('register-student'));
app.get('/register/external', redirectIfLoggedIn, (req, res) => res.render('register-external'));
app.get("/history", (req, res) => res.send("หน้า: รายการยืม (ยังไม่ทำ)"));
app.get('/inventory', isStaff, (req, res) => res.redirect('/staff/inventory'));

app.get("/staff-home", isStaff, (req, res) => {
  res.render("staff-home", { user: req.session.user });
});

// ต้อง login เป็น staff ก่อน
app.get('/borrow', isStaff, async (req, res) => {
  const code = (req.query.member || '').trim();

  if (!code) {
    return res.render('borrow', {
      step: 'scan', member: null, loans: [], inventory: [], message: null
    });
  }

  try {
    const member = await findMemberByAny(code);
    if (!member) {
      return res.render('borrow', {
        step: 'notfound', member: code, loans: [], inventory: [], message: 'ไม่พบสมาชิก'
      });
    }

    const loans = (await pool.query(
      `SELECT i.item_name AS name, t.qty, t.borrowed_at
         FROM transactions t
         JOIN inventory i ON i.id = t.inventory_id
        WHERE t.member_id = $1 AND t.returned_at IS NULL
        ORDER BY t.borrowed_at DESC`,
      [member.id]
    )).rows;

    const inventory = (await pool.query(
      `SELECT id, item_name AS name, stock
         FROM inventory
        WHERE active = TRUE AND stock > 0
        ORDER BY item_name ASC`
    )).rows;

    return res.render('borrow', {
      step: 'select', member, loans, inventory, message: null
    });
  } catch (e) {
    console.error('GET /borrow error:', e);
    return res.render('borrow', {
      step: 'scan', member: null, loans: [], inventory: [], message: 'เกิดข้อผิดพลาด'
    });
  }
});

app.get('/return', isStaff, async (req, res) => {
  const code = (req.query.member || '').trim();
  if (!code) return res.render('return', { step:'scan', member:'', borrows:[] });

  const member = await findMemberByAny(code);
  if (!member) return res.render('return', { step:'scan', member:'', borrows:[], error:'ไม่พบสมาชิก' });

  const r = await pool.query(`
    SELECT t.id AS tx_id, i.item_name, t.qty, t.borrowed_at
      FROM transactions t
      JOIN inventory i ON i.id=t.inventory_id
     WHERE t.member_id=$1 AND t.returned_at IS NULL
     ORDER BY t.borrowed_at DESC`, [member.id]);

  res.render('return', { step:'list', member, borrows:r.rows });
});

app.get('/fitness', isStaff, async (req, res) => {
  const code = (req.query.member || '').trim();
  if (!code) return res.render('fitness', { step:'scan', member:null });

  const member = await findMemberByAny(code);
  if (!member) return res.render('fitness', { step:'scan', member:null, error:'ไม่พบสมาชิก' });

  // TODO: บันทึกการเข้าใช้งานฟิตเนสตามต้องการ
  res.render('fitness', { step:'ok', member });
});

// หน้า login (GET)
app.get('/login', (req, res) => {
  if (req.session?.user) {
    const t = req.session.user.type;
    return res.redirect(t === 'student' ? '/student-home' : '/external-home');
  }
  res.render('login', { error: null });
});

// ยืนยัน login (POST)
app.post('/login', async (req, res) => {
  const email = (req.body.email || '').trim();
  const code  = (req.body.code  || '').trim();

  if (!email || !code) {
    return res.render('login', { error: 'กรอกอีเมลและรหัสให้ครบ' });
  }

  try {
    // รองรับ code = student_id | citizen_id | qr_code_value
    const { rows } = await pool.query(
      `SELECT id, member_type, email, student_id, citizen_id, qr_code_value
       FROM users
       WHERE email = $1
         AND ($2 = COALESCE(student_id,'')
           OR  $2 = COALESCE(citizen_id,'')
           OR  $2 = COALESCE(qr_code_value,'')) 
       LIMIT 1`,
      [email, code]
    );

    if (!rows.length) {
      return res.render('login', { error: 'ไม่พบบัญชีหรือรหัสไม่ถูกต้อง' });
    }

    const u = rows[0];
    req.session.user = { id: u.id, type: u.member_type };

    return res.redirect(u.member_type === 'student' ? '/student-home' : '/external-home');

  } catch (e) {
    console.error(e);
    return res.render('login', { error: 'เกิดข้อผิดพลาด กรุณาลองใหม่' });
  }
});

// ออกจากระบบ
app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// ---------- QR endpoint ----------
app.get('/qrcode/:value', async (req, res) => {
  res.type('png');
  QRCode.toFileStream(res, req.params.value, { width: 600, margin: 1 });
});

// ---------- Home ----------
app.get('/student-home', requireMember, async (req, res) => {
  if (req.session.user.type !== 'student') return res.redirect('/external-home');
  const id = req.session.user.id;

  const { rows } = await pool.query(
    `SELECT full_name,email,student_id,faculty,qr_code_value
     FROM users WHERE id = $1 AND member_type='student'`, [id]
  );
  if (!rows.length) return res.status(404).send('ไม่พบนักศึกษา');
  res.render('student-home', { user: rows[0] });
});

app.get('/external-home', requireMember, async (req, res) => {
  if (req.session.user.type !== 'external') return res.redirect('/student-home');
  const id = req.session.user.id;

  const { rows } = await pool.query(
    `SELECT full_name,email,citizen_id,qr_code_value
     FROM users WHERE id = $1 AND member_type='external'`, [id]
  );
  if (!rows.length) return res.status(404).send('ไม่พบบุคคลภายนอก');

  res.render('external-home', { 
    user: {
      full_name: rows[0].full_name,
      email: rows[0].email,
      external_id: rows[0].citizen_id,
      qr_code_value: rows[0].qr_code_value
    } 
  });
});

// ---------- Register ----------
app.post('/register/student', redirectIfLoggedIn, async (req, res) => {
  const { email, student_id, full_name, faculty, phone } = req.body;

  if (!email?.endsWith('@mail.rmutk.ac.th')) {
    return res.status(400).send('อีเมลต้องเป็นอีเมลมหาวิทยาลัย (@mail.rmutk.ac.th)');
  }
  if (!/^[0-9]{12}$/.test(student_id || '')) {
    return res.status(400).send('รหัสนักศึกษาต้องเป็นตัวเลข 12 หลัก');
  }

  const uid = randomUUID();

 // ✅ เช็คซ้ำก่อน insert
   const check = await pool.query(
     `SELECT id FROM users WHERE email = $1 OR student_id = $2`,
    [email, student_id]
  );
   if (check.rows.length) {
     return res.status(400).send('อีเมลหรือรหัสนักศึกษานี้ถูกใช้สมัครแล้ว');
   }

  try {
    await pool.query(
      `INSERT INTO users
        (id, role_id, member_type, email, student_id, full_name, faculty, phone, qr_code_value)
       VALUES
        ($1, (SELECT id FROM roles WHERE name = 'student'), 'student',
         $2, $3, $4, $5, $6, $7)`,
      [uid, email, student_id, full_name, faculty, phone, student_id]
    );

    req.session.user = { id: uid, type: 'student' };
    res.redirect('/student-home');

  } catch (err) {
    console.error(err);
    if (err.code === '23505') {
      return res.status(400).send('รหัสนักศึกษาหรืออีเมลนี้ถูกใช้สมัครแล้ว');
    }
    res.status(500).send('สมัครสมาชิกนักศึกษาไม่สำเร็จ');
  }
});

app.post('/register/external', redirectIfLoggedIn, async (req, res) => {
  const { email, citizen_id, full_name, phone } = req.body;

  if (!/^[0-9]{13}$/.test(citizen_id || '')) {
    return res.status(400).send('เลขบัตรประชาชนต้องเป็นตัวเลข 13 หลัก');
  }

  const uid = randomUUID();

// ✅ เช็คซ้ำก่อน insert
   const check = await pool.query(
     `SELECT id FROM users WHERE email = $1 OR citizen_id = $2`,
     [email, citizen_id]
   );
   if (check.rows.length) {
     return res.status(400).send('อีเมลหรือเลขบัตรประชาชนนี้ถูกใช้สมัครแล้ว');
   }
   
  try {
    await pool.query(
      `INSERT INTO users
        (id, role_id, member_type, email, citizen_id, full_name, phone, qr_code_value)
       VALUES
        ($1, (SELECT id FROM roles WHERE name = 'external'), 'external',
         $2, $3, $4, $5, $6)`,
      [uid, email, citizen_id, full_name, phone, citizen_id]
    );

    req.session.user = { id: uid, type: 'external' };
    res.redirect('/external-home');

  } catch (err) {
    console.error(err);
    if (err.code === '23505') {
      return res.status(400).send('เลขบัตรประชาชนหรืออีเมลนี้ถูกใช้สมัครแล้ว');
    }
    res.status(500).send('สมัครสมาชิกบุคคลภายนอกไม่สำเร็จ');
  }
});

// รายการอุปกรณ์
app.get('/staff/inventory', isStaff, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, item_name, stock, active
         FROM inventory
        ORDER BY active DESC, item_name ASC`
    );
    res.render('inventory', { items: rows, success: req.query.ok || null, error: null });
  } catch (e) {
    console.error('inventory error:', e);
    res.render('inventory', { items: [], success: null, error: 'โหลดรายการไม่สำเร็จ' });
  }
});

// --- Staff: ฟอร์มเพิ่มอุปกรณ์ ---
// GET: ฟอร์มเพิ่มอุปกรณ์
app.get('/staff/inventory/new', isStaff, (req, res) => {
  res.render('inventory-new', { error: null, success: null, form: { name: '', stock: '' } });
});

// POST: บันทึกอุปกรณ์ใหม่
app.post('/staff/inventory/new', isStaff, async (req, res) => {
  const name  = (req.body.name || '').trim();
  const stock = parseInt(req.body.stock, 10);

  if (!name || Number.isNaN(stock) || stock < 0) {
    return res.render('inventory-new', {
      error: 'กรุณากรอกข้อมูลให้ถูกต้อง',
      success: null,
      form: { name, stock: req.body.stock }
    });
  }
  try {
    // กันชื่อซ้ำแบบไม่สนตัวพิมพ์
    const dup = await pool.query(
      'SELECT 1 FROM inventory WHERE LOWER(item_name)=LOWER($1) LIMIT 1',
      [name]
    );
    if (dup.rowCount) {
      return res.render('inventory-new', {
        error: 'มีชื่ออุปกรณ์นี้อยู่แล้ว',
        success: null,
        form: { name, stock: req.body.stock }
      });
    }

    await pool.query(
      'INSERT INTO inventory (item_name, stock, active) VALUES ($1, $2, TRUE)',
      [name, stock]
    );

    // กลับไปลิสต์พร้อมสถานะสำเร็จ
    return res.redirect('/staff/inventory?ok=created');
  } catch (e) {
    console.error('insert inventory error:', e);
    return res.render('inventory-new', {
      error: e.detail || 'เพิ่มอุปกรณ์ไม่สำเร็จ',
      success: null,
      form: { name, stock: req.body.stock }
    });
  }
});
// เพิ่ม/ลดสต็อก
app.post('/staff/inventory/adjust', isStaff, async (req, res) => {
  console.log('ADJUST', req.body);  // debug
  const id = Number(req.body.id);
  const delta = Number(req.body.delta || 0);
  try {
    await pool.query('BEGIN');
    const cur = await pool.query('SELECT stock FROM inventory WHERE id=$1 FOR UPDATE', [id]);
    if (!cur.rowCount) { await pool.query('ROLLBACK'); return res.redirect('/staff/inventory?ok=notfound'); }
    const next = cur.rows[0].stock + delta;
    if (next < 0) { await pool.query('ROLLBACK'); return res.redirect('/staff/inventory?ok=stock_underflow'); }
    await pool.query('UPDATE inventory SET stock=$1 WHERE id=$2', [next, id]);
    await pool.query('COMMIT');
    return res.redirect('/staff/inventory?ok=updated');
  } catch (e) {
    try { await pool.query('ROLLBACK'); } catch {}
    console.error('ADJUST error', e);
    return res.redirect('/staff/inventory?ok=error');
  }
});

// เปิด/ปิดการใช้งาน
app.post('/staff/inventory/toggle/:id', isStaff, async (req, res) => {
  const id = Number(req.params.id);
  console.log('TOGGLE', id);  // debug
  try {
    await pool.query('UPDATE inventory SET active = NOT active WHERE id=$1', [id]);
    return res.redirect('/staff/inventory?ok=toggled');
  } catch (e) {
    console.error('TOGGLE error', e);
    return res.redirect('/staff/inventory?ok=error');
  }
});

// แก้ไขข้อมูลอุปกรณ์
app.post('/staff/inventory/:id/edit', isStaff, async (req, res) => {
  const id     = Number(req.params.id);
  const name   = (req.body.name || '').trim();
  const stock  = Number(req.body.stock || 0);
  const active = !!req.body.active;
  console.log('EDIT', { id, name, stock, active });  // debug

  if (!name || !Number.isInteger(stock) || stock < 0) {
    return res.redirect('/staff/inventory?ok=error');
  }

  try {
    const dup = await pool.query(
      `SELECT 1 FROM inventory WHERE LOWER(item_name)=LOWER($1) AND id<>$2 LIMIT 1`,
      [name, id]
    );
    if (dup.rowCount) return res.redirect('/staff/inventory?ok=dup');

    await pool.query(
      `UPDATE inventory SET item_name=$1, stock=$2, active=$3 WHERE id=$4`,
      [name, stock, active, id]
    );
    return res.redirect('/staff/inventory?ok=updated');
  } catch (e) {
    console.error('EDIT error', e);
    return res.redirect('/staff/inventory?ok=error');
  }
});

// ลบอุปกรณ์ (ถ้ามี FK อ้างถึง จะขึ้น fk)
app.post('/staff/inventory/:id/delete', isStaff, async (req, res) => {
  const id = Number(req.params.id);
  console.log('DELETE', id);  // debug
  try {
    await pool.query(`DELETE FROM inventory WHERE id=$1`, [id]);
    return res.redirect('/staff/inventory?ok=deleted');
  } catch (e) {
    console.error('DELETE error', e);
    if (e.code === '23503') {
      return res.redirect('/staff/inventory?ok=fk');
    }
    return res.redirect('/staff/inventory?ok=error');
  }
});


// ---------- Start ----------
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
