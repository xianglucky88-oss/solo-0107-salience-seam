// Generates the bundled concrete work-order instance into task/.
//   node tools/make-task-instance.js
import {writeFileSync, mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodePng} from '../expand/png.js';
import {buildTaskInstance} from '../expand/instance.js';

const here = dirname(fileURLToPath(import.meta.url));
const taskDir = resolve(here, '..', 'task');
mkdirSync(taskDir, {recursive: true});

const {image, workorder} = buildTaskInstance();
workorder.poster = 'poster.png'; // resolved relative to workorder.json by the CLI

writeFileSync(resolve(taskDir, 'poster.png'), encodePng(image));
writeFileSync(resolve(taskDir, 'workorder.json'), JSON.stringify(workorder, null, 2));
writeFileSync(resolve(taskDir, 'poster.rgba.json'), JSON.stringify({width: image.width, height: image.height, data: Array.from(image.data)}));
console.log(`生成任务实例：${image.width}×${image.height} 周期P=${workorder.period} K=${workorder.sites}`);
console.log(`  ${resolve(taskDir, 'poster.png')}`);
console.log(`  ${resolve(taskDir, 'workorder.json')}`);
