// Synthetic, host-side persistence spike. NOT a protected storage service.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const marker = Buffer.from('SYNTHETIC:');

export function openRevisionStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS revisions (
      workspace TEXT NOT NULL, revision TEXT NOT NULL, parent TEXT,
      operation TEXT NOT NULL, digest TEXT NOT NULL, payload BLOB NOT NULL,
      PRIMARY KEY(workspace, revision), UNIQUE(workspace, operation),
      FOREIGN KEY(workspace, parent) REFERENCES revisions(workspace, revision)
    );
    CREATE TABLE IF NOT EXISTS heads (
      workspace TEXT PRIMARY KEY, revision TEXT NOT NULL,
      FOREIGN KEY(workspace, revision) REFERENCES revisions(workspace, revision)
    );`);
  const getHead = db.prepare('SELECT revision FROM heads WHERE workspace=?');
  const getRevision = db.prepare('SELECT * FROM revisions WHERE workspace=? AND revision=?');
  const getOperation = db.prepare('SELECT * FROM revisions WHERE workspace=? AND operation=?');
  const insert = db.prepare('INSERT INTO revisions VALUES (?, ?, ?, ?, ?, ?)');
  const setHead = db.prepare('INSERT INTO heads VALUES (?, ?) ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision');
  const describe = row => ({ revision: row.revision, parent: row.parent, digest: row.digest });
  const verify = row => {
    const bytes = Buffer.from(row.payload);
    if (digest(bytes) !== row.digest) throw new Error('corrupt revision');
    return bytes;
  };
  const requireId = value => { if (!validId(value)) throw new Error('invalid identifier'); };
  return Object.freeze({
    capabilities: Object.freeze({ persistence: true, syntheticOnly: true, encryption: false, authentication: false, remote: false }),
    head(workspace) {
      requireId(workspace);
      return getHead.get(workspace)?.revision ?? null;
    },
    read(workspace, revision) {
      requireId(workspace); requireId(revision);
      const row = getRevision.get(workspace, revision);
      if (!row) throw new Error('revision unavailable');
      return { ...describe(row), payload: verify(row) };
    },
    commit(workspace, base, operation, payload) {
      requireId(workspace); requireId(operation);
      if (base !== null) requireId(base);
      if (!(payload instanceof Uint8Array) || payload.byteLength > 16 * 1024 * 1024) throw new Error('invalid fixture');
      const bytes = Buffer.from(payload);
      if (!bytes.subarray(0, marker.length).equals(marker)) throw new Error('synthetic fixtures only');
      const hash = digest(bytes);
      db.exec('BEGIN IMMEDIATE');
      try {
        const previous = getOperation.get(workspace, operation);
        if (previous) {
          if (previous.parent !== base || previous.digest !== hash || !verify(previous).equals(bytes)) throw new Error('operation conflict');
          db.exec('COMMIT');
          return describe(previous);
        }
        const current = getHead.get(workspace)?.revision ?? null;
        if (current !== base) throw new Error('revision conflict');
        const revision = randomUUID();
        insert.run(workspace, revision, base, operation, hash, bytes);
        setHead.run(workspace, revision);
        db.exec('COMMIT');
        return { revision, parent: base, digest: hash };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() { db.close(); },
  });
}
