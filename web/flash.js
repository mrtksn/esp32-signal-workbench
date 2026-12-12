/* Flashing helpers: what a firmware file is and where it goes, firmware versions, and the MD5 esptool-js
 * checks the written flash against. No DOM or serial access; the page drives esptool-js (vendor/esptool.js). */
(function(root,factory){const api=factory();if(typeof module==='object')module.exports=api;else root.SignalFlash=api;})(globalThis,()=>{
'use strict';
const CHIPS={0:'ESP32',2:'ESP32-S2',5:'ESP32-C3',9:'ESP32-S3',12:'ESP32-C2',13:'ESP32-C6',16:'ESP32-H2',23:'ESP32-C5',18:'ESP32-P4'};
const MAGIC=0xE9,APP_DESC=0xABCD5432,APP_OFFSET=0x10000,TABLE_OFFSET=0x8000;
const u32=(b,i)=>(b[i]|b[i+1]<<8|b[i+2]<<16|b[i+3]<<24)>>>0;
const text=(b,i,n)=>{let s='';for(let k=i;k<i+n&&b[k];k++)s+=String.fromCharCode(b[k]);return s;};
const isImage=(b,i=0)=>b.length>=i+24&&b[i]===MAGIC;
const chipAt=(b,i)=>{const id=b[i+12]|b[i+13]<<8;return {id,name:CHIPS[id]||'chip '+id};};
/* esp_app_desc_t follows the image header (24 bytes) and the first segment header (8). */
function appAt(b,i){
 if(!isImage(b,i)||b.length<i+32+144||u32(b,i+32)!==APP_DESC)return null;
 const d=i+32;return {version:text(b,d+16,32),project:text(b,d+48,32),time:text(b,d+80,16),date:text(b,d+96,16),idf:text(b,d+112,32)};
}
/* A merged image starts at 0x0 and carries the partition table (AA 50) at 0x8000; an app goes to its
 * partition at 0x10000; another image (a bootloader) to 0x1000 on the ESP32, 0x0 on later chips. */
function inspect(bytes,name='The file'){
 const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
 if(b.length>TABLE_OFFSET+2&&b[TABLE_OFFSET]===0xAA&&b[TABLE_OFFSET+1]===0x50){
  const boot=isImage(b,0x1000)?0x1000:isImage(b,0)?0:-1;if(boot<0)throw Error(name+' has a partition table but no bootloader image');
  return {kind:'merged',offset:0,chip:chipAt(b,boot),app:appAt(b,APP_OFFSET),size:b.length};
 }
 if(!isImage(b))throw Error(name+' is not an ESP firmware image');
 const chip=chipAt(b,0),app=appAt(b,0);
 return app?{kind:'app',offset:APP_OFFSET,chip,app,size:b.length}:{kind:'image',offset:chip.id===0?0x1000:0,chip,app:null,size:b.length};
}
const label=info=>info.app?`${info.app.project} ${info.app.version}`.trim():{merged:'Merged image',app:'App image',image:'Bootloader image'}[info.kind];
/* "signal-workbench/2.1" → "2.1"; versions compare part by part. */
const version=firmware=>String(firmware||'').match(/(\d+(?:\.\d+)*)\s*$/)?.[1]||'';
function newer(a,b){const x=version(a).split('.').map(Number),y=version(b).split('.').map(Number);if(!x[0]&&x[0]!==0||!version(a)||!version(b))return false;for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return d>0;}return false;}
const hex=n=>'0x'+n.toString(16).toUpperCase();
function offset(textValue){const t=String(textValue).trim(),n=/^0x[0-9a-f]+$/i.test(t)?parseInt(t,16):/^\d+$/.test(t)?Number(t):NaN;if(!Number.isInteger(n)||n<0||n%0x1000)throw Error('Offset: a multiple of 0x1000, for example 0x10000');return n;}
function md5hex(bytes){
 const K=new Uint32Array(64),S=[7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
 for(let i=0;i<64;i++)K[i]=Math.floor(Math.abs(Math.sin(i+1))*2**32);
 const n=bytes.length,len=((n+8)>>6)+1<<6,m=new Uint8Array(len);m.set(bytes);m[n]=0x80;
 const dv=new DataView(m.buffer);dv.setUint32(len-8,n*8>>>0,true);dv.setUint32(len-4,Math.floor(n/0x20000000),true);
 let a0=0x67452301,b0=0xefcdab89,c0=0x98badcfe,d0=0x10325476;
 for(let o=0;o<len;o+=64){
  let a=a0,b=b0,c=c0,d=d0;
  for(let i=0;i<64;i++){
   let f,g;
   if(i<16){f=(b&c)|(~b&d);g=i;}else if(i<32){f=(d&b)|(~d&c);g=(5*i+1)%16;}else if(i<48){f=b^c^d;g=(3*i+5)%16;}else{f=c^(b|~d);g=(7*i)%16;}
   const t=d;d=c;c=b;const x=(a+f+K[i]+dv.getUint32(o+g*4,true))|0,s=S[(i>>4)*4+(i&3)];b=(b+((x<<s)|(x>>>(32-s))))|0;a=t;
  }
  a0=(a0+a)|0;b0=(b0+b)|0;c0=(c0+c)|0;d0=(d0+d)|0;
 }
 return [a0,b0,c0,d0].map(v=>[0,8,16,24].map(s=>((v>>>s)&255).toString(16).padStart(2,'0')).join('')).join('');
}
async function sha256hex(bytes){const h=await crypto.subtle.digest('SHA-256',bytes);return [...new Uint8Array(h)].map(x=>x.toString(16).padStart(2,'0')).join('');}
return {CHIPS,inspect,label,version,newer,hex,offset,md5hex,sha256hex};
});
