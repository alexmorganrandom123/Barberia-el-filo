import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = path.join(__dirname, '..', 'data', 'barberia.db');

export function initDb() {
  const dbPath = process.env.DB_PATH || DEFAULT_DB;
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL DEFAULT 0,
      duration_min INTEGER NOT NULL DEFAULT 30,
      icon TEXT NOT NULL DEFAULT '✂️',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS barbers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#c8963e',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS hours (
      weekday INTEGER PRIMARY KEY,
      is_open INTEGER NOT NULL DEFAULT 1,
      open_time TEXT NOT NULL DEFAULT '09:00',
      close_time TEXT NOT NULL DEFAULT '19:00'
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
      barber_id INTEGER REFERENCES barbers(id) ON DELETE SET NULL,
      service_name TEXT NOT NULL,
      barber_name TEXT NOT NULL,
      price_cents INTEGER NOT NULL DEFAULT 0,
      duration_min INTEGER NOT NULL DEFAULT 30,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_slot
      ON appointments(barber_id, date, time)
      WHERE status IN ('pending', 'confirmed', 'completed');

    CREATE INDEX IF NOT EXISTS idx_appointments_date
      ON appointments(date, time);

    CREATE TABLE IF NOT EXISTS admin (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  seed(db);
  return db;
}

function seed(db) {
  const settingsCount = db.prepare('SELECT COUNT(*) AS n FROM settings').get().n;
  if (settingsCount === 0) {
    const defaults = {
      business_name: 'Barbería El Filo',
      tagline: 'Cortes clásicos, estilo moderno',
      description:
        'Más que un corte: una experiencia. Barberos con oficio, productos de primera y un trato que se nota desde que entras.',
      address: 'Calle 23 #456, entre 8 y 10, Vedado, La Habana',
      phone: '+53 5555 1234',
      whatsapp: '5355551234',
      email: 'hola@elfilo.cu',
      instagram: '@barberiaelfilo',
      currency: '$',
    };
    const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(defaults)) insert.run(key, value);
  }

  const hoursCount = db.prepare('SELECT COUNT(*) AS n FROM hours').get().n;
  if (hoursCount === 0) {
    const insert = db.prepare(
      'INSERT INTO hours (weekday, is_open, open_time, close_time) VALUES (?, ?, ?, ?)',
    );
    for (let weekday = 0; weekday <= 6; weekday++) {
      // 0 = domingo. Domingo cerrado; lunes a sábado de 9:00 a 19:00.
      if (weekday === 0) insert.run(weekday, 0, '09:00', '19:00');
      else insert.run(weekday, 1, '09:00', '19:00');
    }
  }

  const servicesCount = db.prepare('SELECT COUNT(*) AS n FROM services').get().n;
  if (servicesCount === 0) {
    const services = [
      ['Corte clásico', 'Tijera y máquina, lavado y peinado final.', 1000, 30, '✂️'],
      ['Degradado (fade)', 'Degradado a máquina con acabado a navaja.', 1200, 40, '⚡'],
      ['Corte + barba', 'Corte completo y arreglo de barba con toalla caliente.', 1500, 50, '🪒'],
      ['Arreglo de barba', 'Perfilado, recorte y afeitado con navaja y toalla caliente.', 800, 30, '🧔'],
      ['Afeitado clásico', 'Afeitado a navaja con espuma caliente y bálsamo.', 1000, 30, '🪒'],
      ['Corte de niño', 'Corte para niños hasta 12 años, con paciencia incluida.', 800, 30, '🧒'],
      ['Cejas y perfilado', 'Limpieza y perfilado de cejas con navaja.', 500, 15, '👁️'],
      ['Paquete novio', 'Corte, barba, cejas y tratamiento facial antes del gran día.', 3500, 75, '💍'],
    ];
    const insert = db.prepare(
      'INSERT INTO services (name, description, price_cents, duration_min, icon, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
    );
    services.forEach((s, i) => insert.run(...s, i));
  }

  const barbersCount = db.prepare('SELECT COUNT(*) AS n FROM barbers').get().n;
  if (barbersCount === 0) {
    const barbers = [
      [
        'Carlos Méndez',
        'Barbero principal',
        '20 años detrás de la silla. Especialista en cortes clásicos y afeitado a navaja.',
        '#c8963e',
      ],
      [
        'Luis Ramírez',
        'Especialista en barba',
        'Arquitecto de barbas. Perfila, recorta y afeita con precisión milimétrica.',
        '#8a6a4a',
      ],
      [
        'Andrés Torres',
        'Degradados y diseño',
        'Referente en degradados modernos y diseños personalizados.',
        '#5f8377',
      ],
    ];
    const insert = db.prepare(
      'INSERT INTO barbers (name, role, bio, color, sort_order) VALUES (?, ?, ?, ?, ?)',
    );
    barbers.forEach((b, i) => insert.run(...b, i));
  }

  const adminCount = db.prepare('SELECT COUNT(*) AS n FROM admin').get().n;
  if (adminCount === 0) {
    const password = process.env.ADMIN_PASSWORD || 'elfilo2026';
    db.prepare('INSERT INTO admin (id, password_hash) VALUES (1, ?)').run(
      hashPassword(password),
    );
  }
}
