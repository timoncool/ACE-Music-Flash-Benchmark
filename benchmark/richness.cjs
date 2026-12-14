'use strict';
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {read,mean,med,score,features}=require('./score.cjs'),{analyze}=require('./spectrum.cjs');
// Equal importance per requested sound attribute, NOT a perceptual-quality model.
const families={fullness:['effectiveBands'],motion:['texture','sections','highIqr'],treble:['high'],space:['side']};
const percentile=(p,a)=>100*mean(a.map(v=>v<p?1:v===p?.5:0));
const rating=(stats,profile)=>{
 const ranks=Object.fromEntries(Object.entries(profile.values).map(([k,a])=>[k,percentile(stats[k],a)]));
 const domains=Object.fromEntries(Object.entries(families).map(([k,v])=>[k,mean(v.map(n=>ranks[n]))]));
 return {...domains,rich:mean(Object.values(domains)),ranks};
};
const metrics=(t,x)=>({...x.stats,side:t.info.side,mono:t.info.mono,psr:t.info.psrMin,lra:t.info.lra,plr:t.info.plr,
 body:t.info.midDb,bite:t.info.sibilance});
const snap=(t,x,p)=>{const m=metrics(t,x);return {id:t.id,set:t.set,artist:t.artist,engine:t.engine,title:t.title,album:t.album,uri:t.uri,
 bits:t.bits,song:t.song,quant:t.quant,seconds:t.wall,gb:t.delta,rt:t.rt,quality:t.technical,...rating(m,p),m,master:t.domains,
 tp:t.info.tp,flat:t.info.flatRuns,overs:t.raw.overs*100,lufs:t.info.lufs,hz:t.info.hz,odr:t.odr,cover:t.info.cover[8],cues:{...t.cues,bright:x.bright.t,texture:x.rich.t},bands:x.bands,
 parts:t.uri?x.parts.map(v=>[v.time,v.hf,v.texture,v.db]):undefined}};
const pick=(a,k)=>a.map(t=>t[k]??t.m?.[k]);
const avg=(a,k)=>mean(pick(a,k));
const summary=(a,k)=>({avg:avg(a,k),median:med(pick(a,k)),n:a.length});
const pct=(a,p)=>a.slice().sort((a,b)=>a-b)[Math.ceil(a.length*p)-1];
const rollup=a=>Object.fromEntries(['rich','space','motion','fullness','treble','quality','effectiveBands','texture','sections','high','side','air','highIqr','edgeChange','colour','rolloff','flux'].map(k=>{
 const v=pick(a,k);return [k,[pct(v,.1),med(v),pct(v,.9)]];
}));
function run(){
 process.chdir(__dirname);
 const data=read('research.json'),build=read('profile.json'),spec=Object.fromEntries(data.all.map(t=>[t.id,read('spectra/'+t.id+'.json')]));
 const calibration=data.all.filter(t=>t.set==='calibration').map(t=>metrics(t,spec[t.id]));
 const profile={version:'Flash-Sound/1.0',ffmpeg:spec[data.all[0].id].ffver,mixlens:build.mixlens,n:calibration.length,families,
 values:Object.fromEntries(Object.keys(calibration[0]).map(k=>[k,calibration.map(v=>v[k]).sort((a,b)=>a-b)]))};
 const all=data.all.map(t=>snap(t,spec[t.id],profile)),pool=all.filter(t=>t.uri);
 for(const t of all)assert(Number.isFinite(t.rich)&&t.rich>=0&&t.rich<=100);
 const aggregate=a=>{
  const z=a[0],keys=['rich','quality','fullness','motion','treble','space','high','side','effectiveBands','texture','sections','air','highIqr'];
  return {engine:z.engine,artist:z.artist,n:a.length,...Object.fromEntries(keys.map(k=>[k,avg(a,k)])),
   seconds:med(pick(a,'seconds')),gb:med(pick(a,'gb')),rt:med(pick(a,'rt'))};
 };
 const engines=[...new Set(pool.map(t=>t.artist))],bits=[16,8,4];
 const table=engines.map(e=>aggregate(pool.filter(t=>t.artist===e))).sort((a,b)=>b.rich-a.rich);
 const series=engines.flatMap(e=>bits.map(b=>{const a=pool.filter(t=>t.artist===e&&t.bits===b);return {...aggregate(a),bits:b,quant:a[0].quant}})).sort((a,b)=>b.rich-a.rich);
 const sets=Object.fromEntries(['holdout','mp3','calibration','flash'].map(s=>[s,rollup(all.filter(x=>x.set===s))]));
 const pairs=engines.flatMap(e=>[1,2,3].map(s=>[4,8,16].map(b=>pool.find(t=>t.artist===e&&t.song===s&&t.bits===b))));
 const signs=Object.fromEntries(['rich','fullness','motion','treble','space','quality','odr',...Object.keys(pool[0].m)].map(k=>{
  const a=pairs.map(t=>pick(t,k)),diff=a.map(([x,_,y])=>y-x);
  return [k,{up:diff.filter(d=>d>0).length,down:diff.filter(d=>d<0).length,monotone:a.filter(([x,y,z])=>z>y&&y>x).length,delta:med(diff),
    perEngine:engines.map(e=>pairs.filter(t=>t[0].artist===e).filter(t=>pick(t,k)[2]>pick(t,k)[0]).length)}];
 }));
 const sensitivity={};
 for(const omit of ['fullness','motion','treble','space']){
   const axes=Object.keys(families).filter(k=>k!==omit);
   sensitivity[omit]=table.map(t=>[t.artist,mean(axes.map(k=>t[k]))]).sort((a,b)=>b[1]-a[1]);
 }
 for(const omit of [1,2,3])sensitivity['song'+omit]=engines.map(e=>[e,avg(pool.filter(t=>t.artist===e&&t.song!==omit),'rich')]).sort((a,b)=>b[1]-a[1]);
 const csvCell=v=>typeof v==='number'?v:'"'+String(v??'').replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"';
 const csv=(file,a)=>{const keys=[...new Set(a.flatMap(x=>Object.keys(x)))];fs.writeFileSync(file,'\uFEFF'+[keys,...a.map(r=>keys.map(k=>r[k]))].map(v=>v.map(csvCell).join(',')).join('\r\n')+'\r\n')};
 const write=(file,x)=>fs.writeFileSync(file,JSON.stringify(x,null,2)+'\n');
 write('sound-profile.json',profile);write('sound.json',{version:profile.version,table,series,sets,engines,signs,sensitivity,all});
 csv('sound-series.csv',series);csv('sound-tracks.csv',all.map(x=>{const {parts,bands,m,cues,ranks,master,...rest}=x;return {...rest,...m,...master,...Object.fromEntries(Object.entries(cues).map(([k,v])=>['sec_'+k,v])),...Object.fromEntries(bands.map((v,i)=>['band'+i,v]))}}));
 csv('sound-pairs.csv',pairs.flatMap(a=>Object.keys(signs).map(k=>{const [v4,v8,v16]=pick(a,k);return {engine:a[0].engine,title:a[0].title,metric:k,v4,v8,v16,delta_16_4:v16-v4,ordered:v4<v8&&v8<v16}})));
 const h=path.resolve(__dirname,'dashboard.html');
 if(fs.existsSync(h))fs.writeFileSync('index.html',fs.readFileSync(h,'utf8').replace('/*DATA*/null',()=>JSON.stringify({table,series,sets,signs,engines,all}).replaceAll('<','\\u003c')));
 for(const t of [...table,...series])console.log(t.artist,t.quant||'',...['rich','fullness','motion','treble','space','quality'].map(k=>t[k].toFixed(1)));
 console.log('16>4',signs.rich,sets.holdout.rich);
}
module.exports={rating,metrics,snap};
if(require.main!==module){}else if(process.argv[2]==='--report')run();
else{
 const files=process.argv.slice(2).flatMap(f=>fs.statSync(f).isDirectory()?fs.readdirSync(f).sort().filter(x=>/\.(?:flac|mp3|wav)$/i.test(x)).map(x=>path.join(f,x)):[f]);
 if(!files.length)throw Error('node richness.cjs <WAV|FLAC|MP3|dir> [...]');
 const pr=read(path.join(__dirname,'sound-profile.json')),b=read(path.join(__dirname,'profile.json'));
 const exe=process.env.MIXLENS_EXE||path.resolve(__dirname,'../mixlens-bin/mixlens.exe');
 const sha=crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
 const ver=cp.execFileSync(process.env.FFMPEG_EXE||'ffmpeg.exe',['-version'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/)[0];
 if(sha!==b.mixlens||ver!==pr.ffmpeg)console.error('Different binaries; record versions before comparison');
 for(const f of files)try{
   const p=path.resolve(f),m=JSON.parse(cp.execFileSync(exe,['analyze',p,'--master'],{windowsHide:true,encoding:'utf8',maxBuffer:64*1024**2}));
   assert.equal(m.schema,1);
   const v=score(features(m),b),x=analyze(p,m.file.sample_rate);
   const result=snap({...v,id:m.file.file_name,title:m.file.file_name,set:'local'},x,pr);
   const ms=require('./spatial.cjs').spatial(p,m.file.sample_rate);
   console.log(JSON.stringify({version:pr.version,mixlens:sha,ffmpeg:ver,...result,ms}));
 }catch(e){console.error(f,e.message);process.exitCode=1}
}
