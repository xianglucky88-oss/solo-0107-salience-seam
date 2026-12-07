#!/usr/bin/env node
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {decodePng, encodePng} from '../domain/recovery/png.js';
import {
  createLedger, loadLedger, saveLedger, crop, verify, confirmRound,
} from '../domain/recovery/ledger.js';
import {restore} from '../domain/recovery/restore.js';
import {queryProduct, inspectLedger} from '../domain/recovery/query.js';
import {cellKey} from '../domain/recovery/identity.js';

const readPng = path => decodePng(readFileSync(path));
const emit = value => console.log(JSON.stringify(value, null, 2));

function openPair(pngPath, ledgerPath) {
  const bytes = readFileSync(pngPath);
  const raster = decodePng(bytes);
  const ledger = loadLedger(ledgerPath);
  return {bytes, raster, ledger};
}

const commands = {
  init({source, ledger}) {
    const bytes = readFileSync(source);
    const raster = decodePng(bytes);
    if (raster.width > 384 || raster.height > 384) throw new Error('原稿尺寸上限为 384×384。');
    if (existsSync(ledger)) throw new Error(`台账已存在：${ledger}`);
    const made = createLedger(raster, bytes);
    saveLedger(ledger, made);
    emit({ok: true, ledger: resolve(ledger), original: made.original,
      note: '附件仅登记原稿与成品指纹，不保存完整原稿。'});
  },

  crop({png, ledger, axis, start, count, out}) {
    const {bytes, raster, ledger: book} = openPair(png, ledger);
    const result = crop(book, axis, start, count, raster, bytes);
    writeFileSync(out, result.png);
    saveLedger(ledger, book);
    emit({ok: true, event: result.event.id, round: result.round.id,
      removedCells: result.removedCount, out: resolve(out), tip: book.tip});
  },

  verify({png, ledger}) {
    const {bytes, raster, ledger: book} = openPair(png, ledger);
    emit(verify(book, raster, bytes));
  },

  restore({png, ledger, plan, out}) {
    const {bytes, raster, ledger: book} = openPair(png, ledger);
    const request = JSON.parse(readFileSync(plan, 'utf8'));
    const result = restore(book, request, raster, bytes);
    if (!result.ok) {
      emit({...result, unchanged: resolve(png)});
      return;
    }
    writeFileSync(out, result.png);
    saveLedger(ledger, book);
    emit({ok: true, event: result.event.id, solution: result.solution,
      out: resolve(out), tip: result.tip});
  },

  confirm({ledger}) {
    const book = loadLedger(ledger);
    const round = confirmRound(book);
    saveLedger(ledger, book);
    emit({ok: true, round});
  },

  query({png, ledger, x, y, ox, oy}) {
    const {bytes, raster, ledger: book} = openPair(png, ledger);
    const check = verify(book, raster, bytes);
    if (!check.ok) throw new Error(`查询前校验失败：${check.failures.join('；')}`);
    emit(queryProduct(book, raster, x ?? null, y ?? null, ox ?? null, oy ?? null));
  },

  inspect({ledger}) {
    emit(inspectLedger(loadLedger(ledger)));
  },
};

function parseArgs(argv) {
  const [name, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) throw new Error(`未知参数：${token}`);
    const key = token.slice(2);
    const value = rest[++i];
    flags[key] = value;
  }
  return {name, flags};
}

const integer = value => {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`需要整数，收到 ${value}`);
  return n;
};

try {
  const {name, flags} = parseArgs(process.argv.slice(2));
  const handler = commands[name];
  if (!handler) throw new Error(`未知命令：${name}。可用：${Object.keys(commands).join('、')}`);
  const context = {
    source: flags.source, ledger: flags.ledger, png: flags.png,
    axis: flags.axis, start: flags.start === undefined ? undefined : integer(flags.start),
    count: flags.count === undefined ? undefined : integer(flags.count),
    out: flags.out, plan: flags.plan,
    x: flags.x === undefined ? undefined : integer(flags.x),
    y: flags.y === undefined ? undefined : integer(flags.y),
    ox: flags.ox === undefined ? undefined : integer(flags.ox),
    oy: flags.oy === undefined ? undefined : integer(flags.oy),
  };
  handler(context);
} catch (error) {
  console.error(JSON.stringify({ok: false, error: error.message}, null, 2));
  process.exit(1);
}
