// Video: three free providers, each with its own use.
// Fablun = a real scene from a written description (5 seconds, 480p, a free dollar of credit).
// JSON2Video = assembling scenes from text/images up to 60 seconds (600 free seconds, watermarked).
// The choice is left to the model, and if it does not pick, Fablun is used because it makes a scene from imagination.
import { config } from '../config.js';
import * as fablun from './fablun.js';
import * as json2video from './json2video.js';
import * as siliconflow from './siliconflow.js';

const providers = { fablun, json2video, siliconflow };

export function configuredProviders() {
  return Object.keys(providers).filter((name) => providers[name].ready());
}

// Fablun first because it makes a scene from a description and publishing is allowed.
// SiliconFlow last because it is personal use only (its terms exclude commercial use).
export function defaultProvider() {
  if (fablun.ready()) return 'fablun';
  if (json2video.ready()) return 'json2video';
  if (siliconflow.ready()) return 'siliconflow';
  return null;
}

export async function makeVideo({ provider, prompt, seconds, imageUrl = null }) {
  const name = provider || defaultProvider();
  if (!name) {
    throw new Error('No video key is configured (RF_FABLUN_API_KEY, RF_JSON2VIDEO_API_KEY or RF_SILICONFLOW_API_KEY).');
  }
  const impl = providers[name];
  if (!impl) throw new Error(`Unknown video provider: ${name}`);
  if (!impl.ready()) throw new Error(`The ${name} key is not configured on the server.`);
  return impl.make({ prompt, seconds, imageUrl });
}

export async function videoStatus({ provider, id }) {
  const name = provider || defaultProvider();
  const impl = providers[name];
  if (!impl?.status) throw new Error(`The provider ${name} has no status check`);
  return impl.status(id);
}

export function videoLimits() {
  return {
    fablun: fablun.ready() ? { max_seconds: 12, resolutions: ['480p'], free_credit: 'one dollar, about eight 5-second clips' } : null,
    json2video: json2video.ready() ? { max_seconds: 60, resolutions: ['full-hd'], free_quota: '600 seconds, watermarked' } : null,
    siliconflow: siliconflow.ready()
      ? { max_seconds: 15, resolutions: ['480p', '768p'], free_quota: 'free credit', commercial_use: false }
      : null,
    wait_seconds: config.video.waitSeconds,
  };
}
