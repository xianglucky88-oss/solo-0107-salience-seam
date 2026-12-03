import {raster} from '../domain/raster.js';
import {paint} from './raster-io.js';
export function drawInput(canvas,image,mask){
  const layered=raster(image.width,image.height);layered.data.set(image.data);
  for(let at=0;at<mask.length;at++) if(mask[at]){
    layered.data[at*4]*=0.5;layered.data[at*4+1]=180+layered.data[at*4+1]*0.22;
    layered.data[at*4+2]=118+layered.data[at*4+2]*0.4;layered.data[at*4+3]=255;
  }
  paint(canvas,layered);
}
