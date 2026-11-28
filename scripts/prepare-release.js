'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync, execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkgPath = path.join(root, 'package.json');
const configPath = path.join(root, '.release.json');
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const PUBLISH_FILES = [
  'manifest.json',
  'package.json',
  'core/formats.js',
  'scripts/build-userscript.js',
  'scripts/prepare-release.js',
  'README.md',
];

function fail(message) {
  console.error('[release] ' + message);
  process.exit(1);
}

function git(args, options) {
  return execFileSync('git', args, Object.assign({
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }, options || {})).trim();
}

function gitSafe(args) {
  try { return git(args); } catch (e) { return ''; }
}

function run(command, args) {
  console.log('  $ ' + [command].concat(args).join(' '));
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function maxVersion(list) {
  return list.reduce((best, version) => (
    compareVersions(version, best) > 0 ? version : best
  ), '0.0.0');
}

function bump(version, type) {
  const parts = version.split('.').map(Number);
  if (type === 'major') {
    parts[0] += 1;
    parts[1] = 0;
    parts[2] = 0;
  } else if (type === 'minor') {
    parts[1] += 1;
    parts[2] = 0;
  } else {
    parts[2] += 1;
  }
  return parts.join('.');
}

function parseArgs(argv) {
  const result = { dryRun: false, publish: false, force: false, offline: false, target: null };
  for (const arg of argv) {
    if (arg === '--dry-run') result.dryRun = true;
    else if (arg === '--publish') result.publish = true;
    else if (arg === '--force') result.force = true;
    else if (arg === '--offline') result.offline = true;
    else if (arg.startsWith('--')) fail('未知参数: ' + arg);
    else if (result.target !== null) fail('只能指定一个版本号或 bump 类型');
    else result.target = arg;
  }
  return result;
}

function jsonVersion(file) {
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    return VERSION_RE.test(json.version || '') ? json.version : null;
  } catch (e) {
    return null;
  }
}

function latestTagVersion() {
  const tags = gitSafe(['tag', '--list', 'v*.*.*'])
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^v/, ''))
    .filter((version) => VERSION_RE.test(version));
  return tags.length ? maxVersion(tags) : null;
}

function remoteTagVersion() {
  let output;
  try {
    output = git(['ls-remote', '--tags', 'origin', 'refs/tags/v*.*.*'], {
      env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' }),
      timeout: 15000,
    });
  } catch (error) {
    const detail = String((error && error.stderr) || (error && error.message) || error).trim();
    fail('读取远端 tag 失败，无法保证版本号与远端同步: ' + detail +
      '\n  网络不可用时可加 --offline 显式跳过');
  }
  const versions = output
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/refs\/tags\/v(\d+\.\d+\.\d+)(?:\^\{\})?$/);
      return match ? match[1] : null;
    })
    .filter(Boolean);
  return versions.length ? maxVersion(versions) : null;
}

function replaceOnce(file, regex, replacement, label) {
  const before = fs.readFileSync(file, 'utf8');
  if (!regex.test(before)) {
    throw new Error('未找到要替换的位置: ' + label + ' (' + path.relative(root, file) + ')');
  }
  fs.writeFileSync(file, before.replace(regex, replacement), 'utf8');
}

function githubRepo() {
  const remote = gitSafe(['remote', 'get-url', 'origin']);
  const match = remote.match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?\/?$/);
  if (!match) fail('origin 不是 GitHub 地址，无法创建 Release: ' + (remote || '未配置 origin'));
  return { owner: match[1], name: match[2] };
}

function readReleaseConfig() {
  try {
    const json = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return json && typeof json === 'object' ? json : {};
  } catch (e) {
    return {};
  }
}

function resolveToken() {
  const config = readReleaseConfig();
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN ||
    config.githubToken || config.token || '';
}

function preflightPublish() {
  if (gitSafe(['ls-files', '--error-unmatch', '.release.json'])) {
    fail('.release.json 已被 Git 跟踪，请先从版本库移除该文件，避免泄露 Token');
  }
  const token = resolveToken();
  if (!token) {
    fail('发布需要 GitHub Token。请在仓库根目录创建 .release.json 并写入 ' +
      '{"githubToken": "你的 Token"}，或设置环境变量 GITHUB_TOKEN / GH_TOKEN');
  }

  const dirty = gitSafe(['status', '--porcelain'])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(3).replace(/^"|"$/g, ''))
    .filter((file) => PUBLISH_FILES.indexOf(file) === -1);
  if (dirty.length) {
    fail('工作区有无关改动，请先提交后再发布:\n  ' + dirty.join('\n  '));
  }

  return { token, repo: githubRepo() };
}

function apiHeaders(token, extra) {
  return Object.assign({
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'api-capture-toolkit-release',
    'X-GitHub-Api-Version': '2022-11-28',
  }, extra || {});
}

function apiRequest(method, url, headers, body, redirects) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request({
      hostname: target.hostname,
      path: target.pathname + target.search,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const data = Buffer.concat(chunks);
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          if ((redirects || 0) >= 5) return reject(new Error('API 重定向次数过多'));
          const nextUrl = new URL(res.headers.location, url).href;
          const nextHeaders = Object.assign({}, headers);
          if (new URL(nextUrl).hostname !== target.hostname) delete nextHeaders.Authorization;
          return apiRequest(method, nextUrl, nextHeaders, body, (redirects || 0) + 1).then(resolve, reject);
        }
        if (status >= 200 && status < 300) {
          return resolve({ status, body: data.toString('utf8') });
        }
        return reject(new Error(
          method + ' ' + target.pathname + ' -> HTTP ' + status + ': ' +
          data.toString('utf8').slice(0, 500)
        ));
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function ensureRelease(token, repo, tag, notes) {
  const base = 'https://api.github.com/repos/' + repo.owner + '/' + repo.name;
  try {
    const found = await apiRequest(
      'GET', base + '/releases/tags/' + encodeURIComponent(tag), apiHeaders(token)
    );
    return JSON.parse(found.body).id;
  } catch (error) {
    if (!/HTTP 404/.test(error.message)) throw error;
  }
  const created = await apiRequest(
    'POST',
    base + '/releases',
    apiHeaders(token, { 'Content-Type': 'application/json' }),
    JSON.stringify({
      tag_name: tag,
      name: tag,
      body: notes,
      draft: false,
      prerelease: false,
    })
  );
  return JSON.parse(created.body).id;
}

async function uploadAsset(token, repo, releaseId, zipPath) {
  const data = fs.readFileSync(zipPath);
  const name = path.basename(zipPath);
  const url = 'https://uploads.github.com/repos/' + repo.owner + '/' + repo.name +
    '/releases/' + releaseId + '/assets?name=' + encodeURIComponent(name);
  await apiRequest('POST', url, apiHeaders(token, {
    'Content-Type': 'application/zip',
    'Content-Length': String(data.length),
  }), data);
}

function releaseNotes(version, previousTag) {
  const lines = [];
  const changes = previousTag ? gitSafe(['log', '--oneline', previousTag + '..HEAD']) : '';
  if (changes) lines.push('## 变更', '', changes, '');
  lines.push(
    '## 安装',
    '',
    '1. 下载 `apicap-extension-' + version + '.zip` 并解压到固定目录。',
    '2. 打开 `chrome://extensions` 或 `edge://extensions`，开启“开发者模式”。',
    '3. 点击“加载已解压的扩展程序”，选择解压后的目录。',
    '4. 打开网页按 F12，在 DevTools 中切换到 **API Capture** 面板。',
    '',
    '更新时先删除旧扩展再重新加载；或覆盖原目录后点击扩展的“重新加载”。'
  );
  return lines.join('\n');
}

async function publishRelease(version, previousTag, auth) {
  console.log('[release] 运行测试');
  execSync('npm test', { cwd: root, stdio: 'inherit' });

  console.log('[release] 提交并推送');
  run('git', ['add', '--'].concat(PUBLISH_FILES));
  run('git', ['commit', '-m', 'chore: release v' + version]);
  run('git', ['tag', '-a', 'v' + version, '-m', 'release v' + version]);
  run('git', ['push', 'origin', 'HEAD']);
  run('git', ['push', 'origin', 'v' + version]);

  const zipName = 'apicap-extension-' + version + '.zip';
  console.log('[release] 打包 ' + zipName);
  run('git', ['archive', '-o', zipName, 'HEAD',
    'manifest.json', 'devtools.html', 'devtools.js', 'panel.html', 'core', 'hosts/extension']);

  console.log('[release] 上传 GitHub Release');
  const releaseId = await ensureRelease(
    auth.token, auth.repo, 'v' + version, releaseNotes(version, previousTag)
  );
  await uploadAsset(auth.token, auth.repo, releaseId, path.join(root, zipName));
  console.log('[release] 完成: https://github.com/' + auth.repo.owner + '/' +
    auth.repo.name + '/releases/tag/v' + version);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const auth = options.publish && !options.dryRun ? preflightPublish() : null;

  const fileVersions = [
    jsonVersion(pkgPath),
    jsonVersion(path.join(root, 'manifest.json')),
  ].filter(Boolean);
  const tagVersion = latestTagVersion();
  const remoteVersion = options.offline ? null : remoteTagVersion();
  if (options.offline) {
    console.warn('[release] --offline: 未读取远端 tag，无法保证与远端同步');
  }
  const tagBaseline = maxVersion([tagVersion, remoteVersion].filter(Boolean));
  const baseline = maxVersion(fileVersions.concat(tagBaseline ? [tagBaseline] : []));
  const previousTag = tagBaseline && tagBaseline !== '0.0.0' ? 'v' + tagBaseline : null;
  console.log('[release] tag 基线: 本地 ' + (tagVersion || '无') + ' / 远端 ' +
    (remoteVersion || '无') + (options.offline ? ' (offline)' : ''));

  let next;
  if (!options.target || ['patch', 'minor', 'major'].indexOf(options.target) !== -1) {
    next = bump(baseline, options.target || 'patch');
  } else if (VERSION_RE.test(options.target)) {
    next = options.target;
    if (!options.force && compareVersions(next, baseline) <= 0) {
      fail('指定版本 ' + next + ' 不高于当前最新版本 ' + baseline +
        '（如需强制写回请加 --force）');
    }
  } else {
    fail('参数应为 patch / minor / major 或 x.y.z，收到: ' + options.target);
  }

  console.log('[release] 最新版本基线: ' + baseline +
    (previousTag ? ' (tag ' + previousTag + ')' : ''));
  console.log('[release] ' + baseline + ' -> ' + next +
    (options.dryRun ? ' (dry-run)' : ''));

  const targets = [
    {
      file: pkgPath,
      regex: /("version"\s*:\s*)"[^"]+"/,
      replacement: '$1"' + next + '"',
      label: 'package.json version',
    },
    {
      file: path.join(root, 'manifest.json'),
      regex: /("version"\s*:\s*)"[^"]+"/,
      replacement: '$1"' + next + '"',
      label: 'manifest.json version',
    },
    {
      file: path.join(root, 'core', 'formats.js'),
      regex: /(creator:\s*\{\s*name:\s*'API Capture Toolkit',\s*version:\s*)'[^']+'(\s*\})/,
      replacement: "$1'" + next + "'$2",
      label: 'HAR creator version',
    },
    {
      file: path.join(root, 'scripts', 'build-userscript.js'),
      regex: /('\/\/ @version\s+)[^']+(')/,
      replacement: '$1' + next + '$2',
      label: 'UserScript @version',
    },
  ];

  if (options.dryRun) {
    for (const item of targets) {
      if (!item.regex.test(fs.readFileSync(item.file, 'utf8'))) {
        fail('未找到要替换的位置: ' + item.label);
      }
      console.log('  将更新 ' + path.relative(root, item.file));
    }
    console.log('  将重建 dist/api-capture.user.js');
    if (options.publish) console.log('  将提交、打 tag、推送并上传 Release');
    return;
  }

  for (const item of targets) {
    replaceOnce(item.file, item.regex, item.replacement, item.label);
    console.log('  更新 ' + path.relative(root, item.file));
  }
  execFileSync(process.execPath, [path.join(__dirname, 'build-userscript.js')], {
    cwd: root,
    stdio: 'inherit',
  });
  console.log('  已重建 dist/api-capture.user.js');

  if (options.publish) {
    await publishRelease(next, previousTag, auth);
  }
}

main().catch((error) => fail(error.message || String(error)));
