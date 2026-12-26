// سيليكون فلو (SiliconFlow) على MiniMax-H3: توليد مشهد من وصف، ٥ لـ ١٥ ثانية،
// 480p أو 768p، وبياخد صورة كأول/آخر فريم.
// مهم: استخدام شخصي بس. شروطهم (بند 3.4(p)) بتمنع الاستخدام التجاري، فأي فيديو
// من هنا مينفعش ينشر أو يتحقق منه ربح. الحد ده مكتوب في وصف الأداة كمان.
import { config } from '../config.js';
import { logger } from '../logger.js';

const DONE = 'Succeed';
const FAILED = 'Failed';

export function ready() {
  return Boolean(config.video.siliconflowKey);
}

async function call(path, body) {
  const url = `${config.video.siliconflowBaseUrl}${path}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.video.siliconflowKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }
  if (!res.ok) {
    throw new Error(`سيليكون فلو ${res.status}: ${data.message || raw.slice(0, 300)}`);
  }
  return data;
}

export async function make({ prompt, seconds = 5, imageUrl = null }) {
  const duration = Math.min(Math.max(Number(seconds) || 5, 5), 15);
  const payload = {
    model: 'MiniMaxAI/MiniMax-H3',
    prompt: String(prompt).slice(0, 2000),
    duration,
    resolution: '768p',
    ratio: '16:9',
  };
  if (imageUrl) payload.images = [{ url: imageUrl, role: 'first_frame' }];

  const submit = await call('/video/submit', payload);
  const requestId = submit.requestId;
  if (!requestId) throw new Error('سيليكون فلو مارجّعش requestId');

  const deadline = Date.now() + config.video.waitSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, config.video.pollMs));
    const job = await call('/video/status', { requestId });
    if (job.status === DONE) {
      const url = job.results?.videos?.[0]?.url;
      if (!url) throw new Error('سيليكون فلو خلّص من غير لينك فيديو');
      return {
        provider: 'siliconflow',
        url,
        seconds: duration,
        resolution: '768p',
        request_id: requestId,
        commercial_use: false,
      };
    }
    if (job.status === FAILED) {
      throw new Error(`سيليكون فلو فشل: ${job.reason || 'من غير تفاصيل'}`);
    }
  }

  logger.warn('siliconflow task still rendering', { source: 'video.siliconflow', request_id: requestId });
  throw new Error(
    `سيليكون فلو لسه بيرندر (رقم الطلب ${requestId}). قولي "النتيجة" بعد دقيقة وأنا أشوفها.`,
  );
}

export async function status(requestId) {
  const job = await call('/video/status', { requestId });
  return {
    provider: 'siliconflow',
    status: job.status,
    url: job.results?.videos?.[0]?.url || null,
    request_id: requestId,
    commercial_use: false,
  };
}
