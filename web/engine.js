/* engine.js -- a JavaScript port of arsmagna.py + arsmagna3.py (complete-anagram solver,
   word ordering and ranking, punctuation pass, slang flags).
   Works in a browser worker (importScripts) and in Node (require). */
(function (root) {
  'use strict';

  const NTAGS = 13;
  const SHORT_OK = new Set('a i am an as at be by do go he if in is it me my no of oh on or so to up us we'.split(' '));
  const LEVELS = [
    { name: 'standard', minWord: 3, minCount: 15, maxWords: 4, rich: false },
    { name: 'relaxed', minWord: 2, minCount: 3, maxWords: 4, rich: false },
    { name: 'loose', minWord: 3, minCount: 0, maxWords: 5, rich: true },
  ];
  const TITLES = ['Mr', 'Mrs', 'Ms', 'Miss', 'Dr', 'Don', 'Lord', 'Lady', 'Sir', 'AG', 'Jr', 'Sr', 'II'];
  /* titles are words made from the name's own letters: lower-case key -> [display, position] */
  const TITLE_INFO = new Map([
    ['mr', ['Mr.', 'pre']], ['mrs', ['Mrs.', 'pre']], ['ms', ['Ms.', 'pre']], ['miss', ['Miss', 'pre']],
    ['dr', ['Dr.', 'pre']], ['don', ['Don', 'pre']], ['lord', ['Lord', 'pre']], ['lady', ['Lady', 'pre']],
    ['sir', ['Sir', 'pre']], ['ag', ['AG', 'pre']], ['jr', ['Jr.', 'post']], ['sr', ['Sr.', 'post']],
    ['ii', ['II', 'post']],
  ]);
  const FUNCTION = new Set(['DET', 'PREP', 'CONJ', 'TO', 'AUX', 'PRON']);
  const cap1 = (w) => w.charAt(0).toUpperCase() + w.slice(1);

  /* ---------------------------------------------------------------- model */
  class Model {
    constructor(m) {
      this.uni = new Map(Object.entries(m.uni));
      this.bi = new Map(Object.entries(m.bi));
      this.wt = new Map(Object.entries(m.wt));
      this.tt = new Map(Object.entries(m.tt));
      this.t1 = new Map(Object.entries(m.t1));
      let N = 0;
      for (const v of this.uni.values()) N += v;
      this.N = N;
      this.V = this.uni.size;
      const tot = {};
      for (const c of this.wt.values()) for (const t in c) tot[t] = (tot[t] || 0) + c[t];
      let grand = 0;
      for (const t in tot) grand += tot[t];
      this.tagPrior = {};
      for (const t in tot) this.tagPrior[t] = tot[t] / grand;
      this._emit = new Map();
      this._lt = new Map();
      this._struct = new Map();
      this.slang = new Map();
    }

    setSlang(db) {
      this.slang = db;
      this._emit.clear();
      this._struct.clear();
    }

    show(w, cap = true) {
      if (this.titles && this.titles.has(w)) return TITLE_INFO.get(w)[0];
      const e = this.slang.get(w);
      if (e) return cap ? e.d : (e.k !== 'text shorthand' ? e.d.toLowerCase() : e.d);
      return cap ? cap1(w) : w;
    }

    wordPenalty(words) {
      let p = 0;
      for (const w of words) {
        if (this.slang.has(w)) p += 0.2;
        else if (!this.uni.get(w)) p += 0.5;
      }
      return p;
    }

    pUni(w) { return ((this.uni.get(w) || 0) + 1) / (this.N + this.V); }

    lift(a, b) {
      const ca = this.uni.get(a) || 0;
      const pu = this.pUni(b);
      const lam = ca ? 0.6 : 0.0;
      const pab = ca ? (this.bi.get(a + ' ' + b) || 0) / ca : 0.0;
      return Math.log((lam * pab + (1 - lam) * pu) / pu);
    }

    emit(w) {
      let out = this._emit.get(w);
      if (out) return out;
      let probs;
      const sl = this.slang.get(w);
      const counts = this.wt.get(w);
      if (sl) {
        probs = [[sl.p, 0.9]];
      } else if (counts) {
        let tot = 0;
        for (const t in counts) tot += counts[t];
        probs = [];
        for (const t in counts) if (counts[t] / tot >= 0.04) probs.push([t, counts[t] / tot]);
      } else if (w.endsWith('ly')) probs = [['ADV', 0.7], ['ADJ', 0.3]];
      else if (w.endsWith('ing')) probs = [['V', 0.4], ['N', 0.3], ['ADJ', 0.3]];
      else if (w.endsWith('ed')) probs = [['V', 0.5], ['ADJ', 0.4], ['N', 0.1]];
      else if (['ous', 'ful', 'ive', 'able', 'al', 'ic', 'ish', 'less'].some((s) => w.endsWith(s))) probs = [['ADJ', 0.7], ['N', 0.3]];
      else if (w.endsWith('s') && w.length > 3) probs = [['N', 0.6], ['V', 0.4]];
      else probs = [['N', 0.6], ['V', 0.2], ['ADJ', 0.2]];
      out = probs.map(([t, p]) => [t, Math.log(p) - Math.log(this.tagPrior[t] || 0.01)]);
      this._emit.set(w, out);
      return out;
    }

    lt(a, b) {
      const k = a + '|' + b;
      let v = this._lt.get(k);
      if (v === undefined) {
        v = Math.log(((this.tt.get(a + ' ' + b) || 0) + 0.5) / ((this.t1.get(a) || 0) + 0.5 * NTAGS));
        this._lt.set(k, v);
      }
      return v;
    }

    /* best word-type path: returns [score per step, tags] */
    grammar(words) {
      let prev = new Map([['START', { p: 0, path: [] }]]);
      for (const w of words) {
        const cur = new Map();
        for (const [t, e] of this.emit(w)) {
          let bestS = -Infinity, bestPt = null, bestV = null;
          for (const [pt, v] of prev) {
            const s = v.p + this.lt(pt, t);
            if (s > bestS) { bestS = s; bestPt = pt; bestV = v; }
          }
          cur.set(t, { p: bestS + e, path: bestV.path.concat(t) });
        }
        prev = cur;
      }
      let best = -Infinity, bestPath = [];
      for (const [t, v] of prev) {
        const s = v.p + this.lt(t, 'END');
        if (s > best) { best = s; bestPath = v.path; }
      }
      return [best / (words.length + 1), bestPath];
    }

    static shapeBonus(tags) {
      const last = tags[tags.length - 1];
      if (tags.includes('V') && (tags.includes('N') || tags.includes('PRON')) &&
          ['N', 'V', 'ADV', 'ADJ'].includes(last)) return 0.35;
      if (last === 'N' && tags.every((t) => ['DET', 'ADJ', 'ADV', 'N', 'NUM'].includes(t))) return 0.25;
      return 0.0;
    }

    struct(grp) {
      const key = grp.join(' ');
      let v = this._struct.get(key);
      if (!v) {
        const [g, tags] = this.grammar(grp);
        let phr = 0;
        if (grp.length > 1) {
          for (let i = 0; i < grp.length - 1; i++) phr += this.lift(grp[i], grp[i + 1]);
          phr /= grp.length - 1;
        }
        v = [g + 0.6 * phr + Model.shapeBonus(tags), tags];
        this._struct.set(key, v);
      }
      return v;
    }

    score(words, detail = false) {
      const [g, tags] = this.grammar(words);
      let phr = 0;
      if (words.length > 1) {
        for (let i = 0; i < words.length - 1; i++) phr += this.lift(words[i], words[i + 1]);
        phr /= words.length - 1;
      }
      const k = words.length;
      const avgLen = words.reduce((s, w) => s + w.length, 0) / k;
      let filler = 0;
      for (let i = 0; i < k; i++) if (FUNCTION.has(tags[i]) || words[i].length <= 2) filler++;
      const s = g + 0.6 * phr + Model.shapeBonus(tags) + 0.25 * (avgLen - 4) - 0.35 * filler -
        0.45 * Math.max(0, k - 2) - this.wordPenalty(words);
      return detail ? [s, tags] : s;
    }
  }

  /* ---------------------------------------------------- ordering helpers */
  function* distinctPerms(arr) {
    const a = arr.slice().sort();
    const n = a.length, used = new Array(n).fill(false), cur = [];
    function* rec() {
      if (cur.length === n) { yield cur.slice(); return; }
      for (let i = 0; i < n; i++) {
        if (used[i] || (i > 0 && a[i] === a[i - 1] && !used[i - 1])) continue;
        used[i] = true; cur.push(a[i]);
        yield* rec();
        cur.pop(); used[i] = false;
      }
    }
    yield* rec();
  }

  function bestOrder(model, bag) {
    let best = null;
    for (const perm of distinctPerms(bag)) {
      const [g] = model.grammar(perm);
      let phr = 0;
      if (perm.length > 1) {
        for (let i = 0; i < perm.length - 1; i++) phr += model.lift(perm[i], perm[i + 1]);
        phr /= perm.length - 1;
      }
      const s = g + 0.6 * phr;
      if (best === null || s > best[0]) best = [s, perm];
    }
    return [model.score(best[1]), best[1]];
  }

  function* splits(perm, maxChunks = 3) {
    const k = perm.length;
    for (let ncut = 0; ncut < maxChunks; ncut++) {
      const cuts = [];
      function* comb(start) {
        if (cuts.length === ncut) { yield cuts.slice(); return; }
        for (let i = start; i < k; i++) { cuts.push(i); yield* comb(i + 1); cuts.pop(); }
      }
      for (const c of comb(1)) {
        const idx = [0, ...c, k];
        const parts = [];
        for (let i = 0; i < idx.length - 1; i++) parts.push(perm.slice(idx[i], idx[i + 1]));
        yield parts;
      }
    }
  }

  function chunkBest(model, bag) {
    const k = bag.length;
    let best = null;
    for (const perm of distinctPerms(bag)) {
      for (const groups of splits(perm)) {
        let tags = [], total = 0, hyph = 0;
        const pieces = [];
        for (const grp of groups) {
          const [v, t] = model.struct(grp);
          total += grp.length * v;
          tags = tags.concat(t);
          if (grp.length === 2 && (t[0] === 'N' || t[0] === 'ADJ') && t[1] === 'N' &&
              (model.bi.get(grp[0] + ' ' + grp[1]) || 0) >= 3 && model.lift(grp[0], grp[1]) > 1.0) {
            pieces.push(model.show(grp[0]) + '-' + model.show(grp[1], false));
            hyph++;
          } else {
            pieces.push(grp.map((w) => model.show(w)).join(' '));
          }
        }
        const struct = total / k - 0.3 * (groups.length - 1) + 0.1 * hyph;
        const avgLen = perm.reduce((s, w) => s + w.length, 0) / k;
        let filler = 0;
        for (let i = 0; i < k; i++) if (FUNCTION.has(tags[i]) || perm[i].length <= 2) filler++;
        const s = struct + 0.25 * (avgLen - 4) - 0.35 * filler - 0.45 * Math.max(0, k - 2) - model.wordPenalty(perm);
        if (best === null || s > best[0]) best = [s, perm, pieces.join(', ')];
      }
    }
    return best;
  }

  /* --------------------------------------------------------------- solver */
  function baseScore(phrase, rank) {
    const k = phrase.length;
    const avg = phrase.reduce((s, w) => s + w.length, 0) / k;
    let rarity = 0;
    for (const w of phrase) rarity += Math.min(rank.get(w), 20000) / 20000;
    return k * 2 - avg * 1.5 + rarity;
  }

  function solve(target, rank, timeLimitMs, maxWords, must, cap) {
    const letters = target.toLowerCase().replace(/[^a-z]/g, '');
    const total = new Int16Array(26);
    for (const ch of letters) total[ch.charCodeAt(0) - 97]++;
    const n = letters.length;

    const usable = [];
    for (const [w, r] of rank) {
      if (w.length > n) continue;
      const c = new Int16Array(26);
      let ok = true;
      for (let i = 0; i < w.length; i++) {
        const ix = w.charCodeAt(i) - 97;
        if (++c[ix] > total[ix]) { ok = false; break; }
      }
      if (!ok) continue;
      const idx = [], ks = [];
      for (let i = 0; i < 26; i++) if (c[i]) { idx.push(i); ks.push(c[i]); }
      usable.push({ w, r, idx, ks, len: w.length });
    }
    usable.sort((a, b) => a.r - b.r);
    const byLetter = Array.from({ length: 26 }, () => []);
    for (const e of usable) for (const i of e.idx) byLetter[i].push(e);

    const found = new Map();
    const deadline = Date.now() + timeLimitMs;
    let nodes = 0, stop = false;
    const vowelIx = [0, 4, 8, 14, 20, 24]; // a e i o u y
    const hasVowelless = usable.some((e) => !e.idx.some((i) => vowelIx.includes(i))); // e.g. Mr, Dr

    function search(rem, size, chosen, left) {
      nodes++;
      if (stop) return;
      if ((nodes & 255) === 0 && Date.now() > deadline) { stop = true; return; }
      if (found.size >= cap) { stop = true; return; }
      if (size === 0) { const p = chosen.slice().sort(); found.set(p.join(' '), p); return; }
      if (left === 0) return;
      if (!hasVowelless && !vowelIx.some((i) => rem[i] > 0)) return;
      let pivot = -1, pl = Infinity;
      for (let i = 0; i < 26; i++) if (rem[i] > 0 && byLetter[i].length < pl) { pl = byLetter[i].length; pivot = i; }
      for (const e of byLetter[pivot]) {
        if (e.len > size) continue;
        let ok = true;
        for (let j = 0; j < e.idx.length; j++) if (rem[e.idx[j]] < e.ks[j]) { ok = false; break; }
        if (!ok) continue;
        for (let j = 0; j < e.idx.length; j++) rem[e.idx[j]] -= e.ks[j];
        chosen.push(e.w);
        search(rem, size - e.len, chosen, left - 1);
        chosen.pop();
        for (let j = 0; j < e.idx.length; j++) rem[e.idx[j]] += e.ks[j];
        if (stop) return;
      }
    }
    search(Int16Array.from(total), n, [], maxWords);
    let phrases = [...found.values()];
    if (must && must.length) phrases = phrases.filter((p) => must.some((m) => p.includes(m)));
    return { phrases, nodes, nwords: usable.length, timedOut: stop || Date.now() > deadline };
  }

  /* ------------------------------------------------------------- pipeline */
  function buildRank(model, common, rich, level, opts, slangDb) {
    const mw = opts.minWord != null ? opts.minWord : level.minWord;
    const mc = opts.minCount != null ? opts.minCount : level.minCount;
    const useRich = level.rich || opts.rich;
    const all = new Map();
    common.forEach((w, i) => { if (!all.has(w)) all.set(w, i); });
    if (useRich && rich) for (const w of rich) if (w.length >= 4 && !all.has(w)) all.set(w, 100000);
    const out = new Map();
    for (const [w, r] of all) {
      if (w.length < mw && !(mw <= 2)) continue;
      if (w.length <= 2) { if (!SHORT_OK.has(w)) continue; }
      else if (w.length === 3) { if (!(r < 3000)) continue; }
      if (!useRich && mc > 0 && !((model.uni.get(w) || 0) >= mc || SHORT_OK.has(w))) continue;
      out.set(w, r);
    }
    for (const w of (opts.add || [])) out.set(w.toLowerCase().replace(/[^a-z]/g, ''), 900);
    for (const w of slangDb.keys()) out.set(w, 900);
    if (opts.titles) for (const w of TITLE_INFO.keys()) out.set(w, 900);
    out.delete('');
    return { rank: out, useRich, mw, mc };
  }

  const tick = () => new Promise((r) => setTimeout(r, 0));

  /* opts: {target, slang, titles, initial, hideSelf, punct, best, searchSec, rankSec,
            minResults, strict, loose, add:[...], refine, pool} */
  async function analyze(model, common, getRich, slangAll, opts, progress) {
    const say = progress || (() => {});
    const slangDb = opts.slang ? slangAll : new Map();
    model.setSlang(slangDb);
    model.titles = opts.titles ? TITLE_INFO : null;
    const target = opts.target;
    const targets = [['', target]];
    if (opts.initial) for (const c of 'abcdefghijklmnopqrstuvwxyz') targets.push([c.toUpperCase() + '.', target + ' ' + c]);
    const searchMs = (opts.searchSec || 5) * 1000;
    const per = Math.max(500, searchMs / targets.length);
    const own = target.toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ');
    const minResults = opts.minResults != null ? opts.minResults : 5;

    let levels = LEVELS;
    if (opts.strict) levels = LEVELS.slice(0, 1);
    else if (opts.loose) levels = LEVELS.slice(2);

    const t0 = Date.now();
    let found = [], timedOut = false, rank = null, levelNote = '', levelName = '';
    for (const level of levels) {
      let rich = null;
      if (level.rich || opts.rich) { say('Loading the full dictionary...'); rich = await getRich(); }
      const br = buildRank(model, common, rich, level, opts, slangDb);
      rank = br.rank;
      say(`Searching (${level.name} level)...`);
      await tick();
      found = []; timedOut = false;
      const mx = opts.maxWords != null ? opts.maxWords : level.maxWords;
      for (const [label, tgt] of targets) {
        const r = solve(tgt, rank, per, mx, [], 400000);
        timedOut = timedOut || r.timedOut;
        for (const b of r.phrases) {
          if (opts.hideSelf && b.slice().sort().join(' ') === own) continue;
          found.push([b, label]);
        }
      }
      levelName = level.name;
      levelNote = `${level.name}: words of ${br.mw}+ letters, seen ${br.mc}+ times, up to ${mx} words` +
        (br.useRich ? ', full dictionary' : '');
      if (found.length >= minResults) break;
    }
    const tSolve = (Date.now() - t0) / 1000;

    found.sort((x, y) => baseScore(x[0], rank) - baseScore(y[0], rank));
    const pool = found.slice(0, opts.pool || 4000);
    say(`Ordering ${pool.length.toLocaleString()} anagrams...`);
    await tick();
    const t1 = Date.now();
    const rankMs = (opts.rankSec || 4) * 1000;
    let ranked = [], done = 0;
    for (const [bag, label] of pool) {
      if (Date.now() - t1 > rankMs) break;
      let s, order;
      const tw = opts.titles ? bag.filter((w) => TITLE_INFO.has(w)) : [];
      if (tw.length === 1 && bag.length > 1) {
        const rest = bag.slice(); rest.splice(rest.indexOf(tw[0]), 1);
        const [s0, o0] = bestOrder(model, rest);
        s = s0 + 0.4;
        order = TITLE_INFO.get(tw[0])[1] === 'pre' ? [tw[0], ...o0] : [...o0, tw[0]];
      } else [s, order] = bestOrder(model, bag);
      ranked.push([s, order, label]);
      done++;
      if ((done & 63) === 0) await tick();
    }
    ranked.sort((x, y) => y[0] - x[0]);
    const plain = (o) => o.map((w) => model.show(w)).join(' ');
    let finalList;
    if (opts.punct !== false) {
      say('Trying commas and hyphens...');
      await tick();
      const refine = opts.refine || 300;
      const top = [];
      let i = 0;
      for (const [s, order, label] of ranked.slice(0, refine)) {
        const tw = opts.titles ? order.filter((w) => TITLE_INFO.has(w)) : [];
        if (tw.length === 1 && order.length > 1) {
          const pre = TITLE_INFO.get(tw[0])[1] === 'pre';
          const rest = order.filter((w) => w !== tw[0]);
          const [s2, o2, t2] = chunkBest(model, rest);
          const td = model.show(tw[0]);
          top.push([s2 + 0.4, pre ? [tw[0], ...o2] : [...o2, tw[0]], label, pre ? td + ' ' + t2 : t2 + ', ' + td]);
        } else {
          const [s2, order2, text] = chunkBest(model, order);
          top.push([s2, order2, label, text]);
        }
        if ((++i & 31) === 0) await tick();
      }
      top.sort((x, y) => y[0] - x[0]);
      finalList = top.concat(ranked.slice(refine).map(([s, o, l]) => [s, o, l, plain(o)]));
    } else {
      finalList = ranked.map(([s, o, l]) => [s, o, l, plain(o)]);
    }

    const results = finalList.slice(0, opts.best || 10).map(([s, order, label, text]) => {
      const tags = model.score(order, true)[1].map((t, i) => (opts.titles && TITLE_INFO.has(order[i]) ? 'TITLE' : t));
      const flags = [];
      for (const w of order) {
        const e = slangDb.get(w);
        if (e) flags.push({ word: e.d, kind: e.k, meaning: e.m });
      }
      return { text, tags, score: s, label, flags, words: order };
    });
    return {
      target, results, level: levelName, levelNote, found: found.length, ordered: done,
      poolSize: pool.length, solveSec: tSolve, rankSec: (Date.now() - t1) / 1000, timedOut,
      letters: target.replace(/[^A-Za-z]/g, '').length,
    };
  }

  const api = { Model, LEVELS, TITLES, SHORT_OK, solve, bestOrder, chunkBest, analyze, buildRank, baseScore };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ArsEngine = api;
})(typeof self !== 'undefined' ? self : this);
