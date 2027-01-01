import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const OUT_DIR = path.resolve(process.argv[2] || path.join(DATA_DIR, 'backups'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

fs.mkdirSync(OUT_DIR, { recursive: true });

let count = 0;
for (const file of ['net-kitchen.sqlite', 'net-kitchen-saas.sqlite']) {
  const src = path.join(DATA_DIR, file);
  if (!fs.existsSync(src)) continue;
  const dest = path.join(OUT_DIR, `${stamp}-${file}`);
  const db = new DatabaseSync(src);
  // Use SQLite VACUUM INTO for a consistent hot backup safe under WAL mode
  const escapedDest = dest.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedDest}'`);
  db.close();

  // Verify integrity of backup copy
  const checkDb = new DatabaseSync(dest, { readOnly: true });
  const integrity = checkDb.prepare('PRAGMA integrity_check').get();
  checkDb.close();
  if (integrity?.integrity_check !== 'ok') {
    throw new Error(`Backup integrity check failed for ${dest}: ${JSON.stringify(integrity)}`);
  }
  console.log(`✓ Backed up & verified: ${dest}`);
  count++;
}

if (count === 0) {
  console.log(`No SQLite database files found in ${DATA_DIR}. Nothing to back up.`);
}
