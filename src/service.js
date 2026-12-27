// The single service layer for replies. Any new channel (Telegram now, the web app and the API later)
// calls this function only, so no logic is repeated per channel.
// media is optional: attachment parts (image/PDF/file) sent to the model with the message.
import { runAgent } from './agent.js';

// Web and Telegram share a thread. Within this worker, finish each turn
// before saving the next one; unrelated accounts can still run in parallel.
const turns = new Map();

export async function reply({ user, text, media = null, channel = 'telegram', quoted = null }) {
  const account = String(user.id);
  const previous = turns.get(account) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => runAgent({ user, text, media, channel, quoted }));
  turns.set(account, current);
  try {
    return await current;
  } finally {
    if (turns.get(account) === current) turns.delete(account);
  }
}
