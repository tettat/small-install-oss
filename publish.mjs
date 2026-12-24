import { openAsBlob } from 'node:fs';
import { createHash } from 'node:crypto';
const [url, app, path] = process.argv.slice(2);
const token = process.env.INSTALL_KEY;
if (!token || !path || !app || !/^[a-z][a-z0-9-]{0,63}$/.test(app))
  throw Error('Set INSTALL_KEY; node publish.mjs URL APP APK');
const base = new URL(url);
if (
  base.protocol !== 'https:' &&
  !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
)
  throw Error('HTTPS required');
const body = await openAsBlob(path);
const digest = createHash('sha256');
for await (const chunk of body.stream()) digest.update(chunk);
const response = await fetch(
  new URL(base.href.replace(/\/$/, '') + '/releases/' + app),
  {
    method: 'PUT',
    redirect: 'error',
    body,
    headers: {
      Authorization: 'Bearer ' + token,
      'X-Sha256': digest.digest('hex'),
    },
  },
);
if (response.status !== 201)
  throw Error('Release rejected: HTTP ' + response.status);
console.log(await response.json());
