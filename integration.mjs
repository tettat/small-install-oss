import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { service } from './server.mjs';

test('signed APK round-trip with the real build tools and publishing CLI', async (t) => {
  const file = 'android/app/build/outputs/apk/debug/app-debug.apk';
  const bytes = readFileSync(file);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const root = randomUUID(),
    dir = mkdtempSync(join(tmpdir(), 'smallinstall-'));
  const server = service({ root, dir, sms: null });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  async function request(
    route,
    token,
    body,
    status = 200,
    method = body ? 'POST' : 'GET',
  ) {
    const response = await fetch(url + route, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: body && JSON.stringify(body),
    });
    assert.equal(
      response.status,
      status,
      route + ' returned ' + response.status,
    );
    return response.json();
  }
  const { invite } = await request('/invites', root, {});
  const owner = await request('/spaces', '', { name: 'QA', invite }, 201);
  const key = async (scope) =>
    request('/keys', owner.token, { scope, label: 'qa' }, 201);
  const publisher = await key('publish'),
    reader = await key('read');
  await promisify(execFile)(
    process.execPath,
    ['publish.mjs', url, 'sample', file],
    { env: { ...process.env, INSTALL_KEY: publisher.token } },
  );
  const update = await request('/updates/sample?installed=0', reader.token);
  assert.equal(update.available, true);
  assert.equal(update.release.sha256, sha);
  assert.equal(update.release.package, 'io.github.smallinstall.community');
  const get = (range) =>
    fetch(url + '/download/sample?sha256=' + sha, {
      headers: {
        Authorization: 'Bearer ' + reader.token,
        ...(range ? { Range: range } : {}),
      },
    });
  const full = await get();
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  const range = await get('bytes=42-');
  assert.equal(range.status, 206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(42));
  assert.equal((await get('bytes=' + bytes.length + '-')).status, 416);
  for (const [body, headers] of [
    [bytes.subarray(0, 100), {}],
    [bytes, { 'X-Package': 'io.other' }],
  ]) {
    const r = await fetch(url + '/releases/fake', {
      method: 'PUT',
      body,
      headers: { Authorization: 'Bearer ' + publisher.token, ...headers },
    });
    assert.equal(r.status, 422);
  }
  const updated = await request('/rotate', owner.token, {});
  await request('/keys', owner.token, undefined, 401);
  await request('/keys/' + reader.id, updated.token, undefined, 200, 'DELETE');
  assert.equal((await get()).status, 401);
  const grant = await request('/members', updated.token, { label: 'mobile' });
  const {
    spaces: [device],
  } = await request('/join', '', { invite: grant.invite });
  const download = () =>
    fetch(url + '/client/download/sample?sha256=' + sha, {
      headers: {
        'X-Space': device.id,
        Authorization: 'Bearer ' + device.token,
      },
    });
  assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), bytes);
  await request(
    '/members/' + grant.id,
    updated.token,
    undefined,
    200,
    'DELETE',
  );
  assert.equal((await download()).status, 401);
  const events = await request('/audit', updated.token);
  assert.deepEqual(
    events.map((e) => e.event),
    [
      'member.revoked',
      'member.granted',
      'key.revoked',
      'owner.rotated',
      'app.published',
      'key.issued',
      'key.issued',
    ],
  );
});
