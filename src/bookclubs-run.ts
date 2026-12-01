import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { http, USER_AGENT } from './http.ts';
import { scanMklj } from './adapters/mklj.ts';
import { buildBookClubs, changeLine, mergeBookClubs, pushFor, sameBookClubs, scanLooksBroken, type BookClubChange, type BookClubsFile } from './bookclubs.ts';
import { ljubljanaToday } from './rules.ts';
import { rules } from './relevance.ts';
import { sendNtfy } from './ntfy.ts';

/**
 * Hourly book-club check (bookclubs.yml, UPDATES-5 §1): scans only MKLJ book clubs (today … +120
 * days, every detail page re-read each run), merges the result with the previous
 * data/bookclubs.json (firstSeenAt, bookKey, bookAnnouncedAt), drops past and vanished meetings,
 * and writes the file only when a meeting changed. The changes worth a push (new meetings, new or
 * changed books) go to .cache/bookclub-changes.json; the workflow sends that one push only after a
 * successful commit, so a failed push never notifies twice.
 *
 *   npm run bookclubs                     scan, merge, write data/bookclubs.json (if changed) and the change list
 *   npm run bookclubs -- --previous F --out G --dry-run
 *                                         merge against another previous file, write G, print the push, send nothing
 *   npm run bookclubs:notify              send the one push for this run (needs NTFY_TOPIC); --dry-run prints it
 *   npm run bookclubs:stamp               set bookclubsCheckedAt in data/meta.json
 *   npm run bookclubs:test-notify         push one test notification
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(ROOT, 'data', 'bookclubs.json');
const META = join(ROOT, 'data', 'meta.json');
const CHANGES = join(ROOT, '.cache', 'bookclub-changes.json');
/** More than this many changes at once means a parser change, not news: one short summary instead. */
const MAX_CHANGES = 15;

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
const flag = (name: string) => process.argv.includes(name);
const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};

async function scan() {
  const dryRun = flag('--dry-run');
  const previousPath = option('--previous') ? resolve(option('--previous')!) : FILE;
  const outPath = option('--out') ? resolve(option('--out')!) : dryRun ? null : FILE;
  const now = new Date();
  const today = ljubljanaToday(now);
  console.log(`naio-events book clubs · ${today} → +${rules.horizonDays.bookClubs} days · ${USER_AGENT}${dryRun ? ' · dry run' : ''}`);
  const previousFile = await readJson<BookClubsFile>(previousPath);
  const previous = previousFile?.bookClubs ?? [];
  const result = await scanMklj(http, { from: today, eventsTo: today, bookClubsOnly: true });
  const scraped = buildBookClubs(result.bookClubs, previous, now.toISOString(), today);
  const { bookClubs, changes } = mergeBookClubs(scraped, previous, now);
  const unread = scraped.filter((s) => !s.detailRead).length;
  console.log(`scanned ${result.days.length} days (${result.failedDays} failed), ${result.detailPages} detail pages (${unread} book-club pages unread), ${bookClubs.length} meetings`);
  for (const b of bookClubs) console.log(`  ${b.date} ${b.time ?? '--:--'} ${b.groupName} · ${b.bookTitle ?? '(book not announced)'} [${b.bookConfidence}] · ${b.library}`);

  // Keep the last good file when the scan looks broken. Since meetings missing from the scrape are
  // removed and come back as "new" (with a push), a partial scan must never be published:
  // every day failed, all meetings vanished, or fewer than half are left (list pages failed, or the
  // site answered with an error page) — a real programme does not halve within an hour.
  const upcomingBefore = previous.filter((b) => b.date >= today).length;
  const broken = scanLooksBroken(result.days.length, result.failedDays, bookClubs.length, upcomingBefore);
  if (broken) {
    console.error(`Scan looks broken (${broken}; ${result.days.length} days read, ${result.failedDays} failed, ${bookClubs.length} meetings vs ${upcomingBefore} before${result.lastError ? `, last error: ${result.lastError}` : ''}); data/bookclubs.json kept.`);
    process.exitCode = 1;
    return;
  }
  // The very first file records what exists; nothing is announced.
  const fresh = previousFile ? changes : [];
  if (!previousFile) console.log('First run: every meeting is recorded as seen, nothing is notified.');
  const unchanged =
    previousFile && previousFile.version === 2 && sameBookClubs(previousFile.bookClubs, bookClubs) && previousFile.rulesVersion === rules.version;
  if (unchanged) console.log('book clubs unchanged (not written)');
  else if (outPath) {
    const file: BookClubsFile = { version: 2, generatedAt: now.toISOString(), rulesVersion: rules.version, timeZone: 'Europe/Ljubljana', bookClubs };
    await writeFile(outPath, JSON.stringify(file, null, 2) + '\n');
    console.log(`wrote ${outPath}`);
  }
  console.log(`${fresh.length} change(s): ${fresh.filter((c) => c.kind === 'new').length} new meeting(s), ${fresh.filter((c) => c.kind === 'book').length} new or changed book(s)`);
  for (const c of fresh) console.log(`  ${changeLine(c)}`);
  if (dryRun) {
    const push = pushFor(fresh);
    console.log(push ? `\n[dry run] push that would be sent:\n${push.title}\n${push.message}\n→ ${push.click}` : '\n[dry run] no push (nothing changed)');
    return;
  }
  await mkdir(dirname(CHANGES), { recursive: true });
  await writeFile(CHANGES, JSON.stringify(fresh, null, 2) + '\n');
}

async function notify() {
  const changes = (await readJson<BookClubChange[]>(CHANGES)) ?? [];
  const push =
    changes.length > MAX_CHANGES
      ? { title: `Bralni klubi: ${changes.length} sprememb`, message: 'Odpri NAIO → Ljubljana → Book clubs.', click: 'https://www.mklj.si/dogodki/' }
      : pushFor(changes);
  if (!push) return console.log('No book-club changes: no push.');
  if (flag('--dry-run')) return console.log(`[dry run] ${push.title}\n${push.message}\n→ ${push.click}`);
  console.log(`push: ${push.title} → ${await sendNtfy(push)}`);
}

/** data/meta.json → bookclubsCheckedAt = now, on every run (the app shows when book clubs were last checked). */
async function stamp() {
  const meta = (await readJson<Record<string, unknown>>(META)) ?? {};
  meta.bookclubsCheckedAt = new Date().toISOString();
  await writeFile(META, JSON.stringify(meta, null, 2) + '\n');
  console.log(`data/meta.json: bookclubsCheckedAt = ${meta.bookclubsCheckedAt}`);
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
const commands: Record<string, () => Promise<unknown>> = { scan, notify, stamp, 'test-notify': testNotify };
(commands[command] ?? scan)().catch((error) => {
  console.error(error);
  process.exit(1);
});
