import type { Http } from './types.ts';

const repository = process.env.GITHUB_REPOSITORY;
export const USER_AGENT = `naio-events/1.0 (personal, non-commercial event digest${repository ? `; +https://github.com/${repository}` : ''})`;
const DEFAULT_DELAY_MS = 1500;
const TIMEOUT_MS = 25_000;

type Rules = { allow: string[]; disallow: string[]; delayMs: number };
const robotsCache = new Map<string, Promise<Rules>>();
const lastRequest = new Map<string, number>();

/** Minimal robots.txt reader: the group for our agent token, otherwise `*`. */
export function parseRobots(text: string, agent = 'naio-events'): Rules {
  const groups: { agents: string[]; lines: [string, string][] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], lines: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      current?.lines.push([key, value]);
    }
  }
  const pick =
    groups.find((g) => g.agents.some((a) => a !== '*' && agent.toLowerCase().includes(a))) ??
    groups.find((g) => g.agents.includes('*'));
  const rules: Rules = { allow: [], disallow: [], delayMs: DEFAULT_DELAY_MS };
  for (const [key, value] of pick?.lines ?? []) {
    if (key === 'allow' && value) rules.allow.push(value);
    if (key === 'disallow' && value) rules.disallow.push(value);
    if (key === 'crawl-delay' && Number(value) > 0)
      rules.delayMs = Math.max(DEFAULT_DELAY_MS, Math.min(Number(value), 30) * 1000);
  }
  return rules;
}

const toRegex = (pattern: string) =>
  new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
/** Longest matching rule wins; Allow wins ties. */
export function allowed(rules: Rules, path: string) {
  const best = (list: string[]) =>
    Math.max(-1, ...list.filter((p) => toRegex(p).test(path)).map((p) => p.length));
  const allow = best(rules.allow);
  const disallow = best(rules.disallow);
  return disallow < 0 || allow >= disallow;
}

async function rulesFor(origin: string): Promise<Rules> {
  let cached = robotsCache.get(origin);
  if (!cached) {
    cached = fetch(`${origin}/robots.txt`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
      .then(async (r) => (r.ok ? parseRobots(await r.text()) : parseRobots('')))
      .catch(() => parseRobots(''));
    robotsCache.set(origin, cached);
  }
  return cached;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const hostQueue = new Map<string, Promise<unknown>>();
/** Runs requests to one host strictly one after another, so the delay holds even when sources run in parallel. */
function queued<T>(host: string, work: () => Promise<T>): Promise<T> {
  const next = (hostQueue.get(host) ?? Promise.resolve()).catch(() => undefined).then(work);
  hostQueue.set(host, next);
  return next;
}

async function get(url: string, accept: string): Promise<Response> {
  const target = new URL(url);
  const rules = await rulesFor(target.origin);
  if (!allowed(rules, target.pathname + target.search)) throw new Error(`robots.txt disallows ${url}`);
  return queued(target.host, async () => {
    const wait = (lastRequest.get(target.host) ?? 0) + rules.delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest.set(target.host, Date.now());
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Language': 'sl,en;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response;
  });
}

export const http: Http = {
  text: async (url) => (await get(url, 'text/html,application/xhtml+xml')).text(),
  json: async <T>(url: string) => (await (await get(url, 'application/json')).json()) as T,
};

/** Wraps a client so each source can report how many pages it fetched. */
export function counting(client: Http): Http & { pages(): number } {
  let pages = 0;
  return {
    text: (url) => {
      pages += 1;
      return client.text(url);
    },
    json: <T>(url: string) => {
      pages += 1;
      return client.json<T>(url);
    },
    pages: () => pages,
  };
}
