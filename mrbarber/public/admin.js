const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const rubles = new Intl.NumberFormat('ru-RU');
let servicesCache = [];
let barbersCache = [];
const statusNames = { new: 'Новая', confirmed: 'Подтверждена', completed: 'Завершена', cancelled: 'Отменена' };

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

async function api(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const changesState = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: { ...(changesState || options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
  });
  const data = response.status === 204 ? {} : await response.json();
  if (!response.ok) throw new Error(data.error || 'Не удалось выполнить запрос.');
  return data;
}

function showToast(message) {
  const toast = $('#admin-toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 2600);
}

function showLogin(message = '') {
  $('#login-screen').hidden = false;
  $('#admin-app').hidden = true;
  $('#login-message').textContent = message;
}

function showApp(username) {
  $('#login-screen').hidden = true;
  $('#admin-app').hidden = false;
  $('#admin-username').textContent = username;
}

function renderStatusSelect(booking) {
  return `<select class="status-select status-${booking.status}" data-booking-status="${booking.id}" aria-label="Статус записи ${booking.id}">
    ${Object.entries(statusNames).map(([value, name]) => `<option value="${value}" ${booking.status === value ? 'selected' : ''}>${name}</option>`).join('')}
  </select>`;
}

function renderRecent(rows) {
  $('#recent-bookings').innerHTML = rows.length ? rows.map((row) => `
    <tr>
      <td><strong>${escapeHtml(row.client_name)}</strong><br><span class="table-muted">${escapeHtml(row.phone)}</span></td>
      <td>${escapeHtml(row.service_name)}</td><td>${escapeHtml(row.barber_name)}</td>
      <td>${escapeHtml(row.booking_date)}<br>${escapeHtml(row.booking_time)}</td>
      <td><span class="status-text status-${row.status}">${statusNames[row.status]}</span></td>
      <td>${rubles.format(row.price)} ₽</td>
    </tr>`).join('') : '<tr><td class="empty-row" colspan="6">Записей пока нет.</td></tr>';
}

async function loadDashboard() {
  const data = await api('/api/admin/dashboard');
  const stats = [
    ['Записи сегодня', data.stats.today],
    ['Новые заявки', data.stats.new],
    ['Подтверждены', data.stats.confirmed],
    ['Выручка выполненных', `${rubles.format(data.stats.revenue)} ₽`]
  ];
  $('#overview-stats').innerHTML = stats.map(([label, value]) => `<div class="stat-block"><span>${label}</span><strong>${value}</strong></div>`).join('');
  renderRecent(data.recent);
  $('#today-label').textContent = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'full' }).format(new Date());
}

async function loadBookings() {
  const filter = $('#booking-status-filter').value;
  const rows = await api(`/api/admin/bookings?status=${encodeURIComponent(filter)}`);
  $('#bookings-table').innerHTML = rows.length ? rows.map((row) => `
    <tr>
      <td><strong>${escapeHtml(row.client_name)}</strong>${row.comment ? `<br><span class="table-muted">${escapeHtml(row.comment)}</span>` : ''}</td>
      <td>${escapeHtml(row.service_name)}</td><td>${escapeHtml(row.barber_name)}</td>
      <td>${escapeHtml(row.booking_date)}</td><td>${escapeHtml(row.booking_time)} (${row.duration} мин.)</td>
      <td><a href="tel:${escapeHtml(row.phone.replace(/[^+\d]/g, ''))}">${escapeHtml(row.phone)}</a></td>
      <td>${renderStatusSelect(row)}</td><td>${rubles.format(row.price)} ₽</td>
    </tr>`).join('') : '<tr><td class="empty-row" colspan="8">Записей с таким статусом нет.</td></tr>';
  $$('[data-booking-status]').forEach((select) => {
    select.addEventListener('change', async () => {
      try {
        await api(`/api/admin/bookings/${select.dataset.bookingStatus}`, { method: 'PATCH', body: JSON.stringify({ status: select.value }) });
        select.className = `status-select status-${select.value}`;
        showToast('Статус записи обновлён.');
        await loadDashboard();
      } catch (error) {
        showToast(error.message);
        await loadBookings();
      }
    });
  });
}

async function loadServices() {
  servicesCache = await api('/api/admin/services');
  $('#services-table').innerHTML = servicesCache.length ? servicesCache.map((service) => `
    <tr class="${service.active ? '' : 'inactive-row'}">
      <td><strong>${escapeHtml(service.name)}</strong><br><span class="table-muted">${escapeHtml(service.description)}</span></td>
      <td>${escapeHtml(service.category)}</td><td>${service.duration} мин.</td><td>${rubles.format(service.price)} ₽</td>
      <td>${service.active ? 'На сайте' : 'Скрыта'}</td>
      <td><button class="table-action" type="button" data-edit-service="${service.id}">Изменить</button> ${service.active ? `<button class="table-action" type="button" data-remove-service="${service.id}">Скрыть</button>` : `<button class="table-action" type="button" data-restore-service="${service.id}">Вернуть</button>`}</td>
    </tr>`).join('') : '<tr><td class="empty-row" colspan="6">Услуг пока нет.</td></tr>';
  $$('[data-edit-service]').forEach((button) => button.addEventListener('click', () => openServiceDialog(Number(button.dataset.editService))));
  $$('[data-remove-service]').forEach((button) => button.addEventListener('click', () => archiveService(Number(button.dataset.removeService))));
  $$('[data-restore-service]').forEach((button) => button.addEventListener('click', () => restoreService(Number(button.dataset.restoreService))));
}

async function loadBarbers() {
  barbersCache = await api('/api/admin/barbers');
  $('#barbers-table').innerHTML = barbersCache.length ? barbersCache.map((barber) => `
    <tr class="${barber.active ? '' : 'inactive-row'}">
      <td><strong>${escapeHtml(barber.name)}</strong></td><td>${escapeHtml(barber.role)}</td><td>${escapeHtml(barber.experience)}</td>
      <td>${escapeHtml(barber.bio)}</td><td>${barber.active ? 'На сайте' : 'Скрыт'}</td>
      <td><button class="table-action" type="button" data-edit-barber="${barber.id}">Изменить</button> ${barber.active ? `<button class="table-action" type="button" data-remove-barber="${barber.id}">Скрыть</button>` : `<button class="table-action" type="button" data-restore-barber="${barber.id}">Вернуть</button>`}</td>
    </tr>`).join('') : '<tr><td class="empty-row" colspan="6">Мастеров пока нет.</td></tr>';
  $$('[data-edit-barber]').forEach((button) => button.addEventListener('click', () => openBarberDialog(Number(button.dataset.editBarber))));
  $$('[data-remove-barber]').forEach((button) => button.addEventListener('click', () => archiveBarber(Number(button.dataset.removeBarber))));
  $$('[data-restore-barber]').forEach((button) => button.addEventListener('click', () => restoreBarber(Number(button.dataset.restoreBarber))));
}

async function loadSettings() {
  const [settings, config] = await Promise.all([api('/api/admin/settings'), api('/api/public/config')]);
  const form = $('#settings-form');
  Object.entries(settings).forEach(([key, value]) => {
    if (form.elements[key]) form.elements[key].value = value;
  });
  $('#map-key-status').textContent = config.yandexKey
    ? 'Ключ найден. Для отображения карты также укажи координаты салона.'
    : 'Ключ не добавлен. Укажи YANDEX_MAPS_API_KEY в файле .env и перезапусти сервер.';
}

async function loadPage(page) {
  if (page === 'overview') await loadDashboard();
  if (page === 'bookings') await loadBookings();
  if (page === 'services') await loadServices();
  if (page === 'barbers') await loadBarbers();
  if (page === 'settings') await loadSettings();
}

function navigate(page) {
  $$('.admin-page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  $$('.admin-nav button').forEach((button) => button.classList.toggle('active', button.dataset.page === page));
  loadPage(page).catch((error) => showToast(error.message));
}

function openServiceDialog(id = null) {
  const form = $('#service-form');
  form.reset();
  form.elements.id.value = '';
  $('#service-dialog-title').textContent = id ? 'Изменить услугу' : 'Новая услуга';
  $('#service-message').textContent = '';
  if (id) {
    const service = servicesCache.find((item) => item.id === id);
    if (!service) return;
    Object.entries({ id: service.id, name: service.name, description: service.description, duration: service.duration, price: service.price, category: service.category }).forEach(([key, value]) => { form.elements[key].value = value; });
  }
  $('#service-dialog').showModal();
}

function openBarberDialog(id = null) {
  const form = $('#barber-form');
  form.reset();
  form.elements.id.value = '';
  $('#barber-dialog-title').textContent = id ? 'Изменить мастера' : 'Новый мастер';
  $('#barber-message').textContent = '';
  if (id) {
    const barber = barbersCache.find((item) => item.id === id);
    if (!barber) return;
    Object.entries({ id: barber.id, name: barber.name, role: barber.role, experience: barber.experience, bio: barber.bio, photoUrl: barber.photo_url }).forEach(([key, value]) => { form.elements[key].value = value; });
  }
  $('#barber-dialog').showModal();
}

async function restoreService(id) {
  try { await api(`/api/admin/services/${id}`, { method: 'PATCH', body: JSON.stringify({ active: true }) }); await loadServices(); showToast('Услуга снова отображается на сайте.'); }
  catch (error) { showToast(error.message); }
}

async function restoreBarber(id) {
  try { await api(`/api/admin/barbers/${id}`, { method: 'PATCH', body: JSON.stringify({ active: true }) }); await loadBarbers(); showToast('Мастер снова отображается на сайте.'); }
  catch (error) { showToast(error.message); }
}

async function archiveService(id) {
  if (!confirm('Скрыть услугу на сайте? Старые записи останутся в истории.')) return;
  try { await api(`/api/admin/services/${id}`, { method: 'DELETE' }); await loadServices(); showToast('Услуга скрыта.'); }
  catch (error) { showToast(error.message); }
}

async function archiveBarber(id) {
  if (!confirm('Скрыть мастера с сайта? Существующие записи сохранятся.')) return;
  try { await api(`/api/admin/barbers/${id}`, { method: 'DELETE' }); await loadBarbers(); showToast('Мастер скрыт.'); }
  catch (error) { showToast(error.message); }
}

async function handleServiceSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const id = data.id;
  delete data.id;
  data.duration = Number(data.duration);
  data.price = Number(data.price);
  const method = id ? 'PATCH' : 'POST';
  const url = id ? `/api/admin/services/${id}` : '/api/admin/services';
  try {
    await api(url, { method, body: JSON.stringify(data) });
    $('#service-dialog').close();
    await loadServices();
    showToast(id ? 'Услуга обновлена.' : 'Услуга добавлена.');
  } catch (error) { $('#service-message').textContent = error.message; }
}

async function handleBarberSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const id = data.id;
  delete data.id;
  const method = id ? 'PATCH' : 'POST';
  const url = id ? `/api/admin/barbers/${id}` : '/api/admin/barbers';
  try {
    await api(url, { method, body: JSON.stringify(data) });
    $('#barber-dialog').close();
    await loadBarbers();
    showToast(id ? 'Профиль обновлён.' : 'Мастер добавлен.');
  } catch (error) { $('#barber-message').textContent = error.message; }
}

async function handleSettingsSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  try {
    await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(data) });
    $('#settings-message').textContent = 'Настройки сохранены.';
    $('#settings-message').style.color = '#237552';
    showToast('Контактная информация обновлена.');
  } catch (error) {
    $('#settings-message').textContent = error.message;
    $('#settings-message').style.color = '#a51f2b';
  }
}

async function init() {
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = $('button[type="submit"]', form);
    submit.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form).entries());
      const data = await api('/api/admin/login', { method: 'POST', body: JSON.stringify(body) });
      showApp(data.user.username);
      navigate('overview');
    } catch (error) {
      $('#login-message').textContent = error.message;
    } finally { submit.disabled = false; }
  });

  $('#logout-button').addEventListener('click', async () => {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch { /* Сессия могла истечь. */ }
    showLogin('');
  });
  $('#admin-nav').addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (button) navigate(button.dataset.page);
  });
  $$('[data-go]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.go)));
  $('#booking-status-filter').addEventListener('change', () => loadBookings().catch((error) => showToast(error.message)));
  $('#add-service').addEventListener('click', () => openServiceDialog());
  $('#add-barber').addEventListener('click', () => openBarberDialog());
  $('#service-form').addEventListener('submit', handleServiceSubmit);
  $('#barber-form').addEventListener('submit', handleBarberSubmit);
  $('#settings-form').addEventListener('submit', handleSettingsSubmit);
  $$('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => {
    document.getElementById(button.dataset.closeDialog).close();
  }));

  try {
    const data = await api('/api/admin/me');
    showApp(data.user.username);
    navigate('overview');
  } catch { showLogin(''); }
}

document.addEventListener('DOMContentLoaded', init);
