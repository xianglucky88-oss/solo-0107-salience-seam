import zlib from 'node:zlib';
import {Buffer} from 'node:buffer';

const TABLE=(()=>{const t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
function crc32(buf){let c=0xffffffff;for(let i=0;i<buf.length;i++)c=TABLE[(c^buf[i])&0xff]^(c>>>8);return (c^0xffffffff)>>>0;}
function chunk(type,data){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const head=Buffer.from(type,'ascii');const body=Buffer.concat([head,data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(body));return Buffer.concat([len,body,crc]);}

export function decodePng(bytes){
  const buf=Buffer.from(bytes);
  if(buf.length<8||buf.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw new Error('不是合法 PNG 输入。');
  let pos=8,width=0,height=0,bitDepth=0,colorType=0,palette=[],trns=[];
  const idat=[];
  while(pos<buf.length){
    const len=buf.readUInt32BE(pos),type=buf.subarray(pos+4,pos+8).toString('ascii'),data=buf.subarray(pos+8,pos+8+len);pos+=12+len;
    if(type==='IHDR'){width=data.readUInt32BE(0);height=data.readUInt32BE(4);bitDepth=data[8];colorType=data[9];if(data[12])throw new Error('隔行 PNG 不受支持。');}
    else if(type==='PLTE')for(let i=0;i+2<data.length;i+=3)palette.push([data[i],data[i+1],data[i+2]]);
    else if(type==='tRNS')trns=[...data];
    else if(type==='IDAT')idat.push(data);
    else if(type==='IEND')break;
  }
  if(bitDepth!==8)throw new Error('仅支持 8 位 PNG，当前位深 '+bitDepth+'。');
  const channels={0:1,2:3,3:1,4:2,6:4}[colorType];
  if(!channels)throw new Error('不支持的 PNG 颜色类型 '+colorType+'。');
  const raw=zlib.inflateSync(Buffer.concat(idat)),bpp=channels,stride=width*bpp,out=Buffer.alloc(height*stride),prev=Buffer.alloc(stride);
  let rp=0;
  for(let y=0;y<height;y++){
    const filter=raw[rp++],line=raw.subarray(rp,rp+stride);rp+=stride;
    const cur=out.subarray(y*stride,(y+1)*stride);
    for(let x=0;x<stride;x++){
      const a=x>=bpp?cur[x-bpp]:0,b=prev[x],c=x>=bpp?prev[x-bpp]:0,v=line[x];
      cur[x]=filter===0?v:filter===1?(v+a)&255:filter===2?(v+b)&255:filter===3?(v+((a+b)>>1))&255:(v+paeth(a,b,c))&255;
    }
    cur.copy(prev);
  }
  const rgba=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<width*height;i++){
    let r,g,b,a=255;
    if(colorType===0){r=g=b=out[i];}
    else if(colorType===2){r=out[i*3];g=out[i*3+1];b=out[i*3+2];}
    else if(colorType===3){const p=palette[out[i]];if(!p)throw new Error('索引像素超出调色板。');r=p[0];g=p[1];b=p[2];a=out[i]<trns.length?trns[out[i]]:255;}
    else if(colorType===4){r=g=b=out[i*2];a=out[i*2+1];}
    else{r=out[i*4];g=out[i*4+1];b=out[i*4+2];a=out[i*4+3];}
    rgba.set([r,g,b,a],i*4);
  }
  return {width,height,data:rgba};
}
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}

// 输出屏控板可读的索引 PNG：颜色类型 3，槽 0 透明（tRNS），每扫描线过滤器 0。
export function encodeIndexedPng(width,height,indices,slots){
  const plte=Buffer.alloc(slots.length*3),trns=Buffer.alloc(slots.length);
  slots.forEach((rgb,slot)=>{plete(plte,slot,rgb);trns[slot]=slot===0?0:255;});
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=3;
  const stride=width+1,raw=Buffer.alloc(stride*height);
  for(let y=0;y<height;y++){raw[y*stride]=0;for(let x=0;x<width;x++)raw[y*stride+1+x]=indices[y*width+x];}
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',ihdr),chunk('PLTE',plte),chunk('tRNS',trns),
    chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0)),
  ]);
}
function plete(plte,slot,rgb){plte[slot*3]=rgb[0];plte[slot*3+1]=rgb[1];plte[slot*3+2]=rgb[2];}

// 仅供预览的 RGBA PNG（颜色类型 6）；正式交付始终走 encodeIndexedPng。
export function encodeRgbaPng({width,height,data}){
  const stride=width*4+1,raw=Buffer.alloc(stride*height);
  for(let y=0;y<height;y++){raw[y*stride]=0;raw.set(data.subarray(y*width*4,(y+1)*width*4),y*stride+1);}
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0)),
  ]);
}
