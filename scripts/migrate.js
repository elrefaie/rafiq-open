// Creates the tables: npm run migrate
import { close, migrate } from '../src/db.js';
import { logger, setErrorSink } from '../src/logger.js';
import { saveError } from '../src/db.js';

setErrorSink(saveError);

try {
  await migrate();
  logger.info('migration finished');
} catch (err) {
  logger.error('migration failed', err, { source: 'scripts.migrate' });
  process.exitCode = 1;
} finally {
  await close();
}
