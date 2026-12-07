// 暴力对照测试：穷举全部合法刀路，验证求解器的最优目标与字典序平局规则。
import test from 'node:test';
import assert from 'node:assert/strict';

import { reconstruct } from '../src/reconstruct.js';
import { mapGroups, evaluateParty } from '../src/groups.js';
import { solve } from '../src/carve.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function enumerateStates(w, k) {
  const out = [], cur = [];
  const go = (start) => {
    if (cur.length === k) return out.push(cur.slice());
    for (let x = start; x <= w - (k - cur.length); x++) { cur.push(x); go(x + 1); cur.pop(); }
  };
  go(0);
  return out;
}

function bruteForce(sideA, sideB, k) {
  const { w, H } = { w: sideA.narrow.width, H: sideA.narrow.height };
  const states = enumerateStates(w, k);
  const all = [];
  const walk = (y, prev, picked) => {
    if (y === H) return all.push(picked.slice());
    for (let si = 0; si < states.length; si++) {
      const cols = states[si];
      if (prev && cols.some((c, i) => Math.abs(c - prev[i]) > 1)) continue;
      // 行内合法性：保护与身份。
      let legal = true;
      for (const c of cols) {
        if (sideA.protect[y * w + c] || sideB.protect[y * w + c]) { legal = false; break; }
      }
      if (!legal) continue;
      const setA = new Set(cols.map((c) => sideA.verify.kept[y].origCols[c]));
      const setB = new Set(cols.map((c) => sideB.verify.kept[y].origCols[c]));
      const keptA = sideA.verify.kept[y].origCols.filter((ox) => !setA.has(ox));
      const keptB = sideB.verify.kept[y].origCols.filter((ox) => !setB.has(ox));
      if (keptA.length !== keptB.length || keptA.some((v, i) => v !== keptB[i])) continue;
      picked.push(si);
      walk(y + 1, cols, picked);
      picked.pop();
    }
  };
  walk(0, null, []);

  const scoreOf = (picked) => {
    // 双方成员用各自的原列身份，必须分别构造删除集合（state 的窄稿列相同，原列映射可能不同）。
    const removedA = picked.map((si, y) => new Set(states[si].map((c) => sideA.verify.kept[y].origCols[c])));
    const removedB = picked.map((si, y) => new Set(states[si].map((c) => sideB.verify.kept[y].origCols[c])));
    const evA = evaluateParty(sideA.mapped, removedA);
    const evB = evaluateParty(sideB.mapped, removedB);
    return {
      lowRate: Math.min(evA.rate, evB.rate),
      completeSum: evA.completeCount + evB.completeCount,
      lex: picked.map((si, y) => sideA.verify.kept[y].origCols.filter((_, u) => !new Set(states[si]).has(u))),
    };
  };
  const ranked = all.map(scoreOf).sort((a, b) => {
    if (a.lowRate !== b.lowRate) return b.lowRate - a.lowRate;
    if (a.completeSum !== b.completeSum) return b.completeSum - a.completeSum;
    for (let y = 0; y < a.lex.length; y++)
      for (let u = 0; u < a.lex[y].length; u++)
        if (a.lex[y][u] !== b.lex[y][u]) return a.lex[y][u] - b.lex[y][u];
    return 0;
  });
  return { states, ranked, best: ranked[0], count: all.length };
}

test('求解器与暴力枚举的最优解完全一致（随机多场景，k=1 与 k=2）', () => {
  const r = rng(12345);
  for (let trial = 0; trial < 40; trial++) {
    const W = 6 + Math.floor(r() * 4);   // 6..9
    const H = 3 + Math.floor(r() * 5);   // 3..7
    const origW = W + 1 + Math.floor(r() * 2); // 窄稿比原稿少 1~2 列
    const original = {
      width: origW, height: H,
      pixels: Array.from({ length: H }, (_, y) =>
        Array.from({ length: origW }, (_, x) => [(x * 17 + y * 31 + trial) % 256, (x * 7) % 256, (y * 13) % 256, 255])),
    };
    // 用同一份每行待删集合造两份窄稿；集合按合法竖贯通刀路演化。
    const k0 = origW - W;
    let cols = [];
    {
      let x = 1 + Math.floor(r() * Math.max(1, origW - 2 - (k0 - 1) * 2));
      for (let i = 0; i < k0; i++) { cols.push(x); x += 2; }
    }
    const master = [];
    for (let y = 0; y < H; y++) {
      master.push(cols.slice().sort((a, b) => a - b));
      const next = cols.map((c) => Math.max(0, Math.min(origW - 1, c + (r() < 0.33 ? -1 : r() > 0.66 ? 1 : 0))));
      next.sort((a, b) => a - b);
      for (let i = 1; i < k0; i++) if (next[i] <= next[i - 1]) next[i] = Math.min(origW - 1, next[i - 1] + 1);
      cols = next;
    }
    const mkNarrow = () => ({
      width: W, height: H,
      pixels: original.pixels.map((row, y) => row.filter((_, x) => !new Set(master[y]).has(x))),
    });
    const narrowA = mkNarrow(), narrowB = mkNarrow();
    const verifyA = reconstruct(original, narrowA, k0);
    const verifyB = reconstruct(original, narrowB, k0);
    assert.equal(verifyA.ok, true);
    assert.equal(verifyB.ok, true);

    const randGroups = (party) => {
      const n = 1 + Math.floor(r() * 4);
      return Array.from({ length: n }, (_, i) => ({
        id: `${party}${i + 1}`,
        pixels: Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
          x: Math.floor(r() * W), y: Math.floor(r() * H),
        })),
      }));
    };
    const mappedA = mapGroups(randGroups('A'), verifyA, 'A', W, H);
    const mappedB = mapGroups(randGroups('B'), verifyB, 'B', W, H);
    const protectA = new Uint8Array(W * H), protectB = new Uint8Array(W * H);
    if (r() < 0.5) protectA[Math.floor(r() * W * H)] = 1;
    if (r() < 0.5) protectB[Math.floor(r() * W * H)] = 1;
    const sideA = { narrow: narrowA, protect: protectA, mapped: mappedA, verify: verifyA };
    const sideB = { narrow: narrowB, protect: protectB, mapped: mappedB, verify: verifyB };

    for (const k of [1, 2]) {
      if (W - k <= 0) continue;
      const sol = solve(sideA, sideB, k);
      const brute = bruteForce(sideA, sideB, k);
      if (brute.count === 0) { assert.equal(sol.ok, false, `试验${trial} k=${k} 应无解`); continue; }
      assert.equal(sol.ok, true, `试验${trial} k=${k} 应有解`);
      // 求解器刀路的成图 lex 序列。
      const gotLex = sol.paths[0].map((_, y) => {
        const removed = new Set(sol.paths.map((p) => p[y]));
        return sideA.verify.kept[y].origCols.filter((__, u) => !removed.has(u));
      });
      assert.deepEqual(gotLex, brute.best.lex, `试验${trial} k=${k} 最优刀路不符`);
      assert.equal(Math.abs(sol.score.lowRate - brute.best.lowRate) < 1e-12, true);
      assert.equal(sol.score.completeSum, brute.best.completeSum);
    }
  }
});
