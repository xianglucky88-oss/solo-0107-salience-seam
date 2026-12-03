import {energy} from './energy.js';
import {predecessors,least} from './route.js';
import {trace} from './trace.js';
export function seam(image,mask){
  const {width,height}=image, cost=energy(image), parent=new Int32Array(width*height).fill(-1);
  let above=Array.from(cost.subarray(0,width),(value,x)=>mask[x]?Infinity:value);
  for(let y=1;y<height;y++){
    const next=new Float64Array(width).fill(Infinity);
    for(let x=0;x<width;x++){
      const at=y*width+x, from=least(above,predecessors(x,width));
      if(mask[at]||from<0) continue;
      next[x]=above[from]+cost[at];parent[at]=from;
    }
    above=next;
  }
  const end=least(above,Array.from({length:width},(_,x)=>x));
  return end<0 ? null : {cost:above[end],path:trace(parent,width,height,end)};
}
