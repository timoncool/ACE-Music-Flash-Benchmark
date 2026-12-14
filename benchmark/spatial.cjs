'use strict';
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {read,mean,med}=require('./score.cjs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const run=(f,args)=>cp.execFileSync(f,args,{encoding:'utf8',windowsHide:true,maxBuffer:64*1024**2});
const db=x=>10*Math.log10(Math.max(x,1e-14));
const spec='[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0-0.5*c1,acrossover=split=250 2000 5000 10000 16000 20000:order=8th[b0][b1][b2][b3][b4][b5][b6];[b0][b1][b2][b3][b4][b5][b6]amerge=inputs=7,asetnsamples=n=4800:p=0,astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall=none,ametadata=print:file=-[bands]';
const sum=a=>a.reduce((s,x)=>s+x,0);
function spatial(file,sr){
 assert([44100,48000].includes(+sr));
 const r=run(process.env.FFMPEG_EXE||'ffmpeg.exe',['-nostdin','-hide_banner','-v','error','-threads','1','-i',file,'-filter_complex',spec.replace('n=4800:','n='+sr/10+':'),'-map','[bands]','-f','null','-']);
 const frames=[];
 for(const v of r.split('frame:').slice(1)){
  const a=Array.from(v.matchAll(/astats\.(\d+)\.RMS_level=(.*)/g),m=>m[2]==='-inf'?0:10**(+m[2]/10));
  assert.equal(a.length,14);
  const bands=Array.from({length:6},(_,i)=>a[2*i]+a[2*i+1]);
  const energy=sum(bands);
  if(db(energy)<=-70)continue;
  const high=db((bands[4]+bands[5])/energy);
  frames.push({a,db:db(energy),time:+v.match(/pts_time:(\S+)/)[1],high,hf16:db(bands[5]/energy),p:bands.map(y=>y/energy)});
 }
 assert(frames.length>=10);
 const cut=med(frames.map(x=>x.db)),d=frames.filter(x=>x.db>=cut),q=frames.filter(x=>x.db<cut);
 function widths(rows){return Array.from({length:6},(_,i)=>{
   const m=sum(rows.map(t=>t.a[2*i])),s=sum(rows.map(t=>t.a[2*i+1]));
   return m+s>1e-14?db(s)-db(m):null;
 })}
 const avg=(x,j)=>med(x.map(y=>y[j]));
 const impulse=d.reduce((a,b)=>b.high>a.high?b:a);
 const hi=avg(d,'high'),low=q.length?avg(q,'high'):null;
 const width=widths(frames);
 const momentary=frames.filter(t=>t.db>=cut&&t.p[4]>0).map(t=>({t:t.time,v:db(t.a[9])-db(t.a[8])})).sort((a,b)=>b.v-a.v);
 const stereo=Array.from({length:6},(_,i)=>db(sum(frames.map(t=>t.a[2*i]+t.a[2*i+1]))));
 const measure={frameCount:frames.length,high:hi,quietHigh:low,highDelta:low===null?null:hi-low,
  treblePeak:impulse.time,widestHigh:momentary[0]?.t??null,air:avg(d,'hf16'),width,denseWidth:widths(d),quietWidth:widths(q),
  relative:stereo.map(v=>v-db(sum(stereo.map(x=>10**(x/10))))),spaceMedian:med(width.slice(1,5).filter(Number.isFinite))};
 return measure;
}
module.exports={spatial};
if(require.main===module){
 process.chdir(__dirname);
 const byKey=new Map(run('rg.exe',['--files','--no-ignore','-i','-g','*.flac','-g','*.mp3',process.env.REFERENCE_MUSIC_DIR || (()=>{throw Error('Set REFERENCE_MUSIC_DIR for the optional reference scan')})()]).trim().split(/\r?\n/).map(f=>[hash(f),f]));
 const base=path.resolve('../../../../YuE2-Flash-AB');
 fs.mkdirSync('stereo',{recursive:true});
 const a=read('sound.json').all,skip=read('mp3-check.json').map(x=>x.id);
 for(let j=+(process.argv[2]||0);j<a.length;j+=+(process.argv[3]||1)){
  const t=a[j];if(skip.includes(t.id))continue;
  const c=read('meters/'+t.id+'.json'),f=t.uri?path.join(base,t.uri):byKey.get(c.sourceKey);
  assert(f&&hash(f)===c.sourceKey&&fs.statSync(f).size===c.sourceSize);
  const out='stereo/'+t.id+'.json';if(fs.existsSync(out))continue;
  const x=spatial(f,c.file.sample_rate);
  fs.writeFileSync(out,JSON.stringify(x));console.log(j+1,t.id,(x.high-t.m.high).toFixed(5));
 }
}
