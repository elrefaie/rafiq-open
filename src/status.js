// The /status command: a quick picture of service and provider health. The numbers are estimates
// because they come from the service settings and the providers' own external quota, not from
// measuring every request.
import { config } from './config.js';
import { healthSnapshot } from './db.js';
import { activeProviders, chainFor } from './llm/index.js';
import { configuredProviders } from './video/index.js';

export async function buildStatus() {
  const providers = activeProviders();
  const snapshot = await healthSnapshot().catch(() => null);
  const counts = snapshot?.counts || {};

  const lines = [
    '📊 Rafiq status',
    '',
    `Providers configured: ${providers.length ? providers.join(', ') : 'none'}`,
    `Code: ${chainFor('code').join(' -> ') || '-'}`,
    `Chat: ${chainFor('chat').join(' -> ') || '-'}`,
    `Media: ${chainFor('vision').join(' -> ') || '-'}`,
    `Video: ${configuredProviders().join(', ') || 'none'}`,
    `Search: ${config.search.tavilyKey ? 'Tavily' : 'none'}`,
    '',
    `Database: ${snapshot?.db_ok ? 'ok' : 'unavailable'} (${snapshot?.latency_ms ?? '-'}ms)`,
    `Users: ${counts.users ?? '-'} · Messages: ${counts.messages ?? '-'}`,
    `Notes: ${counts.notes ?? '-'} · Pending reminders: ${counts.pending_reminders ?? '-'}`,
    `Freelance projects recorded: ${counts.job_posts ?? '-'} · Errors in 24h: ${counts.errors_24h ?? '-'}`,
    '',
    'These numbers are estimates: the free quotas belong to the providers, and what is measured here is our own usage.',
  ];
  return lines.join('\n');
}
