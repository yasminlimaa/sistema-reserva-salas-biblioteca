import { createWorkerLifecycle } from '../../../worker-lifecycle.mjs';
const lifecycle = createWorkerLifecycle();
if (process.env.SYNTHETIC_MODE === 'init') await lifecycle.stopped;
else {
  lifecycle.ready();
  await lifecycle.stopped;
}
if (process.env.SYNTHETIC_MODE === 'hang') await new Promise(() => { setInterval(() => {}, 1000); });
lifecycle.complete(process.env.SYNTHETIC_MODE !== 'fail');
if (process.env.SYNTHETIC_MODE === 'fail') process.exitCode = 1;
