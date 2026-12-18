import {
  verifyPassword,
  hashPassword,
  createSession,
  destroySession,
  getSessionToken,
  sessionIsValid,
  sessionCookie,
  clearSessionCookie,
} from './auth.js';

const STATUSES = ['pending', 'confirmed', 'completed', 'cancelled'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SLOT_STEP = 30;
const WEEKDAY_NAMES = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

const SETTING_KEYS = [
  'business_name',
  'tagline',
  'description',
  'address',
  'phone',
  'whatsapp',
  'email',
  'instagram',
  'currency',
];

/* ------------------------------- Utilidades ------------------------------- */

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100 * 1024) throw Object.assign(new Error('too_large'), { status: 413 });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    throw Object.assign(new Error('bad_json'), { status: 400 });
  }
}

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T12:00:00`);
  if (Number.isNaN(d.getTime())) return false;
  return localDate(d) === value;
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return localDate(d);
}

function weekdayOf(dateStr) {
  return new Date(`${dateStr}T12:00:00`).getDay();
}

function toMin(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

function fromMin(total) {
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

function intInRange(value, min, max, fallback = null) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return `EF-${out}`;
}

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

function getPublicHours(db) {
  return db
    .prepare('SELECT weekday, is_open, open_time, close_time FROM hours ORDER BY weekday')
    .all();
}

function clientIp(req) {
  return req.socket?.remoteAddress || 'desconocida';
}

/* --------------------------------- Horarios -------------------------------- */

function slotConflictError(rows, { start, duration, excludeId }) {
  for (const r of rows) {
    if (excludeId && r.id === excludeId) continue;
    const s = toMin(r.time);
    const e = s + r.duration_min;
    if (start < e && s < start + duration) return true;
  }
  return false;
}

function checkSlot(db, { service, barberId, date, time, excludeId = null }) {
  if (!isValidDate(date)) return 'La fecha no es válida';
  if (!TIME_RE.test(time || '')) return 'La hora no es válida';
  const today = localDate();
  if (date < today) return 'No se puede reservar en una fecha pasada';

  const hours = db.prepare('SELECT * FROM hours WHERE weekday = ?').get(weekdayOf(date));
  if (!hours || !hours.is_open) return 'La barbería está cerrada ese día';

  const start = toMin(time);
  const open = toMin(hours.open_time);
  const close = toMin(hours.close_time);
  if (start < open || start + service.duration_min > close) {
    return 'La hora está fuera del horario de atención';
  }
  if (date === today) {
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (start <= nowMin) return 'Esa hora ya pasó';
  }

  const rows = db
    .prepare(
      `SELECT id, time, duration_min FROM appointments
       WHERE barber_id = ? AND date = ? AND status IN ('pending','confirmed','completed')`,
    )
    .all(barberId, date);
  if (slotConflictError(rows, { start, duration: service.duration_min, excludeId })) {
    return 'Ese horario ya está ocupado para ese barbero';
  }
  return null;
}

function availableSlots(db, { service, barberId, date }) {
  if (!isValidDate(date)) return [];
  const today = localDate();
  if (date < today) return [];

  const hours = db.prepare('SELECT * FROM hours WHERE weekday = ?').get(weekdayOf(date));
  if (!hours || !hours.is_open) return [];

  const open = toMin(hours.open_time);
  const close = toMin(hours.close_time);
  const duration = service.duration_min;
  const rows = db
    .prepare(
      `SELECT id, time, duration_min FROM appointments
       WHERE barber_id = ? AND date = ? AND status IN ('pending','confirmed','completed')`,
    )
    .all(barberId, date);

  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const slots = [];
  for (let t = open; t + duration <= close; t += SLOT_STEP) {
    if (date === today && t <= nowMin) continue;
    if (slotConflictError(rows, { start: t, duration, excludeId: null })) continue;
    slots.push(fromMin(t));
  }
  return slots;
}

/* ------------------------------ Citas: helpers ----------------------------- */

function validateBookingInput(body) {
  const serviceId = intInRange(body.serviceId, 1, 1e9);
  const barberId = intInRange(body.barberId, 1, 1e9);
  const name = text(body.name ?? body.customer_name, 80);
  const phone = text(body.phone ?? body.customer_phone, 30);
  const notes = text(body.notes, 400);
  const date = text(body.date, 10);
  const time = text(body.time, 5);

  if (!serviceId) return { error: 'Selecciona un servicio' };
  if (!barberId) return { error: 'Selecciona un barbero' };
  if (!isValidDate(date)) return { error: 'Selecciona una fecha válida' };
  if (!TIME_RE.test(time)) return { error: 'Selecciona una hora válida' };
  if (name.length < 2) return { error: 'Escribe tu nombre completo' };
  if (!/^[0-9+()\-\s]{6,}$/.test(phone)) return { error: 'Escribe un teléfono válido' };

  return { serviceId, barberId, name, phone, notes, date, time };
}

function createAppointment(db, body, { status = 'pending' } = {}) {
  const input = validateBookingInput(body);
  if (input.error) return { status: 400, error: input.error };

  const service = db
    .prepare('SELECT * FROM services WHERE id = ? AND is_active = 1')
    .get(input.serviceId);
  if (!service) return { status: 400, error: 'El servicio no está disponible' };

  const barber = db
    .prepare('SELECT * FROM barbers WHERE id = ? AND is_active = 1')
    .get(input.barberId);
  if (!barber) return { status: 400, error: 'El barbero no está disponible' };

  const slotError = checkSlot(db, {
    service,
    barberId: barber.id,
    date: input.date,
    time: input.time,
  });
  if (slotError) return { status: 409, error: slotError };

  const code = makeCode();
  try {
    const result = db
      .prepare(
        `INSERT INTO appointments
          (code, service_id, barber_id, service_name, barber_name, price_cents, duration_min,
           customer_name, customer_phone, date, time, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        code,
        service.id,
        barber.id,
        service.name,
        barber.name,
        service.price_cents,
        service.duration_min,
        input.name,
        input.phone,
        input.date,
        input.time,
        status,
        input.notes,
      );
    const appointment = db
      .prepare('SELECT * FROM appointments WHERE id = ?')
      .get(Number(result.lastInsertRowid));
    return { status: 201, appointment };
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return { status: 409, error: 'Ese horario ya está ocupado para ese barbero' };
    }
    throw err;
  }
}

/* ------------------------------ Rutas públicas ----------------------------- */

async function publicRoutes(req, res, db, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/public/site') {
    const services = db
      .prepare('SELECT id, name, description, price_cents, duration_min, icon FROM services WHERE is_active = 1 ORDER BY sort_order, id')
      .all();
    const barbers = db
      .prepare('SELECT id, name, role, bio, color FROM barbers WHERE is_active = 1 ORDER BY sort_order, id')
      .all();
    return sendJson(res, 200, {
      settings: getSettings(db),
      services,
      barbers,
      hours: getPublicHours(db),
    });
  }

  if (method === 'GET' && pathname === '/api/public/availability') {
    const date = text(url.searchParams.get('date'), 10);
    const serviceId = intInRange(url.searchParams.get('serviceId'), 1, 1e9);
    const barberId = intInRange(url.searchParams.get('barberId'), 1, 1e9);
    if (!isValidDate(date)) return sendJson(res, 400, { error: 'Fecha no válida' });
    const service = db.prepare('SELECT * FROM services WHERE id = ? AND is_active = 1').get(serviceId);
    const barber = db.prepare('SELECT * FROM barbers WHERE id = ? AND is_active = 1').get(barberId);
    if (!service || !barber) return sendJson(res, 400, { error: 'Servicio o barbero no válido' });
    const slots = availableSlots(db, { service, barberId, date });
    return sendJson(res, 200, { date, slots });
  }

  if (method === 'POST' && pathname === '/api/public/bookings') {
    const body = await readJson(req);
    const result = createAppointment(db, body, { status: 'pending' });
    if (result.error) return sendJson(res, result.status, { error: result.error });
    return sendJson(res, 201, {
      code: result.appointment.code,
      appointment: {
        code: result.appointment.code,
        date: result.appointment.date,
        time: result.appointment.time,
        service_name: result.appointment.service_name,
        barber_name: result.appointment.barber_name,
        price_cents: result.appointment.price_cents,
      },
    });
  }

  return sendJson(res, 404, { error: 'Ruta no encontrada' });
}

/* -------------------------------- Admin auth ------------------------------- */

const loginAttempts = new Map(); // ip -> { count, resetAt }
const LOGIN_LIMIT = 8;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

function tooManyAttempts(ip) {
  const entry = loginAttempts.get(ip);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    loginAttempts.delete(ip);
    return false;
  }
  return entry.count >= LOGIN_LIMIT;
}

function registerFailedAttempt(ip) {
  const entry = loginAttempts.get(ip);
  if (!entry || Date.now() > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  // Limpieza simple para no crecer sin límite.
  if (loginAttempts.size > 5000) loginAttempts.clear();
}

/* ------------------------------ Rutas de admin ----------------------------- */

async function adminRoutes(req, res, db, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  /* --- Login / logout / sesión (sin autenticación previa) --- */
  if (method === 'POST' && pathname === '/api/admin/login') {
    const ip = clientIp(req);
    if (tooManyAttempts(ip)) {
      return sendJson(res, 429, {
        error: 'Demasiados intentos. Espera unos minutos antes de volver a probar.',
      });
    }
    const body = await readJson(req);
    const password = String(body.password ?? '');
    const row = db.prepare('SELECT password_hash FROM admin WHERE id = 1').get();
    if (!row || !verifyPassword(password, row.password_hash)) {
      registerFailedAttempt(ip);
      return sendJson(res, 401, { error: 'Contraseña incorrecta' });
    }
    loginAttempts.delete(ip);
    const token = createSession(db);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token) });
  }

  if (method === 'POST' && pathname === '/api/admin/logout') {
    destroySession(db, getSessionToken(req));
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  if (method === 'GET' && pathname === '/api/admin/me') {
    if (!sessionIsValid(db, req)) return sendJson(res, 401, { error: 'No autenticado' });
    return sendJson(res, 200, { ok: true });
  }

  /* --- A partir de aquí se requiere sesión --- */
  if (!sessionIsValid(db, req)) {
    return sendJson(res, 401, { error: 'No autenticado' });
  }

  /* --- Cambio de contraseña --- */
  if (method === 'POST' && pathname === '/api/admin/password') {
    const body = await readJson(req);
    const current = String(body.current ?? '');
    const next = String(body.next ?? '');
    const row = db.prepare('SELECT password_hash FROM admin WHERE id = 1').get();
    if (!verifyPassword(current, row.password_hash)) {
      return sendJson(res, 400, { error: 'La contraseña actual no es correcta' });
    }
    if (next.length < 8) {
      return sendJson(res, 400, { error: 'La nueva contraseña debe tener al menos 8 caracteres' });
    }
    db.prepare("UPDATE admin SET password_hash = ?, updated_at = datetime('now') WHERE id = 1").run(
      hashPassword(next),
    );
    // Cierra las demás sesiones y renueva la actual.
    db.prepare('DELETE FROM sessions').run();
    const token = createSession(db);
    return sendJson(
      res,
      200,
      { ok: true, message: 'Contraseña actualizada' },
      { 'Set-Cookie': sessionCookie(token) },
    );
  }

  /* --- Resumen --- */
  if (method === 'GET' && pathname === '/api/admin/overview') {
    const today = localDate();
    const requested = text(url.searchParams.get('date'), 10);
    const date = isValidDate(requested) ? requested : today;

    const count = (status) =>
      db
        .prepare('SELECT COUNT(*) AS n FROM appointments WHERE date = ? AND status = ?')
        .get(date, status).n;

    const revenue = db
      .prepare(
        "SELECT COALESCE(SUM(price_cents), 0) AS v FROM appointments WHERE date = ? AND status IN ('confirmed','completed')",
      )
      .get(date).v;
    const potential = db
      .prepare("SELECT COALESCE(SUM(price_cents), 0) AS v FROM appointments WHERE date = ? AND status != 'cancelled'")
      .get(date).v;

    const weekEnd = addDays(today, 6);
    const weekCount = db
      .prepare(
        "SELECT COUNT(*) AS n FROM appointments WHERE date >= ? AND date <= ? AND status != 'cancelled'",
      )
      .get(today, weekEnd).n;

    const todayList = db
      .prepare('SELECT * FROM appointments WHERE date = ? ORDER BY time')
      .all(date);
    const upcoming = db
      .prepare(
        "SELECT * FROM appointments WHERE date >= ? AND status IN ('pending','confirmed') ORDER BY date, time LIMIT 12",
      )
      .all(today);

    return sendJson(res, 200, {
      today,
      date,
      stats: {
        total: count('pending') + count('confirmed') + count('completed'),
        pending: count('pending'),
        confirmed: count('confirmed'),
        completed: count('completed'),
        cancelled: count('cancelled'),
        revenue_cents: revenue,
        potential_cents: potential,
        week_count: weekCount,
      },
      appointments: todayList,
      upcoming,
    });
  }

  /* --- Citas: listar --- */
  if (method === 'GET' && pathname === '/api/admin/appointments') {
    const from = text(url.searchParams.get('from'), 10);
    const to = text(url.searchParams.get('to'), 10);
    const status = text(url.searchParams.get('status'), 20);
    const q = text(url.searchParams.get('q'), 80);

    const where = [];
    const params = [];
    if (isValidDate(from)) {
      where.push('date >= ?');
      params.push(from);
    }
    if (isValidDate(to)) {
      where.push('date <= ?');
      params.push(to);
    }
    if (STATUSES.includes(status)) {
      where.push('status = ?');
      params.push(status);
    }
    if (q) {
      where.push('(customer_name LIKE ? OR customer_phone LIKE ? OR code LIKE ?)');
      const like = `%${q.replace(/[%_]/g, '')}%`;
      params.push(like, like, like);
    }
    const sql = `SELECT * FROM appointments ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY date, time, id LIMIT 500`;
    return sendJson(res, 200, { appointments: db.prepare(sql).all(...params) });
  }

  /* --- Citas: crear (walk-in) --- */
  if (method === 'POST' && pathname === '/api/admin/appointments') {
    const body = await readJson(req);
    const result = createAppointment(db, body, { status: 'confirmed' });
    if (result.error) return sendJson(res, result.status, { error: result.error });
    return sendJson(res, 201, { appointment: result.appointment });
  }

  const apptMatch = pathname.match(/^\/api\/admin\/appointments\/(\d+)$/);
  if (apptMatch) {
    const id = Number(apptMatch[1]);
    const existing = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: 'Cita no encontrada' });

    if (method === 'PATCH') {
      const body = await readJson(req);
      const nextStatus = body.status === undefined ? existing.status : String(body.status);
      if (!STATUSES.includes(nextStatus)) {
        return sendJson(res, 400, { error: 'Estado no válido' });
      }

      const nextBarberId =
        body.barber_id === undefined ? existing.barber_id : intInRange(body.barber_id, 1, 1e9);
      const nextDate = body.date === undefined ? existing.date : text(body.date, 10);
      const nextTime = body.time === undefined ? existing.time : text(body.time, 5);
      const nextName =
        body.customer_name === undefined ? existing.customer_name : text(body.customer_name, 80);
      const nextPhone =
        body.customer_phone === undefined ? existing.customer_phone : text(body.customer_phone, 30);
      const nextNotes = body.notes === undefined ? existing.notes : text(body.notes, 400);

      if (!nextBarberId) return sendJson(res, 400, { error: 'Barbero no válido' });
      if (nextName.length < 2) return sendJson(res, 400, { error: 'Nombre no válido' });
      if (!/^[0-9+()\-\s]{6,}$/.test(nextPhone)) {
        return sendJson(res, 400, { error: 'Teléfono no válido' });
      }
      const barber = db.prepare('SELECT * FROM barbers WHERE id = ?').get(nextBarberId);
      if (!barber) return sendJson(res, 400, { error: 'Barbero no encontrado' });

      const slotChanged =
        nextBarberId !== existing.barber_id ||
        nextDate !== existing.date ||
        nextTime !== existing.time;
      const stillActive = nextStatus !== 'cancelled';

      if (slotChanged && stillActive) {
        if (!isValidDate(nextDate)) return sendJson(res, 400, { error: 'Fecha no válida' });
        if (!TIME_RE.test(nextTime)) return sendJson(res, 400, { error: 'Hora no válida' });
        const hours = db.prepare('SELECT * FROM hours WHERE weekday = ?').get(weekdayOf(nextDate));
        if (!hours || !hours.is_open) {
          return sendJson(res, 409, { error: 'La barbería está cerrada ese día' });
        }
        const rows = db
          .prepare(
            `SELECT id, time, duration_min FROM appointments
             WHERE barber_id = ? AND date = ? AND status IN ('pending','confirmed','completed')`,
          )
          .all(nextBarberId, nextDate);
        const start = toMin(nextTime);
        if (
          slotConflictError(rows, {
            start,
            duration: existing.duration_min,
            excludeId: id,
          })
        ) {
          return sendJson(res, 409, { error: 'Ese horario ya está ocupado para ese barbero' });
        }
      }

      try {
        db.prepare(
          `UPDATE appointments SET
             status = ?, barber_id = ?, barber_name = ?, date = ?, time = ?,
             customer_name = ?, customer_phone = ?, notes = ?
           WHERE id = ?`,
        ).run(
          nextStatus,
          barber.id,
          barber.name,
          nextDate,
          nextTime,
          nextName,
          nextPhone,
          nextNotes,
          id,
        );
      } catch (err) {
        if (String(err.message).includes('UNIQUE')) {
          return sendJson(res, 409, { error: 'Ese horario ya está ocupado para ese barbero' });
        }
        throw err;
      }
      return sendJson(res, 200, {
        appointment: db.prepare('SELECT * FROM appointments WHERE id = ?').get(id),
      });
    }

    if (method === 'DELETE') {
      db.prepare('DELETE FROM appointments WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }
  }

  /* --- Servicios --- */
  if (pathname === '/api/admin/services') {
    if (method === 'GET') {
      return sendJson(res, 200, {
        services: db.prepare('SELECT * FROM services ORDER BY sort_order, id').all(),
      });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const data = validateService(body);
      if (data.error) return sendJson(res, 400, { error: data.error });
      const result = db
        .prepare(
          'INSERT INTO services (name, description, price_cents, duration_min, icon, is_active, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          data.name,
          data.description,
          data.price_cents,
          data.duration_min,
          data.icon,
          data.is_active,
          data.sort_order,
        );
      return sendJson(res, 201, {
        service: db.prepare('SELECT * FROM services WHERE id = ?').get(Number(result.lastInsertRowid)),
      });
    }
  }

  const serviceMatch = pathname.match(/^\/api\/admin\/services\/(\d+)$/);
  if (serviceMatch) {
    const id = Number(serviceMatch[1]);
    const existing = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: 'Servicio no encontrado' });
    if (method === 'PATCH') {
      const body = await readJson(req);
      const merged = { ...existing, ...body };
      const data = validateService(merged);
      if (data.error) return sendJson(res, 400, { error: data.error });
      db.prepare(
        'UPDATE services SET name = ?, description = ?, price_cents = ?, duration_min = ?, icon = ?, is_active = ?, sort_order = ? WHERE id = ?',
      ).run(
        data.name,
        data.description,
        data.price_cents,
        data.duration_min,
        data.icon,
        data.is_active,
        data.sort_order,
        id,
      );
      return sendJson(res, 200, {
        service: db.prepare('SELECT * FROM services WHERE id = ?').get(id),
      });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM services WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }
  }

  /* --- Barberos --- */
  if (pathname === '/api/admin/barbers') {
    if (method === 'GET') {
      return sendJson(res, 200, {
        barbers: db.prepare('SELECT * FROM barbers ORDER BY sort_order, id').all(),
      });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const data = validateBarber(body);
      if (data.error) return sendJson(res, 400, { error: data.error });
      const result = db
        .prepare(
          'INSERT INTO barbers (name, role, bio, color, is_active, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(data.name, data.role, data.bio, data.color, data.is_active, data.sort_order);
      return sendJson(res, 201, {
        barber: db.prepare('SELECT * FROM barbers WHERE id = ?').get(Number(result.lastInsertRowid)),
      });
    }
  }

  const barberMatch = pathname.match(/^\/api\/admin\/barbers\/(\d+)$/);
  if (barberMatch) {
    const id = Number(barberMatch[1]);
    const existing = db.prepare('SELECT * FROM barbers WHERE id = ?').get(id);
    if (!existing) return sendJson(res, 404, { error: 'Barbero no encontrado' });
    if (method === 'PATCH') {
      const body = await readJson(req);
      const merged = { ...existing, ...body };
      const data = validateBarber(merged);
      if (data.error) return sendJson(res, 400, { error: data.error });
      db.prepare(
        'UPDATE barbers SET name = ?, role = ?, bio = ?, color = ?, is_active = ?, sort_order = ? WHERE id = ?',
      ).run(data.name, data.role, data.bio, data.color, data.is_active, data.sort_order, id);
      return sendJson(res, 200, {
        barber: db.prepare('SELECT * FROM barbers WHERE id = ?').get(id),
      });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM barbers WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }
  }

  /* --- Horario semanal --- */
  if (method === 'GET' && pathname === '/api/admin/hours') {
    return sendJson(res, 200, { hours: getPublicHours(db) });
  }
  if (method === 'PUT' && pathname === '/api/admin/hours') {
    const body = await readJson(req);
    if (!Array.isArray(body.hours) || body.hours.length !== 7) {
      return sendJson(res, 400, { error: 'Debes enviar los 7 días de la semana' });
    }
    const cleaned = [];
    for (const day of body.hours) {
      const weekday = intInRange(day.weekday, 0, 6);
      if (weekday === null) return sendJson(res, 400, { error: 'Día de la semana no válido' });
      const is_open = day.is_open ? 1 : 0;
      const open_time = text(day.open_time, 5);
      const close_time = text(day.close_time, 5);
      if (!TIME_RE.test(open_time) || !TIME_RE.test(close_time)) {
        return sendJson(res, 400, { error: `Hora no válida para ${WEEKDAY_NAMES[weekday]}` });
      }
      if (is_open && toMin(close_time) <= toMin(open_time)) {
        return sendJson(res, 400, {
          error: `La hora de cierre debe ser mayor que la de apertura (${WEEKDAY_NAMES[weekday]})`,
        });
      }
      cleaned.push({ weekday, is_open, open_time, close_time });
    }
    const update = db.prepare(
      'UPDATE hours SET is_open = ?, open_time = ?, close_time = ? WHERE weekday = ?',
    );
    for (const d of cleaned) update.run(d.is_open, d.open_time, d.close_time, d.weekday);
    return sendJson(res, 200, { hours: getPublicHours(db) });
  }

  /* --- Ajustes del negocio --- */
  if (method === 'GET' && pathname === '/api/admin/settings') {
    return sendJson(res, 200, { settings: getSettings(db) });
  }
  if (method === 'PATCH' && pathname === '/api/admin/settings') {
    const body = await readJson(req);
    const update = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    for (const key of SETTING_KEYS) {
      if (body[key] === undefined) continue;
      const value = text(body[key], key === 'description' ? 800 : 200);
      if ((key === 'business_name' || key === 'currency') && !value) {
        return sendJson(res, 400, { error: 'El nombre del negocio y la moneda son obligatorios' });
      }
      update.run(key, value);
    }
    return sendJson(res, 200, { settings: getSettings(db) });
  }

  return sendJson(res, 404, { error: 'Ruta no encontrada' });
}

function validateService(body) {
  const name = text(body.name, 80);
  if (name.length < 2) return { error: 'El nombre del servicio es obligatorio' };
  const description = text(body.description, 400);
  const price_cents = intInRange(body.price_cents, 0, 10_000_000);
  if (price_cents === null) return { error: 'El precio no es válido' };
  const duration_min = intInRange(body.duration_min, 5, 480);
  if (duration_min === null) return { error: 'La duración debe estar entre 5 y 480 minutos' };
  for (const v of [body.is_active, body.sort_order]) void v;
  const icon = text(body.icon, 8) || '✂️';
  const is_active = body.is_active ? 1 : 0;
  const sort_order = intInRange(body.sort_order, 0, 9999, 0);
  return { name, description, price_cents, duration_min, icon, is_active, sort_order };
}

function validateBarber(body) {
  const name = text(body.name, 80);
  if (name.length < 2) return { error: 'El nombre del barbero es obligatorio' };
  const role = text(body.role, 80);
  const bio = text(body.bio, 400);
  const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || ''))
    ? String(body.color)
    : '#c8963e';
  const is_active = body.is_active ? 1 : 0;
  const sort_order = intInRange(body.sort_order, 0, 9999, 0);
  return { name, role, bio, color, is_active, sort_order };
}

/* -------------------------------- Router API ------------------------------- */

export async function handleApi(req, res, db, url) {
  try {
    if (url.pathname.startsWith('/api/public/')) {
      return await publicRoutes(req, res, db, url);
    }
    if (url.pathname.startsWith('/api/admin/')) {
      return await adminRoutes(req, res, db, url);
    }
    return sendJson(res, 404, { error: 'Ruta no encontrada' });
  } catch (err) {
    if (err && err.status) {
      return sendJson(res, err.status, {
        error: err.status === 413 ? 'La solicitud es demasiado grande' : 'Datos no válidos',
      });
    }
    throw err;
  }
}
