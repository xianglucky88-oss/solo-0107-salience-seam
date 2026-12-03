export const originMap = (width,height) => Int32Array.from({length:width*height},(_,index)=>index);
export function sourceXY(index,width){return [index%width,Math.floor(index/width)];}
