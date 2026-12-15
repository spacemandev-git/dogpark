// Makes a new server's firehose numbers continue above where an earlier server at the same
// hostname stopped. Run once on a new, empty PDS or group host that replaces another, before
// anyone signs up or starts a group.
//
//   node seq-floor.mjs <number> pds    [--data /pds]    the PDS: sequencer.sqlite, table repo_seq
//   node seq-floor.mjs <number> groups [--data /data]   the group host: host.sqlite, table event
//
// Relays remember, per hostname, the last sequence number they read from its firehose
// (com.atproto.sync.getHostStatus on bsky.network, 2026-12-15: 317 for pds.dogpark.space, 98 for
// groups.dogpark.space). A new server counts from 1, and asked for events after the old cursor it
// answers FutureCursor until it has caught up, so the relay would miss the first accounts, posts
// and groups. Raising the floor of the table's AUTOINCREMENT (sqlite_sequence) makes the next
// event <number> + 1, and the relay's old cursor is then simply in the past. Safe while the server
// runs: SQLite reads the floor at each insert. Never lowers it.
//
// The same file is in infra/pds and infra/groups (each image builds from its own directory).
// Uses node:sqlite, which both images' Node ships.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const SERVERS = {
  pds: { file: 'sequencer.sqlite', table: 'repo_seq', dir: process.env.PDS_DATA_DIRECTORY || '/pds' },
  groups: { file: 'host.sqlite', table: 'event', dir: process.env.DATA_DIR || '/data' },
};

const floor = Number(process.argv[2]);
const server = SERVERS[process.argv[3]];
const at = process.argv.indexOf('--data');
if (!Number.isSafeInteger(floor) || floor < 1 || !server) {
  console.error('usage: node seq-floor.mjs <number> pds|groups [--data <dir>]');
  process.exit(2);
}
const dir = at > 0 ? process.argv[at + 1] : server.dir;
const db = new DatabaseSync(join(dir, server.file));
db.exec('PRAGMA busy_timeout = 5000');
if (!db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', server.table)) {
  console.error(`${join(dir, server.file)} has no ${server.table} table yet: start the server once first.`);
  process.exit(1);
}
db.exec('BEGIN IMMEDIATE');
db.prepare('INSERT INTO sqlite_sequence (name, seq) SELECT ?, 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ?)').run(server.table, server.table);
db.prepare('UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = ?').run(floor, server.table);
db.exec('COMMIT');
const { seq } = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(server.table);
console.log(JSON.stringify({ table: server.table, floor: seq, next: seq + 1 }));
