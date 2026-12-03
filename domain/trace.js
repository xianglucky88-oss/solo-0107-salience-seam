export function trace(parent,width,height,end){
  const path=new Int32Array(height);
  for(let y=height-1;y>=0;y--){path[y]=end;end=parent[y*width+end];}
  return path;
}
