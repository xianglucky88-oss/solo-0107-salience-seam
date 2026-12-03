import {sourceXY} from './provenance.js';
export function report(source,result){
  return {format:'salience-seam/1',source:[source.width,source.height],actual:[result.image.width,result.image.height],target:result.requested,blocked:result.blocked,
    seams:result.records.map(({axis,cost,removed})=>({axis,cost,removed:removed.map(index=>sourceXY(index,source.width))}))};
}
