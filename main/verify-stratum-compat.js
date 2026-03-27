const shouldDebug = process.argv.includes('--debug');
if (shouldDebug) {
  process.env.STRATUM_COMPAT_DEBUG = '1';
}

const compat = require('./stratum-overlay-compat');

const positionalArgs = process.argv.slice(2).filter((arg) => arg !== '--debug');
const targetName = positionalArgs[0] || 'Notepad';
const durationMs = Number(positionalArgs[1] || 7000);
const events = [];

compat.setOverlayHwnd(0);
compat.startTracking([{ name: targetName, mode: 'contains' }], (event) => {
  const stamped = {
    ...event,
    at: Date.now(),
  };
  events.push(stamped);
  console.log(JSON.stringify(stamped));
});

setTimeout(() => {
  process.stdout.write(`SUMMARY ${JSON.stringify({
    total: events.length,
    types: [...new Set(events.map((event) => event.eventType))],
  })}\n`);
  process.exit(0);
}, durationMs);
