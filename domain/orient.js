import {put,pixel,raster} from './raster.js';
export function transpose({image,mask,origins}){
  const out=raster(image.height,image.width), keep=mask.slice(), loc=origins.slice();
  for(let y=0;y<image.height;y++) for(let x=0;x<image.width;x++){
    put(out,y,x,pixel(image,x,y));keep[x*out.width+y]=mask[y*image.width+x];loc[x*out.width+y]=origins[y*image.width+x];
  }
  return {image:out,mask:keep,origins:loc};
}
