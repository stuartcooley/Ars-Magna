/* data.js -- loads the dictionary, language model and slang list (used by worker.js and, as a
   fallback, directly by the page). */
(function (root) {
  'use strict';

  async function bytes(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Could not load ' + url + ' (' + r.status + ')');
    return new Uint8Array(await r.arrayBuffer());
  }

  /* Text file that may or may not be gzip-compressed (a server may decompress it for us). */
  async function text(url) {
    let b = await bytes(url);
    if (b[0] === 0x48 && b[1] === 0x34 && b[2] === 0x73 && b[3] === 0x49) { // base64 of a gzip file ("H4sI")
      const bin = atob(new TextDecoder().decode(b));
      b = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    }
    if (b[0] === 0x1f && b[1] === 0x8b) {
      const ds = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
      return await new Response(ds).text();
    }
    return new TextDecoder().decode(b);
  }

  async function loadCore() {
    const [m, c, s] = await Promise.all([text('model.b64.txt'), text('common.txt'), text('slang.json')]);
    const model = new root.ArsEngine.Model(JSON.parse(m));
    const common = c.split(/\s+/).map((w) => w.trim().toLowerCase()).filter((w) => /^[a-z]+$/.test(w));
    const slang = new Map(JSON.parse(s).map((e) => [e.w, e]));
    return { model, common, slang };
  }

  let richCache = null;
  async function loadRich() {
    if (!richCache) richCache = (await text('words.b64.txt')).split('\n');
    return richCache;
  }

  root.ArsData = { loadCore, loadRich };
})(typeof self !== 'undefined' ? self : this);
