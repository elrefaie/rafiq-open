// All the service's routes in one place. Adding the web app or the API later means a new route file here.
import { adminRoutes } from './admin.js';
import { healthRoutes } from './health.js';
import { meetingRoutes } from './meetings.js';
import { monjazRoutes } from './monjaz.js';
import { telegramRoutes } from './telegram.js';
import { webRoutes } from './web.js';
import { boardRoutes } from './board.js';

export const routes = [...healthRoutes, ...telegramRoutes, ...adminRoutes, ...webRoutes, ...meetingRoutes, ...monjazRoutes, ...boardRoutes];
