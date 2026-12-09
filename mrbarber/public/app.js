const priceFormat = new Intl.NumberFormat('ru-RU');
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

let services = [];
let barbers = [];
let activeCategory = 'Все услуги';
let selectedTime = '';
let config = {};

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function money(value) {
  return `${priceFormat.format(Number(value) || 0)} ₽`;
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove('show'), 3200);
}

function setText(selector, value) {
  const element = $(selector);
  if (element && value) element.textContent = value;
}

async function getJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Не удалось загрузить данные.');
  return data;
}

function renderServiceFilters() {
  const categories = ['Все услуги', ...new Set(services.map((service) => service.category))];
  $('#service-filter').innerHTML = categories.map((category) => `
    <button class="filter-button ${category === activeCategory ? 'active' : ''}" type="button" data-category="${escapeHtml(category)}" aria-pressed="${category === activeCategory}">${escapeHtml(category)}</button>
  `).join('');
  $$('.filter-button', $('#service-filter')).forEach((button) => {
    button.addEventListener('click', () => {
      activeCategory = button.dataset.category;
      renderServiceFilters();
      renderServices();
    });
  });
}

function renderServices() {
  const visible = activeCategory === 'Все услуги' ? services : services.filter((service) => service.category === activeCategory);
  $('#service-list').innerHTML = visible.length ? visible.map((service) => `
    <article class="service-row">
      <div>
        <h3 class="service-name">${escapeHtml(service.name)}</h3>
        <p class="service-description">${escapeHtml(service.description)}</p>
      </div>
      <span class="service-time">${Number(service.duration)} мин.</span>
      <div class="service-price">${money(service.price)}</div>
      <a class="service-book" href="#booking" data-service-id="${service.id}">Записаться</a>
    </article>
  `).join('') : '<p class="loading-line">В этой категории пока нет услуг.</p>';

  $$('[data-service-id]', $('#service-list')).forEach((link) => {
    link.addEventListener('click', () => {
      $('#booking-service').value = link.dataset.serviceId;
      updateBookingSummary();
      updateSlots();
    });
  });
}

function renderBookingOptions() {
  $('#booking-service').innerHTML = '<option value="">Выберите услугу</option>' + services.map((service) => `
    <option value="${service.id}">${escapeHtml(service.name)} — ${money(service.price)}</option>
  `).join('');
  $('#booking-barber').innerHTML = '<option value="">Выберите мастера</option>' + barbers.map((barber) => `
    <option value="${barber.id}">${escapeHtml(barber.name)} · ${escapeHtml(barber.role)}</option>
  `).join('');
}

function renderTeam() {
  $('#team-grid').innerHTML = barbers.length ? barbers.map((barber) => {
    const initials = barber.name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
    const photo = barber.photo_url ? `<img src="${escapeHtml(barber.photo_url)}" alt="${escapeHtml(barber.name)}" loading="lazy">` : `<span class="barber-initial">${escapeHtml(initials)}</span>`;
    return `
      <article class="barber-card">
        <div class="barber-portrait">${photo}</div>
        <div class="barber-info"><div><h3>${escapeHtml(barber.name)}</h3><p>${escapeHtml(barber.role)}</p></div><span class="barber-experience">${escapeHtml(barber.experience)}</span></div>
        <p class="barber-bio">${escapeHtml(barber.bio)}</p>
      </article>
    `;
  }).join('') : '<p class="loading-line">Команда скоро появится.</p>';
}

function updateBookingSummary() {
  const service = services.find((item) => item.id === Number($('#booking-service').value));
  $('#booking-summary').textContent = service ? `${service.name} · ${service.duration} мин.` : 'Выберите услугу';
  $('#booking-price').textContent = service ? money(service.price) : '— ₽';
}

function renderSlots(slots) {
  const container = $('#time-slots');
  if (!slots.length) {
    container.innerHTML = '<span class="slots-empty">На эту дату нет свободного времени. Выбери другой день или мастера.</span>';
    $('#slot-hint').textContent = 'Нет свободных окон';
    return;
  }
  $('#slot-hint').textContent = `${slots.length} свободных окон`;
  container.innerHTML = slots.map((slot) => `
    <button type="button" class="time-slot ${selectedTime === slot ? 'active' : ''}" data-time="${slot}" aria-pressed="${selectedTime === slot}">${slot}</button>
  `).join('');
  $$('.time-slot', container).forEach((button) => {
    button.addEventListener('click', () => {
      selectedTime = button.dataset.time;
      $('#booking-time').value = selectedTime;
      $$('.time-slot', container).forEach((slotButton) => {
        const active = slotButton === button;
        slotButton.classList.toggle('active', active);
        slotButton.setAttribute('aria-pressed', String(active));
      });
    });
  });
}

async function updateSlots() {
  const serviceId = $('#booking-service').value;
  const barberId = $('#booking-barber').value;
  const date = $('#booking-date').value;
  selectedTime = '';
  $('#booking-time').value = '';
  if (!serviceId || !barberId || !date) {
    $('#time-slots').innerHTML = '<span class="slots-empty">Выберите услугу, мастера и дату</span>';
    $('#slot-hint').textContent = 'Сначала заполните параметры';
    return;
  }
  $('#time-slots').innerHTML = '<span class="slots-empty">Проверяем расписание…</span>';
  try {
    const data = await getJson(`/api/public/availability?date=${encodeURIComponent(date)}&barberId=${barberId}&serviceId=${serviceId}`);
    renderSlots(data.slots);
  } catch (error) {
    $('#time-slots').innerHTML = `<span class="slots-empty">${escapeHtml(error.message)}</span>`;
  }
}

function configureMap() {
  const fallback = $('#map-fallback');
  const { yandexKey, latitude, longitude, address } = config;
  const hasCoordinates = Number.isFinite(latitude) && Number.isFinite(longitude);
  const phoneDigits = (config.phone || '').replace(/\D/g, '');

  setText('#header-phone', config.phone);
  setText('#footer-phone', config.phone);
  setText('#footer-address', address || 'Адрес добавит администратор');
  setText('#footer-hours', config.hours);
  setText('#quick-hours', config.hours);
  if (phoneDigits) {
    $('#header-phone').href = `tel:+${phoneDigits}`;
    $('#footer-phone').href = `tel:+${phoneDigits}`;
  }
  if (address) $('#yandex-route').href = `https://yandex.ru/maps/?text=${encodeURIComponent(address)}`;
  if (config.reviewsUrl) {
    $('#reviews-link').href = config.reviewsUrl;
    $('#yandex-reviews').hidden = false;
  }

  if (!yandexKey || !hasCoordinates) {
    fallback.hidden = false;
    fallback.querySelector('p').textContent = !yandexKey
      ? 'Добавь ключ JavaScript API Яндекс Карт в .env.'
      : 'Добавь широту и долготу салона в настройках админ-панели.';
    return;
  }

  const script = document.createElement('script');
  script.src = `https://api-maps.yandex.ru/2.1.77/?apikey=${encodeURIComponent(yandexKey)}&lang=ru_RU&csp=true`;
  script.async = true;
  script.onload = () => {
    if (!window.ymaps) return;
    window.ymaps.ready(() => {
      const map = new window.ymaps.Map('yandex-map', {
        center: [latitude, longitude],
        zoom: 16,
        controls: ['zoomControl']
      }, { suppressMapOpenBlock: true });
      map.geoObjects.add(new window.ymaps.Placemark([latitude, longitude], {
        balloonContentHeader: 'MR.BARBER',
        balloonContentBody: escapeHtml(address || 'Барбершоп MR.BARBER')
      }, { preset: 'islands#redIcon' }));
      map.behaviors.disable('scrollZoom');
      fallback.hidden = true;
    });
  };
  script.onerror = () => { fallback.hidden = false; };
  document.head.appendChild(script);
}

async function submitBooking(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $('#booking-message');
  const submitButton = $('button[type="submit"]', form);
  message.className = 'form-message';
  message.textContent = '';

  if (!$('#booking-time').value) {
    message.textContent = 'Выбери свободное время перед отправкой.';
    message.classList.add('error');
    return;
  }

  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  payload.serviceId = Number(payload.serviceId);
  payload.barberId = Number(payload.barberId);
  submitButton.disabled = true;
  submitButton.textContent = 'Отправляем…';

  try {
    const response = await fetch('/api/public/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Не удалось отправить заявку.');
    message.textContent = `Запись №${data.id}. ${data.message}`;
    message.classList.add('success');
    form.elements.name.value = '';
    form.elements.phone.value = '';
    form.elements.comment.value = '';
    form.elements.consent.checked = false;
    await updateSlots();
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
    if (error.message.includes('занято')) await updateSlots();
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'Отправить заявку';
  }
}

function initNavigation() {
  const button = $('#menu-toggle');
  const nav = $('#main-nav');
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  });
  $$('a', nav).forEach((link) => link.addEventListener('click', () => {
    button.setAttribute('aria-expanded', 'false');
    nav.classList.remove('open');
  }));
}

function initReveal() {
  const elements = $$('.hero-copy, .quick-facts, .section-heading, .service-row, .craft-image-wrap, .craft-copy, .barber-card, .work, .booking-form, .location-info, .map-frame');
  if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.12 });
  elements.forEach((element) => {
    element.classList.add('reveal');
    observer.observe(element);
  });
}

async function init() {
  $('#year').textContent = new Date().getFullYear();
  const dateInput = $('#booking-date');
  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  dateInput.min = localToday;
  dateInput.value = localToday;
  initNavigation();
  $('#booking-service').addEventListener('change', () => { updateBookingSummary(); updateSlots(); });
  $('#booking-barber').addEventListener('change', updateSlots);
  dateInput.addEventListener('change', updateSlots);
  $('#booking-form').addEventListener('submit', submitBooking);

  try {
    [config, services, barbers] = await Promise.all([
      getJson('/api/public/config'),
      getJson('/api/public/services'),
      getJson('/api/public/barbers')
    ]);
    renderServiceFilters();
    renderServices();
    renderBookingOptions();
    renderTeam();
    updateBookingSummary();
    configureMap();
    updateSlots();
  } catch (error) {
    showToast(error.message);
    $('#service-list').innerHTML = '<p class="loading-line">Не удалось загрузить прайс. Обнови страницу.</p>';
  }
  initReveal();
}

document.addEventListener('DOMContentLoaded', init);
