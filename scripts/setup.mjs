#!/usr/bin/env node
/**
 * Интерактивный скрипт автоматического развёртывания SubPanel на Cloudflare Workers + D1.
 * Запуск: node scripts/setup.mjs   (или npm run setup)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const NPX_CMD = IS_WIN ? 'npx.cmd' : 'npx';
const NPM_CMD = IS_WIN ? 'npm.cmd' : 'npm';

const rl = readline.createInterface({ input, output });

function log(msg = '') {
  console.log(msg);
}

function logStep(step, title) {
  console.log(`\n\x1b[36m[${step}]\x1b[0m \x1b[1m${title}\x1b[0m`);
}

function logOk(msg) {
  console.log(`\x1b[32m✓\x1b[0m ${msg}`);
}

function logWarn(msg) {
  console.log(`\x1b[33m!\x1b[0m ${msg}`);
}

function logErr(msg) {
  console.error(`\x1b[31m✗\x1b[0m ${msg}`);
}

async function ask(question, defaultValue = '') {
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  const answer = (await rl.question(`${question}${suffix}: `)).trim();
  return answer || defaultValue;
}

async function askRequired(question, validator) {
  while (true) {
    const answer = (await rl.question(`${question}: `)).trim();
    if (!answer) {
      logWarn('Значение не может быть пустым.');
      continue;
    }
    if (validator) {
      const err = validator(answer);
      if (err) {
        logWarn(err);
        continue;
      }
    }
    return answer;
  }
}

async function askYesNo(question, defaultYes = true) {
  const hint = defaultYes ? 'Y/n' : 'y/N';
  const answer = (await rl.question(`${question} (${hint}): `)).trim().toLowerCase();
  if (!answer) return defaultYes;
  return answer === 'y' || answer === 'yes' || answer === 'д' || answer === 'да';
}

function runSync(cmd, args, { env = process.env, capture = false, inputData } = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    env,
    encoding: 'utf8',
    shell: IS_WIN,
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : inputData !== undefined ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    input: inputData,
  });
  if (res.error) {
    throw res.error;
  }
  return res;
}

function runWrangler(args, { env = process.env, capture = false, inputData } = {}) {
  return runSync(NPX_CMD, ['wrangler', ...args], { env, capture, inputData });
}

function randomHex(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

function randomPassword(len = 20) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789_-!@#';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function normalizePathPrefix(raw, fallback) {
  let val = (raw || fallback).trim();
  if (!val.startsWith('/')) val = `/${val}`;
  if (val.length > 1) val = val.replace(/\/+$/, '');
  return val;
}

function parseWranglerJson(stdout) {
  const text = (stdout || '').trim();
  if (!text) return null;
  const firstBracket = Math.min(
    ...[text.indexOf('['), text.indexOf('{')].filter((i) => i >= 0),
  );
  if (!Number.isFinite(firstBracket)) return null;
  try {
    return JSON.parse(text.slice(firstBracket));
  } catch {
    return null;
  }
}

async function verifyCfToken(token) {
  const resp = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return false;
  const data = await resp.json();
  return Boolean(data?.success && data?.result?.status === 'active');
}

async function fetchCfZones(token) {
  const resp = await fetch('https://api.cloudflare.com/client/v4/zones?per_page=50', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  if (!data?.success || !Array.isArray(data.result)) return [];
  return data.result.map((z) => ({ id: z.id, name: z.name, status: z.status }));
}

function renderWranglerToml({
  workerName,
  domain,
  useWorkersDev,
  adminPath,
  rootBehavior,
  subPrefix,
  dbName,
  dbId,
}) {
  const routesBlock = domain
    ? `routes = [\n  { pattern = "${domain}", custom_domain = true }\n]\n`
    : `# routes = [\n#   { pattern = "sub.example.com", custom_domain = true }\n# ]\n`;

  return `name = "${workerName}"
main = "src/index.ts"
compatibility_date = "2026-11-01"
workers_dev = ${useWorkersDev ? 'true' : 'false'}

${routesBlock}
[assets]
directory = "./public"
binding = "ASSETS"
run_worker_first = true

[vars]
ADMIN_PATH = "${adminPath}"
ROOT_BEHAVIOR = "${rootBehavior}"
SUB_PREFIX = "${subPrefix}"

[[d1_databases]]
binding = "DB"
database_name = "${dbName}"
database_id = "${dbId}"
migrations_dir = "migrations"
`;
}

async function main() {
  log('==============================================================');
  log('   SubPanel — авторазвёртывание на Cloudflare Workers + D1    ');
  log('==============================================================');

  // 1. Зависимости
  logStep('1/6', 'Проверка зависимостей npm');
  if (!fs.existsSync(path.join(ROOT_DIR, 'node_modules'))) {
    log('Устанавливаю зависимости (npm install)...');
    const installRes = runSync(NPM_CMD, ['install']);
    if (installRes.status !== 0) {
      throw new Error('Не удалось выполнить npm install.');
    }
  }
  logOk('Зависимости готовы.');

  // 2. Авторизация в Cloudflare
  logStep('2/6', 'Авторизация в Cloudflare');
  const childEnv = { ...process.env };
  let apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  let availableZones = [];

  if (apiToken) {
    const valid = await verifyCfToken(apiToken);
    if (valid) {
      logOk('Обнаружен валидный CLOUDFLARE_API_TOKEN из окружения.');
      availableZones = await fetchCfZones(apiToken);
    } else {
      logWarn('CLOUDFLARE_API_TOKEN из окружения не прошёл проверку.');
      apiToken = '';
    }
  }

  if (!apiToken) {
    log('Выберите способ авторизации в Cloudflare:');
    log('  1) Ввести Cloudflare API Token (удобно для серверов/Windows без браузера)');
    log('  2) Войти через браузер (npx wrangler login)');
    const authMode = await ask('Ваш выбор (1 или 2)', '1');

    if (authMode === '2') {
      const loginRes = runWrangler(['login'], { env: childEnv });
      if (loginRes.status !== 0) {
        throw new Error('wrangler login завершился с ошибкой.');
      }
      const whoRes = runWrangler(['whoami'], { env: childEnv, capture: true });
      if (whoRes.status !== 0) {
        throw new Error('Не удалось проверить текущую сессию wrangler whoami.');
      }
      logOk('Авторизация через браузер успешна.');
    } else {
      while (true) {
        apiToken = await askRequired('Вставьте CLOUDFLARE_API_TOKEN');
        const valid = await verifyCfToken(apiToken);
        if (!valid) {
          logWarn('Токен неактивен или недействителен. Проверьте права и попробуйте снова.');
          continue;
        }
        childEnv.CLOUDFLARE_API_TOKEN = apiToken;
        availableZones = await fetchCfZones(apiToken);
        logOk('Токен подтверждён.');
        break;
      }
    }
  }

  // Проверим доступность аккаунта через wrangler whoami
  const whoami = runWrangler(['whoami'], { env: childEnv, capture: true });
  if (whoami.status !== 0) {
    logWarn(whoami.stderr || whoami.stdout || '');
    throw new Error('Cloudflare аккаунт недоступен. Проверьте токен или авторизацию wrangler.');
  }

  if (availableZones.length > 0) {
    log('Найденные домены (Zone) в вашем аккаунте Cloudflare:');
    for (const z of availableZones) {
      log(`  • ${z.name} (${z.status})`);
    }
  }

  // 3. Параметры нового проекта
  logStep('3/6', 'Настройка имени Worker, домена и путей');
  const workerName = await ask('Имя Worker (латиница, цифры, дефис)', 'vpn-sub-panel');
  if (!/^[a-z0-9-]+$/i.test(workerName)) {
    throw new Error('Имя Worker должно содержать только латиницу, цифры и дефис.');
  }

  let domain = '';
  let useWorkersDev = false;
  const useCustomDomain = await askYesNo(
    'Привязать свой домен/поддомен в Cloudflare (рекомендуется, например sub.yourdomain.com)?',
    true,
  );
  if (useCustomDomain) {
    domain = await askRequired('Введите полный домен или поддомен для панели', (v) => {
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)) {
        return 'Введите корректный домен вида sub.example.com';
      }
      if (availableZones.length > 0) {
        const matchesZone = availableZones.some(
          (z) => v === z.name || v.endsWith(`.${z.name}`),
        );
        if (!matchesZone) {
          return `Домен ${v} не принадлежит ни одной из зон аккаунта (${availableZones.map((z) => z.name).join(', ')})`;
        }
      }
      return null;
    });
    useWorkersDev = false;
  } else {
    useWorkersDev = true;
    logWarn('Панель будет опубликована на стандартном домене *.workers.dev.');
  }

  const defaultAdminPath = `/panel-${randomHex(8)}`;
  const adminPath = normalizePathPrefix(
    await ask('Секретный путь админки (ADMIN_PATH)', defaultAdminPath),
    defaultAdminPath,
  );
  if (adminPath === '/' || adminPath === '/admin') {
    logWarn('Не рекомендуется использовать "/" или "/admin" — лучше оставить случайный путь.');
  }

  const hideRoot = await askYesNo(
    'Скрывать корень "/" и "/admin" за ошибкой 404 (защита от сканеров)?',
    true,
  );
  const rootBehavior = hideRoot ? '404' : 'redirect';

  const subPrefix = normalizePathPrefix(
    await ask('Префикс публичных ссылок подписки (SUB_PREFIX)', '/sub'),
    '/sub',
  );
  if (subPrefix === adminPath) {
    throw new Error('SUB_PREFIX и ADMIN_PATH не должны совпадать.');
  }

  // 4. Учётные данные администратора
  logStep('4/6', 'Учётные данные администратора (сохраняются только как Cloudflare Secrets)');
  const adminUsername = (
    await ask('Логин администратора (оставьте пустым, чтобы входить только по паролю)', 'admin')
  ).trim();

  const generatedPass = randomPassword(18);
  const adminPassword = await ask(
    'Пароль администратора (Enter — сгенерировать надёжный автоматически)',
    generatedPass,
  );
  const jwtSecret = randomHex(32);

  // 5. Создание / привязка D1 и запись wrangler.toml
  logStep('5/6', 'Настройка базы данных Cloudflare D1 и миграций');
  const dbName = await ask('Имя базы данных D1', `${workerName.replace(/-/g, '_')}_db`);

  let dbId = '';
  const listRes = runWrangler(['d1', 'list', '--json'], { env: childEnv, capture: true });
  const existingDbs = listRes.status === 0 ? parseWranglerJson(listRes.stdout) : null;
  if (Array.isArray(existingDbs)) {
    const found = existingDbs.find((d) => d.name === dbName);
    if (found?.uuid) {
      dbId = found.uuid;
      logOk(`Найдена существующая D1 база "${dbName}" (${dbId}).`);
    }
  }

  if (!dbId) {
    log(`Создаю новую D1 базу "${dbName}"...`);
    const createRes = runWrangler(['d1', 'create', dbName], { env: childEnv, capture: true });
    const combined = `${createRes.stdout || ''}\n${createRes.stderr || ''}`;
    if (createRes.status !== 0) {
      throw new Error(`Не удалось создать D1 базу:\n${combined}`);
    }
    const uuidMatch = combined.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (!uuidMatch) {
      // Fallback: re-fetch list
      const retryList = runWrangler(['d1', 'list', '--json'], { env: childEnv, capture: true });
      const parsed = parseWranglerJson(retryList.stdout);
      const created = Array.isArray(parsed) ? parsed.find((d) => d.name === dbName) : null;
      if (!created?.uuid) {
        throw new Error(`База создана, но не удалось определить её UUID:\n${combined}`);
      }
      dbId = created.uuid;
    } else {
      dbId = uuidMatch[0];
    }
    logOk(`Создана D1 база "${dbName}" (${dbId}).`);
  }

  const wranglerPath = path.join(ROOT_DIR, 'wrangler.toml');
  if (fs.existsSync(wranglerPath)) {
    const backupName = `wrangler.toml.bak-${Date.now()}`;
    fs.copyFileSync(wranglerPath, path.join(ROOT_DIR, backupName));
    logWarn(`Существующий wrangler.toml сохранён в ${backupName}.`);
  }

  const tomlContent = renderWranglerToml({
    workerName,
    domain,
    useWorkersDev,
    adminPath,
    rootBehavior,
    subPrefix,
    dbName,
    dbId,
  });
  fs.writeFileSync(wranglerPath, tomlContent, 'utf8');
  logOk('Записан локальный файл wrangler.toml (исключён из Git).');

  // Запишем .dev.vars для локального запуска, если ещё нет
  const devVarsPath = path.join(ROOT_DIR, '.dev.vars');
  if (!fs.existsSync(devVarsPath)) {
    const devVarsLines = [
      adminUsername ? `ADMIN_USERNAME=${adminUsername}` : '# ADMIN_USERNAME=',
      `ADMIN_PASSWORD=${adminPassword}`,
      `JWT_SECRET=${jwtSecret}`,
      '',
    ];
    fs.writeFileSync(devVarsPath, devVarsLines.join('\n'), 'utf8');
    logOk('Создан .dev.vars для локального режима (npm run dev).');
  }

  log('Применяю SQL-миграции к удалённой D1 (--remote)...');
  const migrateRes = runWrangler(['d1', 'migrations', 'apply', dbName, '--remote', '--force'], {
    env: childEnv,
  });
  if (migrateRes.status !== 0) {
    throw new Error('Ошибка при применении миграций к удалённой D1.');
  }
  logOk('Миграции успешно применены.');

  // 6. Секреты и деплой
  logStep('6/6', 'Загрузка секретов и публикация Worker');
  // Сначала создаём Worker в аккаунте, чтобы гарантированно работала загрузка секретов через wrangler secret put
  log('Выполняю первичную публикацию Worker...');
  const firstDeploy = runWrangler(['deploy'], { env: childEnv, capture: true });
  if (firstDeploy.status !== 0) {
    logWarn(firstDeploy.stderr || firstDeploy.stdout || '');
    throw new Error('Ошибка при публикации Worker (wrangler deploy).');
  }

  const putSecret = (name, value) => {
    const res = runWrangler(['secret', 'put', name], {
      env: childEnv,
      inputData: `${value}\n`,
      capture: true,
    });
    if (res.status !== 0) {
      throw new Error(`Не удалось загрузить секрет ${name}:\n${res.stderr || res.stdout}`);
    }
    logOk(`Секрет ${name} загружен.`);
  };

  if (adminUsername) {
    putSecret('ADMIN_USERNAME', adminUsername);
  } else {
    // На случай повторного деплоя поверх существующего Worker очищаем прежний ADMIN_USERNAME, если выбран вход только по паролю
    runWrangler(['secret', 'delete', 'ADMIN_USERNAME'], {
      env: childEnv,
      inputData: 'y\n',
      capture: true,
    });
  }
  putSecret('ADMIN_PASSWORD', adminPassword);
  putSecret('JWT_SECRET', jwtSecret);

  const deployRes = runWrangler(['deploy'], { env: childEnv, capture: true });
  if (deployRes.status !== 0) {
    throw new Error(`Ошибка финального деплоя:\n${deployRes.stderr || deployRes.stdout}`);
  }
  const deployOut = `${deployRes.stdout || ''}\n${deployRes.stderr || ''}`;
  const deployedUrlMatch = deployOut.match(/https:\/\/[^\s]+/);
  const baseUrl = domain
    ? `https://${domain}`
    : deployedUrlMatch?.[0] || `https://${workerName}.workers.dev`;

  log('\n==============================================================');
  logOk('Развёртывание завершено!');
  log('==============================================================');
  log(`Панель администратора : ${baseUrl}${adminPath}`);
  log(`Пример ссылки подписки: ${baseUrl}${subPrefix}/<token>`);
  if (adminUsername) {
    log(`Логин администратора  : ${adminUsername}`);
  } else {
    log('Логин администратора  : (отключён — вход только по паролю)');
  }
  log(`Пароль администратора : ${adminPassword}`);
  log(`База данных D1        : ${dbName} (${dbId})`);
  log('==============================================================');
  if (apiToken) {
    logWarn(
      'Если вы создавали временный CLOUDFLARE_API_TOKEN для установки, рекомендуется отозвать его в Cloudflare Dashboard.',
    );
  }
}

function getArgFlagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < argv.length) {
    return argv[idx + 1];
  }
  const eqPrefix = `${flag}=`;
  const eqArg = argv.find((a) => a.startsWith(eqPrefix));
  return eqArg ? eqArg.slice(eqPrefix.length) : null;
}

if (process.argv.includes('--dry-check')) {
  const sampleToml = renderWranglerToml({
    workerName: getArgFlagValue(process.argv, '--name') || 'vpn-sub-panel',
    domain: getArgFlagValue(process.argv, '--domain') || 'sub.example.com',
    useWorkersDev: false,
    adminPath: '/panel-0123456789abcdef',
    rootBehavior: '404',
    subPrefix: '/sub',
    dbName: 'vpn_sub_db',
    dbId: '00000000-0000-0000-0000-000000000000',
  });
  if (!sampleToml.includes('custom_domain = true') || !sampleToml.includes('ADMIN_PATH')) {
    throw new Error('Dry-check failed: invalid wrangler.toml template');
  }
  console.log('setup.mjs dry-check OK');
  rl.close();
} else {
  main()
    .catch((err) => {
      logErr(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    })
    .finally(() => {
      rl.close();
    });
}
