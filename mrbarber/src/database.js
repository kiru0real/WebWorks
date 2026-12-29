const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');

let db;
let dbPath;

function save() {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(dbPath, Buffer.from(db.export()), { mode: 0o600 });
  try { fs.chmodSync(dbPath, 0o600); } catch { /* File ACLs are managed by the host OS on some platforms. */ }
}

function query(sql, params = []) {
  const statement = db.prepare(sql);
  if (params.length) statement.bind(params);
  const rows = [];
  while (statement.step()) rows.push(statement.getAsObject());
  statement.free();
  return rows;
}

function one(sql, params = []) {
  return query(sql, params)[0] || null;
}

function run(sql, params = []) {
  db.run(sql, params);
  const changes = db.getRowsModified();
  save();
  return changes;
}

function idFromInsert() {
  return one('SELECT last_insert_rowid() AS id').id;
}

async function initDatabase() {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(path.dirname(require.resolve('sql.js')), file)
  });

  dbPath = path.resolve(process.env.DB_FILE || './data/mrbarber.sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });

  if (fs.existsSync(dbPath)) {
    try { fs.chmodSync(dbPath, 0o600); } catch { /* Managed by host OS. */ }
    db = new SQL.Database(fs.readFileSync(dbPath));
  } else {
    db = new SQL.Database();
  }

  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 45,
      price INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'Стрижки',
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS barbers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'Барбер',
      experience TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      photo_url TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      service_id INTEGER NOT NULL,
      barber_id INTEGER NOT NULL,
      booking_date TEXT NOT NULL,
      booking_time TEXT NOT NULL,
      duration INTEGER NOT NULL,
      price INTEGER NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      consent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(service_id) REFERENCES services(id),
      FOREIGN KEY(barber_id) REFERENCES barbers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_bookings_date_barber ON bookings(booking_date, barber_id);
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY(admin_id) REFERENCES admins(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
  `);

  const bookingColumns = db.exec('PRAGMA table_info(bookings)')[0].values.map((row) => row[1]);
  if (!bookingColumns.includes('consent_at')) {
    db.run("ALTER TABLE bookings ADD COLUMN consent_at TEXT NOT NULL DEFAULT ''");
    db.run("UPDATE bookings SET consent_at = created_at WHERE consent_at = ''");
  }

  seedContent();
  seedSettings();
  save();

  return { query, one, run, idFromInsert };
}

function seedContent() {
  if (!one('SELECT id FROM services LIMIT 1')) {
    const services = [
      ['Мужская стрижка', 'Подбор формы, мытьё и укладка.', 50, 1800, 'Стрижки', 1],
      ['Стрижка фейд', 'Чистый переход и точная работа с деталями.', 60, 2000, 'Стрижки', 2],
      ['Стрижка машинкой', 'Одна или несколько насадок, аккуратный контур.', 30, 1100, 'Стрижки', 3],
      ['Моделирование бороды', 'Форма, контур и уход за бородой.', 40, 1300, 'Борода', 4],
      ['Королевское бритьё', 'Горячее полотенце, распаривание и опасная бритва.', 45, 1500, 'Борода', 5],
      ['Стрижка + борода', 'Полный образ: волосы, борода и укладка.', 90, 2800, 'Комплексы', 6],
      ['Детская стрижка', 'Спокойно и аккуратно для гостей до 12 лет.', 40, 1400, 'Стрижки', 7]
    ];
    services.forEach((s) => db.run(
      'INSERT INTO services (name, description, duration, price, category, sort_order) VALUES (?, ?, ?, ?, ?, ?)', s
    ));
  }

  if (!one('SELECT id FROM barbers LIMIT 1')) {
    const barbers = [
      ['Денис', 'Старший барбер', '8 лет опыта', 'Любит точные формы, классику и сложные переходы.', '', 1],
      ['Максим', 'Барбер', '5 лет опыта', 'Работает с текстурой, плавными переходами и современными формами.', '', 2],
      ['Егор', 'Барбер', '4 года опыта', 'Особое внимание уделяет бороде и деталям.', '', 3]
    ];
    barbers.forEach((b) => db.run(
      'INSERT INTO barbers (name, role, experience, bio, photo_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)', b
    ));
  }
}

function seedSettings() {
  const initial = {
    address: process.env.BARBERSHOP_ADDRESS || '',
    phone: process.env.BARBERSHOP_PHONE || '',
    hours: process.env.BARBERSHOP_HOURS || 'Ежедневно, 10:00–22:00',
    latitude: process.env.BARBERSHOP_LAT || '',
    longitude: process.env.BARBERSHOP_LNG || '',
    reviewsUrl: process.env.YANDEX_REVIEWS_URL || ''
  };
  Object.entries(initial).forEach(([key, value]) => {
    if (!one('SELECT key FROM settings WHERE key = ?', [key])) {
      db.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, String(value)]);
    }
  });
}

module.exports = { initDatabase };
