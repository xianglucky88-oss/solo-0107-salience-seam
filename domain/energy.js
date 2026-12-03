import {luma} from './color.js';
export function energy(image){
  const {width:w,height:h,data}=image, values=new Float32Array(w*h);
  const intensity=(x,y)=>luma(data,4*(Math.min(h-1,Math.max(0,y))*w+Math.min(w-1,Math.max(0,x))));
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    values[y*w+x]=Math.abs(intensity(x+1,y)-intensity(x-1,y))+Math.abs(intensity(x,y+1)-intensity(x,y-1));
  }
  return values;
}
