import {raster,put} from './raster.js';
import {backdrop} from './backdrop.js';
import {protection,stamp} from './mask.js';
export function demo(){
  const image=raster(224,136);
  for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
    const arch=(x-139)**2/24**2+(y-63)**2/42**2;
    put(image,x,y,arch<1&&arch>0.63 ? [195,109,72,255] : backdrop(image.width,x,y));
  }
  return {image,mask:stamp(protection(image.width,image.height),image.width,image.height,139,62,22,true)};
}
