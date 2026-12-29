require('dotenv').config();

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { initDatabase } = require('./src/database');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
const SESSION_COOKIE = 'mrbarber_session';
const SESSION_TTL = 7 * 24 * 60 * 60;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3000';
const TRUST_PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS || 0);
let db;

if (!Number.isInteger(TRUST_PROXY_HOPS) || TRUST_PROXY_HOPS < 0 || TRUST_PROXY_HOPS > 5) {
  throw new Error('TRUST_PROXY_HOPS должен быть целым числом от 0 до 5.');
}
app.set('trust proxy', TRUST_PROXY_HOPS);

const csp = {
  defaultSrc: ["'self'"],
  baseUri: ["'self'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  formAction: ["'self'"],
  scriptSrc: ["'self'", "'unsafe-eval'", 'https://api-maps.yandex.ru', 'https://*.api-maps.yandex.ru', 'https://suggest-maps.yandex.ru', 'https://*.maps.yandex.net', 'https://yandex.ru', 'https://yastatic.net'],
  styleSrc: ["'self'", 'blob:', 'https://fonts.googleapis.com', 'https://api-maps.yandex.ru', 'https://*.api-maps.yandex.ru', 'https://yastatic.net'],
  styleSrcAttr: ["'unsafe-inline'"],
  fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://yastatic.net', 'data:'],
  imgSrc: ["'self'", 'data:', 'https://images.unsplash.com', 'https://api-maps.yandex.ru', 'https://*.api-maps.yandex.ru', 'https://*.maps.yandex.net', 'https://yastatic.net'],
  connectSrc: ["'self'", 'https://api-maps.yandex.ru', 'https://*.api-maps.yandex.ru', 'https://suggest-maps.yandex.ru', 'https://*.maps.yandex.net', 'https://yandex.ru'],
  workerSrc: ['data:', 'https://api-maps.yandex.ru', 'https://*.api-maps.yandex.ru', 'https://yastatic.net'],
  frameSrc: ['https://api-maps.yandex.ru'],
  childSrc: ['https://api-maps.yandex.ru']
};
if (IS_PRODUCTION) csp.upgradeInsecureRequests = [];

app.disable('x-powered-by');
app.use((req, res, next) => {
  if (IS_PRODUCTION && !req.secure) {
    // APP_ORIGIN is a configured trusted origin, not user-controlled Host input.
    return res.redirect(308, `${new URL(APP_ORIGIN).origin}${req.originalUrl}`);
  }
  next();
});
app.use(helmet({
  contentSecurityPolicy: { directives: csp },
  strictTransportSecurity: IS_PRODUCTION ? { maxAge: 31536000, includeSubDomains: true } : false
}));
app.use(express.json({ limit: '100kb', strict: true }));
app.use(express.urlencoded({ extended: false, limit: '20kb', parameterLimit: 50 }));
app.use(express.static(PUBLIC, { extensions: ['html'], maxAge: IS_PRODUCTION ? '1h' : 0 }));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res) => {
    logSecurityEvent('admin_login_rate_limited', req);
    sendError(res, 429, 'Слишком много попыток входа. Попробуйте позже.');
  }
});
const bookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res) => {
    logSecurityEvent('public_booking_rate_limited', req);
    sendError(res, 429, 'Слишком много заявок. Попробуйте позже.');
  }
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function logSecurityEvent(event, req) {
  // Deliberately omit credentials, cookies, tokens, request bodies and usernames.
  console.warn(JSON.stringify({
    level: 'security',
    event,
    at: new Date().toISOString(),
    ip: req.ip || 'unknown'
  }));
}

function requireSameOriginAdminMutation(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  let expectedOrigin;
  try {
    expectedOrigin = new URL(APP_ORIGIN).origin;
  } catch {
    return sendError(res, 500, 'Некорректная настройка APP_ORIGIN.');
  }
  const origin = req.get('origin');
  if (!origin || origin !== expectedOrigin) {
    logSecurityEvent('blocked_cross_origin_admin_request', req);
    return sendError(res, 403, 'Запрос отклонён проверкой источника. Обновите страницу и повторите попытку.');
  }
  const contentType = req.get('content-type') || '';
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return sendError(res, 415, 'Для изменений панели требуется JSON-запрос.');
  }
  next();
}

function isHttpsUrl(value, maxLength = 500) {
  if (typeof value !== 'string' || value.length > maxLength) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

app.use('/api/admin', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
}, requireSameOriginAdminMutation);

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getSettings() {
  const rows = db.query('SELECT key, value FROM settings');
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

function publicConfig() {
  const settings = getSettings();
  return {
    name: 'MR.BARBER',
    phone: settings.phone || '',
    address: settings.address || '',
    hours: settings.hours || '',
    latitude: settings.latitude ? Number(settings.latitude) : null,
    longitude: settings.longitude ? Number(settings.longitude) : null,
    yandexKey: process.env.YANDEX_MAPS_API_KEY || '',
    reviewsUrl: settings.reviewsUrl || ''
  };
}

function requireAdmin(req, res, next) {
  const token = req.cookies?.[SESSION_COOKIE] || parseCookies(req.headers.cookie || '')[SESSION_COOKIE];
  if (!token) return sendError(res, 401, 'Необходимо войти в панель управления.');
  const session = db.one(
    `SELECT admins.id, admins.username FROM sessions
     JOIN admins ON admins.id = sessions.admin_id
     WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
    [hashToken(token), Math.floor(Date.now() / 1000)]
  );
  if (!session) return sendError(res, 401, 'Сессия истекла. Войдите ещё раз.');
  req.admin = session;
  next();
}

function parseCookies(header) {
  return header.split(';').reduce((cookies, part) => {
    const index = part.indexOf('=');
    if (index < 0) return cookies;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) {
      try { cookies[key] = decodeURIComponent(value); }
      catch { /* malformed cookie is ignored */ }
    }
    return cookies;
  }, {});
}

function getAvailableSlots(date, barberId, duration) {
  const bookings = db.query(
    `SELECT booking_time, duration FROM bookings
     WHERE booking_date = ? AND barber_id = ? AND status IN ('new', 'confirmed')`,
    [date, barberId]
  );
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const slots = [];

  for (let start = 10 * 60; start + duration <= 22 * 60; start += 30) {
    if (date === today && start <= nowMinutes + 15) continue;
    const end = start + duration;
    const conflict = bookings.some((booking) => {
      const [hour, minute] = booking.booking_time.split(':').map(Number);
      const bookedStart = hour * 60 + minute;
      const bookedEnd = bookedStart + Number(booking.duration);
      return start < bookedEnd && end > bookedStart;
    });
    if (!conflict) slots.push(`${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`);
  }
  return slots;
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return false;
  const [year, month, day] = date.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return false;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return parsed >= today;
}

function asInt(value, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : null;
}

function ensureAdmin() {
  if (db.one('SELECT id FROM admins LIMIT 1')) return;
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  const passwordBytes = Buffer.byteLength(password, 'utf8');
  if (!username || username.length > 80) throw new Error('ADMIN_USERNAME должен содержать от 1 до 80 символов.');
  if (passwordBytes < 12 || passwordBytes > 72) {
    throw new Error('Для первого администратора задайте ADMIN_PASSWORD длиной от 12 до 72 байт. Пароль не выводится в логи.');
  }
  const passwordHash = bcrypt.hashSync(password, 12);
  db.run('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [username, passwordHash]);
  console.info('[MR.BARBER] Учётная запись первого администратора создана; секреты не выводились в лог.');
}

app.get('/api/public/config', (req, res) => res.json(publicConfig()));
app.get('/api/public/services', (req, res) => {
  res.json(db.query('SELECT id, name, description, duration, price, category FROM services WHERE active = 1 ORDER BY sort_order, id'));
});
app.get('/api/public/barbers', (req, res) => {
  res.json(db.query('SELECT id, name, role, experience, bio, photo_url FROM barbers WHERE active = 1 ORDER BY sort_order, id'));
});

app.get('/api/public/availability', (req, res) => {
  const date = String(req.query.date || '');
  const barberId = asInt(req.query.barberId, 1, 1000000);
  const serviceId = asInt(req.query.serviceId, 1, 1000000);
  if (!validDate(date) || !barberId || !serviceId) return sendError(res, 400, 'Выберите дату, услугу и мастера.');
  const service = db.one('SELECT duration FROM services WHERE id = ? AND active = 1', [serviceId]);
  const barber = db.one('SELECT id FROM barbers WHERE id = ? AND active = 1', [barberId]);
  if (!service || !barber) return sendError(res, 404, 'Услуга или мастер не найдены.');
  res.json({ slots: getAvailableSlots(date, barberId, Number(service.duration)) });
});

app.post('/api/public/bookings', bookingLimiter, (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 80);
  const phone = String(body.phone || '').trim().slice(0, 32);
  const phoneDigits = phone.replace(/\D/g, '');
  const serviceId = asInt(body.serviceId, 1, 1000000);
  const barberId = asInt(body.barberId, 1, 1000000);
  const date = String(body.date || '');
  const time = String(body.time || '');
  const comment = String(body.comment || '').trim().slice(0, 500);

  if (name.length < 2) return sendError(res, 400, 'Укажите имя.');
  if (body.consent !== 'yes') return sendError(res, 400, 'Подтвердите согласие на обработку контактных данных.');
  if (phoneDigits.length < 10 || phoneDigits.length > 15) return sendError(res, 400, 'Проверьте номер телефона.');
  if (!serviceId || !barberId || !validDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return sendError(res, 400, 'Проверьте выбранные услугу, мастера, дату и время.');

  const service = db.one('SELECT id, price, duration FROM services WHERE id = ? AND active = 1', [serviceId]);
  const barber = db.one('SELECT id FROM barbers WHERE id = ? AND active = 1', [barberId]);
  if (!service || !barber) return sendError(res, 400, 'Выбранная услуга или мастер больше недоступны.');

  const available = getAvailableSlots(date, barberId, Number(service.duration));
  if (!available.includes(time)) return sendError(res, 409, 'Это время уже занято. Выберите другой слот.');

  db.run(
    `INSERT INTO bookings (client_name, phone, service_id, barber_id, booking_date, booking_time, duration, price, comment, consent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [name, phone, serviceId, barberId, date, time, service.duration, service.price, comment]
  );
  const id = db.idFromInsert();
  res.status(201).json({ id, message: 'Заявка отправлена. Мы свяжемся с вами для подтверждения записи.' });
});

app.post('/api/admin/login', loginLimiter, (req, res) => {
  const username = String(req.body?.username || '').trim().slice(0, 80);
  const password = String(req.body?.password || '');
  const passwordBytes = Buffer.byteLength(password, 'utf8');
  const admin = username && passwordBytes <= 72
    ? db.one('SELECT id, username, password_hash FROM admins WHERE username = ?', [username])
    : null;
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    logSecurityEvent('admin_login_failed', req);
    return sendError(res, 401, 'Неверный логин или пароль.');
  }
  logSecurityEvent('admin_login_success', req);

  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL;
  db.run('DELETE FROM sessions WHERE expires_at <= ?', [Math.floor(Date.now() / 1000)]);
  db.run('INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES (?, ?, ?)', [hashToken(token), admin.id, expiresAt]);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PRODUCTION,
    maxAge: SESSION_TTL * 1000,
    path: '/'
  });
  res.json({ user: { username: admin.username } });
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  const token = parseCookies(req.headers.cookie || '')[SESSION_COOKIE];
  db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: IS_PRODUCTION, path: '/' });
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ user: { username: req.admin.username } }));

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const today = new Date();
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const stats = {
    today: db.one('SELECT COUNT(*) AS count FROM bookings WHERE booking_date = ? AND status != \'cancelled\'', [date]).count,
    new: db.one("SELECT COUNT(*) AS count FROM bookings WHERE status = 'new'").count,
    confirmed: db.one("SELECT COUNT(*) AS count FROM bookings WHERE status = 'confirmed'").count,
    revenue: db.one("SELECT COALESCE(SUM(price), 0) AS total FROM bookings WHERE status = 'completed'").total
  };
  const recent = db.query(
    `SELECT b.id, b.client_name, b.phone, b.booking_date, b.booking_time, b.status, b.price,
            s.name AS service_name, br.name AS barber_name
     FROM bookings b JOIN services s ON s.id=b.service_id JOIN barbers br ON br.id=b.barber_id
     ORDER BY b.booking_date DESC, b.booking_time DESC LIMIT 8`
  );
  res.json({ stats, recent });
});

app.get('/api/admin/bookings', requireAdmin, (req, res) => {
  const status = String(req.query.status || 'all');
  const allowed = ['all', 'new', 'confirmed', 'completed', 'cancelled'];
  if (!allowed.includes(status)) return sendError(res, 400, 'Неизвестный статус.');
  const where = status === 'all' ? '' : 'WHERE b.status = ?';
  const params = status === 'all' ? [] : [status];
  const rows = db.query(
    `SELECT b.*, s.name AS service_name, br.name AS barber_name
     FROM bookings b JOIN services s ON s.id=b.service_id JOIN barbers br ON br.id=b.barber_id
     ${where} ORDER BY b.booking_date DESC, b.booking_time DESC`, params
  );
  res.json(rows);
});

app.patch('/api/admin/bookings/:id', requireAdmin, (req, res) => {
  const id = asInt(req.params.id, 1, 100000000);
  const status = String(req.body?.status || '');
  if (!id || !['new', 'confirmed', 'completed', 'cancelled'].includes(status)) return sendError(res, 400, 'Некорректный статус записи.');
  const booking = db.one('SELECT id FROM bookings WHERE id = ?', [id]);
  if (!booking) return sendError(res, 404, 'Запись не найдена.');
  db.run('UPDATE bookings SET status = ? WHERE id = ?', [status, id]);
  res.json({ ok: true });
});

app.get('/api/admin/services', requireAdmin, (req, res) => {
  res.json(db.query('SELECT * FROM services ORDER BY sort_order, id'));
});

app.post('/api/admin/services', requireAdmin, (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 100);
  const description = String(body.description || '').trim().slice(0, 240);
  const duration = asInt(body.duration, 10, 300);
  const price = asInt(body.price, 0, 1000000);
  const category = String(body.category || 'Стрижки').trim().slice(0, 40);
  if (!name || !duration || price === null) return sendError(res, 400, 'Заполните название, длительность и цену.');
  db.run('INSERT INTO services (name, description, duration, price, category, sort_order) VALUES (?, ?, ?, ?, ?, ?)', [name, description, duration, price, category, 99]);
  res.status(201).json({ id: db.idFromInsert() });
});

app.patch('/api/admin/services/:id', requireAdmin, (req, res) => {
  const id = asInt(req.params.id, 1, 100000000);
  const body = req.body || {};
  const current = id && db.one('SELECT * FROM services WHERE id = ?', [id]);
  if (!current) return sendError(res, 404, 'Услуга не найдена.');
  const name = String(body.name ?? current.name).trim().slice(0, 100);
  const description = String(body.description ?? current.description).trim().slice(0, 240);
  const duration = asInt(body.duration ?? current.duration, 10, 300);
  const price = asInt(body.price ?? current.price, 0, 1000000);
  const category = String(body.category ?? current.category).trim().slice(0, 40);
  const active = body.active === undefined ? current.active : (body.active ? 1 : 0);
  if (!name || !duration || price === null) return sendError(res, 400, 'Проверьте название, длительность и цену.');
  db.run('UPDATE services SET name=?, description=?, duration=?, price=?, category=?, active=? WHERE id=?', [name, description, duration, price, category, active, id]);
  res.json({ ok: true });
});

app.delete('/api/admin/services/:id', requireAdmin, (req, res) => {
  const id = asInt(req.params.id, 1, 100000000);
  if (!id || !db.one('SELECT id FROM services WHERE id = ?', [id])) return sendError(res, 404, 'Услуга не найдена.');
  db.run('UPDATE services SET active = 0 WHERE id = ?', [id]);
  res.json({ ok: true });
});

app.get('/api/admin/barbers', requireAdmin, (req, res) => {
  res.json(db.query('SELECT * FROM barbers ORDER BY sort_order, id'));
});

app.post('/api/admin/barbers', requireAdmin, (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 80);
  const role = String(body.role || 'Барбер').trim().slice(0, 80);
  const experience = String(body.experience || '').trim().slice(0, 80);
  const bio = String(body.bio || '').trim().slice(0, 240);
  const photoUrl = String(body.photoUrl || '').trim().slice(0, 500);
  if (!name) return sendError(res, 400, 'Укажите имя мастера.');
  if (photoUrl && !isHttpsUrl(photoUrl)) return sendError(res, 400, 'Ссылка на фотографию должна использовать HTTPS.');
  db.run('INSERT INTO barbers (name, role, experience, bio, photo_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)', [name, role, experience, bio, photoUrl, 99]);
  res.status(201).json({ id: db.idFromInsert() });
});

app.patch('/api/admin/barbers/:id', requireAdmin, (req, res) => {
  const id = asInt(req.params.id, 1, 100000000);
  const body = req.body || {};
  const current = id && db.one('SELECT * FROM barbers WHERE id = ?', [id]);
  if (!current) return sendError(res, 404, 'Мастер не найден.');
  const name = String(body.name ?? current.name).trim().slice(0, 80);
  const active = body.active === undefined ? current.active : (body.active ? 1 : 0);
  const photoUrl = String(body.photoUrl ?? current.photo_url).trim().slice(0, 500);
  if (!name) return sendError(res, 400, 'Укажите имя мастера.');
  if (photoUrl && !isHttpsUrl(photoUrl)) return sendError(res, 400, 'Ссылка на фотографию должна использовать HTTPS.');
  db.run('UPDATE barbers SET name=?, role=?, experience=?, bio=?, photo_url=?, active=? WHERE id=?', [
    name,
    String(body.role ?? current.role).trim().slice(0, 80),
    String(body.experience ?? current.experience).trim().slice(0, 80),
    String(body.bio ?? current.bio).trim().slice(0, 240),
    photoUrl,
    active,
    id
  ]);
  res.json({ ok: true });
});

app.delete('/api/admin/barbers/:id', requireAdmin, (req, res) => {
  const id = asInt(req.params.id, 1, 100000000);
  if (!id || !db.one('SELECT id FROM barbers WHERE id = ?', [id])) return sendError(res, 404, 'Мастер не найден.');
  db.run('UPDATE barbers SET active = 0 WHERE id = ?', [id]);
  res.json({ ok: true });
});

app.get('/api/admin/settings', requireAdmin, (req, res) => res.json(getSettings()));
app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const body = req.body || {};
  const address = String(body.address || '').trim().slice(0, 180);
  const phone = String(body.phone || '').trim().slice(0, 40);
  const hours = String(body.hours || '').trim().slice(0, 100);
  const latitude = String(body.latitude || '').trim();
  const longitude = String(body.longitude || '').trim();
  const reviewsUrl = String(body.reviewsUrl || '').trim().slice(0, 500);
  if ((latitude && (Number(latitude) < -90 || Number(latitude) > 90 || !Number.isFinite(Number(latitude)))) ||
      (longitude && (Number(longitude) < -180 || Number(longitude) > 180 || !Number.isFinite(Number(longitude))))) {
    return sendError(res, 400, 'Проверьте широту и долготу.');
  }
  if (reviewsUrl && (!isHttpsUrl(reviewsUrl) || !/^([a-z0-9-]+\.)*(yandex\.ru|yandex\.com)$/i.test(new URL(reviewsUrl).hostname))) return sendError(res, 400, 'Ссылка на отзывы должна вести на HTTPS-страницу Яндекс Карт.');
  const values = { address, phone, hours, latitude, longitude, reviewsUrl };
  Object.entries(values).forEach(([key, value]) => {
    db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, value]);
  });
  res.json({ ok: true });
});

app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC, 'admin.html')));
app.get('/api/health', (req, res) => res.json({ status: 'ok', name: 'MR.BARBER' }));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return sendError(res, 404, 'Такого API-маршрута нет.');
  res.status(404).sendFile(path.join(PUBLIC, '404.html'), (error) => {
    if (error) res.status(404).send('Страница не найдена.');
  });
});

async function start() {
  let configuredOrigin;
  try { configuredOrigin = new URL(APP_ORIGIN); }
  catch { throw new Error('APP_ORIGIN должен быть корректным абсолютным URL.'); }
  if (configuredOrigin.pathname !== '/' || configuredOrigin.search || configuredOrigin.hash || configuredOrigin.username || configuredOrigin.password) {
    throw new Error('APP_ORIGIN должен содержать только схему, домен и необязательный порт.');
  }
  if (IS_PRODUCTION && configuredOrigin.protocol !== 'https:') {
    throw new Error('В production APP_ORIGIN должен начинаться с https://. Настройте TLS на reverse proxy.');
  }

  db = await initDatabase();
  ensureAdmin();
  app.listen(PORT, HOST, () => {
    console.log(`\nMR.BARBER запущен на ${HOST}:${PORT}`);
    console.log(`Публичный адрес: ${APP_ORIGIN}`);
    console.log(`Админ-панель: ${new URL('/admin', APP_ORIGIN).toString()}\n`);
  });
}

start().catch((error) => {
  console.error('Не удалось запустить MR.BARBER:', error);
  process.exitCode = 1;
});
