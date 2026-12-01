/**
 * Push notifications through ntfy (https://ntfy.sh): no server or account needed. The topic name is
 * the only secret (GitHub secret NTFY_TOPIC, a long random string); anyone who knows it can read and
 * send messages, so it is never printed or committed. NTFY_SERVER overrides https://ntfy.sh.
 * JSON publishing is used because HTTP headers cannot carry č, š, ž.
 */
/** `tags`: ntfy emoji tags (default 📚 "books"; the run alerts use ⚠️ "warning"). */
export type Push = { title: string; message: string; click?: string; tags?: string[] };

export async function sendNtfy(push: Push, env = process.env): Promise<string> {
  const topic = env.NTFY_TOPIC?.trim();
  if (!topic) {
    console.warn('NTFY_TOPIC is not set: notification skipped.');
    return 'skipped (no NTFY_TOPIC)';
  }
  const server = (env.NTFY_SERVER ?? 'https://ntfy.sh').replace(/\/$/, '');
  const response = await fetch(server, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: push.title, message: push.message, tags: push.tags ?? ['books'], ...(push.click ? { click: push.click } : null) }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`ntfy answered HTTP ${response.status}: ${body.slice(0, 200)}`);
  // The answer echoes the topic; print only the message id and time.
  const { id, time } = JSON.parse(body) as { id?: string; time?: number };
  return `HTTP ${response.status} · message ${id} · ${time ? new Date(time * 1000).toISOString() : ''}`;
}
