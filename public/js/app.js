const WEEKDAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const state = {
  site: null,
  slots: [],
  selectedTime: '',
  serviceId: null,
  barberId: null,
  loadingSlots: false,
};

const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function pad(n) {
  return String(n).padStart(2, '0');
}
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function formatMoney(cents, currency = '$') {
  const value = Number(cents || 0) / 100;
  return `${currency}${Number.isInteger(value) ? value : value.toFixed(2)}`;
}
function formatDateLong(dateStr) {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
}
function to12h(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'p.m.' : 'a.m.';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${pad(m)} ${suffix}`;
}
function toMin(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}
function initials(name) {
  return String(name || '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');
}

let toastTimer = null;
function hideToast() {
  const toast = $('#toast');
  if (typeof toast.hidePopover === 'function' && toast.matches(':popover-open')) toast.hidePopover();
  toast.hidden = true;
}
function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  if (typeof toast.showPopover === 'function' && !toast.matches(':popover-open')) toast.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 3200);
}

// Usa la transición de vista del navegador si existe; si no, cambia el contenido directo.
function withViewTransition(update) {
  if (typeof document.startViewTransition !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return update();
  }
  return document.startViewTransition(update);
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
  if (!res.ok) {
    const error = new Error(data.error || 'Ocurrió un error. Intenta de nuevo.');
    error.status = res.status;
    throw error;
  }
  return data;
}

/* ------------------------------ Render sitio ------------------------------ */

function bindSettings(settings) {
  document.querySelectorAll('[data-bind]').forEach((el) => {
    const key = el.dataset.bind;
    const value = settings[key];
    if (value === undefined) return;
    if (el.tagName === 'A') {
      if (key === 'phone') el.href = `tel:${value.replace(/\s+/g, '')}`;
      else if (key === 'email') el.href = `mailto:${value}`;
      el.textContent = value;
    } else {
      el.textContent = value;
    }
  });
  document.title = `${settings.business_name} — ${settings.tagline}`;

  const waText = encodeURIComponent(
    `Hola ${settings.business_name}, quiero reservar una cita.`,
  );
  const waHref = settings.whatsapp ? `https://wa.me/${settings.whatsapp.replace(/\D/g, '')}?text=${waText}` : '#';
  $('#whatsappLink').href = waHref;
  $('#whatsappLink2').href = waHref;
}

function renderServices(services) {
  const grid = $('#servicesGrid');
  if (!services.length) {
    grid.innerHTML = '<p class="loading">Pronto publicaremos nuestros servicios.</p>';
    return;
  }
  grid.innerHTML = services
    .map(
      (s) => `
      <article class="service-card">
        <div class="service-icon" aria-hidden="true">${esc(s.icon || '✂️')}</div>
        <h3>${esc(s.name)}</h3>
        <p>${esc(s.description || '')}</p>
        <div class="service-meta">
          <span class="service-price">${esc(formatMoney(s.price_cents, state.site.settings.currency))}</span>
          <span class="service-time">⏱ ${esc(s.duration_min)} min</span>
        </div>
        <button type="button" class="service-book" data-service-id="${s.id}">Reservar</button>
      </article>`,
    )
    .join('');

  grid.querySelectorAll('.service-book').forEach((btn) => {
    btn.addEventListener('click', () => {
      const select = $('#bkService');
      select.value = btn.dataset.serviceId;
      select.dispatchEvent(new Event('change'));
      $('#reservar').scrollIntoView({ behavior: 'smooth' });
      setTimeout(() => select.focus({ preventScroll: true }), 450);
    });
  });
}

function renderTeam(barbers) {
  const grid = $('#teamGrid');
  if (!barbers.length) {
    grid.innerHTML = '<p class="loading">Pronto presentaremos a nuestro equipo.</p>';
    return;
  }
  grid.innerHTML = barbers
    .map(
      (b) => `
      <article class="barber-card">
        <div class="barber-avatar" style="background: linear-gradient(145deg, ${esc(b.color)}, #15110d)">${esc(initials(b.name))}</div>
        <span class="barber-role">${esc(b.role || 'Barbero')}</span>
        <h3>${esc(b.name)}</h3>
        <p>${esc(b.bio || '')}</p>
      </article>`,
    )
    .join('');
}

function renderHours(hours) {
  const list = $('#hoursList');
  const today = new Date().getDay();
  const order = [1, 2, 3, 4, 5, 6, 0];
  list.innerHTML = order
    .map((weekday) => {
      const h = hours.find((x) => x.weekday === weekday);
      if (!h) return '';
      const time = h.is_open
        ? `${to12h(h.open_time)} – ${to12h(h.close_time)}`
        : 'Cerrado';
      return `<li class="${weekday === today ? 'is-today' : ''}">
        <span class="day">${WEEKDAYS[weekday]}</span>
        <span class="${h.is_open ? 'time' : 'closed'}">${time}</span>
      </li>`;
    })
    .join('');
}

function fillSelects(site) {
  const serviceSelect = $('#bkService');
  const barberSelect = $('#bkBarber');

  serviceSelect.innerHTML =
    '<option value="">Selecciona un servicio</option>' +
    site.services
      .map(
        (s) =>
          `<option value="${s.id}">${esc(s.name)} · ${esc(formatMoney(s.price_cents, site.settings.currency))} · ${s.duration_min} min</option>`,
      )
      .join('');

  barberSelect.innerHTML =
    '<option value="">Selecciona un barbero</option>' +
    site.barbers.map((b) => `<option value="${b.id}">${esc(b.name)}${b.role ? ` — ${esc(b.role)}` : ''}</option>`).join('');

  const dateInput = $('#bkDate');
  const today = localDate();
  const max = new Date();
  max.setDate(max.getDate() + 60);
  dateInput.min = today;
  dateInput.max = localDate(max);
}

/* ------------------------------- Reservas ------------------------------- */

function currentSummary() {
  const service = state.site.services.find((s) => s.id === Number($('#bkService').value));
  const barber = state.site.barbers.find((b) => b.id === Number($('#bkBarber').value));
  const date = $('#bkDate').value;
  const time = state.selectedTime;
  const summary = $('#bookingSummary');
  if (!service && !barber && !date) {
    summary.hidden = true;
    return;
  }
  const parts = [];
  if (service) parts.push(`<strong>${esc(service.name)}</strong> (${esc(formatMoney(service.price_cents, state.site.settings.currency))})`);
  if (barber) parts.push(`con <strong>${esc(barber.name)}</strong>`);
  if (date) parts.push(`el <strong>${esc(formatDateLong(date))}</strong>`);
  if (time) parts.push(`a las <strong>${esc(to12h(time))}</strong>`);
  summary.innerHTML = `Reserva: ${parts.join(' ')}`;
  summary.hidden = parts.length === 0;
}

function renderSlots() {
  const slotsEl = $('#slots');
  const hint = $('#availabilityHint');
  const { serviceId, barberId } = state;
  const date = $('#bkDate').value;

  if (!serviceId || !barberId || !date) {
    slotsEl.innerHTML = '';
    hint.textContent = 'Elige servicio, barbero y fecha para ver las horas libres.';
    hint.hidden = false;
    return;
  }
  if (state.loadingSlots) {
    slotsEl.innerHTML = '';
    hint.textContent = 'Buscando horas libres…';
    hint.hidden = false;
    return;
  }
  if (!state.slots.length) {
    slotsEl.innerHTML = '';
    hint.textContent = 'No hay horas libres ese día para ese barbero. Prueba otra fecha u otro barbero.';
    hint.hidden = false;
    return;
  }
  hint.hidden = true;
  slotsEl.innerHTML = state.slots
    .map(
      (t) =>
        `<button type="button" class="slot ${t === state.selectedTime ? 'is-selected' : ''}" data-time="${t}">${esc(to12h(t))}</button>`,
    )
    .join('');
  slotsEl.querySelectorAll('.slot').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedTime = btn.dataset.time;
      renderSlots();
      currentSummary();
    });
  });
}

async function refreshAvailability() {
  const date = $('#bkDate').value;
  const serviceSelect = $('#bkService');
  const barberSelect = $('#bkBarber');
  state.serviceId = Number(serviceSelect.value) || null;
  state.barberId = Number(barberSelect.value) || null;

  if (!state.serviceId || !state.barberId || !date) {
    state.slots = [];
    state.selectedTime = '';
    renderSlots();
    currentSummary();
    return;
  }

  state.loadingSlots = true;
  state.selectedTime = '';
  renderSlots();
  currentSummary();
  try {
    const params = new URLSearchParams({
      date,
      serviceId: state.serviceId,
      barberId: state.barberId,
    });
    const data = await api(`/api/public/availability?${params}`);
    state.slots = data.slots || [];
  } catch (err) {
    state.slots = [];
    showToast(err.message);
  } finally {
    state.loadingSlots = false;
    renderSlots();
    currentSummary();
  }
}

function showBookingError(message) {
  const box = $('#bookingError');
  box.textContent = message;
  box.hidden = !message;
}

async function handleBookingSubmit(event) {
  event.preventDefault();
  showBookingError('');

  const serviceId = Number($('#bkService').value);
  const barberId = Number($('#bkBarber').value);
  const date = $('#bkDate').value;
  const name = $('#bkName').value.trim();
  const phone = $('#bkPhone').value.trim();
  const notes = $('#bkNotes').value.trim();

  if (!serviceId) return showBookingError('Selecciona un servicio.');
  if (!barberId) return showBookingError('Selecciona un barbero.');
  if (!date) return showBookingError('Selecciona una fecha.');
  if (!state.selectedTime) return showBookingError('Selecciona una hora disponible.');
  if (name.length < 2) return showBookingError('Escribe tu nombre completo.');
  if (!/^[0-9+()\-\s]{6,}$/.test(phone)) return showBookingError('Escribe un teléfono válido.');

  const submitBtn = $('#bookingSubmit');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Enviando reserva…';

  try {
    const data = await api('/api/public/bookings', {
      method: 'POST',
      body: JSON.stringify({ serviceId, barberId, date, time: state.selectedTime, name, phone, notes }),
    });
    const a = data.appointment;
    $('#successCode').textContent = a.code;
    $('#successDetails').innerHTML = `
      <div><dt>Servicio</dt><dd>${esc(a.service_name)}</dd></div>
      <div><dt>Barbero</dt><dd>${esc(a.barber_name)}</dd></div>
      <div><dt>Fecha</dt><dd>${esc(formatDateLong(a.date))}</dd></div>
      <div><dt>Hora</dt><dd>${esc(to12h(a.time))}</dd></div>
      <div><dt>Precio</dt><dd>${esc(formatMoney(a.price_cents, state.site.settings.currency))}</dd></div>`;
    const transition = withViewTransition(() => {
      $('#bookingForm').hidden = true;
      $('#bookingSuccess').hidden = false;
    });
    const reveal = () => $('#bookingSuccess').scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (transition && transition.finished) transition.finished.then(reveal);
    else reveal();
    state.selectedTime = '';
  } catch (err) {
    showBookingError(err.message);
    if (err.status === 409) refreshAvailability();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Confirmar reserva';
  }
}

function resetBookingForm() {
  withViewTransition(() => {
    $('#bookingSuccess').hidden = true;
    $('#bookingForm').hidden = false;
  });
  $('#bookingForm').reset();
  state.selectedTime = '';
  state.slots = [];
  state.serviceId = null;
  state.barberId = null;
  refreshAvailability();
  $('#bkService').focus();
}

/* --------------------------------- Inicio -------------------------------- */

async function init() {
  $('#year').textContent = new Date().getFullYear();

  // Menú móvil
  const toggle = $('#menuToggle');
  const nav = $('#mainNav');
  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? '✕' : '☰';
  });
  nav.querySelectorAll('a').forEach((a) =>
    a.addEventListener('click', () => {
      nav.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.textContent = '☰';
    }),
  );

  // Formulario de reserva
  $('#bookingForm').addEventListener('submit', handleBookingSubmit);
  $('#newBookingBtn').addEventListener('click', resetBookingForm);
  ['#bkService', '#bkBarber', '#bkDate'].forEach((sel) => {
    $(sel).addEventListener('change', refreshAvailability);
  });
  ['#bkName', '#bkPhone', '#bkNotes'].forEach((sel) => {
    const el = $(sel);
    const handler = () => {
      const name = $('#bkName').value.trim();
      const phone = $('#bkPhone').value.trim();
      // Guarda el progreso del formulario mientras se llena.
      sessionStorage.setItem('ef_booking_draft', JSON.stringify({ name, phone, notes: $('#bkNotes').value }));
    };
    el.addEventListener('input', handler);
  });

  try {
    const site = await api('/api/public/site');
    state.site = site;
    bindSettings(site.settings);
    renderServices(site.services);
    renderTeam(site.barbers);
    renderHours(site.hours);
    fillSelects(site);
    renderSlots();
  } catch (err) {
    $('#servicesGrid').innerHTML = '<p class="loading">No se pudieron cargar los datos. Recarga la página.</p>';
    $('#teamGrid').innerHTML = '';
    showToast('No se pudo conectar con el servidor.');
  }
}

init();
