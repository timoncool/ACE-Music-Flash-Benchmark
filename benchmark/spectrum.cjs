'use strict';
// Spectral measurements come from FFmpeg. The input is never written, resampled or downmixed.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {read,mean,med}=require('./score.cjs');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const run=(prog,args)=>cp.execFileSync(prog,args,{windowsHide:true,encoding:'utf8',maxBuffer:96*1024**2});
const ff=process.env.FFMPEG_EXE||'ffmpeg.exe';
const base=path.resolve(__dirname,'../../../../YuE2-Flash-AB');
const log=x=>10*Math.log10(Math.max(x,1e-14));
const power=x=>10**(x/10);
const pct=(a,p)=>{const v=a.slice().sort((a,b)=>a-b);return v[Math.floor((v.length-1)*p)]};
const iqr=a=>pct(a,.75)-pct(a,.25);
const entropy=a=>-a.reduce((s,p)=>s+(p>0?p*Math.log2(p):0),0);
const avgDist=a=>a[0].map((_,i)=>mean(a.map(x=>x[i])));
const js=a=>Math.max(0,entropy(avgDist(a))-mean(a.map(entropy)));
const marks=a=>a.reduce((p,r)=>r.v>p.v?r:p);
const num=s=>s==='-inf'?-Infinity:Number(s);
const spectrum='aformat=sample_fmts=fltp:channel_layouts=stereo,aspectralstats=win_size=4096:win_func=hann:overlap=0.5:measure=centroid+spread+crest+rolloff+flux+flatness,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:file=-';
const split='[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,acrossover=split=250 2000 5000 10000 16000 20000:order=8th[b0][b1][b2][b3][b4][b5][b6];[b0][b1][b2][b3][b4][b5][b6]amerge=inputs=7,asetnsamples=n=4800:p=0,astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall=none,ametadata=print:file=-[bands]';
function analyze(file,sr){
 assert([44100,48000].includes(sr),'Expected 44.1 or 48 kHz stereo');
 const probe=JSON.parse(run('ffprobe.exe',['-v','error','-select_streams','a:0','-show_entries','stream=sample_rate,channels','-of','json',file])).streams[0];
 assert.equal(+probe.sample_rate,sr);assert.equal(probe.channels,2);
 const data=args=>run(ff,['-v','error','-hide_banner','-nostdin','-threads','1','-i',file,...args,'-f','null','-']);
 const b=data(['-filter_complex',split.replace('n=4800:', 'n='+sr/10+':'),'-map','[bands]']);
 const windows=[];
 for(const row of b.split('frame:').slice(1)){
   const a=Array.from(row.matchAll(/astats\.(\d+)\.RMS_level=(.*)/g),v=>power(num(v[2])));
   assert.equal(a.length,14);
   const stereo=Array.from({length:7},(_,i)=>[a[2*i],a[2*i+1]]);
   const sum=stereo.map(([l,r])=>l+r),full=sum.slice(0,6).reduce((x,y)=>x+y,0);
   if(!(full>0))continue;
   windows.push({time:+row.match(/pts_time:(\S+)/)[1],db:log(full/2),p:sum.slice(0,6).map(x=>x/full),
    hf:log((sum[4]+sum[5])/full),hf16:log(sum[5]/full),ultra:log(sum[6]/full)});
 }
 const active=windows.filter(x=>x.db>-70),cut=med(active.map(x=>x.db)),hot=active.filter(x=>x.db>=cut);
 assert(hot.length>5,'Audio has too few measurable frames');
 const group=new Map();
 for(const x of active){const k=Math.floor(x.time/3);if(!group.has(k))group.set(k,[]); group.get(k).push(x)}
 const parts=Array.from(group.entries()).filter(([,v])=>v.length>=15).map(([i,v])=>({time:i*3,p:avgDist(v.map(x=>x.p)),hf:med(v.map(x=>x.hf)),db:med(v.map(x=>x.db)),texture:js(v.map(x=>x.p))}));
 assert(parts.length,'Audio too short');
 const rich=marks(parts.map(x=>({v:x.texture,t:x.time})));
 const bright=marks(parts.filter(x=>x.db>=med(parts.map(y=>y.db))).map(x=>({v:x.hf,t:x.time})));
 const bands=Array.from({length:6},(_,i)=>med(hot.map(x=>log(x.p[i]))));
 const x=data(['-map','0:a:0','-af',spectrum]);
 const frames=[];
 for(const row of x.split('frame:').slice(1)){
   const level=num(row.match(/Overall.RMS_level=(.*)/)?.[1]);
   if(!(level>-70)) continue;
   const z={level};for(let [,ch,name,v] of row.matchAll(/aspectralstats\.(1|2)\.(\w+)=(.*)/g))z[name+ch]=num(v);
   if(Object.keys(z).length===13&&Object.values(z).every(Number.isFinite))frames.push(z);
 }
 assert(frames.length>10,'No spectral measurements');
 const rmsCut=med(frames.map(x=>x.level)),dense=frames.filter(x=>x.level>=rmsCut);
 const descriptor=(k,what=med,source=dense)=>mean(['1','2'].map(ch=>what(source.map(v=>k==='flux'?v[k+ch]/Math.sqrt(power(v.level)):v[k+ch]))));
 const stats={centroid:descriptor('centroid'),spread:descriptor('spread'),rolloff:descriptor('rolloff'),
  rollHigh:descriptor('rolloff',a=>pct(a,.9)),flatness:descriptor('flatness'),crest:descriptor('crest'),
  flux:descriptor('flux'),colour:descriptor('centroid',iqr,frames),edgeChange:descriptor('rolloff',iqr,frames),
  effectiveBands:2**med(hot.map(x=>entropy(x.p))),texture:js(active.map(x=>x.p)),sections:js(parts.map(x=>x.p)),
  high:med(hot.map(x=>x.hf)),air:med(hot.map(x=>x.hf16)),highIqr:iqr(active.map(x=>x.hf))};
 assert(Object.values(stats).every(Number.isFinite));
 return {stats,bands,rich,bright,parts,windows:hot.length,spectralFrames:dense.length};
}
module.exports={analyze};
if(require.main===module){
 process.chdir(__dirname);
 const lib=read('collection.json').catalogue,ffver=run(ff,['-version']).split(/\r?\n/)[0];
 assert.equal(ffver,read(path.join(base,'benchmark/results/report.json')).protocol.ffmpeg);
 const files=run('rg.exe',['--files','--no-ignore','-i','-g','*.flac','-g','*.mp3',process.env.REFERENCE_MUSIC_DIR || (()=>{throw Error('Set REFERENCE_MUSIC_DIR for the optional reference scan')})()]).trim().split(/\r?\n/);
 const refs=new Map(files.map(f=>[sha(f),f]));
 fs.mkdirSync('spectra',{recursive:true});
 const tracks=read(path.join(base,'listen.json')),a=[...tracks,...lib];
 const i=+(process.argv[2]||0),n=+(process.argv[3]||1);
 for(let j=i;j<a.length;j+=n){
  const t=a[j],m=read('meters/'+t.id+'.json'),f=t.uri?path.join(base,t.uri):refs.get(m.sourceKey);
  assert(f&&sha(f)===m.sourceKey&&fs.statSync(f).size===m.sourceSize);
  const out='spectra/'+t.id+'.json';
  if(fs.existsSync(out))continue;
  const result=analyze(f,m.file.sample_rate);
  fs.writeFileSync(out,JSON.stringify({ffver,id:t.id,...result}));
  console.log(j+1,t.id);
 }
}
