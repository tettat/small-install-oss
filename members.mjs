import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { requireThat as check } from './store.mjs';

export function membership(db, root, atomic, hash, auth, log) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS discovery(space TEXT PRIMARY KEY REFERENCES spaces(id),mode TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admissions(id TEXT PRIMARY KEY,space TEXT REFERENCES spaces(id),label TEXT,phone TEXT,invite TEXT UNIQUE,expires INTEGER,used INTEGER,UNIQUE(space,phone));
    CREATE TABLE IF NOT EXISTS devices(digest TEXT PRIMARY KEY,grant_id TEXT REFERENCES admissions(id) ON DELETE CASCADE,expires INTEGER);
    CREATE TABLE IF NOT EXISTS member_sms(phone TEXT PRIMARY KEY,expires INTEGER,attempts INTEGER);
    CREATE INDEX IF NOT EXISTS admissions_phone ON admissions(phone);
    CREATE INDEX IF NOT EXISTS devices_grant ON devices(grant_id);
  `);
  const digest = (phone) => {
    check(typeof phone === 'string' && /^1[3-9][0-9]{9}$/.test(phone));
    return createHmac('sha256', root)
      .update('device:' + phone)
      .digest('hex');
  };
  function enter(grant) {
    const token = randomBytes(32).toString('base64url'),
      expires = Date.now() + 90 * 86400000;
    db.prepare('DELETE FROM devices WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO devices VALUES(?,?,?)').run(
      hash(token),
      grant.id,
      expires,
    );
    const { name } = db
      .prepare('SELECT name FROM spaces WHERE id=?')
      .get(grant.space);
    return { id: grant.space, name, token, expires };
  }
  return {
    discover() {
      const spaces = db
        .prepare(
          "SELECT s.id,s.name,d.mode FROM discovery d JOIN spaces s ON s.id=d.space WHERE d.mode IN ('public','listed') ORDER BY s.name,s.id",
        )
        .all();
      return { protocol: 1, multiSpace: spaces.length > 1, spaces };
    },
    access(id, bearer) {
      check(
        typeof id === 'string' && id.length === 36,
        403,
        'membership_required',
      );
      if (!bearer)
        check(
          db
            .prepare("SELECT 1 FROM discovery WHERE space=? AND mode='public'")
            .get(id),
          403,
          'membership_required',
        );
      else
        check(
          db
            .prepare(
              'SELECT 1 FROM devices d JOIN admissions a ON d.grant_id=a.id WHERE d.digest=? AND a.space=? AND d.expires>?',
            )
            .get(hash(bearer), id, Date.now()),
          401,
          'membership_expired',
        );
      return id;
    },
    join({ invite, space }) {
      check(
        typeof invite === 'string' && /^[A-Za-z0-9_-]{22}$/.test(invite),
        403,
        'invalid_invite',
      );
      return atomic(() => {
        const grant = db
          .prepare(
            'SELECT id,space FROM admissions WHERE invite=? AND used IS NULL AND expires>?',
          )
          .get(hash(invite), Date.now());
        check(
          grant && (!space || space === grant.space),
          403,
          'invalid_invite',
        );
        db.prepare('UPDATE admissions SET used=? WHERE id=?').run(
          Date.now(),
          grant.id,
        );
        return { spaces: [enter(grant)] };
      });
    },
    async login({ phone, code }, sms, verify, ip) {
      check(sms, 409, 'sms_disabled');
      const key = digest(phone),
        now = Date.now();
      const grants = () =>
        db.prepare('SELECT id,space FROM admissions WHERE phone=?').all(key);
      check(grants().length, 403, 'not_invited');
      if (!verify) {
        check(
          db
            .prepare(
              'INSERT INTO member_sms VALUES(?,?,0) ON CONFLICT(phone) DO UPDATE SET expires=excluded.expires,attempts=0 WHERE expires<=?',
            )
            .run(key, now + 300000, now + 240000).changes,
          429,
          'cooldown',
        );
        await sms(phone, undefined, ip);
        return { ok: true };
      }
      check(typeof code === 'string' && /^[0-9]{6}$/.test(code));
      const row = db
        .prepare(
          'UPDATE member_sms SET attempts=attempts+1 WHERE phone=? AND attempts<5 AND expires>? RETURNING expires',
        )
        .get(key, now);
      check(row, 403, 'send_first');
      await sms(phone, code, ip);
      return atomic(() => {
        check(
          db
            .prepare(
              'UPDATE member_sms SET attempts=6 WHERE phone=? AND expires=? AND attempts<=5 AND expires>?',
            )
            .run(key, row.expires, Date.now()).changes,
          403,
          'send_first',
        );
        const all = grants();
        check(all.length, 403, 'not_invited');
        return { spaces: all.map(enter) };
      });
    },
    manage(token, method, path, input) {
      const k = auth(token),
        space = k.space;
      if (path === '/members' && method === 'GET') {
        const mode =
          db.prepare('SELECT mode FROM discovery WHERE space=?').get(space)
            ?.mode || 'hidden';
        const grants = db
          .prepare(
            'SELECT id,label,phone IS NOT NULL AS phoneGrant,expires,used FROM admissions WHERE space=? ORDER BY rowid DESC',
          )
          .all(space);
        return { mode, grants };
      }
      return atomic(() => {
        if (path === '/members/visibility' && method === 'POST') {
          check(['hidden', 'listed', 'public'].includes(input.mode));
          db.prepare('INSERT OR REPLACE INTO discovery VALUES(?,?)').run(
            space,
            input.mode,
          );
          log(k, 'visibility', input.mode);
          return { ok: true };
        }
        if (path === '/members' && method === 'POST') {
          const { phone, label } = input;
          check(
            typeof label === 'string' && label.trim() && label.length <= 48,
          );
          const id = randomUUID(),
            key = phone ? digest(phone) : null;
          const invite = key ? null : randomBytes(16).toString('base64url');
          const expires = key ? null : Date.now() + 86400000;
          check(
            db
              .prepare(
                'INSERT OR IGNORE INTO admissions VALUES(?,?,?,?,?,?,NULL)',
              )
              .run(
                id,
                space,
                label.trim(),
                key,
                invite ? hash(invite) : null,
                expires,
              ).changes,
            409,
            'duplicate_grant',
          );
          log(k, 'member.granted', id);
          return { id, invite, expires };
        }
        if (method === 'DELETE' && path.startsWith('/members/')) {
          const id = path.slice(9);
          check(
            db
              .prepare('DELETE FROM admissions WHERE space=? AND id=?')
              .run(space, id).changes,
            404,
            'not_found',
          );
          log(k, 'member.revoked', id);
          return { ok: true };
        }
        check(false, 404, 'not_found');
      });
    },
  };
}

export async function clientRoute({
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
}) {
  const m = db.members;
  if (route === 'GET /discover') return send({ ...m.discover(), sms: !!sms });
  if (route === 'POST /join') return send(m.join(await json(req)));
  if (route === 'POST /member/send' || route === 'POST /member/verify')
    return send(
      await m.login(
        await json(req),
        sms,
        p.endsWith('/verify'),
        req.headers['x-real-ip'],
      ),
    );
  const match = /^\/client\/download\/([a-z][a-z0-9-]{0,63})$/.exec(p);
  check(
    req.method === 'GET' && (match || p === '/client/catalog'),
    404,
    'not_found',
  );
  const header = req.headers.authorization || '';
  check(
    !header || /^Bearer [A-Za-z0-9_-]{43}$/.test(header),
    401,
    'membership_expired',
  );
  const space = m.access(req.headers['x-space'], header.slice(7));
  if (!match) return send({ ...db.catalog(space), scope: 'read' });
  const item = db.latest(space, match[1]);
  check(
    item && q.get('sha256') === item.release.sha256,
    409,
    'refresh_catalog',
  );
  return download(req, res, dir, item);
}
