const $ = (id) => document.getElementById(id),
  value = (id) => $(id).value.trim();
const clear = () => {
  document.querySelector('aside').hidden = true;
  $('result').textContent = '';
};
function show(message, result = '') {
  $('message').textContent = message;
  $('result').textContent = result;
  const panel = document.querySelector('aside');
  panel.hidden = false;
  panel.scrollIntoView({ block: 'nearest' });
}
function tab(name) {
  $('access').hidden = true;
  clear();
  for (const b of document.querySelectorAll('[data-tab]')) {
    $(b.dataset.tab).hidden = b.dataset.tab !== name;
    b.setAttribute('aria-pressed', String(b.dataset.tab === name));
  }
  for (const id of ['apps', 'keys', 'audit']) $(id).replaceChildren();
  for (const input of document.querySelectorAll('input:not([type=number])'))
    input.value = '';
}
for (const b of document.querySelectorAll('[data-tab]'))
  b.onclick = () => tab(b.dataset.tab);
tab('create');
$('clear').onclick = clear;
const messages = {
  invalid_invite: '邀请码已使用或过期',
  invalid_input: '请检查填写内容',
  platform_only: '平台密钥不正确',
  invalid_key: '密钥无效或过期',
  scope_denied: '需要空间管理密钥',
  not_approved: '此号码没有有效的创建授权',
  sms_rejected: '验证码请求未通过，请稍后重试',
};
async function api(path, key, body, method = body ? 'POST' : 'GET') {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + value(key);
  const r = await fetch('.' + path, {
    redirect: 'error',
    method,
    headers,
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(messages[data.error] || '请求失败，请检查配置');
  return data;
}
function bind(button, fn) {
  button.onclick = async () => {
    button.disabled = true;
    try {
      await fn();
    } catch (e) {
      show(e.message);
    } finally {
      button.disabled = false;
    }
  };
}
bind($('approve'), async () => {
  const r = await api('/invites', 'root', { phone: value('target') });
  $('root').value = '';
  show(r.invite ? '邀请码 · 仅显示一次' : '手机号已获一次建空间权限', r.invite);
});
bind($('send'), async () => {
  await api('/sms/send', null, { phone: value('phone') });
  show('短信已发送');
});
bind($('open'), async () => {
  const auth = $('sms').open
    ? { phone: value('phone'), code: value('otp') }
    : { invite: value('invite') };
  const r = await api('/spaces', null, { name: value('name'), ...auth });
  tab('manage');
  show('空间已创建，请保存管理密钥', r.token);
});
function row(id, text) {
  const el = document.createElement('article');
  el.textContent = text;
  $(id).append(el);
  return el;
}
const accessApi = (path, body, method) =>
  api('/' + path, 'owner', body, method);
const contextId = () => value('owner');
function renderAccess(data) {
  const id = contextId();
  $('access').hidden = false;
  $('endpoint').textContent =
    location.origin + location.pathname.replace(/\/$/, '');
  $('visibility').value = data.mode;
  $('memberSms').hidden = !data.sms;
  $('memberPhone').value = '';
  $('memberName').value = '';
  $('grants').replaceChildren();
  for (const g of data.grants) {
    const el = document.createElement('article'),
      b = document.createElement('button');
    el.textContent =
      g.label +
      ' · ' +
      (g.phoneGrant
        ? '手机号授权'
        : g.used
          ? '已加入'
          : g.expires < Date.now()
            ? '已过期'
            : '等待加入');
    b.textContent = '撤销';
    bind(b, async () => {
      if (
        id !== contextId() ||
        !confirm('撤销后该成员将失去私有访问权限。公开空间仍可匿名访问。')
      )
        return;
      await accessApi('members/' + g.id, undefined, 'DELETE');
      await refresh();
    });
    el.append(b);
    $('grants').append(el);
  }
}
bind($('setMode'), async () => {
  const mode = $('visibility').value;
  if (
    mode === 'public' &&
    !confirm('公开后任何人都能浏览和下载本空间当前及未来的全部应用，确定公开？')
  )
    return;
  await accessApi('members/visibility', { mode });
  await refresh();
  show('空间可见性已保存');
});
bind($('admit'), async () => {
  const r = await accessApi('members', {
    label: $('memberName').value.trim(),
    phone: $('memberPhone').value.trim(),
  });
  if (r.invite) show('成员邀请码 · 仅显示一次', r.invite);
  else show('手机号已授权');
  await refresh();
});
async function refresh() {
  $('access').hidden = true;
  $('apps').replaceChildren();
  $('keys').replaceChildren();
  const before = contextId();
  const [access, audit, keys, catalog] = await Promise.all([
    accessApi('members'),
    api('/audit', 'owner'),
    api('/keys', 'owner'),
    api('/catalog', 'owner'),
  ]);
  if (before !== contextId()) return;
  renderAccess(access);
  $('audit').replaceChildren();
  for (const e of audit)
    row(
      'audit',
      new Date(e.at).toLocaleString() + ' · ' + e.event + ' · ' + e.subject,
    );
  row('apps', catalog.name + ' · ' + catalog.apps.length + ' 个应用');
  for (const { id, release } of catalog.apps)
    row(
      'apps',
      id + '　 /　 ' + release.package + '　 ·　 v' + release.version,
    );
  for (const k of keys) {
    const b = document.createElement('button');
    b.textContent = '撤销';
    bind(b, async () => {
      if (!confirm('撤销此密钥？')) return;
      await api('/keys/' + k.id, 'owner', undefined, 'DELETE');
      await refresh();
      show('已撤销');
    });
    row(
      'keys',
      k.label +
        ' · ' +
        k.scope +
        ' · ' +
        new Date(k.expires).toLocaleDateString(),
    ).append(b);
  }
}
$('owner').addEventListener('input', () => {
  $('access').hidden = true;
});
bind($('refresh'), refresh);
bind($('issue'), async () => {
  const r = await api('/keys', 'owner', {
    label: value('label'),
    scope: value('scope'),
    days: Number(value('days')),
  });
  show('新 API Key · 仅显示一次', r.token);
});
bind($('rotate'), async () => {
  if (!confirm('确认立即废止管理密钥？')) return;
  const r = await api('/rotate', 'owner', {});
  $('owner').value = '';
  show('新的管理密钥 · 仅显示一次', r.token);
});
bind($('upload'), async () => {
  const app = value('app'),
    apk = $('apk').files[0];
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(app) || !apk || apk.size > 536870912)
    throw Error('检查应用 ID 和文件大小');
  show('正在上传并校验签名…');
  const result = await fetch('./releases/' + app, {
    method: 'PUT',
    redirect: 'error',
    body: apk,
    headers: { Authorization: 'Bearer ' + value('owner') },
  });
  if (result.status !== 201)
    throw Error('发布失败，请检查密钥、签名、包名、版本号和空间配额。');
  $('apk').value = '';
  show('发布完成');
  await refresh();
});
window.addEventListener('pagehide', () => tab('create'));
api('/health')
  .then((r) => {
    $('sms').hidden = $('allow').hidden = !r.sms;
  })
  .catch(() => show('服务连接失败'));
