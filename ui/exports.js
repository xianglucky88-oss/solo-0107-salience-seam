import {report} from '../domain/report.js';
import {saveJson} from './save.js';
export function writeMap(source,result){saveJson(report(source,result),'留形裁幅-裁线.json');}
