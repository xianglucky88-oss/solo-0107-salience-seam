import {pixel} from './pointer.js';
export function bindBrush(canvas,apply){
  let from=null;
  function draw(event){const position=pixel(event,canvas);apply(from??position,position);from=position;}
  canvas.onpointerdown=event=>{if(from)return;canvas.setPointerCapture(event.pointerId);draw(event);};
  canvas.onpointermove=event=>{if(from&&canvas.hasPointerCapture(event.pointerId))draw(event);};
  canvas.onlostpointercapture=()=>{from=null;};
}
