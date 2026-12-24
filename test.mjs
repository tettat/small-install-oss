import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { service } from './server.mjs';
const root = randomUUID();
test('standalone public HTTP contract', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'install-'));
  let server, url;
  const calls = [];
  const sms = async (phone, code) => {
    calls.push(phone);
    if (code && code !== '012345')
      throw Object.assign(Error('sms_rejected'), { status: 403 });
    return { ok: true };
  };
  async function start() {
    server = service({
      root,
      dir,
      sms,
      inspectApk: async (_, h) => ({
        package: h['x-package'],
        certSha256: h['x-cert-sha256'],
        version: h['x-version'],
        versionCode: +h['x-version-code'],
      }),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + server.address().port;
  }
  const stop = () => new Promise((resolve) => server.close(resolve));
  await start();
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  async function call(
    path,
    token,
    body,
    status = 200,
    method = body ? 'POST' : 'GET',
    headers = {},
  ) {
    const r = await fetch(url + path, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        ...headers,
      },
      method,
      body:
        body == null
          ? undefined
          : Buffer.isBuffer(body)
            ? body
            : JSON.stringify(body),
    });
    assert.equal(r.status, status, method + ' ' + path + ' got ' + r.status);
    return r.headers.get('content-type').startsWith('application/json')
      ? r.json()
      : r.text();
  }
  let a, b, reader, publisher;
  await t.test('single-use even when two requests race', async () => {
    assert.match(await call('/', ''), /空间管理/);
    const { invite } = await call('/invites', root, {});
    const results = await Promise.all(
      [1, 2].map(() =>
        fetch(url + '/spaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'A', invite }),
        }),
      ),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 403]);
    a = (await results.find((r) => r.ok).json()).token;
    await call('/invites', a, {}, 403);
  });
  await t.test('phone approval requires OTP and is consumed once', async () => {
    const phone = '13800000000';
    await call('/sms/send', '', { phone }, 403);
    assert.equal(calls.length, 0);
    await call('/invites', root, { phone });
    await call('/sms/send', '', { phone });
    await call('/sms/send', '', { phone }, 429);
    await call('/spaces', '', { phone, name: 'B', code: '000000' }, 403);
    b = (await call('/spaces', '', { phone, name: 'B', code: '012345' }, 201))
      .token;
    await call('/spaces', '', { phone, name: 'C', code: '012345' }, 403);
  });
  await t.test('scopes cannot escalate or cross spaces', async () => {
    reader = await call('/keys', a, { scope: 'read', label: 'qa' }, 201);
    publisher = await call('/keys', a, { scope: 'publish', label: 'ci' }, 201);
    await call('/keys', publisher.token, { scope: 'read', label: 'test' }, 403);
    await call('/keys', a, { scope: 'owner', label: 'test' }, 400);
    await call('/keys/' + reader.id, b, null, 404, 'DELETE');
    assert.equal((await call('/keys', a)).length, 2);
    assert.deepEqual(await call('/keys', b), []);
    await call('/catalog', root, null, 401);
  });
  await t.test(
    'discover only opted-in spaces, gate device access and revoke immediately',
    async () => {
      const id = (await call('/catalog', a)).space,
        other = (await call('/catalog', b)).space;
      const discover = () => call('/discover', '');
      const catalog = (space, token, status = 200) =>
        call('/client/catalog', token, null, status, 'GET', {
          'X-Space': space,
          Authorization: token ? 'Bearer ' + token : '',
        });
      assert.deepEqual((await discover()).spaces, []);
      await call('/members', publisher.token, null, 403);
      await call('/members/visibility', a, { mode: 'listed' });
      assert.deepEqual((await discover()).spaces, [
        { id, name: 'A', mode: 'listed' },
      ]);
      await catalog(id, '', 403);
      const g = await call('/members', a, { label: 'device' });
      await call('/join', '', { space: other, invite: g.invite }, 403);
      const {
        spaces: [device],
      } = await call('/join', '', { space: id, invite: g.invite });
      await call('/join', '', { invite: g.invite }, 403);
      assert.equal((await catalog(id, device.token)).space, id);
      await catalog(other, device.token, 401);
      await call('/keys', device.token, null, 401);
      await call('/members/' + g.id, b, null, 404, 'DELETE');
      await call('/members/' + g.id, a, null, 200, 'DELETE');
      await catalog(id, device.token, 401);
      await call('/members/visibility', b, { mode: 'public' });
      assert.equal((await discover()).multiSpace, true);
      assert.equal((await catalog(other, '')).space, other);
      await call('/members/visibility', b, { mode: 'hidden' });
      await catalog(other, '', 403);
    },
  );
  await t.test(
    'pre-authorized phone joins two spaces without developer credentials',
    async () => {
      const phone = '13900000000';
      await call('/member/send', '', { phone }, 403);
      for (const owner of [a, b])
        await call('/members', owner, { phone, label: 'cohort' });
      await call('/member/send', '', { phone });
      await call('/member/send', '', { phone }, 429);
      await call('/member/verify', '', { phone, code: '000000' }, 403);
      const { spaces } = await call('/member/verify', '', {
        phone,
        code: '012345',
      });
      assert.equal(spaces.length, 2);
      assert.notEqual(spaces[0].token, spaces[1].token);
      await call('/member/verify', '', { phone, code: '012345' }, 403);
    },
  );
  const bytes = Buffer.from('504b0304010203', 'hex');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const put = (token, status, override = {}) =>
    call('/releases/sample', token, bytes, status, 'PUT', {
      'X-Package': 'org.example',
      'X-Version': '1.0',
      'X-Version-Code': '1',
      'X-Sha256': sha,
      'X-Cert-Sha256': 'a'.repeat(64),
      ...override,
    });
  await t.test('reject corruption, rollback and identity change', async () => {
    await put(reader.token, 403);
    await put(publisher.token, 422, { 'X-Sha256': '0'.repeat(64) });
    await put(publisher.token, 201);
    await put(publisher.token, 409);
    await put(publisher.token, 409, {
      'X-Version-Code': '2',
      'X-Cert-Sha256': 'b'.repeat(64),
    });
    assert.equal((await call('/catalog', b)).apps.length, 0);
    await put(b, 201, { 'X-Package': 'org.other' });
    assert.equal(
      (await call('/catalog', reader.token)).apps[0].release.package,
      'org.example',
    );
    assert.equal(
      (await call('/catalog', b)).apps[0].release.package,
      'org.other',
    );
    await call('/audit', reader.token, null, 403);
  });
  await t.test('restart, updates, range, stale hash, revocation', async () => {
    await stop();
    await start();
    assert.equal(
      (await call('/updates/sample?installed=0', reader.token)).available,
      true,
    );
    assert.equal(
      (await call('/updates/sample?installed=1', reader.token)).available,
      false,
    );
    const path = '/download/sample?sha256=' + sha;
    await call('/download/sample?sha256=outdated', reader.token, null, 409);
    const r = await fetch(url + path, {
      headers: { Authorization: 'Bearer ' + reader.token, Range: 'bytes=3-' },
    });
    assert.equal(r.status, 206);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes.subarray(3));
    await call('/keys/' + reader.id, a, null, 200, 'DELETE');
    await call(path, reader.token, null, 401);
    await put(publisher.token, 201, { 'X-Version-Code': '2' });
    assert.equal(
      (await call('/updates/sample?installed=1', a)).available,
      true,
    );
  });
});
