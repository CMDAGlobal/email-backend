import{m as o}from"./index-DAqCczFt.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const h=o("Paperclip",[["path",{d:"M13.234 20.252 21 12.3",key:"1cbrk9"}],["path",{d:"m16 6-8.414 8.586a2 2 0 0 0 0 2.828 2 2 0 0 0 2.828 0l8.414-8.586a4 4 0 0 0 0-5.656 4 4 0 0 0-5.656 0l-8.415 8.585a6 6 0 1 0 8.486 8.486",key:"1pkts6"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const p=o("Timer",[["line",{x1:"10",x2:"14",y1:"2",y2:"2",key:"14vaq8"}],["line",{x1:"12",x2:"15",y1:"14",y2:"11",key:"17fdiu"}],["circle",{cx:"12",cy:"14",r:"8",key:"1e1u0o"}]]),a=5,y=5*1024*1024;function m(t){let r="";for(let e=0;e<t.length;e+=32768)r+=String.fromCharCode(...t.subarray(e,e+32768));return btoa(r)}async function f(t,n){if(!(t!=null&&t.length))return n;const r=[...n];for(const e of Array.from(t)){if(r.length>=a)throw new Error(`Maximum ${a} attachments allowed per email`);if(r.reduce((s,i)=>s+i.sizeBytes,0)+e.size>y)throw new Error("Total attachment size cannot exceed 5 MB");if(e.size===0)throw new Error(`File "${e.name}" is empty`);const c=new Uint8Array(await e.arrayBuffer());r.push({filename:e.name,contentType:e.type||"application/octet-stream",content:m(c),sizeBytes:e.size})}return r}function T(t){return t.map(({filename:n,contentType:r,content:e})=>({filename:n,contentType:r,content:e}))}export{h as P,p as T,f as r,T as s};
