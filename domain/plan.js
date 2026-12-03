import {target} from './dimensions.js';
import {originMap} from './provenance.js';
import {transpose} from './orient.js';
import {carve} from './carve.js';
export function plan(source,mask,request){
  const bounds=target(source,request), start={image:source,mask,origins:originMap(source.width,source.height)};
  const width=carve(start,bounds.width,'x');
  const height=carve(transpose(width.state),bounds.height,'y');
  return {...transpose(height.state),records:[...width.records,...height.records],blocked:width.blocked||height.blocked,requested:bounds};
}
