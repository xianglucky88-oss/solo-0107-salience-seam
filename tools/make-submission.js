// Builds /workspace/SUBMISSION.json — the canonical 交件 manifest that points at
// the concrete deliverable and records the solved plan, bindings and verdict.
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const read = (p) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));

const solution = read('deliver/solution.json');
const verification = read('deliver/verification.json');
const withdrawnPath = resolve(root, 'deliver-withdrawn/WITHDRAWN.json');
const withdrawn = existsSync(withdrawnPath) ? JSON.parse(readFileSync(withdrawnPath, 'utf8')) : null;

const submission = {
  task: '用周期底纹原样扩宽海报，保留章印与套印位置',
  format: 'periodic-expansion-submission/1',
  status: 'delivered',
  generatedAt: new Date().toISOString(),
  workOrder: {
    path: 'task/workorder.json',
    poster: 'task/poster.png',
    period: solution.period,
    sites: solution.sites,
    sourceSize: [solution.sourceWidth, solution.sourceHeight],
    phaseConvention: 'zero-based col mod period',
  },
  result: {
    outputSize: [solution.width, solution.height],
    objective: solution.objective,
    objectiveMeaning: 'sum over 2 new seams per insertion x K x H x 4 premultiplied channels of |measured abs diff - phase target|',
    insertionCount: solution.insertionCount,
    seamEdgeCount: solution.seamCount,
    tieBreak: solution.tieBreak,
    choicesByRow: solution.choices,
    rowCosts: solution.rowCosts,
    overprintBindings: solution.overprint,
  },
  verification: {
    ok: verification.ok,
    objectiveRecomputed: verification.objective,
    optimalObjectiveByReSolve: verification.optimalObjective,
    checks: verification.checks.map((c) => ({name: c.name, ok: c.ok, detail: c.detail})),
  },
  artifacts: {
    posterPng: 'deliver/poster-expanded.png',
    solutionJson: 'deliver/solution.json',
    provenanceJson: 'deliver/provenance.json',
    verificationJson: 'deliver/verification.json',
    reportMd: 'deliver/交付报告.md',
    seamOverlayPng: 'deliver/seams-overlay.png',
    previewPng: 'deliver/expanded-preview.png',
    deliveryDoc: 'DELIVERY.md',
  },
  query: {
    finishedCell: 'node tools/expand-poster.js query deliver/solution.json <x> <y>',
    originalIdentity: 'node tools/expand-poster.js origin deliver/provenance.json <y*W+x>',
  },
  infeasibleWithdrawalDemo: withdrawn ? {
    workOrder: 'task-infeasible/workorder.json',
    record: 'deliver-withdrawn/WITHDRAWN.json',
    status: withdrawn.status,
    cliExitCode: 2,
  } : null,
  reproduce: [
    'node tools/make-task-instance.js',
    'node tools/expand-poster.js solve task/workorder.json --out deliver',
    'node tools/expand-poster.js verify task/workorder.json deliver/solution.json',
    'node tools/make-overlay.js',
    'node tools/check-expand.js',
  ],
};
writeFileSync(resolve(root, 'SUBMISSION.json'), JSON.stringify(submission, null, 2));
console.log(`SUBMISSION.json 写出：status=${submission.status} objective=${solution.objective} verification=${verification.ok}`);
