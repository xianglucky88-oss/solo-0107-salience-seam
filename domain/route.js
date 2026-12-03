export function predecessors(x,width){return [x-1,x,x+1].filter(i=>i>=0&&i<width);}
export function least(values,indices){
  let best=-1;
  for(const i of indices) if(Number.isFinite(values[i])&&(best<0||values[i]<values[best])) best=i;
  return best;
}
