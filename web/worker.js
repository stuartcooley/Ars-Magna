/* worker.js -- runs the anagram engine off the page's main thread so the phone stays responsive. */
importScripts('engine.js', 'data.js');

let core = null;

async function init() {
  core = await ArsData.loadCore();
  postMessage({ type: 'ready' });
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type !== 'run') return;
  try {
    const res = await ArsEngine.analyze(core.model, core.common, ArsData.loadRich, core.slang, m.opts,
      (msg) => postMessage({ type: 'progress', id: m.id, msg }));
    postMessage({ type: 'done', id: m.id, res });
  } catch (err) {
    postMessage({ type: 'error', id: m.id, msg: String(err && err.message || err) });
  }
};

init().catch((err) => postMessage({ type: 'fatal', msg: String(err && err.message || err) }));
