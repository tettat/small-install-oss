import { clientRoute } from './members.mjs';
import { inspect } from './inspect.mjs';
import { createServer } from 'node:http';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { storage, requireThat as check } from './store.mjs';

const assets = new Map(
  ['/', '/ui.js', '/style.css'].map((url, i) => [
    url,
    [
      ['text/html', 'text/javascript', 'text/css'][i],
      readFileSync(
        new URL(url === '/' ? 'index.html' : url.slice(1), import.meta.url),
      ),
    ],
  ]),
);
async function json(req) {
  check(
    req.headers['content-type']?.split(';')[0] === 'application/json',
    415,
    'json_required',
  );
  let size = 0,
    parts = [];
  for await (const part of req) {
    size += part.length;
    check(size <= 8192, 413, 'too_large');
    parts.push(part);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(parts).toString());
  } catch {}
  check(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}
async function upload(req, dir, db, token, app, inspectApk) {
  const { space } = db.auth(token, 'publish');
  const bytes = Number(req.headers['content-length']);
  check(
    Number.isSafeInteger(bytes) && bytes >= 4 && bytes <= 536870912,
    413,
    'invalid_size',
  );
  db.capacity(space, bytes);
  const file = randomUUID() + '.apk',
    path = join(dir, file);
  const hash = createHash('sha256');
  let magic = Buffer.alloc(0),
    size = 0;
  try {
    await pipeline(
      req,
      async function* (source) {
        for await (const piece of source) {
          if (magic.length < 4)
            magic = Buffer.concat([magic, piece.subarray(0, 4 - magic.length)]);
          size += piece.length;
          hash.update(piece);
          yield piece;
        }
      },
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    );
    const sha256 = hash.digest('hex');
    check(
      size === bytes &&
        magic.toString('hex') === '504b0304' &&
        (!req.headers['x-sha256'] || req.headers['x-sha256'] === sha256),
      422,
      'artifact_mismatch',
    );
    const release = {
      app,
      bytes,
      sha256,
      ...(await inspectApk(path, req.headers)),
    };
    for (const [key, field] of Object.entries({
      'x-package': 'package',
      'x-version-code': 'versionCode',
      'x-version': 'version',
      'x-cert-sha256': 'certSha256',
    })) {
      check(
        !req.headers[key] || String(release[field]) === req.headers[key],
        422,
        'metadata_mismatch',
      );
    }
    db.publish(token, release, file);
    return release;
  } catch (e) {
    await unlink(path).catch(() => {});
    throw e;
  }
}
async function download(req, res, dir, item) {
  check(item, 404, 'not_found');
  const { release: r, file } = item;
  const range = req.headers.range;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('ETag', '"' + r.sha256 + '"');
  const m = range && /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = m ? Number(m[1]) : 0,
    end = m?.[2] ? Math.min(Number(m[2]), r.bytes - 1) : r.bytes - 1;
  if (range && (!m || start > end)) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + r.bytes });
    return res.end();
  }
  if (range)
    res.setHeader(
      'Content-Range',
      'bytes ' + start + '-' + end + '/' + r.bytes,
    );
  res.writeHead(range ? 206 : 200, {
    'Content-Length': end - start + 1,
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition':
      'attachment; filename="' + r.app + '-' + r.versionCode + '.apk"',
  });
  await pipeline(createReadStream(join(dir, file), { start, end }), res);
}

// Optional operator-owned SMS provider. Its own OTP abuse limits are required.
function smsProvider(origin) {
  if (!origin) return null;
  const url = new URL(origin);
  check(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
  );
  return async (phone, code) => {
    const result = await fetch(
      origin.replace(/\/$/, '') + '/auth/sms/' + (code ? 'verify' : 'send'),
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, code }),
      },
    );
    check(result.ok, result.status === 429 ? 429 : 403, 'sms_rejected');
    const data = await result.json();
    check(
      data.ok === true && (!code || data.phone === phone),
      403,
      'sms_rejected',
    );
    return { ok: true, cooldownSec: data.cooldownSec || 60 };
  };
}
export function service({
  root,
  dir,
  inspectApk = inspect,
  sms = smsProvider(process.env.INSTALL_SMS_ORIGIN),
}) {
  const db = storage(dir, root);
  let activeUploads = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const send = (data, status = 200) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify(data));
    };
    try {
      const { pathname: p, searchParams: q } = new URL(
        req.url,
        'http://localhost',
      );
      const route = req.method + ' ' + p;
      check(
        !req.headers['sec-fetch-site'] ||
          ['same-origin', 'none'].includes(req.headers['sec-fetch-site']),
        403,
        'cross_origin',
      );
      check(
        !req.headers.origin ||
          new URL(req.headers.origin).host === req.headers.host,
        403,
        'cross_origin',
      );
      if (req.method === 'GET' && assets.has(p)) {
        const [type, content] = assets.get(p);
        res.setHeader('Content-Type', type + '; charset=utf-8');
        return res.end(content);
      }
      const token =
        /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1] || '';
      if (
        ['/discover', '/join'].includes(p) ||
        p.startsWith('/client/') ||
        p.startsWith('/member/')
      )
        return await clientRoute({
          req,
          res,
          p,
          route,
          q,
          db,
          sms,
          send,
          json,
          download,
          dir,
        });
      if (route === 'GET /health') return send({ ok: true, sms: !!sms });
      if (route === 'POST /invites') {
        const { phone } = await json(req);
        check(!phone || sms, 409, 'sms_disabled');
        return send(db.invite(token, phone));
      }
      if (route === 'POST /sms/send') {
        const { phone } = await json(req);
        check(sms, 409, 'sms_disabled');
        db.reserveSms(phone);
        return send(await sms(phone));
      }
      if (route === 'POST /spaces') {
        const { name, invite, phone, code } = await json(req);
        if (phone) {
          check(sms && typeof code === 'string' && /^[0-9]{6}$/.test(code));
          db.reserveVerify(phone);
          await sms(phone, code);
        } else check(typeof invite === 'string' && invite.length === 43);
        return send(db.create(name, invite, phone), 201);
      }
      if (p === '/members' || p.startsWith('/members/')) {
        const input = req.method === 'POST' ? await json(req) : {};
        if (input.phone) check(sms, 409, 'sms_disabled');
        return send({
          ...db.members.manage(token, req.method, p, input),
          sms: !!sms,
        });
      }
      if (route === 'GET /audit') return send(db.audit(token));
      if (route === 'POST /rotate') {
        await json(req);
        return send(db.rotate(token));
      }
      if (route === 'POST /keys')
        return send(db.key(token, await json(req)), 201);
      if (route === 'GET /keys') return send(db.keys(token));
      if (req.method === 'DELETE' && p.startsWith('/keys/')) {
        db.revoke(token, p.slice(6));
        return send({ ok: true });
      }
      if (route === 'GET /catalog') {
        const k = db.auth(token, 'read', 'publish');
        return send({ ...db.catalog(k.space), scope: k.scope });
      }
      const match =
        /^\/(releases|download|updates)\/([a-z][a-z0-9-]{0,63})$/.exec(p);
      check(match, 404, 'not_found');
      const [, op, app] = match;
      if (op === 'releases' && req.method === 'PUT') {
        check(activeUploads < 3, 429, 'busy');
        activeUploads++;
        try {
          return send(await upload(req, dir, db, token, app, inspectApk), 201);
        } finally {
          activeUploads--;
        }
      }
      check(req.method === 'GET', 405, 'method');
      const { space } = db.auth(token, 'read', 'publish'),
        item = db.latest(space, app);
      if (op === 'download') {
        check(q.get('sha256') === item?.release.sha256, 409, 'refresh_catalog');
        return await download(req, res, dir, item);
      }
      check(op === 'updates' && item, 404, 'not_found');
      const installed = Number(q.get('installed'));
      check(
        /^[0-9]+$/.test(q.get('installed')) &&
          Number.isSafeInteger(installed) &&
          installed >= 0,
      );
      send({
        available: item.release.versionCode > installed,
        release: item.release,
      });
    } catch (e) {
      if (res.headersSent) return res.destroy();
      send({ error: e.status ? e.message : 'internal_error' }, e.status || 500);
    }
  });
  server.on('close', () => db.close());
  return server;
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const port = Number(process.env.PORT || 8787);
  service({
    root: process.env.INSTALL_ROOT,
    dir: resolve(process.env.DATA_DIR || 'data'),
  }).listen(port, process.env.HOST || '127.0.0.1', () =>
    console.log('SmallInstall listening on port ' + port),
  );
}
