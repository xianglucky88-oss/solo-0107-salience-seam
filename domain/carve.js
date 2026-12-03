import {seam} from './seam.js';
import {remove} from './remove.js';
export function carve(state,width,axis){
  const records=[];
  while(state.image.width>width){
    const next=seam(state.image,state.mask);
    if(!next)break;
    state=remove(state,next.path);
    records.push({axis,cost:next.cost,removed:state.cut});
  }
  return {state,records,blocked:state.image.width!==width};
}
