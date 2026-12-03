import {put,pixel,raster} from './raster.js';
export function remove({image,mask,origins},path){
  const out=raster(image.width-1,image.height), keep=new Uint8Array(out.width*out.height), loc=new Int32Array(keep.length), cut=[];
  for(let y=0;y<image.height;y++) for(let x=0;x<image.width;x++){
    const src=y*image.width+x;
    if(x===path[y]){cut.push(origins[src]);continue;}
    const u=x-Number(x>path[y]), dst=y*out.width+u;
    put(out,u,y,pixel(image,x,y));keep[dst]=mask[src];loc[dst]=origins[src];
  }
  return {image:out,mask:keep,origins:loc,cut};
}
