// 输入必须是全透或实色：alpha 只允许 0 或 255；全透像素 RGB 残值归一为 0。
export function loadGrid(image){
  const {width,height,data}=image,origColor=new Int32Array(width*height),transparent=new Uint8Array(width*height);
  const seen=new Map(),colors=[];
  for(let i=0;i<width*height;i++){
    const a=data[i*4+3];
    if(a!==0&&a!==255)throw new Error(`输入像素 ${i%width},${Math.floor(i/width)} 含半透明 alpha=${a}，只允许全透或实色。`);
    if(a===0){transparent[i]=1;origColor[i]=-1;continue;}
    const rgb=(data[i*4]<<16)|(data[i*4+1]<<8)|data[i*4+2];
    if(!seen.has(rgb)){seen.set(rgb,colors.length);colors.push(rgb);}
    origColor[i]=seen.get(rgb);
  }
  return {width,height,transparent,origColor,colors,rgbOf:colors.slice()};
}
export function rgbHex(v){return v<0?'----':v.toString(16).padStart(6,'0').toUpperCase();}
export function rgbArray(v){return [(v>>>16)&255,(v>>>8)&255,v&255];}
export function sourceXY(index,width){return [index%width,Math.floor(index/width)];}
export function inBlock(index,width,bw,bh){const x=index%width,y=Math.floor(index/width);return [Math.floor(x/bw),Math.floor(y/bh)];}
