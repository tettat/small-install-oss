import { membership } from './members.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const hash = (s) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
export function requireThat(ok, status = 400, message = 'invalid_input') {
  if (!ok) throw Object.assign(new Error(message), { status });
}
export function storage(dir, root) {
  if (!root || !/^[!-~]{32,256}$/.test(root))
    throw Error('Set INSTALL_ROOT to a random secret (at least 32 characters)');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'install.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS sms_limits(digest TEXT PRIMARY KEY,next INTEGER,attempts INTEGER);
    CREATE TABLE IF NOT EXISTS events(space TEXT,at INTEGER,event TEXT,actor TEXT,subject TEXT);
    CREATE INDEX IF NOT EXISTS timeline ON events(space,at);
    CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invites(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL,used INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS keys(id TEXT PRIMARY KEY,space TEXT REFERENCES spaces(id),label TEXT,scope TEXT,digest TEXT UNIQUE,expires INTEGER);
    CREATE TABLE IF NOT EXISTS releases(space TEXT REFERENCES spaces(id),app TEXT,versionCode INTEGER,metadata TEXT,file TEXT,
      PRIMARY KEY(space,app,versionCode));
  `);
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function capacity(space, bytes) {
    const used = db
      .prepare(
        "SELECT coalesce(sum(json_extract(metadata,'$.bytes')),0) AS total FROM releases WHERE space=?",
      )
      .get(space).total;
    requireThat(
      used + bytes <= Number(process.env.SPACE_BYTES || 5368709120),
      413,
      'space_full',
    );
  }
  function log(k, event, subject) {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
      k.space,
      Date.now(),
      event,
      k.id,
      subject,
    );
  }
  function issue(space, label, scope, days) {
    const token = secret(),
      id = randomUUID(),
      expires = days ? Date.now() + days * 86400000 : 0;
    db.prepare('INSERT INTO keys VALUES(?,?,?,?,?,?)').run(
      id,
      space,
      label,
      scope,
      hash(token),
      expires,
    );
    return { id, space, label, scope, expires, token };
  }
  function auth(token, ...allowed) {
    const k = db
      .prepare('SELECT id,space,scope,expires FROM keys WHERE digest=?')
      .get(hash(token));
    requireThat(
      k && (!k.expires || k.expires > Date.now()),
      401,
      'invalid_key',
    );
    requireThat(
      k.scope === 'owner' || allowed.includes(k.scope),
      403,
      'scope_denied',
    );
    return k;
  }
  function invite(token, phone) {
    requireThat(hash(token) === hash(root), 403, 'platform_only');
    requireThat(
      !phone || (typeof phone === 'string' && /^1[3-9][0-9]{9}$/.test(phone)),
    );
    const code = secret(),
      expires = Date.now() + 86400000;
    const digest = phone ? hash('phone:' + root + ':' + phone) : hash(code);
    db.prepare(
      'INSERT OR REPLACE INTO invites(digest,expires) VALUES(?,?)',
    ).run(digest, expires);
    return phone ? { approved: true, expires } : { invite: code, expires };
  }
  function approved(phone) {
    requireThat(typeof phone === 'string' && /^1[3-9][0-9]{9}$/.test(phone));
    const digest = hash('phone:' + root + ':' + phone);
    requireThat(
      db
        .prepare(
          'SELECT 1 FROM invites WHERE digest=? AND used=0 AND expires>?',
        )
        .get(digest, Date.now()),
      403,
      'not_approved',
    );
    return digest;
  }
  function create(name, code, verifiedPhone) {
    requireThat(
      typeof name === 'string' && name.trim().length > 0 && name.length <= 48,
    );
    const digest = verifiedPhone ? approved(verifiedPhone) : hash(code);
    return atomic(() => {
      const used = db
        .prepare(
          'UPDATE invites SET used=1 WHERE digest=? AND used=0 AND expires>?',
        )
        .run(digest, Date.now());
      requireThat(used.changes === 1, 403, 'invalid_invite');
      const id = randomUUID();
      db.prepare('INSERT INTO spaces VALUES(?,?)').run(id, name.trim());
      return issue(id, 'Owner', 'owner', 0);
    });
  }
  function latest(space, app) {
    const row = db
      .prepare(
        'SELECT metadata,file FROM releases WHERE space=? AND app=? ORDER BY versionCode DESC LIMIT 1',
      )
      .get(space, app);
    return row && { release: JSON.parse(row.metadata), file: row.file };
  }
  return {
    close: () => db.close(),
    members: membership(db, root, atomic, hash, auth, log),
    auth,
    invite,
    approved,
    create,
    latest,
    capacity,
    reserveSms(phone) {
      const digest = approved(phone);
      const now = Date.now();
      requireThat(
        db
          .prepare(
            'INSERT INTO sms_limits VALUES(?,?,0) ON CONFLICT(digest) DO UPDATE SET next=excluded.next,attempts=0 WHERE next<=?',
          )
          .run(digest, now + 60000, now).changes,
        429,
        'sms_cooldown',
      );
    },
    reserveVerify(phone) {
      const digest = approved(phone);
      requireThat(
        db
          .prepare(
            'UPDATE sms_limits SET attempts=attempts+1 WHERE digest=? AND attempts<5 AND next>?',
          )
          .run(digest, Date.now() - 240000).changes,
        429,
        'request_new_code',
      );
    },
    rotate(token) {
      const k = auth(token);
      return atomic(() => {
        const replacement = issue(k.space, 'Owner', 'owner', 0);
        db.prepare('DELETE FROM keys WHERE id=?').run(k.id);
        log(k, 'owner.rotated', replacement.id);
        return replacement;
      });
    },
    audit(token) {
      return db
        .prepare(
          'SELECT at,event,actor,subject FROM events WHERE space=? ORDER BY at DESC,rowid DESC LIMIT 100',
        )
        .all(auth(token).space);
    },
    key(token, { label, scope, days = 30 }) {
      const { space } = auth(token);
      requireThat(
        typeof label === 'string' &&
          label.trim() &&
          label.length <= 60 &&
          ['read', 'publish'].includes(scope) &&
          Number.isInteger(days) &&
          days >= 1 &&
          days <= 365,
      );
      return atomic(() => {
        const key = issue(space, label.trim(), scope, days);
        log(auth(token), 'key.issued', key.id);
        return key;
      });
    },
    keys(token) {
      return db
        .prepare(
          "SELECT id,label,scope,expires FROM keys WHERE space=? AND scope!='owner'",
        )
        .all(auth(token).space);
    },
    revoke(token, id) {
      const { space } = auth(token);
      atomic(() => {
        requireThat(
          db
            .prepare(
              "DELETE FROM keys WHERE id=? AND space=? AND scope!='owner'",
            )
            .run(id, space).changes,
          404,
          'not_found',
        );
        log(auth(token), 'key.revoked', id);
      });
    },
    catalog(space) {
      const apps = db
        .prepare(
          'SELECT app,max(versionCode) FROM releases WHERE space=? GROUP BY app ORDER BY app',
        )
        .all(space);
      return {
        space,
        name: db.prepare('SELECT name FROM spaces WHERE id=?').get(space).name,
        apps: apps.map(({ app }) => ({
          id: app,
          release: latest(space, app).release,
        })),
      };
    },
    publish(token, r, file) {
      const { space } = auth(token, 'publish');
      atomic(() => {
        capacity(space, r.bytes);
        log(
          auth(token, 'publish'),
          'app.published',
          r.app + '@' + r.versionCode,
        );
        const old = latest(space, r.app)?.release;
        requireThat(
          !old ||
            (old.versionCode < r.versionCode &&
              old.package === r.package &&
              old.certSha256 === r.certSha256),
          409,
          'version_or_identity_conflict',
        );
        db.prepare('INSERT INTO releases VALUES(?,?,?,?,?)').run(
          space,
          r.app,
          r.versionCode,
          JSON.stringify(r),
          file,
        );
      });
    },
  };
}
