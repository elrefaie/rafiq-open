// كل راوتس الخدمة في مكان واحد. إضافة واجهة الويب أو الـ API بعدين = ملف راوت جديد هنا.
import { adminRoutes } from './admin.js';
import { healthRoutes } from './health.js';
import { meetingRoutes } from './meetings.js';
import { monjazRoutes } from './monjaz.js';
import { telegramRoutes } from './telegram.js';
import { webRoutes } from './web.js';
import { boardRoutes } from './board.js';

export const routes = [...healthRoutes, ...telegramRoutes, ...adminRoutes, ...webRoutes, ...meetingRoutes, ...monjazRoutes, ...boardRoutes];
