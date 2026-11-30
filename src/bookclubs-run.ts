import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { http, USER_AGENT } from './http.ts';
import { scanMklj } from './adapters/mklj.ts';
import { buildBookClubs, newMeetings, notificationFor, type BookClub, type BookClubsFile } from './bookclubs.ts';
import { ljubljanaToday } from './rules.ts';
import { rules } from './relevance.ts';
import { sendNtfy } from './ntfy.ts';

/**
 * Hourly book-club check (bookclubs.yml, UPDATES-2 §2.3): scans only MKLJ day pages for book
 * clubs (today … +120 days), rebuilds data/bookclubs.json (keeping firstSeenAt), and lists the
 * meetings that are new since the last committed file in .cache/new-bookclubs.json. The workflow
 * commits data/bookclubs.json, and only after a successful push sends the notifications
 * (`npm run bookclubs:notify`), so a failed push never notifies twice.
 *
 *   npm run bookclubs              scan, write data/bookclubs.json and .cache/new-bookclubs.json
 *   npm run bookclubs:notify       push one ntfy notification per new meeting (needs NTFY_TOPIC)
 *   npm run bookclubs:test-notify  push one test notification
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(ROOT, 'data', 'bookclubs.json');
const NEW = join(ROOT, '.cache', 'new-bookclubs.json');
/** More than this many "new" meetings at once means a parser change, not news: skip the pushes. */
const MAX_NOTIFICATIONS = 10;

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function scan() {
  const today = ljubljanaToday();
  console.log(`naio-events book clubs · ${today} → +${rules.horizonDays.bookClubs} days · ${USER_AGENT}`);
  const previousFile = await readJson<BookClubsFile>(FILE);
  const previous = previousFile?.bookClubs ?? [];
  const result = await scanMklj(http, { from: today, eventsTo: today, bookClubsOnly: true });
  const now = new Date().toISOString();
  const bookClubs = buildBookClubs(result.bookClubs, previous, now, today);
  console.log(`scanned ${result.days.length} days (${result.failedDays} failed), ${result.detailPages} detail pages, ${bookClubs.length} meetings`);
  for (const b of bookClubs) console.log(`  ${b.date} ${b.time ?? '--:--'} ${b.groupName} · ${b.bookTitle ?? '(book not announced)'} [${b.bookConfidence}] · ${b.library}`);

  // Keep the last good file when the scan looks broken (every day failed, or all meetings vanished at once).
  const upcomingBefore = previous.filter((b) => b.date >= today).length;
  if (!result.days.length || (bookClubs.length === 0 && upcomingBefore >= 3)) {
    console.error(`Scan looks broken (${result.days.length} days read, ${bookClubs.length} meetings vs ${upcomingBefore} before); data/bookclubs.json kept.`);
    process.exitCode = 1;
    return;
  }
  const fresh = previousFile ? newMeetings(previous, bookClubs) : [];
  if (!previousFile) console.log('First run: every meeting is recorded as seen, nothing is notified.');
  const unchanged = previousFile && JSON.stringify(previousFile.bookClubs) === JSON.stringify(bookClubs) && previousFile.rulesVersion === rules.version;
  if (!unchanged) {
    const file: BookClubsFile = { version: 1, generatedAt: now, rulesVersion: rules.version, timeZone: 'Europe/Ljubljana', bookClubs };
    await writeFile(FILE, JSON.stringify(file, null, 2) + '\n');
    console.log('wrote data/bookclubs.json');
  } else console.log('book clubs unchanged');
  await mkdir(dirname(NEW), { recursive: true });
  await writeFile(NEW, JSON.stringify(fresh, null, 2) + '\n');
  console.log(`${fresh.length} new meeting(s)`);
}

async function notify() {
  const fresh = (await readJson<BookClub[]>(NEW)) ?? [];
  if (!fresh.length) return console.log('No new book clubs to notify.');
  if (fresh.length > MAX_NOTIFICATIONS) {
    await sendNtfy({ title: `${fresh.length} new book club meetings`, message: 'Open NAIO → Ljubljana → Book clubs.', click: 'https://www.mklj.si/dogodki/' });
    return console.log(`${fresh.length} new meetings: sent one summary instead of ${fresh.length} pushes.`);
  }
  for (const b of fresh) {
    const response = await sendNtfy(notificationFor(b));
    console.log(`notified: ${b.groupName} ${b.date} → ${response}`);
  }
}

async function testNotify() {
  const response = await sendNtfy({
    title: 'NAIO test notification',
    message: 'Book-club alerts from naio-events reach this phone.',
    click: 'https://github.com/',
  });
  console.log(response);
}

const command = process.argv[2] ?? 'scan';
(command === 'notify' ? notify() : command === 'test-notify' ? testNotify() : scan()).catch((error) => {
  console.error(error);
  process.exit(1);
});
