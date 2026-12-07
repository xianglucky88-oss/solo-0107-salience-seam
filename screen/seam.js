import {rgbArray} from './grid.js';

// 缝能量基于固定的原色（与末端硬件分配解耦）：全透格按透明背景处理，RGB 残值不影响。
function rgbaOf(cell,grid){
  if(cell.transparent)return [0,0,0,0];
  const rgb=grid.rgbOf[cell.orig];return [...rgbArray(rgb),255];
}
function luma(c){return ((0.2126*c[0]+0.7152*c[1]+0.0722*c[2])*c[3])/255;}

export function seamEnergy(cells,width,height,grid){
  const at=(x,y)=>cells[y*width+x];
  const lum=new Float64Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)lum[y*width+x]=luma(rgbaOf(at(x,y),grid));
  const energy=new Float64Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const l=lum[y*width+Math.max(0,x-1)],r=lum[y*width+Math.min(width-1,x+1)];
    const u=lum[Math.max(0,y-1)*width+x],d=lum[Math.min(height-1,y)*width+x];
    energy[y*width+x]=Math.abs(r-l)+Math.abs(d-u);
  }
  return energy;
}

// 前 k 条最小能量连通竖缝；保护格不可经过。紧凑 DP：每格只留 (代价, 前驱列, 前驱序号)，
// 路径仅对最终入选的 k 条回溯重建，避免热路径上的数组/字符串物化。
// truncated=true 表示存在更靠后的缝被舍弃，结果非严格全局最优。
export function kSeams(cells,width,height,grid,blocked,k){
  const energy=seamEnergy(cells,width,height,grid);
  // dp[y][x] = 至多 k 个 {c:代价, px:上一行列, pi:dp[y-1][px] 内序号}
  const dp=new Array(height);
  dp[0]=Array.from({length:width},(_,x)=>blocked[x]?[]:[{c:energy[x],px:-1,pi:-1}]);
  let truncated=false;
  for(let y=1;y<height;y++){
    const row=new Array(width);
    for(let x=0;x<width;x++){
      const idx=y*width+x;
      if(blocked[idx]){row[x]=[];continue;}
      const cand=[];
      // 平局固定前驱顺序：直(x)、左(x-1)、右(x+1)，再按前驱内序号，保证确定性。
      for(const px of [x,x-1,x+1]){
        if(px<0||px>=width)continue;
        const prev=dp[y-1][px];
        for(let pi=0;pi<prev.length;pi++)cand.push({c:prev[pi].c+energy[idx],px,pi});
      }
      // 该格的局部 k 条之外还有更靠后状态被丢弃 => 全局最优可能丢失，标记截断。
      if(cand.length>k)truncated=true;
      cand.sort((a,b)=>a.c-b.c||a.px-b.px||a.pi-b.pi);
      row[x]=cand.slice(0,k);
    }
    dp[y]=row;
  }
  const all=[];
  for(let x=0;x<width;x++)for(let pi=0;pi<dp[height-1][x].length;pi++)all.push({x,pi,c:dp[height-1][x][pi].c});
  all.sort((a,b)=>a.c-b.c||a.x-b.x||a.pi-b.pi);
  const chosen=all.slice(0,k);
  return {seams:chosen.map(({x,pi,c})=>({cost:c,path:reconstruct(dp,height,x,pi)})),truncated};
}
function reconstruct(dp,height,endX,endPi){
  const path=new Int32Array(height);
  let x=endX,pi=endPi;
  for(let y=height-1;y>=0;y--){
    path[y]=x;
    const e=dp[y][x][pi];
    x=e.px;pi=e.pi;
  }
  return path;
}

// 沿连通竖缝删一列，返回新格序列与被删格的 BigInt 掩码（按原图 id）。
export function applyCut(cells,width,height,path,mask){
  const next=new Array(cells.length-height);
  let removedMask=0n,n=0;
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      if(x===path[y]){removedMask|=(1n<<BigInt(cells[y*width+x].id));continue;}
      next[n++]=cells[y*width+x];
    }
  }
  return {next,removedMask};
}
