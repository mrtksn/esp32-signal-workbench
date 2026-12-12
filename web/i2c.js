/* I²C probe logic: chip identification by ID registers, magnetometer readout, field maths and a
 * simulated bus for demo mode. No DOM or serial access: transfers come in as xfer(addr, write, read). */
(function(root,factory){const api=factory();if(typeof module==='object')module.exports=api;else root.SignalI2C=api;})(globalThis,()=>{
'use strict';
const hex2=n=>n.toString(16).toUpperCase().padStart(2,'0');
const address=a=>'0x'+hex2(a);
const toHex=bytes=>bytes.map(hex2).join('');
function fromHex(text){const clean=String(text??'').replace(/0x/gi,'').replace(/[\s,]/g,'');if(clean.length%2||/[^0-9a-f]/i.test(clean))throw Error('Use whole hex bytes, for example 0A 1B.');return clean.match(/../g)?.map(b=>parseInt(b,16))||[];}
const i16le=(b,i)=>{const v=b[i]|b[i+1]<<8;return v&0x8000?v-0x10000:v;};
const i16be=(b,i)=>{const v=b[i]<<8|b[i+1];return v&0x8000?v-0x10000:v;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

/* Magnetometers return {x,y,z} in µT in the chip's own axes, plus ready/overflow flags.
 * id: register read for identification; match: bytes → variant (truthy) or null.
 * init: register writes [reg, value] that start continuous measurement.
 * trigger/waitMs: a write that starts one measurement, before each read.
 * retries: failed reads to retry 25 ms apart before the bus is reset and the chip restarted.
 * decode may flag stopped (the chip fell back to standby: restart it) or invalid (skip the reading). */
const AK={0x05:['AK09911',.6],0x04:['AK09912',.15],0x08:['AK09913',.15],0x10:['AK09915',.15],0x09:['AK09916',.15],0x0C:['AK09918',.15]};
const IMU={0x68:'MPU-6050',0x70:'MPU-6500',0x71:'MPU-9250',0x73:'MPU-9255',0x19:'MPU-6886',0x12:'ICM-20602',0x98:'ICM-20689'};
const BARO={0x55:'BMP180',0x58:'BMP280',0x60:'BME280',0x61:'BME680'};
const CHIPS=[
 {key:'ak0991x',name:'AKM AK0991x',kind:'Magnetometer',addrs:[0x0C,0x0D,0x0E,0x0F],id:{reg:0x00,len:2},match:b=>b[0]===0x48&&AK[b[1]]?{name:AK[b[1]][0],scale:AK[b[1]][1]}:null,
  trigger:[0x31,0x01],waitMs:10,read:{reg:0x10,len:9},decode:(b,v)=>({x:i16le(b,1)*v.scale,y:i16le(b,3)*v.scale,z:i16le(b,5)*v.scale,ready:!!(b[0]&1),overflow:!!(b[8]&8)})},
 {key:'ak8963',name:'AKM AK8963',kind:'Magnetometer',addrs:[0x0C,0x0D,0x0E,0x0F],id:{reg:0x00,len:1},match:b=>b[0]===0x48?{name:'AK8963'}:null,
  trigger:[0x0A,0x11],waitMs:10,read:{reg:0x02,len:8},decode:b=>({x:i16le(b,1)*.15,y:i16le(b,3)*.15,z:i16le(b,5)*.15,ready:!!(b[0]&1),overflow:!!(b[7]&8)})},
 {key:'ist8310',name:'iSentek IST8310',kind:'Magnetometer',addrs:[0x0C,0x0D,0x0E,0x0F],id:{reg:0x00,len:1},match:b=>b[0]===0x10?{name:'IST8310'}:null,
  init:[[0x41,0x24],[0x42,0xC0]],trigger:[0x0A,0x01],waitMs:10,read:{reg:0x02,len:7},decode:b=>({x:i16le(b,1)*.3,y:i16le(b,3)*.3,z:i16le(b,5)*.3,ready:!!(b[0]&1),overflow:false})},
 {key:'qmc5883l',name:'QST QMC5883L',kind:'Magnetometer',addrs:[0x0D],id:{reg:0x0D,len:1},match:b=>b[0]===0xFF?{name:'QMC5883L',weak:true}:null,
  init:[[0x0B,0x01],[0x09,0x1D]],read:{reg:0x00,len:7},decode:b=>({x:i16le(b,0)/30,y:i16le(b,2)/30,z:i16le(b,4)/30,ready:!!(b[6]&1),overflow:!!(b[6]&2)})},
 {key:'hmc5883l',name:'Honeywell HMC5883L',kind:'Magnetometer',addrs:[0x1E],id:{reg:0x0A,len:3},match:b=>b[0]===0x48&&b[1]===0x34&&b[2]===0x33?{name:'HMC5883L'}:null,
  init:[[0x00,0x78],[0x01,0x20],[0x02,0x00]],read:{reg:0x03,len:6},decode:b=>{const x=i16be(b,0),z=i16be(b,2),y=i16be(b,4);return {x:x/10.9,y:y/10.9,z:z/10.9,ready:true,overflow:[x,y,z].includes(-4096)};}},
 {key:'lis3mdl',name:'ST LIS3MDL',kind:'Magnetometer',addrs:[0x1C,0x1E],id:{reg:0x0F,len:1},match:b=>b[0]===0x3D?{name:'LIS3MDL'}:null,
  init:[[0x20,0x70],[0x21,0x00],[0x23,0x0C],[0x24,0x40],[0x22,0x00]],read:{reg:0xA8,len:6},decode:b=>({x:i16le(b,0)/68.42,y:i16le(b,2)/68.42,z:i16le(b,4)/68.42,ready:true,overflow:false})},
 {key:'lis2mdl',name:'ST LIS2MDL',kind:'Magnetometer',addrs:[0x1E],id:{reg:0x4F,len:1},match:b=>b[0]===0x40?{name:'LIS2MDL'}:null,
  init:[[0x60,0x8C],[0x62,0x10]],read:{reg:0x68,len:6},decode:b=>({x:i16le(b,0)*.15,y:i16le(b,2)*.15,z:i16le(b,4)*.15,ready:true,overflow:false})},
 /* QMC7983: the QMC5883L register map with ID 0x32. Measured on a robot-vacuum compass board (0x2D): it
    needs a read at least every ~150 ms in continuous mode; left alone it NACKs, then resets to standby
    after a few seconds. Faster than 10 Hz or 64× oversampling its readings break up on that board.
    Its status register never shows data-ready; −32768 on every axis is its no-data value. */
 {key:'qmc7983',name:'QST QMC7983',kind:'Magnetometer',addrs:[0x2C,0x2D],id:{reg:0x0D,len:1},match:b=>b[0]===0x32?{name:'QMC7983'}:null,
  init:[[0x0B,0x01],[0x09,0xD1]],retries:10,read:{reg:0x00,len:10},
  decode:b=>{const x=i16le(b,0),y=i16le(b,2),z=i16le(b,4);return {x:x/30,y:y/30,z:z/30,ready:true,overflow:!!(b[6]&2),stopped:!(b[9]&3),invalid:x===-32768&&y===-32768&&z===-32768||!(b[9]&3)};}},
 {key:'qmc5883p',name:'QST QMC5883P',kind:'Magnetometer',addrs:[0x2C],id:{reg:0x00,len:1},match:b=>b[0]===0x80?{name:'QMC5883P'}:null,
  init:[[0x29,0x06],[0x0B,0x08],[0x0A,0xCD]],read:{reg:0x01,len:6},decode:b=>({x:i16le(b,0)/37.5,y:i16le(b,2)/37.5,z:i16le(b,4)/37.5,ready:true,overflow:false})},
 {key:'mmc5603',name:'MEMSIC MMC5603',kind:'Magnetometer',addrs:[0x30],id:{reg:0x39,len:1},match:b=>b[0]===0x10?{name:'MMC5603'}:null,
  init:[[0x1C,0x00],[0x1A,50],[0x1B,0xA0],[0x1D,0x10]],read:{reg:0x00,len:9},decode:b=>{const axis=(i,extra)=>((b[i]<<12|b[i+1]<<4|extra>>4)-524288)/163.84;return {x:axis(0,b[6]),y:axis(2,b[7]),z:axis(4,b[8]),ready:true,overflow:false};}},
 {key:'mmc5983',name:'MEMSIC MMC5983MA',kind:'Magnetometer',addrs:[0x30],id:{reg:0x2F,len:1},match:b=>b[0]===0x30?{name:'MMC5983MA'}:null,
  init:[[0x09,0x20],[0x0A,0x00],[0x0B,0x0C]],read:{reg:0x00,len:7},decode:b=>{const axis=(i,shift)=>((b[i]<<10|b[i+1]<<2|(b[6]>>shift)&3)-131072)/163.84;return {x:axis(0,6),y:axis(2,4),z:axis(4,2),ready:true,overflow:false};}},
 {key:'mmc3630',name:'MEMSIC MMC3630KJ',kind:'Magnetometer',addrs:[0x30],id:{reg:0x2F,len:1},match:b=>b[0]===0x0A?{name:'MMC3630KJ'}:null},
 {key:'bmm150',name:'Bosch BMM150',kind:'Magnetometer',addrs:[0x10,0x11,0x12,0x13],id:{reg:0x40,len:1},match:b=>b[0]===0x32?{name:'BMM150'}:null},
 {key:'mpu',name:'InvenSense IMU',kind:'IMU',addrs:[0x68,0x69],id:{reg:0x75,len:1},match:b=>IMU[b[0]]?{name:IMU[b[0]]}:null},
 {key:'icm20948',name:'InvenSense ICM-20948',kind:'IMU',addrs:[0x68,0x69],id:{reg:0x00,len:1},match:b=>b[0]===0xEA?{name:'ICM-20948'}:null},
 {key:'bmx',name:'Bosch barometer',kind:'Barometer',addrs:[0x76,0x77],id:{reg:0xD0,len:1},match:b=>BARO[b[0]]?{name:BARO[b[0]]}:null},
 {key:'bmp3',name:'Bosch BMP3xx',kind:'Barometer',addrs:[0x76,0x77],id:{reg:0x00,len:1},match:b=>b[0]===0x50?{name:'BMP388'}:b[0]===0x60?{name:'BMP390'}:null}
];
/* What commonly sits at an address, when no ID register confirms a chip. Guesses, labelled as such. */
const HINTS=[[0x0C,0x0F,'AK09xx / IST8310 / MLX90393 magnetometer'],[0x10,0x13,'BMM150 magnetometer (reads 0 while asleep), VEML7700 light'],[0x1C,0x1C,'LIS3MDL magnetometer, MMA845x accelerometer'],[0x1D,0x1D,'ADXL345 / MMA845x accelerometer'],[0x1E,0x1E,'HMC5883L / LIS3MDL / LIS2MDL magnetometer'],[0x23,0x23,'BH1750 light sensor'],[0x29,0x29,'VL53L0X / VL53L1X distance, TCS34725 colour'],[0x2C,0x2D,'QMC5883P (0x2C) / QMC7983 magnetometer'],[0x30,0x30,'MEMSIC MMC magnetometer'],[0x38,0x38,'AHT10 / AHT20 humidity'],[0x3C,0x3D,'SSD1306 / SH1106 OLED display'],[0x40,0x45,'INA219 / INA226 / INA3221 power monitor, PCA9685, SHT3x (0x44/0x45), HTU21D / Si7021 (0x40)'],[0x48,0x4B,'ADS1115 / ADS1015 ADC, TMP102 temperature'],[0x50,0x57,'24Cxx EEPROM, MAX30102 (0x57)'],[0x52,0x52,'VL53L0X / TOF-style rangefinder'],[0x5A,0x5A,'MLX90614 / CCS811'],[0x5C,0x5C,'AM2320 humidity'],[0x68,0x69,'MPU-6050 family IMU, DS3231 / DS1307 clock'],[0x76,0x77,'BMP / BME barometer, MS5611']];
function hints(addr){return HINTS.filter(([a,b])=>addr>=a&&addr<=b).map(h=>h[2]);}
function chip(key){return CHIPS.find(c=>c.key===key);}
const live=c=>!!(c&&c.read&&c.decode);

/* Reads each candidate's ID register (read-only) and returns the first match, with its evidence. */
/* Read-only identification. Every chip that can sit at the address has its ID register read (each
   register once). A match must read the same again 20 ms later, since an ID register never changes and a
   data register that happens to hold the ID byte usually does. When several chips fit, the strongest
   signature wins (several ID bytes, then one, then a weak one) and the others are named in the evidence. */
async function identify(addr,xfer){
 const cache=new Map(),tried=[],matches=[];
 const read=async c=>{const key=c.id.reg+':'+c.id.len;if(!cache.has(key)){try{cache.set(key,await xfer(addr,[c.id.reg],c.id.len));}catch(e){cache.set(key,{error:e.message});}}return cache.get(key);};
 for(const c of CHIPS.filter(c=>c.addrs.includes(addr))){
  const bytes=await read(c);
  if(bytes.error){tried.push(`reg ${address(c.id.reg)}: ${bytes.error}`);continue;}
  const variant=c.match(bytes),evidence=`reg ${address(c.id.reg)}${c.id.len>1?'…':''} = ${bytes.map(hex2).join(' ')}`;
  if(!variant){tried.push(evidence);continue;}
  await sleep(20);let again;try{again=await xfer(addr,[c.id.reg],c.id.len);}catch(e){again=null;}
  if(!again||toHex(again)!==toHex(bytes)){tried.push(evidence+` then ${again?again.map(hex2).join(' '):'no reply'}: changing, so data rather than an ID`);continue;}
  matches.push({c,variant,evidence,strength:variant.weak?0:c.id.len>1?2:1});
 }
 if(matches.length){
  const [best,...others]=matches.sort((a,b)=>b.strength-a.strength),{c,variant}=best;
  const note=(variant.weak?' (a weak signature: many chips read FF there)':'')+(others.length?` · also fits ${others.map(m=>m.variant.name).join(', ')}`:'');
  return {addr,key:c.key,name:variant.name,family:c.name,kind:c.kind,variant,evidence:best.evidence+note,live:live(c),hints:[]};
 }
 return {addr,key:null,name:null,kind:null,variant:null,evidence:tried.length?'No ID match · '+tried.join(' · '):'No known chip uses this address',live:false,hints:hints(addr)};
}
async function start(device,xfer,reset){
 const c=chip(device.key),run=async()=>{for(const [reg,value] of c?.init||[])await xfer(device.addr,[reg,value],0);};
 try{await run();}catch(e){if(!c?.retries||!reset)throw e;await reset();await run();}
}
/* reset: an optional bus recovery (the page runs a scan) for a chip that stops answering. */
async function sample(device,xfer,reset){
 const c=chip(device.key);if(!live(c))throw Error('No live readout for this chip yet; dump its registers instead.');
 const read=async()=>{let error;for(let i=0;i<=(c.retries||0);i++){try{return await xfer(device.addr,[c.read.reg],c.read.len);}catch(e){error=e;if(i<(c.retries||0))await sleep(25);}}throw error;};
 if(c.trigger){await xfer(device.addr,c.trigger,0);await sleep(c.waitMs||10);}
 let bytes;
 try{bytes=await read();}
 catch(e){if(!c.retries||!reset)throw e;await reset();await start(device,xfer);await sleep(120);bytes=await read();}
 const s=c.decode(bytes,device.variant||{});
 if(s.stopped)await start(device,xfer);
 return {...s,raw:toHex(bytes)};
}
/* Field strength and the field's angle in the chip's X–Y plane (degrees, 0–360, counter-clockwise from +X). */
function field(v,offset={x:0,y:0,z:0}){const x=v.x-offset.x,y=v.y-offset.y,z=v.z-offset.z;return {magnitude:Math.hypot(x,y,z),angle:(Math.atan2(y,x)*180/Math.PI+360)%360};}
/* Hard-iron estimate in the X–Y plane. Turning the board flat traces a circle of X/Y readings whose
   centre is the offset. A least-squares circle fit gives that centre; it counts only once the readings
   cover at least 10 of 12 30° sectors around it, because a partial arc fits a false centre. */
function fitCircle(points){
 const n=points.length;if(n<8)return null;
 let sx=0,sy=0,sxx=0,syy=0,sxy=0,sxz=0,syz=0,sz=0;
 for(const {x,y} of points){const z=x*x+y*y;sx+=x;sy+=y;sxx+=x*x;syy+=y*y;sxy+=x*y;sxz+=x*z;syz+=y*z;sz+=z;}
 /* x²+y²+Dx+Ey+F=0 → solve [[sxx,sxy,sx],[sxy,syy,sy],[sx,sy,n]]·[D,E,F] = −[sxz,syz,sz] */
 const a=[[sxx,sxy,sx,-sxz],[sxy,syy,sy,-syz],[sx,sy,n,-sz]];
 for(let c=0;c<3;c++){let r=c;for(let i=c+1;i<3;i++)if(Math.abs(a[i][c])>Math.abs(a[r][c]))r=i;[a[c],a[r]]=[a[r],a[c]];if(Math.abs(a[c][c])<1e-9)return null;for(let i=0;i<3;i++)if(i!==c){const f=a[i][c]/a[c][c];for(let k=c;k<4;k++)a[i][k]-=f*a[c][k];}}
 const D=a[0][3]/a[0][0],E=a[1][3]/a[1][1],F=a[2][3]/a[2][2],x=-D/2,y=-E/2,r2=x*x+y*y-F;
 return r2>0&&Number.isFinite(r2)?{x,y,radius:Math.sqrt(r2)}:null;
}
function tracker(limit=1200){
 const points=[];
 return {
  add(v){points.push({x:v.x,y:v.y});if(points.length>limit)points.shift();},
  get count(){return points.length;},
  /* Sectors of 12 covered around the fitted centre (or around the mean before a fit exists). */
  coverage(){const fit=fitCircle(points),c=fit||{x:points.reduce((t,p)=>t+p.x,0)/(points.length||1),y:points.reduce((t,p)=>t+p.y,0)/(points.length||1)};const bins=new Set();for(const p of points)if(Math.hypot(p.x-c.x,p.y-c.y)>.3*(fit?.radius||1))bins.add(Math.floor(((Math.atan2(p.y-c.y,p.x-c.x)+Math.PI)/(2*Math.PI))*12)%12);return bins.size;},
  offset(){
   const fit=fitCircle(points);if(!fit||fit.radius<5||this.coverage()<10)return null;
   const rms=Math.sqrt(points.reduce((t,p)=>t+(Math.hypot(p.x-fit.x,p.y-fit.y)-fit.radius)**2,0)/points.length);
   return rms<.3*fit.radius?{x:fit.x,y:fit.y,z:0,radius:fit.radius,rms}:null;
  }};
}

/* A simulated bus: a QMC5883L being turned by hand (Earth's field plus a hard-iron offset) and a BMP280. */
class DemoBus{
 constructor(now=()=>Date.now()){this.now=now;this.devices=new Map([[0x0D,{regs:new Uint8Array(256),pointer:0,before:r=>this.qmc(r)}],[0x76,{regs:new Uint8Array(256),pointer:0}]]);this.devices.get(0x0D).regs[0x0D]=0xFF;this.devices.get(0x76).regs[0xD0]=0x58;}
 qmc(regs){
  const t=this.now()/1000,heading=t*.6,tilt=Math.sin(t*.37)*.14,h=20,v=-42;
  const x=h*Math.cos(heading)+v*Math.sin(tilt)+6,y=h*Math.sin(heading)-3,z=v*Math.cos(tilt)+h*Math.cos(heading)*Math.sin(-tilt)*.2+2;
  if(!(regs[0x09]&3))return;
  [x,y,z].forEach((uT,i)=>{const raw=Math.round(uT*30+(Math.random()-.5)*6)&0xFFFF;regs[2*i]=raw&255;regs[2*i+1]=raw>>8;});regs[0x06]=1;
 }
 scan(bus){return {sda:bus.sda,scl:bus.scl,pullups:bus.pullups,externalPullups:{sda:true,scl:true},idleHigh:{sda:true,scl:true},found:[...this.devices.keys()].sort((a,b)=>a-b),scanned:true,timeout:false,demo:true};}
 async xfer(addr,write,read){
  const d=this.devices.get(addr);if(!d)throw Error(`No acknowledge from ${address(addr)} (simulated)`);
  if(write.length){d.pointer=write[0];for(let i=1;i<write.length;i++)d.regs[(write[0]+i-1)&255]=write[i];}
  if(read&&d.before&&d.pointer<=0x06)d.before(d.regs);
  const out=[];for(let i=0;i<read;i++)out.push(d.regs[(d.pointer+i)&255]);return out;
 }
}
return {CHIPS,HINTS,hints,chip,live,identify,start,sample,field,tracker,fitCircle,DemoBus,toHex,fromHex,address,hex2};
});
