# SubPanel — Панель управления VPN-подписками на Cloudflare Workers + D1

Полнофункциональная панель администратора и сервер выдачи VPN-подписок на **Cloudflare Workers** с хранением данных в **Cloudflare D1 (SQLite)**. Работает без собственного VPS, бесплатно в пределах лимитов Cloudflare Workers Free и D1.

---

## Возможности

- **Панель администратора** (настраиваемый секретный путь `ADMIN_PATH`, скрытие `/` и `/admin` за `404`):
  - Авторизация по логину + паролю (`ADMIN_USERNAME` + `ADMIN_PASSWORD`) или только по паролю, HMAC-SHA256 cookie-сессия и защита от перебора в D1.
  - Управление пользователями: создание, редактирование, отключение, срок действия, лимит трафика, заметки, персональное объявление (`Announce`), перевыпуск токена.
  - **Отдельные динамические поля под каждый профиль** с поддержкой любых URI-схем (`vless://`, `hysteria2://`, `mierus://`, `anytls://`, `rawline://add/...`, `happ://routing/onadd/...`, `trojan://`, `ss://`, `vmess://`, `tuic://` и др.) + массовая вставка пачкой.
  - **JSON-профили**: загрузка `.json` файлов или вставка текста — поддержка обычного **Xray JSON** (`xray-json`), **Sing-box JSON** (`singbox-json`), упаковки в `rawline://add/` и встроенного JSON-редактора прямо в админке.
  - **Глобальная маршрутизация**: единый раздел общих правил/профилей, применяемых ко всем пользователям (до или после их серверов).
  - **Удобство работы**: Drag-and-Drop сортировка профилей и загрузка `.json`, клонирование профилей другого пользователя, массовый поиск и замена доменов/параметров по всем ссылкам, QR-код ссылки подписки, **экспорт и импорт полного бэкапа базы в `.json`**.
  - **Аналитика и контроль устройств (`X-Hwid`)**: дата последнего обновления подписки, счётчик запросов, `User-Agent`, страна (`CF-IPCountry`), список устройств с возможностью сброса и настраиваемым лимитом (`null` = безлимит по умолчанию).
- **Публичный эндпоинт подписки** (`GET /sub/<token>`):
  - По умолчанию отдаёт **plain-text** (для Happ, v2rayN, v2rayNG, Hiddify, Throne, Nekobox и др.).
  - Поддержка форматов: `?format=base64`, `?format=xray`, `?format=singbox`, `?format=clash` (включая **автоконвертацию** стандартных URI → Sing-box JSON / Clash Mihomo YAML на лету).
  - **Браузерная страница** при открытии `/sub/<token>` в браузере: статус подписки, срок действия, объявление (включая авто-предупреждение за 3 дня до конца срока), QR-код, кнопка копирования подписки и **отдельное копирование каждого профиля**.
  - Стандартные заголовки: `Profile-Title`, `Profile-Update-Interval`, `Subscription-Userinfo`, `Support-Url`, `Profile-Web-Page-Url`, `Announce`, `Cache-Control: no-store`.

---

## Быстрое авторазвёртывание (1 команда)

Требования: установленный **Node.js 18+** (или 20+/22+) и аккаунт **Cloudflare**.

1. Клонируйте репозиторий и перейдите в папку проекта:

   ```bash
   git clone https://github.com/534188-create/tuna-sub-panel.git
   cd tuna-sub-panel
   ```

2. Запустите интерактивный мастер установки:

   ```bash
   npm run setup
   ```

   *(На Windows можно также запустить `.\setup.ps1`, на Linux/macOS — `./setup.sh`.)*

3. Скрипт интерактивно выполнит все шаги:
   - установит зависимости (`npm install`);
   - авторизуется в вашем Cloudflare (через ваш `CLOUDFLARE_API_TOKEN` или через браузер `wrangler login`);
   - спросит имя Worker, ваш домен/поддомен (например `sub.yourdomain.com`, или публикацию на `*.workers.dev`);
   - сгенерирует или примет секретный путь админки (`ADMIN_PATH`) и режим скрытия корня (`404`);
   - примет ваш собственный логин (`ADMIN_USERNAME`, опционально) и пароль (`ADMIN_PASSWORD`), автоматически сгенерирует случайный `JWT_SECRET`;
   - создаст базу Cloudflare D1 и применит все SQL-миграции;
   - сгенерирует локальный `wrangler.toml` (он в `.gitignore` и не попадёт в Git), загрузит секреты в Cloudflare и задеплоит Worker;
   - выведет готовую ссылку админки, ваши учётные данные и формат ссылки подписки.

> Можно передать `CLOUDFLARE_API_TOKEN` заранее через переменную окружения, чтобы не вводить его вручную во время работы скрипта.

---

## Какие права нужны для Cloudflare API Token

Если вы хотите разворачивать через API Token вместо браузерного `wrangler login`, создайте токен в **Cloudflare Dashboard → My Profile → API Tokens → Create Custom Token** со следующими правами:

| Область | Ресурс | Доступ |
| --- | --- | --- |
| Account | Workers Scripts | Edit |
| Account | D1 | Edit |
| Account | Account Settings | Read |
| Zone | Zone | Read |
| Zone | Workers Routes | Edit |
| Zone | DNS | Edit *(если используется Custom Domain)* |

В **Account Resources** выберите ваш аккаунт, в **Zone Resources** — ваш домен (или All zones). После завершения установки временный токен можно удалить.

---

## Ручное развёртывание (без скрипта)

Если предпочитаете выполнить каждый шаг вручную:

1. **Установите зависимости и подготовьте конфиг:**

   ```bash
   npm install
   cp wrangler.example.toml wrangler.toml
   ```

   *(На Windows в PowerShell: `Copy-Item wrangler.example.toml wrangler.toml`)*

2. **Авторизуйтесь в Cloudflare:**

   ```bash
   npx wrangler login
   ```

3. **Создайте базу D1:**

   ```bash
   npx wrangler d1 create vpn_sub_db
   ```

   Откройте `wrangler.toml` и укажите:
   - полученный `database_id` в секции `[[d1_databases]]`;
   - ваш домен в `routes = [{ pattern = "sub.yourdomain.com", custom_domain = true }]` (или `workers_dev = true`, если деплоите без своего домена);
   - случайный секретный путь `ADMIN_PATH = "/panel-random-path"`.

4. **Примените миграции к удалённой базе D1:**

   ```bash
   npx wrangler d1 migrations apply vpn_sub_db --remote
   ```

   *(Если поменяли `database_name` в `wrangler.toml`, передайте своё имя базы вместо `vpn_sub_db`.)*

5. **Первичный деплой и загрузка ваших секретов:**

   ```bash
   npx wrangler deploy
   npx wrangler secret put ADMIN_USERNAME   # необязательно; если задано — вход потребует логин
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put JWT_SECRET       # случайная строка 32–64 символа
   npx wrangler deploy
   ```

---

## Локальная разработка

1. Скопируйте `.dev.vars.example` в `.dev.vars` и укажите локальные `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `JWT_SECRET`.
2. Если ещё не создан `wrangler.toml`, скопируйте его из `wrangler.example.toml`.
3. Примените миграции к локальной D1 и запустите dev-сервер:

   ```bash
   npm run db:migrate:local
   npm run dev
   ```

4. Откройте панель по пути `http://127.0.0.1:8787<ваш ADMIN_PATH>`.

---

## Тесты и проверка типов

```bash
npm run typecheck
npm test
```

---

## Рекомендации по безопасности

- Никогда не коммитьте файлы `wrangler.toml`, `.dev.vars` и экспортированные файлы бэкапов — они уже добавлены в `.gitignore`.
- Используйте случайный длинный `ADMIN_PATH` и оставьте `ROOT_BEHAVIOR = "404"`, чтобы скрыть панель от автоматических сканеров.
- Используйте отдельный поддомен с `custom_domain = true` в `wrangler.toml` — бесплатный `*.workers.dev` в некоторых сетях блокируется или работает нестабильно.
- Регулярно делайте резервные копии кнопкой **«Экспорт бэкапа (.json)»** в админке.
