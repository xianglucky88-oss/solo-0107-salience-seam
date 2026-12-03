import {bounded} from './numbers.js';
export function parameters(form,image){return {width:bounded(form.elements.width,2,image.width,true),height:bounded(form.elements.height,2,image.height,true)};}
