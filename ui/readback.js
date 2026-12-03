import {definitionList} from './elements.js';
import {probe} from '../domain/probe.js';
export function readback(node,result,image,x,y){
  const hit=probe(result,image,x,y);
  if(hit)node.replaceChildren(definitionList([['成品坐标',`${x}，${y}`],['原图坐标',hit.source.join('，')],['保护',hit.protected?'已保留':'未标记']]));
}
