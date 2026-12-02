const state = {
  requireUsername: false,
  activeSection: 'users',
  config: {
    adminPath: '/admin',
    subPrefix: '/sub',
    rootBehavior: 'redirect',
  },
  users: [],
  selectedUserId: null,
  selectedUser: null,
  links: [],
  linksFilter: 'all',
  devices: [],
  routingLinks: [],
  routingFilter: 'all',
  routingPosition: 'after',
  searchQuery: '',
  dragState: null,
};

const els = {
  loadingView: document.getElementById('loading-view'),
  loginView: document.getElementById('login-view'),
  appView: document.getElementById('app-view'),
  loginForm: document.getElementById('login-form'),
  loginUsernameField: document.getElementById('login-username-field'),
  loginUsername: document.getElementById('login-username'),
  loginPassword: document.getElementById('login-password'),
  loginError: document.getElementById('login-error'),
  subPrefixBadge: document.getElementById('sub-prefix-badge'),
  userSearch: document.getElementById('user-search'),
  usersList: document.getElementById('users-list'),
  emptyState: document.getElementById('empty-state'),
  userDetail: document.getElementById('user-detail'),
  detailUserTitle: document.getElementById('detail-user-title'),
  detailUserStatus: document.getElementById('detail-user-status'),
  detailSubUrl: document.getElementById('detail-sub-url'),
  detailUserStats: document.getElementById('detail-user-stats'),
  userEditForm: document.getElementById('user-edit-form'),
  editName: document.getElementById('edit-name'),
  editProfileTitle: document.getElementById('edit-profile-title'),
  editToken: document.getElementById('edit-token'),
  editTraffic: document.getElementById('edit-traffic'),
  editMaxDevices: document.getElementById('edit-max-devices'),
  editAnnounce: document.getElementById('edit-announce'),
  editExpires: document.getElementById('edit-expires'),
  editNote: document.getElementById('edit-note'),
  editIsActive: document.getElementById('edit-is-active'),
  linksCounter: document.getElementById('links-counter'),
  linksList: document.getElementById('links-list'),
  devicesCounter: document.getElementById('devices-counter'),
  devicesList: document.getElementById('devices-list'),
  usersWorkspace: document.getElementById('users-workspace'),
  routingWorkspace: document.getElementById('routing-workspace'),
  navUsers: document.getElementById('nav-users'),
  navRouting: document.getElementById('nav-routing'),
  navRoutingCount: document.getElementById('nav-routing-count'),
  userRoutingSummaryText: document.getElementById('user-routing-summary-text'),
  routingCounter: document.getElementById('routing-counter'),
  routingLinksList: document.getElementById('routing-links-list'),
  routingPositionSelect: document.getElementById('routing-position-select'),
  toastContainer: document.getElementById('toast-container'),
};

function showToast(message, type = 'success') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3200);
}

async function api(path, options = {}) {
  const res = await fetch(`/api/admin${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    credentials: 'same-origin',
  });

  if (res.status === 401 && path !== '/login' && path !== '/session') {
    showLogin();
    throw new Error('Требуется повторный вход');
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const err = new Error(data?.error || `Ошибка HTTP ${res.status}`);
    err.data = data;
    throw err;
  }

  return data;
}

function getSubUrl(token, format = '', preview = false) {
  const prefix = state.config.subPrefix === '/' ? '' : state.config.subPrefix;
  const url = `${window.location.origin}${prefix}/${token}`;
  const params = new URLSearchParams();
  if (format === true) {
    params.set('format', 'base64');
  } else if (format) {
    params.set('format', format);
  }
  if (preview) {
    params.set('preview', '1');
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

function formatDateTimeShort(unixSeconds) {
  if (!unixSeconds) return 'никогда';
  return new Date(unixSeconds * 1000).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatUnixToLocalInput(unixSeconds) {
  if (!unixSeconds) return '';
  const date = new Date(unixSeconds * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseLocalInputToUnix(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function formatExpiryBadge(user) {
  const now = Math.floor(Date.now() / 1000);
  if (user.is_active !== 1) {
    return { text: 'Отключён', cls: 'badge-danger' };
  }
  if (user.expires_at !== null && user.expires_at <= now) {
    return { text: 'Истёк', cls: 'badge-warning' };
  }
  return { text: 'Активен', cls: 'badge-success' };
}

function formatDateShort(unixSeconds) {
  if (!unixSeconds) return 'бессрочно';
  return new Date(unixSeconds * 1000).toLocaleDateString('ru-RU');
}

function decodeBase64Utf8(input) {
  let normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const mod = normalized.length % 4;
  if (mod > 0) normalized += '='.repeat(4 - mod);
  const bin = atob(normalized);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8Unpadded(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/=+$/, '');
}

async function copyText(text, okMsg = 'Скопировано в буфер') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg);
  } catch {
    showToast('Не удалось скопировать автоматически', 'error');
  }
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function updateProfileRowNumbers(container) {
  const rows = container.querySelectorAll('.profile-field-row');
  rows.forEach((row, index) => {
    const idxEl = row.querySelector('.profile-field-index');
    if (idxEl) idxEl.textContent = `#${index + 1}`;
  });
}

function createProfileFieldRow(container, initialUrl = '', initialLabel = '') {
  const row = document.createElement('div');
  row.className = 'profile-field-row';

  const idxEl = document.createElement('span');
  idxEl.className = 'profile-field-index';

  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.className = 'profile-field-url';
  urlInput.placeholder = 'Любая схема: vless://, hysteria2://, mierus://, anytls://, rawline://...';
  urlInput.value = initialUrl;

  const labelInput = document.createElement('input');
  labelInput.type = 'text';
  labelInput.className = 'profile-field-label';
  labelInput.placeholder = 'Название (опц.)';
  labelInput.value = initialLabel;

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'icon-btn';
  removeBtn.title = 'Удалить поле';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('click', () => {
    const rows = container.querySelectorAll('.profile-field-row');
    if (rows.length <= 1) {
      urlInput.value = '';
      labelInput.value = '';
      urlInput.focus();
      return;
    }
    row.remove();
    updateProfileRowNumbers(container);
  });

  row.append(idxEl, urlInput, labelInput, removeBtn);
  container.appendChild(row);
  updateProfileRowNumbers(container);
  return urlInput;
}

function resetProfileFields(container, count = 1) {
  container.replaceChildren();
  let firstInput = null;
  for (let i = 0; i < count; i++) {
    const input = createProfileFieldRow(container);
    if (i === 0) firstInput = input;
  }
  return firstInput;
}

function collectProfileFields(container) {
  const rows = container.querySelectorAll('.profile-field-row');
  const items = [];
  for (const row of rows) {
    const url = row.querySelector('.profile-field-url')?.value.trim() || '';
    const label = row.querySelector('.profile-field-label')?.value.trim() || '';
    if (!url && !label) continue;
    items.push({ url, label });
  }
  return items;
}

function importLinesIntoProfileFields(container, rawText) {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('//'));
  if (lines.length === 0) {
    return 0;
  }

  // Если в контейнере осталась только одна пустая строка, заменим её
  const existingRows = container.querySelectorAll('.profile-field-row');
  if (existingRows.length === 1) {
    const onlyUrl = existingRows[0].querySelector('.profile-field-url')?.value.trim();
    const onlyLabel = existingRows[0].querySelector('.profile-field-label')?.value.trim();
    if (!onlyUrl && !onlyLabel) {
      container.replaceChildren();
    }
  }

  for (const line of lines) {
    createProfileFieldRow(container, line, '');
  }
  return lines.length;
}

function showLogin() {
  els.loadingView.classList.add('hidden');
  els.appView.classList.add('hidden');
  els.loginView.classList.remove('hidden');
  if (state.requireUsername) {
    els.loginUsernameField.classList.remove('hidden');
    els.loginUsername.required = true;
    els.loginUsername.focus();
  } else {
    els.loginUsernameField.classList.add('hidden');
    els.loginUsername.required = false;
    els.loginPassword.focus();
  }
}

function showApp() {
  els.loadingView.classList.add('hidden');
  els.loginView.classList.add('hidden');
  els.appView.classList.remove('hidden');
  els.subPrefixBadge.textContent = state.config.subPrefix;
  switchSection(state.activeSection);
}

function switchSection(section) {
  state.activeSection = section === 'routing' ? 'routing' : 'users';
  const isRouting = state.activeSection === 'routing';
  els.usersWorkspace.classList.toggle('hidden', isRouting);
  els.routingWorkspace.classList.toggle('hidden', !isRouting);
  els.navUsers.classList.toggle('active', !isRouting);
  els.navRouting.classList.toggle('active', isRouting);
}

function renderUsersList() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.users.filter((u) => {
    if (!q) return true;
    return (
      u.name.toLowerCase().includes(q) ||
      u.token.toLowerCase().includes(q) ||
      (u.note || '').toLowerCase().includes(q)
    );
  });

  els.usersList.replaceChildren();
  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.style.padding = '12px';
    empty.textContent = state.users.length === 0 ? 'Пользователей пока нет' : 'Ничего не найдено';
    els.usersList.appendChild(empty);
    return;
  }

  for (const user of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `user-item${user.id === state.selectedUserId ? ' active' : ''}`;
    btn.dataset.userId = String(user.id);

    const top = document.createElement('div');
    top.className = 'user-item-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'user-item-name';
    nameEl.textContent = user.name;

    const status = formatExpiryBadge(user);
    const badge = document.createElement('span');
    badge.className = `badge ${status.cls}`;
    badge.textContent = status.text;

    top.append(nameEl, badge);

    const meta = document.createElement('div');
    meta.className = 'user-item-meta';

    const linksInfo = document.createElement('span');
    const devText = user.devices_count ? ` · ${user.devices_count} устр.` : '';
    linksInfo.textContent = `${user.active_links_count}/${user.links_count} ссылок${devText}`;

    const expInfo = document.createElement('span');
    expInfo.textContent = formatDateShort(user.expires_at);

    meta.append(linksInfo, expInfo);
    btn.append(top, meta);
    els.usersList.appendChild(btn);
  }
}

function renderUserDetail() {
  const user = state.selectedUser;
  if (!user) {
    els.emptyState.classList.remove('hidden');
    els.userDetail.classList.add('hidden');
    return;
  }

  els.emptyState.classList.add('hidden');
  els.userDetail.classList.remove('hidden');

  els.detailUserTitle.textContent = user.name;
  const status = formatExpiryBadge(user);
  els.detailUserStatus.className = `badge ${status.cls}`;
  els.detailUserStatus.textContent = status.text;
  els.detailSubUrl.textContent = getSubUrl(user.token);

  els.detailUserStats.replaceChildren();
  const statParts = [
    `Запросов: ${user.fetch_count || 0}`,
    `Последний запрос: ${formatDateTimeShort(user.last_fetched_at)}`,
  ];
  if (user.last_country) statParts.push(`Страна: ${user.last_country}`);
  if (user.last_user_agent) statParts.push(`Клиент: ${user.last_user_agent}`);
  els.detailUserStats.textContent = statParts.join('  •  ');

  els.editName.value = user.name;
  els.editProfileTitle.value = user.profile_title || '';
  els.editToken.value = user.token;
  els.editTraffic.value = user.traffic_limit_gb ? String(user.traffic_limit_gb) : '';
  els.editMaxDevices.value = user.max_devices ? String(user.max_devices) : '';
  els.editAnnounce.value = user.announce || '';
  els.editExpires.value = formatUnixToLocalInput(user.expires_at);
  els.editNote.value = user.note || '';
  els.editIsActive.checked = user.is_active === 1;

  renderLinksList();
  renderDevicesList();
}

function getSchemeBadgeClass(scheme) {
  if (scheme === 'hysteria2' || scheme === 'hy2') return 'scheme-hysteria2';
  if (scheme === 'mierus') return 'scheme-mierus';
  if (scheme === 'anytls') return 'scheme-anytls';
  if (scheme === 'rawline') return 'scheme-rawline';
  if (scheme === 'xray-json') return 'scheme-xray-json';
  if (scheme === 'singbox-json') return 'scheme-singbox-json';
  if (scheme === 'happ') return 'scheme-happ';
  return '';
}

function renderDevicesList() {
  const devices = state.devices || [];
  const limit = state.selectedUser?.max_devices;
  els.devicesCounter.textContent = limit
    ? `Устройств: ${devices.length} из ${limit}`
    : `Устройств: ${devices.length} (безлимит)`;

  els.devicesList.replaceChildren();
  if (devices.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent =
      'Устройства с заголовком X-Hwid ещё не подключались (обычно передаётся приложением Happ).';
    els.devicesList.appendChild(empty);
    return;
  }

  for (const dev of devices) {
    const row = document.createElement('div');
    row.className = 'device-row';
    row.dataset.deviceId = String(dev.id);

    const info = document.createElement('div');
    info.className = 'device-info';

    const hwidEl = document.createElement('div');
    hwidEl.className = 'device-hwid';
    hwidEl.textContent = dev.hwid;

    const metaEl = document.createElement('div');
    metaEl.className = 'muted small';
    const metaParts = [
      dev.device_os || dev.user_agent || 'Неизвестный клиент',
      dev.country ? `Страна: ${dev.country}` : '',
      `Запросов: ${dev.fetch_count}`,
      `Активность: ${formatDateTimeShort(dev.last_seen_at)}`,
    ].filter(Boolean);
    metaEl.textContent = metaParts.join(' • ');

    info.append(hwidEl, metaEl);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-xs';
    delBtn.textContent = 'Сбросить';
    delBtn.dataset.action = 'delete-device';

    row.append(info, delBtn);
    els.devicesList.appendChild(row);
  }
}

function renderLinksCollection(
  container,
  items,
  filter,
  emptyMsgAll,
  emptyMsgFiltered,
) {
  const visible = items.filter((link) => {
    if (filter === 'active') return link.is_active === 1;
    if (filter === 'inactive') return link.is_active !== 1;
    return true;
  });

  container.replaceChildren();
  if (visible.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = items.length === 0 ? emptyMsgAll : emptyMsgFiltered;
    container.appendChild(empty);
    return;
  }

  visible.forEach((link) => {
    const row = document.createElement('div');
    row.className = `link-row${link.is_active === 1 ? '' : ' inactive'}`;
    row.dataset.linkId = String(link.id);
    if (filter === 'all') {
      row.draggable = true;
    }

    const main = document.createElement('div');
    main.className = 'link-main';

    if (filter === 'all') {
      const handle = document.createElement('span');
      handle.className = 'drag-handle';
      handle.title = 'Перетащите для изменения порядка';
      handle.textContent = '⋮⋮';
      main.appendChild(handle);
    }

    const badge = document.createElement('span');
    badge.className = `badge scheme-badge ${getSchemeBadgeClass(link.scheme)}`;
    badge.textContent = link.scheme || 'uri';

    const info = document.createElement('div');
    info.className = 'link-info';

    const labelEl = document.createElement('div');
    labelEl.className = 'link-label';
    labelEl.textContent = link.label || '(без названия)';

    const previewEl = document.createElement('div');
    previewEl.className = 'link-preview';
    previewEl.textContent = link.url;

    info.append(labelEl, previewEl);
    main.append(badge, info);

    const actions = document.createElement('div');
    actions.className = 'link-actions';

    if (filter === 'all') {
      const idx = items.findIndex((item) => item.id === link.id);
      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn btn-ghost btn-xs';
      upBtn.textContent = '↑';
      upBtn.title = 'Выше';
      upBtn.disabled = idx === 0;
      upBtn.dataset.action = 'move-up';

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn btn-ghost btn-xs';
      downBtn.textContent = '↓';
      downBtn.title = 'Ниже';
      downBtn.disabled = idx === items.length - 1;
      downBtn.dataset.action = 'move-down';

      actions.append(upBtn, downBtn);
    }

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-secondary btn-xs';
    toggleBtn.textContent = link.is_active === 1 ? 'Выкл' : 'Вкл';
    toggleBtn.dataset.action = 'toggle-link';
    actions.appendChild(toggleBtn);

    const isJsonProfile =
      link.url.startsWith('rawline://add/') ||
      link.url.startsWith('happ://routing/onadd/') ||
      link.scheme === 'xray-json' ||
      link.scheme === 'singbox-json' ||
      link.url.trim().startsWith('{');
    if (isJsonProfile) {
      const jsonBtn = document.createElement('button');
      jsonBtn.type = 'button';
      jsonBtn.className = 'btn btn-secondary btn-xs';
      jsonBtn.textContent = 'JSON';
      jsonBtn.dataset.action = 'inspect-rawline';
      actions.appendChild(jsonBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-xs';
    copyBtn.textContent = 'Копир.';
    copyBtn.dataset.action = 'copy-link';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-secondary btn-xs';
    editBtn.textContent = 'Ред.';
    editBtn.dataset.action = 'edit-link';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-xs';
    delBtn.textContent = 'Удалить';
    delBtn.dataset.action = 'delete-link';

    actions.append(copyBtn, editBtn, delBtn);
    row.append(main, actions);
    container.appendChild(row);
  });
}

function renderLinksList() {
  const total = state.links.length;
  const activeCount = state.links.filter((l) => l.is_active === 1).length;
  els.linksCounter.textContent = `Персональных активных: ${activeCount} из ${total}`;

  renderLinksCollection(
    els.linksList,
    state.links,
    state.linksFilter,
    'У этого пользователя пока нет персональных профилей. Нажмите «+ Добавить профили».',
    'В выбранном фильтре ссылок нет.',
  );
}

function renderRoutingSummary() {
  const activeRouting = state.routingLinks.filter((l) => l.is_active === 1).length;
  const totalRouting = state.routingLinks.length;
  els.navRoutingCount.textContent = String(activeRouting);
  els.userRoutingSummaryText.textContent =
    activeRouting > 0
      ? `Также каждому активному пользователю добавляются общие ссылки маршрутизации: ${activeRouting} из ${totalRouting} (${state.routingPosition === 'before' ? 'в начале' : 'в конце'})`
      : 'Общих ссылок маршрутизации пока нет (можно добавить в разделе «Маршрутизация»)';
}

function renderRoutingLinksList() {
  const total = state.routingLinks.length;
  const activeCount = state.routingLinks.filter((l) => l.is_active === 1).length;
  els.routingCounter.textContent = `Активных: ${activeCount} из ${total}`;
  els.routingPositionSelect.value = state.routingPosition;
  renderRoutingSummary();

  renderLinksCollection(
    els.routingLinksList,
    state.routingLinks,
    state.routingFilter,
    'Общих ссылок маршрутизации пока нет. Нажмите «+ Добавить маршрутизацию».',
    'В выбранном фильтре ссылок нет.',
  );
}

async function loadUsers(selectId = state.selectedUserId) {
  const data = await api('/users');
  state.users = data.users;

  if (selectId && state.users.some((u) => u.id === selectId)) {
    await selectUser(selectId, false);
  } else if (state.users.length > 0 && !state.selectedUserId) {
    await selectUser(state.users[0].id, false);
  } else if (!state.users.some((u) => u.id === state.selectedUserId)) {
    state.selectedUserId = null;
    state.selectedUser = null;
    state.links = [];
    state.devices = [];
  }

  renderUsersList();
  renderUserDetail();
}

async function selectUser(userId, rerenderSidebar = true) {
  state.selectedUserId = userId;
  const data = await api(`/users/${userId}`);
  state.selectedUser = data.user;
  state.links = data.links;
  state.devices = data.devices || [];
  if (rerenderSidebar) renderUsersList();
  renderUserDetail();
}

async function loadRoutingLinks() {
  const [routingData, settingsData] = await Promise.all([
    api('/routing-links'),
    api('/settings'),
  ]);
  state.routingLinks = routingData.links;
  state.routingPosition = settingsData.settings?.routing_position || 'after';
  renderRoutingLinksList();
}

function openRawlineModal(link, scope = 'user') {
  const errorEl = document.getElementById('rawline-error');
  const xrayWrap = document.getElementById('rawline-xray-wrapper');
  const xrayText = document.getElementById('rawline-xray-json');
  const mainText = document.getElementById('rawline-json');
  const titleEl = document.getElementById('rawline-modal-title');
  const kindEl = document.getElementById('rawline-link-kind');

  errorEl.classList.add('hidden');
  document.getElementById('rawline-link-id').value = String(link.id);
  document.getElementById('rawline-link-scope').value = scope;

  try {
    if (
      link.scheme === 'xray-json' ||
      link.scheme === 'singbox-json' ||
      link.url.trim().startsWith('{')
    ) {
      kindEl.value = 'plain-json';
      titleEl.textContent =
        link.scheme === 'singbox-json'
          ? 'Редактор Sing-box JSON'
          : 'Редактор Xray JSON';
      const parsed = JSON.parse(link.url);
      mainText.value = JSON.stringify(parsed, null, 2);
      xrayText.value = '';
      xrayWrap.classList.add('hidden');
      openModal('modal-rawline');
      return;
    }

    if (link.url.startsWith('happ://routing/onadd/')) {
      kindEl.value = 'happ-routing';
      titleEl.textContent = 'Редактор Happ Routing JSON';
      const payload = link.url.slice('happ://routing/onadd/'.length).split('#')[0] || '';
      const parsed = JSON.parse(decodeBase64Utf8(payload));
      mainText.value = JSON.stringify(parsed, null, 2);
      xrayText.value = '';
      xrayWrap.classList.add('hidden');
      openModal('modal-rawline');
      return;
    }

    kindEl.value = 'rawline';
    titleEl.textContent = 'Инспектор rawline://add/ JSON';
    const payload = link.url.slice('rawline://add/'.length).split('#')[0] || '';
    const parsed = JSON.parse(decodeBase64Utf8(payload));
    if (parsed && parsed.subtype === 'xrayfullconfig' && typeof parsed.config === 'string') {
      const outerClone = { ...parsed };
      let prettyConfig = parsed.config;
      try {
        prettyConfig = JSON.stringify(JSON.parse(parsed.config), null, 2);
        outerClone.config = '<редактируется в нижнем поле>';
      } catch {
        // leave raw if not valid JSON
      }
      mainText.value = JSON.stringify(outerClone, null, 2);
      xrayText.value = prettyConfig;
      xrayWrap.classList.remove('hidden');
    } else {
      mainText.value = JSON.stringify(parsed, null, 2);
      xrayText.value = '';
      xrayWrap.classList.add('hidden');
    }
    openModal('modal-rawline');
  } catch (err) {
    showToast(`Не удалось декодировать JSON: ${err.message}`, 'error');
  }
}

async function init() {
  try {
    const session = await api('/session');
    state.requireUsername = Boolean(session.requireUsername);
    if (session.config) state.config = session.config;
    if (!session.authenticated) {
      showLogin();
      return;
    }
    showApp();
    await Promise.all([loadUsers(), loadRoutingLinks()]);
  } catch (err) {
    showLogin();
    showToast(err.message, 'error');
  }
}

// Event bindings
els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.loginError.classList.add('hidden');
  const btn = document.getElementById('login-submit');
  btn.disabled = true;
  try {
    const loginRes = await api('/login', {
      method: 'POST',
      body: JSON.stringify({
        username: els.loginUsername.value.trim(),
        password: els.loginPassword.value,
      }),
    });
    if (loginRes?.config) state.config = loginRes.config;
    els.loginUsername.value = '';
    els.loginPassword.value = '';
    showApp();
    await Promise.all([loadUsers(), loadRoutingLinks()]);
  } catch (err) {
    els.loginError.textContent = err.message;
    els.loginError.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' });
  state.users = [];
  state.selectedUserId = null;
  state.selectedUser = null;
  state.links = [];
  state.routingLinks = [];
  state.activeSection = 'users';
  showLogin();
});

els.navUsers.addEventListener('click', () => switchSection('users'));
els.navRouting.addEventListener('click', () => {
  switchSection('routing');
  renderRoutingLinksList();
});
document.getElementById('btn-goto-routing').addEventListener('click', () => {
  switchSection('routing');
  renderRoutingLinksList();
});

els.userSearch.addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderUsersList();
});

els.usersList.addEventListener('click', async (e) => {
  const item = e.target.closest('.user-item');
  if (!item) return;
  const userId = Number.parseInt(item.dataset.userId, 10);
  if (userId && userId !== state.selectedUserId) {
    await selectUser(userId);
  }
});

const newProfileFields = document.getElementById('new-profile-fields');
const addProfileFields = document.getElementById('add-profile-fields');

function openCreateUserModal() {
  document.getElementById('new-user-form').reset();
  document.getElementById('new-user-error').classList.add('hidden');
  document.getElementById('new-import-box').classList.add('hidden');
  document.getElementById('new-import-text').value = '';
  resetProfileFields(newProfileFields, 1);
  openModal('modal-new-user');
  document.getElementById('new-name').focus();
}

document.getElementById('btn-new-user').addEventListener('click', openCreateUserModal);
document.getElementById('btn-empty-new-user').addEventListener('click', openCreateUserModal);

document.getElementById('btn-new-add-field').addEventListener('click', () => {
  const input = createProfileFieldRow(newProfileFields);
  input.focus();
});

document.getElementById('btn-new-toggle-import').addEventListener('click', () => {
  const box = document.getElementById('new-import-box');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) {
    document.getElementById('new-import-text').focus();
  }
});

document.getElementById('btn-new-apply-import').addEventListener('click', () => {
  const textarea = document.getElementById('new-import-text');
  const added = importLinesIntoProfileFields(newProfileFields, textarea.value);
  if (added === 0) {
    showToast('Вставьте хотя бы одну ссылку', 'error');
    return;
  }
  textarea.value = '';
  document.getElementById('new-import-box').classList.add('hidden');
  showToast(`Создано полей профилей: ${added}`);
});

document.getElementById('new-user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('new-user-error');
  errEl.classList.add('hidden');

  const payload = {
    name: document.getElementById('new-name').value.trim(),
    profile_title: document.getElementById('new-profile-title').value.trim() || null,
    expires_at: parseLocalInputToUnix(document.getElementById('new-expires').value),
    token: document.getElementById('new-token').value.trim() || undefined,
    note: document.getElementById('new-note').value.trim(),
    links: collectProfileFields(newProfileFields),
  };

  try {
    const res = await api('/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    closeModal('modal-new-user');
    showToast(`Пользователь создан (добавлено профилей: ${res.links_added})`);
    await loadUsers(res.user.id);
  } catch (err) {
    const details = err.data?.invalid
      ? '\n' + err.data.invalid.map((x) => `Профиль #${x.line}: ${x.reason} (${x.text})`).join('\n')
      : '';
    errEl.textContent = err.message + details;
    errEl.classList.remove('hidden');
  }
});

els.userEditForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedUserId) return;

  const trafficRaw = els.editTraffic.value.trim();
  const maxDevicesRaw = els.editMaxDevices.value.trim();
  const payload = {
    name: els.editName.value.trim(),
    profile_title: els.editProfileTitle.value.trim() || null,
    token: els.editToken.value.trim(),
    traffic_limit_gb: trafficRaw ? Number.parseInt(trafficRaw, 10) : null,
    max_devices: maxDevicesRaw ? Number.parseInt(maxDevicesRaw, 10) : null,
    announce: els.editAnnounce.value.trim(),
    expires_at: parseLocalInputToUnix(els.editExpires.value),
    note: els.editNote.value.trim(),
    is_active: els.editIsActive.checked,
  };

  try {
    const res = await api(`/users/${state.selectedUserId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    state.selectedUser = res.user;
    showToast('Параметры пользователя сохранены');
    await loadUsers(res.user.id);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.querySelectorAll('[data-add-days]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const days = Number.parseInt(btn.dataset.addDays, 10);
    const currentUnix = parseLocalInputToUnix(els.editExpires.value);
    const nowUnix = Math.floor(Date.now() / 1000);
    const base = currentUnix && currentUnix > nowUnix ? currentUnix : nowUnix;
    els.editExpires.value = formatUnixToLocalInput(base + days * 86400);
  });
});

document.getElementById('btn-clear-expires').addEventListener('click', () => {
  els.editExpires.value = '';
});

document.getElementById('btn-copy-sub').addEventListener('click', () => {
  if (!state.selectedUser) return;
  copyText(getSubUrl(state.selectedUser.token), 'Ссылка подписки скопирована');
});

document.getElementById('btn-copy-sub-b64').addEventListener('click', () => {
  if (!state.selectedUser) return;
  copyText(getSubUrl(state.selectedUser.token, 'base64'), 'Base64-ссылка скопирована');
});

document.getElementById('btn-copy-sub-xray').addEventListener('click', () => {
  if (!state.selectedUser) return;
  copyText(getSubUrl(state.selectedUser.token, 'xray'), 'Xray JSON-ссылка скопирована');
});

document.getElementById('btn-copy-sub-singbox').addEventListener('click', () => {
  if (!state.selectedUser) return;
  copyText(getSubUrl(state.selectedUser.token, 'singbox'), 'Sing-box JSON-ссылка скопирована');
});

document.getElementById('btn-copy-sub-clash').addEventListener('click', () => {
  if (!state.selectedUser) return;
  copyText(getSubUrl(state.selectedUser.token, 'clash'), 'Clash YAML-ссылка скопирована');
});

function renderQrModal(format = '') {
  if (!state.selectedUser) return;
  const qrUrl = getSubUrl(state.selectedUser.token, format);
  const box = document.getElementById('qr-image-box');
  box.replaceChildren();
  const img = document.createElement('img');
  img.alt = 'QR-код подписки';
  img.width = 220;
  img.height = 220;
  img.src = `/api/admin/qr?text=${encodeURIComponent(qrUrl)}`;
  box.appendChild(img);
  document.getElementById('qr-url-text').textContent = qrUrl;
}

document.getElementById('btn-qr-sub').addEventListener('click', () => {
  if (!state.selectedUser) return;
  document.querySelectorAll('#qr-format-tabs .tab').forEach((t, idx) => {
    t.classList.toggle('active', idx === 0);
  });
  renderQrModal('');
  openModal('modal-qr');
});

document.getElementById('qr-format-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-qr-format]');
  if (!btn) return;
  document.querySelectorAll('#qr-format-tabs .tab').forEach((t) => t.classList.remove('active'));
  btn.classList.add('active');
  renderQrModal(btn.dataset.qrFormat || '');
});

document.getElementById('btn-qr-copy').addEventListener('click', () => {
  const txt = document.getElementById('qr-url-text').textContent;
  if (txt) copyText(txt, 'Ссылка скопирована');
});

async function loadSubscriptionPreview(format = '') {
  if (!state.selectedUser) return;
  const subUrl = getSubUrl(state.selectedUser.token, format);
  const previewFetchUrl = getSubUrl(state.selectedUser.token, format, true);
  try {
    const res = await fetch(previewFetchUrl, { cache: 'no-store' });
    const body = await res.text();
    const importantHeaders = [
      'Profile-Title',
      'Profile-Update-Interval',
      'Subscription-Userinfo',
      'Support-Url',
      'Profile-Web-Page-Url',
      'Announce',
      'Content-Type',
    ];
    const headerLines = [`HTTP ${res.status}`];
    for (const h of importantHeaders) {
      const v = res.headers.get(h);
      if (v) headerLines.push(`${h}: ${v}`);
    }
    document.getElementById('preview-meta').textContent = subUrl;
    document.getElementById('preview-headers').textContent = headerLines.join('\n');
    document.getElementById('preview-body').value = body;
  } catch (err) {
    showToast(`Ошибка предпросмотра: ${err.message}`, 'error');
  }
}

document.getElementById('btn-preview-sub').addEventListener('click', async () => {
  if (!state.selectedUser) return;
  document.querySelectorAll('#preview-format-tabs .tab').forEach((t, idx) => {
    t.classList.toggle('active', idx === 0);
  });
  await loadSubscriptionPreview('');
  openModal('modal-preview');
});

document.getElementById('preview-format-tabs').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-preview-format]');
  if (!btn) return;
  document.querySelectorAll('#preview-format-tabs .tab').forEach((t) => t.classList.remove('active'));
  btn.classList.add('active');
  await loadSubscriptionPreview(btn.dataset.previewFormat || '');
});

document.getElementById('btn-rotate-token').addEventListener('click', async () => {
  if (!state.selectedUser) return;
  if (!confirm(`Перевыпустить токен для «${state.selectedUser.name}»? Старая ссылка перестанет работать.`)) {
    return;
  }
  try {
    const res = await api(`/users/${state.selectedUser.id}/rotate-token`, {
      method: 'POST',
    });
    state.selectedUser = res.user;
    showToast('Токен обновлён');
    await loadUsers(res.user.id);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('btn-delete-user').addEventListener('click', async () => {
  if (!state.selectedUser) return;
  if (!confirm(`Удалить пользователя «${state.selectedUser.name}» и все его ссылки?`)) {
    return;
  }
  try {
    await api(`/users/${state.selectedUser.id}`, { method: 'DELETE' });
    state.selectedUserId = null;
    state.selectedUser = null;
    state.links = [];
    showToast('Пользователь удалён');
    await loadUsers();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Links & Routing Add Modal
function openAddProfilesModal(scope) {
  document.getElementById('add-links-form').reset();
  document.getElementById('add-links-error').classList.add('hidden');
  document.getElementById('add-import-box').classList.add('hidden');
  document.getElementById('add-import-text').value = '';
  document.getElementById('add-links-scope').value = scope;
  document.getElementById('add-links-modal-title').textContent =
    scope === 'routing'
      ? 'Добавить ссылки маршрутизации (для всех)'
      : 'Добавить профили пользователю';
  const firstInput = resetProfileFields(addProfileFields, 1);
  openModal('modal-add-links');
  if (firstInput) firstInput.focus();
}

document.getElementById('btn-add-links').addEventListener('click', () => {
  openAddProfilesModal('user');
});

document.getElementById('btn-add-routing').addEventListener('click', () => {
  openAddProfilesModal('routing');
});

function openAddJsonModal(scope) {
  document.getElementById('add-json-form').reset();
  document.getElementById('add-json-error').classList.add('hidden');
  document.getElementById('add-json-scope').value = scope;
  document.getElementById('add-json-modal-title').textContent =
    scope === 'routing'
      ? 'Добавить JSON-профиль в общую маршрутизацию'
      : 'Добавить JSON-профиль пользователю';
  openModal('modal-add-json');
  document.getElementById('add-json-input').focus();
}

document.getElementById('btn-add-user-json').addEventListener('click', () => {
  openAddJsonModal('user');
});

document.getElementById('btn-add-routing-json').addEventListener('click', () => {
  openAddJsonModal('routing');
});

document.getElementById('btn-format-json').addEventListener('click', () => {
  const errEl = document.getElementById('add-json-error');
  const textarea = document.getElementById('add-json-input');
  errEl.classList.add('hidden');
  try {
    const parsed = JSON.parse(textarea.value);
    textarea.value = JSON.stringify(parsed, null, 2);
    showToast('JSON валиден');
  } catch (err) {
    errEl.textContent = `Ошибка JSON: ${err.message}`;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('add-json-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const scope = document.getElementById('add-json-scope').value;
  if (scope === 'user' && !state.selectedUserId) return;

  const errEl = document.getElementById('add-json-error');
  errEl.classList.add('hidden');

  const json = document.getElementById('add-json-input').value.trim();
  const label = document.getElementById('add-json-label').value.trim();
  const jsonMode = document.getElementById('add-json-mode').value;
  const mode = document.querySelector('input[name="add-json-append-mode"]:checked').value;

  const currentList = scope === 'routing' ? state.routingLinks : state.links;
  if (mode === 'replace' && currentList.length > 0) {
    if (!confirm('Текущий список профилей будет полностью заменён. Продолжить?')) {
      return;
    }
  }

  try {
    const endpoint =
      scope === 'routing'
        ? '/routing-links'
        : `/users/${state.selectedUserId}/links`;
    const res = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify({ json, label, jsonMode, mode }),
    });
    closeModal('modal-add-json');
    showToast('JSON-профиль добавлен');
    if (scope === 'routing') {
      state.routingLinks = res.links;
      renderRoutingLinksList();
    } else {
      state.links = res.links;
      await loadUsers(state.selectedUserId);
    }
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('btn-add-more-field').addEventListener('click', () => {
  const input = createProfileFieldRow(addProfileFields);
  input.focus();
});

document.getElementById('btn-add-toggle-import').addEventListener('click', () => {
  const box = document.getElementById('add-import-box');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) {
    document.getElementById('add-import-text').focus();
  }
});

document.getElementById('btn-add-apply-import').addEventListener('click', () => {
  const textarea = document.getElementById('add-import-text');
  const added = importLinesIntoProfileFields(addProfileFields, textarea.value);
  if (added === 0) {
    showToast('Вставьте хотя бы одну ссылку', 'error');
    return;
  }
  textarea.value = '';
  document.getElementById('add-import-box').classList.add('hidden');
  showToast(`Создано полей профилей: ${added}`);
});

document.getElementById('add-links-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const scope = document.getElementById('add-links-scope').value;
  if (scope === 'user' && !state.selectedUserId) return;
  const errEl = document.getElementById('add-links-error');
  errEl.classList.add('hidden');

  const links = collectProfileFields(addProfileFields);
  const mode = document.querySelector('input[name="add-mode"]:checked').value;
  if (links.length === 0 && mode === 'append') {
    errEl.textContent = 'Добавьте хотя бы один профиль со ссылкой';
    errEl.classList.remove('hidden');
    return;
  }
  const currentList = scope === 'routing' ? state.routingLinks : state.links;
  if (mode === 'replace' && currentList.length > 0) {
    if (!confirm('Текущий список профилей будет полностью заменён. Продолжить?')) {
      return;
    }
  }

  try {
    const endpoint =
      scope === 'routing'
        ? '/routing-links'
        : `/users/${state.selectedUserId}/links`;
    const res = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify({ links, mode }),
    });
    closeModal('modal-add-links');
    showToast(`Сохранено профилей: ${res.added}`);
    if (scope === 'routing') {
      state.routingLinks = res.links;
      renderRoutingLinksList();
    } else {
      state.links = res.links;
      await loadUsers(state.selectedUserId);
    }
  } catch (err) {
    const details = err.data?.invalid
      ? '\n' + err.data.invalid.map((x) => `Профиль #${x.line}: ${x.reason} (${x.text})`).join('\n')
      : '';
    errEl.textContent = err.message + details;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('btn-export-links').addEventListener('click', () => {
  const text = state.links.map((l) => l.url).join('\n');
  if (!text) {
    showToast('Список ссылок пуст', 'error');
    return;
  }
  copyText(text, `Скопировано ссылок: ${state.links.length}`);
});

document.getElementById('btn-clear-links').addEventListener('click', async () => {
  if (!state.selectedUserId || state.links.length === 0) return;
  if (!confirm(`Удалить все ссылки (${state.links.length}) у пользователя «${state.selectedUser.name}»?`)) {
    return;
  }
  try {
    await api(`/users/${state.selectedUserId}/links`, { method: 'DELETE' });
    state.links = [];
    showToast('Список ссылок очищен');
    await loadUsers(state.selectedUserId);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('links-filter').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#links-filter .tab').forEach((t) => t.classList.remove('active'));
  btn.classList.add('active');
  state.linksFilter = btn.dataset.filter;
  renderLinksList();
});

async function handleLinkActionClick(e, scope) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const row = btn.closest('.link-row');
  if (!row) return;
  const linkId = Number.parseInt(row.dataset.linkId, 10);
  const list = scope === 'routing' ? state.routingLinks : state.links;
  const idx = list.findIndex((l) => l.id === linkId);
  const link = list[idx];
  if (!link) return;

  const action = btn.dataset.action;
  const itemPath = scope === 'routing' ? `/routing-links/${link.id}` : `/links/${link.id}`;

  if (action === 'copy-link') {
    await copyText(link.url, 'Ссылка скопирована');
    return;
  }

  if (action === 'inspect-rawline') {
    openRawlineModal(link, scope);
    return;
  }

  if (action === 'edit-link') {
    document.getElementById('edit-link-id').value = String(link.id);
    document.getElementById('edit-link-scope').value = scope;
    document.getElementById('edit-link-label').value = link.label;
    document.getElementById('edit-link-url').value = link.url;
    document.getElementById('edit-link-error').classList.add('hidden');
    openModal('modal-edit-link');
    return;
  }

  if (action === 'toggle-link') {
    try {
      const res = await api(itemPath, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: link.is_active !== 1 }),
      });
      list[idx] = res.link;
      if (scope === 'routing') {
        renderRoutingLinksList();
      } else {
        await loadUsers(state.selectedUserId);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
    return;
  }

  if (action === 'delete-link') {
    try {
      await api(itemPath, { method: 'DELETE' });
      list.splice(idx, 1);
      showToast('Ссылка удалена');
      if (scope === 'routing') {
        renderRoutingLinksList();
      } else {
        await loadUsers(state.selectedUserId);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
    return;
  }

  if (action === 'move-up' || action === 'move-down') {
    const swapIdx = action === 'move-up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= list.length) return;
    const reordered = [...list];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(swapIdx, 0, moved);
    const linkIds = reordered.map((l) => l.id);
    const reorderPath =
      scope === 'routing'
        ? '/routing-links/reorder'
        : `/users/${state.selectedUserId}/links/reorder`;
    try {
      const res = await api(reorderPath, {
        method: 'PATCH',
        body: JSON.stringify({ linkIds }),
      });
      if (scope === 'routing') {
        state.routingLinks = res.links;
        renderRoutingLinksList();
      } else {
        state.links = res.links;
        renderLinksList();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }
}

els.linksList.addEventListener('click', (e) => handleLinkActionClick(e, 'user'));
els.routingLinksList.addEventListener('click', (e) => handleLinkActionClick(e, 'routing'));

function bindDragReorder(container, scope) {
  container.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.link-row[draggable="true"]');
    if (!row) return;
    state.dragState = { scope, linkId: Number.parseInt(row.dataset.linkId, 10) };
    row.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(state.dragState.linkId));
    }
  });

  container.addEventListener('dragend', () => {
    state.dragState = null;
    container.querySelectorAll('.link-row').forEach((r) => {
      r.classList.remove('dragging', 'drag-over');
    });
  });

  container.addEventListener('dragover', (e) => {
    if (!state.dragState || state.dragState.scope !== scope) return;
    const row = e.target.closest('.link-row[draggable="true"]');
    if (!row) return;
    e.preventDefault();
    container.querySelectorAll('.link-row.drag-over').forEach((r) => r.classList.remove('drag-over'));
    if (Number.parseInt(row.dataset.linkId, 10) !== state.dragState.linkId) {
      row.classList.add('drag-over');
    }
  });

  container.addEventListener('dragleave', (e) => {
    const row = e.target.closest('.link-row');
    if (row) row.classList.remove('drag-over');
  });

  container.addEventListener('drop', async (e) => {
    if (!state.dragState || state.dragState.scope !== scope) return;
    const targetRow = e.target.closest('.link-row[draggable="true"]');
    if (!targetRow) return;
    e.preventDefault();

    const fromId = state.dragState.linkId;
    const toId = Number.parseInt(targetRow.dataset.linkId, 10);
    state.dragState = null;
    container.querySelectorAll('.link-row').forEach((r) => {
      r.classList.remove('dragging', 'drag-over');
    });
    if (!fromId || !toId || fromId === toId) return;

    const list = scope === 'routing' ? state.routingLinks : state.links;
    const fromIdx = list.findIndex((l) => l.id === fromId);
    const toIdx = list.findIndex((l) => l.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;

    const reordered = [...list];
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);
    const linkIds = reordered.map((l) => l.id);
    const reorderPath =
      scope === 'routing'
        ? '/routing-links/reorder'
        : `/users/${state.selectedUserId}/links/reorder`;
    try {
      const res = await api(reorderPath, {
        method: 'PATCH',
        body: JSON.stringify({ linkIds }),
      });
      if (scope === 'routing') {
        state.routingLinks = res.links;
        renderRoutingLinksList();
      } else {
        state.links = res.links;
        renderLinksList();
      }
      showToast('Порядок обновлён');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

bindDragReorder(els.linksList, 'user');
bindDragReorder(els.routingLinksList, 'routing');

// Devices management
els.devicesList.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action="delete-device"]');
  if (!btn || !state.selectedUserId) return;
  const row = btn.closest('.device-row');
  if (!row) return;
  const deviceId = Number.parseInt(row.dataset.deviceId, 10);
  try {
    await api(`/users/${state.selectedUserId}/devices/${deviceId}`, {
      method: 'DELETE',
    });
    state.devices = state.devices.filter((d) => d.id !== deviceId);
    showToast('Устройство удалено');
    await loadUsers(state.selectedUserId);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('btn-clear-devices').addEventListener('click', async () => {
  if (!state.selectedUserId || state.devices.length === 0) return;
  if (!confirm(`Сбросить привязку всех устройств (${state.devices.length}) у этого пользователя?`)) {
    return;
  }
  try {
    await api(`/users/${state.selectedUserId}/devices`, { method: 'DELETE' });
    state.devices = [];
    showToast('Все устройства сброшены');
    await loadUsers(state.selectedUserId);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// .json file picker & drag-drop into modal-add-json
function loadJsonFileIntoTextarea(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('add-json-input').value = String(reader.result || '');
    const labelInput = document.getElementById('add-json-label');
    if (!labelInput.value.trim() && file.name) {
      labelInput.placeholder = `Из JSON или имени файла (${file.name})`;
    }
    showToast(`Загружен файл: ${file.name}`);
  };
  reader.onerror = () => {
    showToast('Не удалось прочитать файл', 'error');
  };
  reader.readAsText(file);
}

document.getElementById('add-json-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  loadJsonFileIntoTextarea(file);
  e.target.value = '';
});

const jsonDropzone = document.getElementById('add-json-dropzone');
jsonDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  jsonDropzone.classList.add('drag-over');
});
jsonDropzone.addEventListener('dragleave', () => {
  jsonDropzone.classList.remove('drag-over');
});
jsonDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  jsonDropzone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) loadJsonFileIntoTextarea(file);
});

// Clone from user
document.getElementById('btn-clone-links').addEventListener('click', () => {
  if (!state.selectedUserId) return;
  const others = state.users.filter((u) => u.id !== state.selectedUserId);
  if (others.length === 0) {
    showToast('Нет других пользователей для клонирования', 'error');
    return;
  }
  const select = document.getElementById('clone-source-user');
  select.replaceChildren();
  for (const u of others) {
    const opt = document.createElement('option');
    opt.value = String(u.id);
    opt.textContent = `${u.name} (${u.links_count} ссылок)`;
    select.appendChild(opt);
  }
  document.getElementById('clone-form').reset();
  select.value = String(others[0].id);
  document.getElementById('clone-error').classList.add('hidden');
  openModal('modal-clone');
});

document.getElementById('clone-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedUserId) return;
  const errEl = document.getElementById('clone-error');
  errEl.classList.add('hidden');

  const sourceUserId = Number.parseInt(document.getElementById('clone-source-user').value, 10);
  const find = document.getElementById('clone-find').value;
  const replace = document.getElementById('clone-replace').value;
  const mode = document.querySelector('input[name="clone-mode"]:checked').value;

  if (mode === 'replace' && state.links.length > 0) {
    if (!confirm('Текущий список профилей пользователя будет заменён. Продолжить?')) {
      return;
    }
  }

  try {
    const res = await api(`/users/${state.selectedUserId}/links/clone`, {
      method: 'POST',
      body: JSON.stringify({ sourceUserId, find, replace, mode }),
    });
    state.links = res.links;
    closeModal('modal-clone');
    showToast(`Склонировано профилей: ${res.added}`);
    await loadUsers(state.selectedUserId);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// Global Search & Replace
document.getElementById('btn-open-replace').addEventListener('click', () => {
  document.getElementById('replace-form').reset();
  document.getElementById('replace-error').classList.add('hidden');
  document.getElementById('replace-preview-box').classList.add('hidden');
  openModal('modal-replace');
  document.getElementById('replace-find').focus();
});

async function runBulkReplace(dryRun) {
  const errEl = document.getElementById('replace-error');
  const previewBox = document.getElementById('replace-preview-box');
  errEl.classList.add('hidden');

  const scope = document.getElementById('replace-scope').value;
  const find = document.getElementById('replace-find').value;
  const replace = document.getElementById('replace-with').value;
  if (scope === 'user' && !state.selectedUserId) {
    errEl.textContent = 'Сначала выберите пользователя в списке слева';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    const res = await api('/tools/replace', {
      method: 'POST',
      body: JSON.stringify({
        scope,
        userId: state.selectedUserId,
        find,
        replace,
        dryRun,
      }),
    });

    if (dryRun) {
      previewBox.classList.remove('hidden');
      document.getElementById('replace-preview-summary').textContent =
        `Найдено совпадений: ${res.matched}`;
      document.getElementById('replace-preview-list').textContent =
        res.previews.length > 0
          ? res.previews
              .map((p) => `[${p.table}] ${p.label}\n  - ${p.before}\n  + ${p.after}`)
              .join('\n\n')
          : 'Совпадений не найдено.';
      return;
    }

    closeModal('modal-replace');
    showToast(`Обновлено ссылок: ${res.updated}`);
    await Promise.all([loadUsers(state.selectedUserId), loadRoutingLinks()]);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

document.getElementById('btn-replace-dry').addEventListener('click', () => runBulkReplace(true));
document.getElementById('replace-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await runBulkReplace(false);
});

// Backup Export & Import
document.getElementById('btn-open-backup').addEventListener('click', () => {
  document.getElementById('backup-form').reset();
  document.getElementById('backup-error').classList.add('hidden');
  openModal('modal-backup');
});

document.getElementById('btn-download-backup').addEventListener('click', () => {
  window.location.href = '/api/admin/backup';
});

document.getElementById('backup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('backup-error');
  errEl.classList.add('hidden');
  const file = document.getElementById('backup-file-input').files?.[0];
  if (!file) {
    errEl.textContent = 'Выберите .json файл резервной копии';
    errEl.classList.remove('hidden');
    return;
  }
  const mode = document.querySelector('input[name="backup-mode"]:checked').value;
  if (mode === 'replace') {
    if (!confirm('Все текущие пользователи, ссылки и маршрутизация будут заменены данными из бэкапа. Продолжить?')) {
      return;
    }
  }

  try {
    const text = await file.text();
    const backup = JSON.parse(text);
    const res = await api('/backup/import', {
      method: 'POST',
      body: JSON.stringify({ backup, mode }),
    });
    closeModal('modal-backup');
    showToast(
      `Восстановлено: пользователей +${res.usersAdded} (пропущено ${res.usersSkipped}), ссылок +${res.linksAdded}, маршрутизации +${res.routingAdded}`,
    );
    await Promise.all([loadUsers(), loadRoutingLinks()]);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('routing-filter').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#routing-filter .tab').forEach((t) => t.classList.remove('active'));
  btn.classList.add('active');
  state.routingFilter = btn.dataset.filter;
  renderRoutingLinksList();
});

document.getElementById('btn-export-routing').addEventListener('click', () => {
  const text = state.routingLinks.map((l) => l.url).join('\n');
  if (!text) {
    showToast('Список маршрутизации пуст', 'error');
    return;
  }
  copyText(text, `Скопировано ссылок маршрутизации: ${state.routingLinks.length}`);
});

document.getElementById('btn-clear-routing').addEventListener('click', async () => {
  if (state.routingLinks.length === 0) return;
  if (!confirm(`Удалить все общие ссылки маршрутизации (${state.routingLinks.length})?`)) {
    return;
  }
  try {
    await api('/routing-links', { method: 'DELETE' });
    state.routingLinks = [];
    showToast('Ссылки маршрутизации очищены');
    renderRoutingLinksList();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.routingPositionSelect.addEventListener('change', async (e) => {
  const pos = e.target.value;
  try {
    const res = await api('/settings', {
      method: 'PUT',
      body: JSON.stringify({ routing_position: pos }),
    });
    state.routingPosition = res.settings.routing_position || pos;
    renderRoutingSummary();
    showToast('Позиция маршрутизации обновлена');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('edit-link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('edit-link-error');
  errEl.classList.add('hidden');
  const linkId = Number.parseInt(document.getElementById('edit-link-id').value, 10);
  const scope = document.getElementById('edit-link-scope').value;
  const label = document.getElementById('edit-link-label').value.trim();
  const url = document.getElementById('edit-link-url').value.trim();

  const endpoint = scope === 'routing' ? `/routing-links/${linkId}` : `/links/${linkId}`;
  try {
    await api(endpoint, {
      method: 'PATCH',
      body: JSON.stringify({ label, url }),
    });
    closeModal('modal-edit-link');
    showToast('Ссылка обновлена');
    if (scope === 'routing') {
      await loadRoutingLinks();
    } else {
      await loadUsers(state.selectedUserId);
    }
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('rawline-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('rawline-error');
  errEl.classList.add('hidden');
  const linkId = Number.parseInt(document.getElementById('rawline-link-id').value, 10);
  const scope = document.getElementById('rawline-link-scope').value;
  const kind = document.getElementById('rawline-link-kind').value;
  const xrayWrap = document.getElementById('rawline-xray-wrapper');

  try {
    const mainObj = JSON.parse(document.getElementById('rawline-json').value);
    let newUrl;
    if (kind === 'plain-json') {
      newUrl = JSON.stringify(mainObj);
    } else if (kind === 'happ-routing') {
      newUrl = `happ://routing/onadd/${encodeBase64Utf8Unpadded(JSON.stringify(mainObj))}`;
    } else {
      if (!xrayWrap.classList.contains('hidden')) {
        const xrayText = document.getElementById('rawline-xray-json').value.trim();
        const xrayParsed = JSON.parse(xrayText);
        mainObj.config = `${JSON.stringify(xrayParsed, null, 4)}\n`;
      }
      newUrl = `rawline://add/${encodeBase64Utf8Unpadded(JSON.stringify(mainObj))}`;
    }
    const endpoint = scope === 'routing' ? `/routing-links/${linkId}` : `/links/${linkId}`;
    await api(endpoint, {
      method: 'PATCH',
      body: JSON.stringify({ url: newUrl }),
    });
    closeModal('modal-rawline');
    showToast('JSON-профиль обновлён');
    if (scope === 'routing') {
      await loadRoutingLinks();
    } else {
      await loadUsers(state.selectedUserId);
    }
  } catch (err) {
    errEl.textContent = `Ошибка JSON: ${err.message}`;
    errEl.classList.remove('hidden');
  }
});

// Settings modal
document.getElementById('btn-open-settings').addEventListener('click', async () => {
  const errEl = document.getElementById('settings-error');
  errEl.classList.add('hidden');
  try {
    const { settings } = await api('/settings');
    document.getElementById('set-title').value = settings.default_profile_title || '';
    document.getElementById('set-interval').value = settings.update_interval_hours || '12';
    document.getElementById('set-support').value = settings.support_url || '';
    document.getElementById('set-webpage').value = settings.web_page_url || '';
    document.getElementById('set-announce').value = settings.announce || '';
    document.getElementById('set-expired').value = settings.expired_behavior || 'http_403';
    document.getElementById('set-routing-position').value = settings.routing_position || 'after';
    openModal('modal-settings');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('settings-error');
  errEl.classList.add('hidden');

  const payload = {
    default_profile_title: document.getElementById('set-title').value.trim(),
    update_interval_hours: document.getElementById('set-interval').value.trim(),
    support_url: document.getElementById('set-support').value.trim(),
    web_page_url: document.getElementById('set-webpage').value.trim(),
    announce: document.getElementById('set-announce').value.trim(),
    expired_behavior: document.getElementById('set-expired').value,
    routing_position: document.getElementById('set-routing-position').value,
  };

  try {
    const res = await api('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    state.routingPosition = res.settings?.routing_position || payload.routing_position;
    renderRoutingLinksList();
    closeModal('modal-settings');
    showToast('Настройки сохранены');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// Modal closing helpers
document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.classList.add('hidden');
  });
});

init();
