import {sourceXY} from './provenance.js';
export function probe(result,source,x,y){
  if(x<0||y<0||x>=result.image.width||y>=result.image.height)return null;
  const at=y*result.image.width+x;
  return {source:sourceXY(result.origins[at],source.width),protected:Boolean(result.mask[at])};
}
