// الفيديو: مزوّدان مجانيان، وكل واحد ليه استخدامه.
// فابلن = مشهد حقيقي من وصف مكتوب (٥ ثواني، 480p، رصيد دولار مجاني).
// JSON2Video = تركيب مشاهد من نص/صور لحد ٦٠ ثانية (٦٠٠ ثانية مجانية، فيها علامة مائية).
// الاختيار بيفضل للموديل، ولو محددش بناخد فابلن لأنه اللي بيعمل مشهد من خيال.
import { config } from '../config.js';
import * as fablun from './fablun.js';
import * as json2video from './json2video.js';
import * as siliconflow from './siliconflow.js';

const providers = { fablun, json2video, siliconflow };

export function configuredProviders() {
  return Object.keys(providers).filter((name) => providers[name].ready());
}

// فابلن الأول لأنه اللي بيعمل مشهد من وصف ومسموح ينشر.
// سيليكون فلو آخر واحد لأنه استخدام شخصي بس (شروطهم بتمنع التجاري).
export function defaultProvider() {
  if (fablun.ready()) return 'fablun';
  if (json2video.ready()) return 'json2video';
  if (siliconflow.ready()) return 'siliconflow';
  return null;
}

export async function makeVideo({ provider, prompt, seconds, imageUrl = null }) {
  const name = provider || defaultProvider();
  if (!name) {
    throw new Error('مفيش مفتاح فيديو متظبط (RF_FABLUN_API_KEY أو RF_JSON2VIDEO_API_KEY أو RF_SILICONFLOW_API_KEY).');
  }
  const impl = providers[name];
  if (!impl) throw new Error(`مزوّد فيديو غير معروف: ${name}`);
  if (!impl.ready()) throw new Error(`مفتاح ${name} مش متظبط على السيرفر.`);
  return impl.make({ prompt, seconds, imageUrl });
}

export async function videoStatus({ provider, id }) {
  const name = provider || defaultProvider();
  const impl = providers[name];
  if (!impl?.status) throw new Error(`مفيش متابعة للمزوّد ${name}`);
  return impl.status(id);
}

export function videoLimits() {
  return {
    fablun: fablun.ready() ? { max_seconds: 12, resolutions: ['480p'], free_credit: 'دولار ≈ ٨ مقاطع ٥ ثواني' } : null,
    json2video: json2video.ready() ? { max_seconds: 60, resolutions: ['full-hd'], free_quota: '٦٠٠ ثانية، فيها علامة مائية' } : null,
    siliconflow: siliconflow.ready()
      ? { max_seconds: 15, resolutions: ['480p', '768p'], free_quota: 'رصيد مجاني', commercial_use: false }
      : null,
    wait_seconds: config.video.waitSeconds,
  };
}
