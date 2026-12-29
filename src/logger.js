// A JSON log on stdout (shown as it is by the host) plus errors saved in the error_log table.
let errorSink = null;

export function setErrorSink(fn) {
  errorSink = fn;
}

function write(level, msg, extra) {
  let line;
  try {
    line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(extra || {}) });
  } catch {
    line = JSON.stringify({ ts: new Date().toISOString(), level, msg: String(msg) });
  }
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (msg, extra) => write('debug', msg, extra),
  info: (msg, extra) => write('info', msg, extra),
  warn: (msg, extra) => write('warn', msg, extra),
  error(msg, err, context = {}) {
    const error =
      err instanceof Error ? err : new Error(typeof err === 'string' ? err : String(err));
    write('error', msg, { error: error.message, stack: error.stack, ...context });
    if (errorSink) {
      Promise.resolve()
        .then(() =>
          errorSink({
            source: context.source || msg,
            message: error.message,
            stack: error.stack,
            context,
            userId: context.user_id || null,
          }),
        )
        .catch((e) => write('warn', 'failed to persist error', { error: String(e) }));
    }
  },
};
