const WEEKDAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const STATUS_LABELS = {
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  completed: 'Completada',
  cancelled: 'Cancelada',
};
const VIEW_META = {
  overview: { title: 'Resumen', sub: 'Vista general del negocio' },
  appointments: { title: 'Citas', sub: 'Gestiona las reservas de tus clientes', action: '＋ Nueva cita' },
  services: { title: 'Servicios', sub: 'Precios, duración y disponibilidad', action: '＋ Nuevo servicio' },
  barbers: { title: 'Equipo', sub: 'Barberos que atienden en el local', action: '＋ Nuevo barbero' },
  hours: { title: 'Horario', sub: 'Días y horas de atención' },
  settings: { title: 'Ajustes', sub: 'Datos del negocio y seguridad' },
};

const state = {
  view: 'overview',
  services: null,
  barbers: null,
  hours: null,
  settings: null,
  appointments: [],
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function pad(n) {
  return String(n).padStart(2, '0');
}
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return localDate(d);
}
function formatDate(dateStr) {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
}
function formatDateLong(dateStr) {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function formatTime(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const suffix = h >= 12 ? 'p.m.' : 'a.m.';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${pad(m)} ${suffix}`;
}
function currency() {
  return state.settings?.currency || '$';
}
function formatMoney(cents) {
  const value = Number(cents || 0) / 100;
  return `${currency()}${Number.isInteger(value) ? value : value.toFixed(2)}`;
}
function statusBadge(status) {
  return `<span class="badge badge-${esc(status)}">${esc(STATUS_LABELS[status] || status)}</span>`;
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* respuesta vacía */
  }
  if (res.status === 401 && path !== '/api/admin/login') {
    showLogin();
    const err = new Error(data.error || 'Tu sesión expiró. Vuelve a entrar.');
    err.handled = true;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(data.error || 'Ocurrió un error. Intenta de nuevo.');
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ------------------------------ Modal genérico ------------------------------ */

function openModal(title, bodyHtml, footHtml) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalFoot').innerHTML = footHtml;
  $('#modalRoot').hidden = false;
  document.body.classList.add('modal-open');
  const first = $('#modalBody').querySelector('input:not([type="hidden"]), select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
}

function closeModal() {
  $('#modalRoot').hidden = true;
  document.body.classList.remove('modal-open');
  $('#modalBody').innerHTML = '';
  $('#modalFoot').innerHTML = '';
}

function showModalError(message) {
  const box = $('#modalError');
  if (!box) return toast(message);
  box.textContent = message;
  box.hidden = !message;
}

/* --------------------------------- Sesión --------------------------------- */

function showLogin() {
  $('#loginView').hidden = false;
  $('#appView').hidden = true;
  closeModal();
  $('#loginPassword').value = '';
  $('#loginError').hidden = true;
  setTimeout(() => $('#loginPassword').focus(), 30);
}

async function showApp() {
  $('#loginView').hidden = true;
  $('#appView').hidden = false;
  // Cargar ajustes una vez para la moneda y el título.
  try {
    const d = await api('/api/admin/settings');
    state.settings = d.settings;
  } catch (err) {
    if (err.handled) return;
  }
  await navigate('overview');
}

async function handleLogin(event) {
  event.preventDefault();
  const errorBox = $('#loginError');
  errorBox.hidden = true;
  const password = $('#loginPassword').value;
  if (!password) {
    errorBox.textContent = 'Escribe la contraseña.';
    errorBox.hidden = false;
    return;
  }
  const btn = $('#loginSubmit');
  btn.disabled = true;
  btn.textContent = 'Entrando…';
  try {
    await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password }) });
    await showApp();
  } catch (err) {
    errorBox.textContent = err.handled ? 'No se pudo iniciar sesión.' : err.message;
    errorBox.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar al panel';
  }
}

async function handleLogout() {
  try {
    await api('/api/admin/logout', { method: 'POST', body: '{}' });
  } catch {
    /* la sesión ya no existe */
  }
  showLogin();
}

/* -------------------------------- Navegación ------------------------------- */

async function navigate(view) {
  if (!VIEW_META[view]) view = 'overview';
  state.view = view;
  $$('.side-nav button').forEach((btn) =>
    btn.classList.toggle('is-active', btn.dataset.view === view),
  );
  $$('.view').forEach((section) => (section.hidden = section.id !== `view-${view}`));
  $('#pageTitle').textContent = VIEW_META[view].title;
  $('#pageSub').textContent = VIEW_META[view].sub;
  const action = $('#topAction');
  if (VIEW_META[view].action) {
    action.textContent = VIEW_META[view].action;
    action.hidden = false;
  } else {
    action.hidden = true;
  }
  window.scrollTo({ top: 0 });

  try {
    if (view === 'overview') await loadOverview();
    else if (view === 'appointments') await loadAppointments();
    else if (view === 'services') await loadServices();
    else if (view === 'barbers') await loadBarbers();
    else if (view === 'hours') await loadHours();
    else if (view === 'settings') await loadSettings();
  } catch (err) {
    if (!err.handled) toast(err.message);
  }
}

async function refreshCurrentView() {
  if (state.view === 'overview') await loadOverview();
  else if (state.view === 'appointments') await loadAppointments();
}

async function ensureRefData(force = false) {
  if (force || !state.services) {
    const data = await api('/api/admin/services');
    state.services = data.services;
  }
  if (force || !state.barbers) {
    const data = await api('/api/admin/barbers');
    state.barbers = data.barbers;
  }
}

/* --------------------------------- Resumen --------------------------------- */

function renderAppointmentsTable(appointments, { compact = false } = {}) {
  if (!appointments.length) {
    return '<p class="empty-state">No hay citas para mostrar.</p>';
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            ${compact ? '' : '<th>Fecha</th>'}
            <th>Hora</th>
            <th>Cliente</th>
            <th>Servicio</th>
            <th>Barbero</th>
            <th>Precio</th>
            <th>Estado</th>
            ${compact ? '' : '<th class="col-actions">Acciones</th>'}
          </tr>
        </thead>
        <tbody>
          ${appointments
            .map(
              (a) => `
            <tr>
              ${compact ? '' : `<td class="nowrap"><span class="cell-main">${esc(formatDate(a.date))}</span><div class="cell-sub">${esc(a.code)}</div></td>`}
              <td class="nowrap">${esc(formatTime(a.time))}</td>
              <td><span class="cell-main">${esc(a.customer_name)}</span><div class="cell-sub">${esc(a.customer_phone)}</div></td>
              <td>${esc(a.service_name)}<div class="cell-sub">${esc(a.duration_min)} min</div></td>
              <td>${esc(a.barber_name)}</td>
              <td class="nowrap">${esc(formatMoney(a.price_cents))}</td>
              <td class="nowrap">${statusBadge(a.status)}</td>
              ${
                compact
                  ? ''
                  : `<td class="col-actions">
                      <div class="cell-actions">
                        ${a.status === 'pending' ? `<button type="button" class="btn btn-gold btn-xs" data-action="confirm" data-id="${a.id}">Confirmar</button>` : ''}
                        ${a.status === 'confirmed' ? `<button type="button" class="btn btn-ghost btn-xs" data-action="complete" data-id="${a.id}">Completar</button>` : ''}
                        ${a.status === 'pending' || a.status === 'confirmed' ? `<button type="button" class="btn btn-danger btn-xs" data-action="cancel" data-id="${a.id}">Cancelar</button>` : ''}
                        <button type="button" class="btn btn-ghost btn-xs" data-action="edit" data-id="${a.id}">Editar</button>
                        <button type="button" class="btn btn-danger btn-xs" data-action="delete" data-id="${a.id}">Eliminar</button>
                      </div>
                    </td>`
              }
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
}

async function loadOverview() {
  const data = await api('/api/admin/overview');
  const s = data.stats;
  $('#pageSub').textContent = `Hoy es ${formatDateLong(data.today)}`;
  $('#statGrid').innerHTML = `
    <div class="stat-card is-gold">
      <div class="stat-label">Citas de hoy</div>
      <div class="stat-value">${s.total}</div>
      <div class="stat-note">${s.pending} pendiente${s.pending === 1 ? '' : 's'} de confirmar</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Confirmadas</div>
      <div class="stat-value">${s.confirmed}</div>
      <div class="stat-note">Pendientes de atender</div>
    </div>
    <div class="stat-card is-green">
      <div class="stat-label">Completadas</div>
      <div class="stat-value">${s.completed}</div>
      <div class="stat-note">Atendidas hoy</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Canceladas</div>
      <div class="stat-value">${s.cancelled}</div>
      <div class="stat-note">Hoy</div>
    </div>
    <div class="stat-card is-gold">
      <div class="stat-label">Ingresos de hoy</div>
      <div class="stat-value">${esc(formatMoney(s.revenue_cents))}</div>
      <div class="stat-note">Confirmadas y completadas</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Próximos 7 días</div>
      <div class="stat-value">${s.week_count}</div>
      <div class="stat-note">Citas activas</div>
    </div>`;

  $('#todayTitle').textContent = `Citas de ${formatDate(data.date)}`;
  $('#todayList').innerHTML = renderAppointmentsTable(data.appointments, { compact: true });
  $('#upcomingList').innerHTML = data.upcoming.length
    ? `
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Fecha</th><th>Hora</th><th>Cliente</th><th>Servicio</th><th>Barbero</th><th>Estado</th></tr>
          </thead>
          <tbody>
            ${data.upcoming
              .map(
                (a) => `
              <tr>
                <td class="nowrap"><span class="cell-main">${esc(formatDate(a.date))}</span></td>
                <td class="nowrap">${esc(formatTime(a.time))}</td>
                <td><span class="cell-main">${esc(a.customer_name)}</span><div class="cell-sub">${esc(a.customer_phone)}</div></td>
                <td>${esc(a.service_name)}</td>
                <td>${esc(a.barber_name)}</td>
                <td class="nowrap">${statusBadge(a.status)}</td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>`
    : '<p class="empty-state">No hay citas próximas.</p>';
}

/* ---------------------------------- Citas --------------------------------- */

async function loadAppointments() {
  const params = new URLSearchParams();
  const from = $('#fltFrom').value;
  const to = $('#fltTo').value;
  const status = $('#fltStatus').value;
  const q = $('#fltQ').value.trim();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (status) params.set('status', status);
  if (q) params.set('q', q);

  const data = await api(`/api/admin/appointments${params.toString() ? '?' + params : ''}`);
  state.appointments = data.appointments;
  $('#appointmentsTable').innerHTML = renderAppointmentsTable(data.appointments);
}

function findAppointment(id) {
  return state.appointments.find((a) => a.id === Number(id));
}

async function setAppointmentStatus(id, status) {
  try {
    await api(`/api/admin/appointments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    toast(status === 'cancelled' ? 'Cita cancelada' : status === 'confirmed' ? 'Cita confirmada' : 'Cita completada');
    await refreshCurrentView();
  } catch (err) {
    if (!err.handled) toast(err.message);
  }
}

async function deleteAppointment(id) {
  if (!window.confirm('¿Eliminar esta cita? Esta acción no se puede deshacer.')) return;
  try {
    await api(`/api/admin/appointments/${id}`, { method: 'DELETE' });
    toast('Cita eliminada');
    await refreshCurrentView();
  } catch (err) {
    if (!err.handled) toast(err.message);
  }
}

async function openNewAppointmentModal() {
  try {
    await ensureRefData(true);
  } catch (err) {
    if (!err.handled) toast(err.message);
    return;
  }
  const services = state.services.filter((s) => s.is_active);
  const barbers = state.barbers.filter((b) => b.is_active);
  if (!services.length || !barbers.length) {
    toast('Activa al menos un servicio y un barbero para crear citas.');
    return;
  }
  const today = localDate();
  openModal(
    'Nueva cita',
    `<form id="apptForm" class="form-grid" novalidate>
      <label>Servicio
        <select id="apService">${services.map((s) => `<option value="${s.id}">${esc(s.name)} · ${esc(formatMoney(s.price_cents))} · ${s.duration_min} min</option>`).join('')}</select>
      </label>
      <label>Barbero
        <select id="apBarber">${barbers.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
      </label>
      <label>Fecha<input type="date" id="apDate" value="${today}" min="${today}"></label>
      <label>Hora<input type="time" id="apTime" step="900" value="10:00"></label>
      <label>Cliente<input type="text" id="apName" maxlength="80" placeholder="Nombre y apellido"></label>
      <label>Teléfono<input type="tel" id="apPhone" maxlength="30" placeholder="Teléfono / WhatsApp"></label>
      <label class="span-2">Notas<textarea id="apNotes" rows="2" maxlength="400" placeholder="Opcional"></textarea></label>
      <p class="form-error span-2" id="modalError" role="alert" hidden></p>
    </form>`,
    `<button type="button" class="btn btn-ghost" data-close-modal>Cancelar</button>
     <button type="button" class="btn btn-gold" id="modalSaveBtn">Guardar cita</button>`,
  );

  $('#modalSaveBtn').addEventListener('click', async () => {
    showModalError('');
    const body = {
      serviceId: Number($('#apService').value),
      barberId: Number($('#apBarber').value),
      date: $('#apDate').value,
      time: $('#apTime').value,
      name: $('#apName').value.trim(),
      phone: $('#apPhone').value.trim(),
      notes: $('#apNotes').value.trim(),
    };
    if (!body.date) return showModalError('Selecciona una fecha.');
    if (!body.time) return showModalError('Selecciona una hora.');
    if (body.name.length < 2) return showModalError('Escribe el nombre del cliente.');
    if (!/^[0-9+()\-\s]{6,}$/.test(body.phone)) return showModalError('Escribe un teléfono válido.');

    const btn = $('#modalSaveBtn');
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    try {
      await api('/api/admin/appointments', { method: 'POST', body: JSON.stringify(body) });
      closeModal();
      toast('Cita creada');
      await refreshCurrentView();
    } catch (err) {
      if (!err.handled) showModalError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar cita';
    }
  });
}

async function openEditAppointmentModal(appt) {
  try {
    await ensureRefData(true);
  } catch (err) {
    if (!err.handled) toast(err.message);
    return;
  }
  const barbers = state.barbers;
  openModal(
    'Editar cita',
    `<form id="apptForm" class="form-grid" novalidate>
      <div class="form-hint span-2">Cita <strong>${esc(appt.code)}</strong> · Servicio: <strong>${esc(appt.service_name)}</strong> · ${esc(formatMoney(appt.price_cents))} · ${esc(appt.duration_min)} min</div>
      <label>Estado
        <select id="apStatus">${Object.entries(STATUS_LABELS).map(([value, label]) => `<option value="${value}" ${appt.status === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
      </label>
      <label>Barbero
        <select id="apBarber">${barbers.map((b) => `<option value="${b.id}" ${b.id === appt.barber_id ? 'selected' : ''}>${esc(b.name)}${b.is_active ? '' : ' (inactivo)'}</option>`).join('')}</select>
      </label>
      <label>Fecha<input type="date" id="apDate" value="${esc(appt.date)}"></label>
      <label>Hora<input type="time" id="apTime" step="900" value="${esc(appt.time)}"></label>
      <label>Cliente<input type="text" id="apName" maxlength="80" value="${esc(appt.customer_name)}"></label>
      <label>Teléfono<input type="tel" id="apPhone" maxlength="30" value="${esc(appt.customer_phone)}"></label>
      <label class="span-2">Notas<textarea id="apNotes" rows="2" maxlength="400">${esc(appt.notes)}</textarea></label>
      <p class="form-error span-2" id="modalError" role="alert" hidden></p>
    </form>`,
    `<button type="button" class="btn btn-ghost" data-close-modal>Cancelar</button>
     <button type="button" class="btn btn-gold" id="modalSaveBtn">Guardar cambios</button>`,
  );

  $('#modalSaveBtn').addEventListener('click', async () => {
    showModalError('');
    const body = {
      status: $('#apStatus').value,
      barber_id: Number($('#apBarber').value),
      date: $('#apDate').value,
      time: $('#apTime').value,
      customer_name: $('#apName').value.trim(),
      customer_phone: $('#apPhone').value.trim(),
      notes: $('#apNotes').value.trim(),
    };
    if (!body.date) return showModalError('Selecciona una fecha.');
    if (!body.time) return showModalError('Selecciona una hora.');
    if (body.customer_name.length < 2) return showModalError('Escribe el nombre del cliente.');
    if (!/^[0-9+()\-\s]{6,}$/.test(body.customer_phone)) return showModalError('Escribe un teléfono válido.');

    const btn = $('#modalSaveBtn');
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    try {
      await api(`/api/admin/appointments/${appt.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      closeModal();
      toast('Cita actualizada');
      await refreshCurrentView();
    } catch (err) {
      if (!err.handled) showModalError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar cambios';
    }
  });
}

/* -------------------------------- Servicios -------------------------------- */

const ICON_CHOICES = ['✂️', '⚡', '🪒', '🧔', '🧒', '👁️', '💍', '🪮', '🧴', '💈'];

async function loadServices() {
  await ensureRefData(true);
  const rows = state.services;
  $('#servicesTable').innerHTML = rows.length
    ? `<div class="table-wrap">
        <table>
          <thead>
            <tr><th>Servicio</th><th>Precio</th><th>Duración</th><th>Orden</th><th>Estado</th><th class="col-actions">Acciones</th></tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (s) => `
              <tr class="${s.is_active ? '' : 'row-inactive'}">
                <td><span class="cell-main">${esc(s.icon)} ${esc(s.name)}</span><div class="cell-sub">${esc(s.description)}</div></td>
                <td>${esc(formatMoney(s.price_cents))}</td>
                <td>${esc(s.duration_min)} min</td>
                <td>${esc(s.sort_order)}</td>
                <td>${s.is_active ? '<span class="badge badge-active">Activo</span>' : '<span class="badge badge-inactive">Inactivo</span>'}</td>
                <td class="col-actions">
                  <div class="cell-actions">
                    <button type="button" class="btn btn-ghost btn-xs" data-action="edit" data-id="${s.id}">Editar</button>
                    <button type="button" class="btn btn-danger btn-xs" data-action="delete" data-id="${s.id}">Eliminar</button>
                  </div>
                </td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>`
    : '<p class="empty-state">Todavía no hay servicios. Crea el primero con el botón de arriba.</p>';
}

function openServiceModal(service = null) {
  const isEdit = Boolean(service);
  const s = service || {
    name: '',
    description: '',
    price_cents: 0,
    duration_min: 30,
    icon: '✂️',
    is_active: 1,
    sort_order: (state.services?.length || 0) + 1,
  };
  openModal(
    isEdit ? 'Editar servicio' : 'Nuevo servicio',
    `<form id="serviceForm" class="form-grid" novalidate>
      <label>Nombre<input type="text" id="svName" maxlength="80" value="${esc(s.name)}" placeholder="Corte clásico"></label>
      <label>Icono (emoji)
        <input type="text" id="svIcon" maxlength="8" value="${esc(s.icon)}" list="iconList">
        <datalist id="iconList">${ICON_CHOICES.map((i) => `<option value="${i}"></option>`).join('')}</datalist>
      </label>
      <label class="span-2">Descripción<textarea id="svDescription" rows="2" maxlength="400" placeholder="Qué incluye el servicio">${esc(s.description)}</textarea></label>
      <label>Precio (${esc(currency())})<input type="number" id="svPrice" min="0" step="0.01" value="${(Number(s.price_cents) / 100).toFixed(2)}"></label>
      <label>Duración (minutos)<input type="number" id="svDuration" min="5" max="480" step="5" value="${esc(s.duration_min)}"></label>
      <label>Orden de aparición<input type="number" id="svOrder" min="0" max="9999" value="${esc(s.sort_order)}"></label>
      <label class="switch" style="align-self:end;padding-bottom:10px">
        <input type="checkbox" id="svActive" ${s.is_active ? 'checked' : ''}> Visible en la página
      </label>
      <p class="form-error span-2" id="modalError" role="alert" hidden></p>
    </form>`,
    `<button type="button" class="btn btn-ghost" data-close-modal>Cancelar</button>
     <button type="button" class="btn btn-gold" id="modalSaveBtn">${isEdit ? 'Guardar cambios' : 'Crear servicio'}</button>`,
  );

  $('#modalSaveBtn').addEventListener('click', async () => {
    showModalError('');
    const name = $('#svName').value.trim();
    const price = Number($('#svPrice').value);
    const duration = Number($('#svDuration').value);
    const order = Number($('#svOrder').value);
    if (name.length < 2) return showModalError('Escribe el nombre del servicio.');
    if (!Number.isFinite(price) || price < 0) return showModalError('Escribe un precio válido.');
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      return showModalError('La duración debe estar entre 5 y 480 minutos.');
    }
    const body = {
      name,
      icon: $('#svIcon').value.trim() || '✂️',
      description: $('#svDescription').value.trim(),
      price_cents: Math.round(price * 100),
      duration_min: duration,
      sort_order: Number.isFinite(order) && order >= 0 ? Math.floor(order) : 0,
      is_active: $('#svActive').checked,
    };
    const btn = $('#modalSaveBtn');
    btn.disabled = true;
    try {
      if (isEdit) {
        await api(`/api/admin/services/${s.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        toast('Servicio actualizado');
      } else {
        await api('/api/admin/services', { method: 'POST', body: JSON.stringify(body) });
        toast('Servicio creado');
      }
      closeModal();
      await loadServices();
    } catch (err) {
      if (!err.handled) showModalError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

async function deleteService(id) {
  const service = state.services?.find((s) => s.id === Number(id));
  if (!window.confirm(`¿Eliminar "${service?.name || 'este servicio'}"? Las citas existentes conservarán el nombre del servicio.`)) return;
  try {
    await api(`/api/admin/services/${id}`, { method: 'DELETE' });
    toast('Servicio eliminado');
    await loadServices();
  } catch (err) {
    if (!err.handled) toast(err.message);
  }
}

/* --------------------------------- Equipo --------------------------------- */

async function loadBarbers() {
  await ensureRefData(true);
  const rows = state.barbers;
  $('#barbersTable').innerHTML = rows.length
    ? `<div class="table-wrap">
        <table>
          <thead>
            <tr><th>Barbero</th><th>Rol</th><th>Orden</th><th>Estado</th><th class="col-actions">Acciones</th></tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (b) => `
              <tr class="${b.is_active ? '' : 'row-inactive'}">
                <td><span class="swatch" style="background:${esc(b.color)}"></span><span class="cell-main">${esc(b.name)}</span></td>
                <td>${esc(b.role)}<div class="cell-sub">${esc(b.bio)}</div></td>
                <td>${esc(b.sort_order)}</td>
                <td>${b.is_active ? '<span class="badge badge-active">Activo</span>' : '<span class="badge badge-inactive">Inactivo</span>'}</td>
                <td class="col-actions">
                  <div class="cell-actions">
                    <button type="button" class="btn btn-ghost btn-xs" data-action="edit" data-id="${b.id}">Editar</button>
                    <button type="button" class="btn btn-danger btn-xs" data-action="delete" data-id="${b.id}">Eliminar</button>
                  </div>
                </td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>`
    : '<p class="empty-state">Todavía no hay barberos. Añade el primero con el botón de arriba.</p>';
}

function openBarberModal(barber = null) {
  const isEdit = Boolean(barber);
  const b = barber || {
    name: '',
    role: '',
    bio: '',
    color: '#c8963e',
    is_active: 1,
    sort_order: (state.barbers?.length || 0) + 1,
  };
  openModal(
    isEdit ? 'Editar barbero' : 'Nuevo barbero',
    `<form id="barberForm" class="form-grid" novalidate>
      <label>Nombre<input type="text" id="brName" maxlength="80" value="${esc(b.name)}" placeholder="Nombre y apellido"></label>
      <label>Especialidad<input type="text" id="brRole" maxlength="80" value="${esc(b.role)}" placeholder="Barbero principal"></label>
      <label class="span-2">Presentación<textarea id="brBio" rows="2" maxlength="400" placeholder="Cuéntale a los clientes su experiencia">${esc(b.bio)}</textarea></label>
      <label>Color de su avatar<input type="color" id="brColor" value="${esc(b.color)}"></label>
      <label>Orden de aparición<input type="number" id="brOrder" min="0" max="9999" value="${esc(b.sort_order)}"></label>
      <label class="switch" style="align-self:end;padding-bottom:10px">
        <input type="checkbox" id="brActive" ${b.is_active ? 'checked' : ''}> Visible en la página
      </label>
      <p class="form-error span-2" id="modalError" role="alert" hidden></p>
    </form>`,
    `<button type="button" class="btn btn-ghost" data-close-modal>Cancelar</button>
     <button type="button" class="btn btn-gold" id="modalSaveBtn">${isEdit ? 'Guardar cambios' : 'Crear barbero'}</button>`,
  );

  $('#modalSaveBtn').addEventListener('click', async () => {
    showModalError('');
    const name = $('#brName').value.trim();
    const order = Number($('#brOrder').value);
    if (name.length < 2) return showModalError('Escribe el nombre del barbero.');
    const body = {
      name,
      role: $('#brRole').value.trim(),
      bio: $('#brBio').value.trim(),
      color: $('#brColor').value,
      sort_order: Number.isFinite(order) && order >= 0 ? Math.floor(order) : 0,
      is_active: $('#brActive').checked,
    };
    const btn = $('#modalSaveBtn');
    btn.disabled = true;
    try {
      if (isEdit) {
        await api(`/api/admin/barbers/${b.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        toast('Barbero actualizado');
      } else {
        await api('/api/admin/barbers', { method: 'POST', body: JSON.stringify(body) });
        toast('Barbero creado');
      }
      closeModal();
      await loadBarbers();
    } catch (err) {
      if (!err.handled) showModalError(err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

async function deleteBarber(id) {
  const barber = state.barbers?.find((b) => b.id === Number(id));
  if (!window.confirm(`¿Eliminar a "${barber?.name || 'este barbero'}"? Las citas existentes conservarán su nombre.`)) return;
  try {
    await api(`/api/admin/barbers/${id}`, { method: 'DELETE' });
    toast('Barbero eliminado');
    await loadBarbers();
  } catch (err) {
    if (!err.handled) toast(err.message);
  }
}

/* --------------------------------- Horario -------------------------------- */

async function loadHours() {
  const data = await api('/api/admin/hours');
  state.hours = data.hours;
  const order = [1, 2, 3, 4, 5, 6, 0];
  $('#hoursForm').innerHTML = order
    .map((weekday) => {
      const h =
        state.hours.find((x) => x.weekday === weekday) ||
        { weekday, is_open: 0, open_time: '09:00', close_time: '19:00' };
      return `
        <div class="hour-row ${h.is_open ? '' : 'is-closed'}" data-weekday="${weekday}">
          <span class="day-name">${WEEKDAY_NAMES[weekday]}</span>
          <label class="switch"><input type="checkbox" class="h-open" ${h.is_open ? 'checked' : ''}> Abierto</label>
          <input type="time" class="time-input h-open-time" value="${esc(h.open_time)}" aria-label="Apertura del ${WEEKDAY_NAMES[weekday]}" ${h.is_open ? '' : 'disabled'}>
          <input type="time" class="time-input h-close-time" value="${esc(h.close_time)}" aria-label="Cierre del ${WEEKDAY_NAMES[weekday]}" ${h.is_open ? '' : 'disabled'}>
        </div>`;
    })
    .join('');

  $$('#hoursForm .hour-row').forEach((row) => {
    const checkbox = row.querySelector('.h-open');
    checkbox.addEventListener('change', () => {
      row.classList.toggle('is-closed', !checkbox.checked);
      row.querySelectorAll('.time-input').forEach((input) => (input.disabled = !checkbox.checked));
    });
  });
}

async function saveHours() {
  const hours = $$('#hoursForm .hour-row').map((row) => ({
    weekday: Number(row.dataset.weekday),
    is_open: row.querySelector('.h-open').checked,
    open_time: row.querySelector('.h-open-time').value,
    close_time: row.querySelector('.h-close-time').value,
  }));
  const invalid = hours.find((h) => !h.open_time || !h.close_time);
  if (invalid) {
    toast(`Completa las horas de ${WEEKDAY_NAMES[invalid.weekday]}.`);
    return;
  }
  const btn = $('#saveHoursBtn');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    const data = await api('/api/admin/hours', { method: 'PUT', body: JSON.stringify({ hours }) });
    state.hours = data.hours;
    toast('Horario guardado');
    await loadHours();
  } catch (err) {
    if (!err.handled) toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar horario';
  }
}

/* --------------------------------- Ajustes -------------------------------- */

const SETTING_FIELDS = [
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

async function loadSettings() {
  const data = await api('/api/admin/settings');
  state.settings = data.settings;
  for (const key of SETTING_FIELDS) {
    const input = $(`#set_${key}`);
    if (input) input.value = state.settings[key] || '';
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const body = {};
  for (const key of SETTING_FIELDS) {
    const input = $(`#set_${key}`);
    if (input) body[key] = input.value.trim();
  }
  const btn = $('#saveSettingsBtn');
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    const data = await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(body) });
    state.settings = data.settings;
    toast('Ajustes guardados');
  } catch (err) {
    if (!err.handled) toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar cambios';
  }
}

async function savePassword(event) {
  event.preventDefault();
  const current = $('#pwdCurrent').value;
  const next = $('#pwdNext').value;
  const next2 = $('#pwdNext2').value;
  if (!current) return toast('Escribe tu contraseña actual.');
  if (next.length < 8) return toast('La nueva contraseña debe tener al menos 8 caracteres.');
  if (next !== next2) return toast('Las contraseñas nuevas no coinciden.');
  const btn = $('#savePasswordBtn');
  btn.disabled = true;
  try {
    await api('/api/admin/password', {
      method: 'POST',
      body: JSON.stringify({ current, next }),
    });
    $('#passwordForm').reset();
    toast('Contraseña actualizada correctamente');
  } catch (err) {
    if (!err.handled) toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

/* --------------------------------- Eventos -------------------------------- */

function bindEvents() {
  $('#loginForm').addEventListener('submit', handleLogin);
  $('#logoutBtn').addEventListener('click', handleLogout);

  $$('.side-nav button').forEach((btn) =>
    btn.addEventListener('click', () => navigate(btn.dataset.view)),
  );

  $$('[data-goto]').forEach((btn) =>
    btn.addEventListener('click', () => navigate(btn.dataset.goto)),
  );

  $('#topAction').addEventListener('click', () => {
    if (state.view === 'appointments') openNewAppointmentModal();
    else if (state.view === 'services') openServiceModal(null);
    else if (state.view === 'barbers') openBarberModal(null);
  });

  // Modal: cerrar con fondo, botón o Escape.
  $('#modalRoot').addEventListener('click', (event) => {
    if (event.target.closest('[data-close-modal]')) closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#modalRoot').hidden) closeModal();
  });

  // Citas: filtros y acciones
  $('#fltFrom').value = localDate();
  let searchTimer = null;
  ['#fltFrom', '#fltTo', '#fltStatus'].forEach((sel) =>
    $(sel).addEventListener('change', () => loadAppointments().catch((e) => !e.handled && toast(e.message))),
  );
  $('#fltQ').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadAppointments().catch((e) => !e.handled && toast(e.message)), 300);
  });
  $('#fltToday').addEventListener('click', () => {
    const today = localDate();
    $('#fltFrom').value = today;
    $('#fltTo').value = today;
    $('#fltStatus').value = '';
    $('#fltQ').value = '';
    loadAppointments().catch((e) => !e.handled && toast(e.message));
  });
  $('#fltClear').addEventListener('click', () => {
    $('#fltFrom').value = '';
    $('#fltTo').value = '';
    $('#fltStatus').value = '';
    $('#fltQ').value = '';
    loadAppointments().catch((e) => !e.handled && toast(e.message));
  });

  $('#appointmentsTable').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    const appt = findAppointment(id);
    if (action === 'confirm') setAppointmentStatus(id, 'confirmed');
    else if (action === 'complete') setAppointmentStatus(id, 'completed');
    else if (action === 'cancel') setAppointmentStatus(id, 'cancelled');
    else if (action === 'edit' && appt) openEditAppointmentModal(appt);
    else if (action === 'delete') deleteAppointment(id);
  });

  // Servicios
  $('#servicesTable').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === 'edit') {
      const service = state.services?.find((s) => s.id === Number(id));
      if (service) openServiceModal(service);
    } else if (action === 'delete') {
      deleteService(id);
    }
  });

  // Equipo
  $('#barbersTable').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === 'edit') {
      const barber = state.barbers?.find((b) => b.id === Number(id));
      if (barber) openBarberModal(barber);
    } else if (action === 'delete') {
      deleteBarber(id);
    }
  });

  // Horario
  $('#saveHoursBtn').addEventListener('click', saveHours);

  // Ajustes
  $('#settingsForm').addEventListener('submit', saveSettings);
  $('#passwordForm').addEventListener('submit', savePassword);
}

/* --------------------------------- Inicio --------------------------------- */

async function boot() {
  bindEvents();
  try {
    await api('/api/admin/me');
    await showApp();
  } catch {
    showLogin();
  }
}

boot();
