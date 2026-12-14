'use strict';
// MixLens is the meter. This module reads its JSON; no signal processing or inference.
const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),assert=require('node:assert/strict');
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const med=a=>{const x=a.slice().sort((a,b)=>a-b);return (x[(x.length-1)>>1]+x[x.length>>1])/2};
const axes={dynamics:['density'],peaks:['overs','flat'],stereo:['phase','mono','bass','balance'],tone:['body','bite','sub','presence','top']};
const version='Flash-Master/2.0';
function features(m){
 const l=m.loudness,p=l.peak_map,s=m.stereo,f=m.spectrum,h=l.short_term_hop_s;
 assert.equal(h,.5);assert.equal(m.file.channels,2);assert(m.file.sample_rate>=44100);
 assert(l.integrated_lufs>-70&&m.file.duration_s>=3,'No measurable audio');
 assert(p&&Array.isArray(p.tp_blocks),'MixLens: missing true-peak blocks');
 const tp=p.tp_blocks;
 assert(tp.length===Math.ceil(m.file.duration_s*10-1e-6));
 assert(tp.every(Number.isFinite),'Invalid peak measurements');
 // Exclude truncated end and warm-up. Match 30 true-peak blocks to each full 3 s reading.
 const w=[];
 for(let i=5;i<l.short_term.length;i++){
  const end=(i+1)*5,lu=l.short_term[i];
  if(end>m.file.duration_s*10+1e-7||!Number.isFinite(lu)||lu<=-70)continue;
  const peak=Math.max(...tp.slice(end-30,end));
  w.push({start:(end-30)/10,end:end/10,lu,psr:peak-lu});
 }
 assert(w.length,'No eligible 3 s readings');
 const worst=w.reduce((a,b)=>b.psr<a.psr?b:a),loud=w.reduce((a,b)=>b.lu>a.lu?b:a);
 const cover=Object.fromEntries([8,10,12,14].map(n=>[n,100*w.filter(x=>x.psr>=n).length/w.length]));
 const mid=f.third_octave.filter(x=>x.fc>=200&&x.fc<=800).sort((a,b)=>b.dev_db-a.dev_db)[0];
 const pres=f.third_octave.filter(x=>x.fc>=2000&&x.fc<=5000).sort((a,b)=>a.dev_db-b.dev_db)[0];
 const air=f.third_octave.find(x=>Math.abs(x.fc-12700)<400);
 const peakIndex=tp.indexOf(Math.max(...tp)),low=s.low_corr_windows.filter(x=>x.corr<0&&x.level_dbfs>-40).sort((a,b)=>a.corr-b.corr)[0];
 const clip=l.sample_peak_dbfs>-.5&&l.flat_top_runs>0;
 const flat=clip?p.flat_top_blocks:[];
 const yes=c=>m.findings.some(a=>a.code===c&&a.severity==='warn');
 const positive=x=>Math.max(0,x);
 const raw={
  density:mean(w.map(v=>positive(8-v.psr))),
  overs:tp.filter(v=>v>0).length/tp.length,
  flat:flat.length/tp.length,
  phase:s.negative_window_fraction,
  mono:positive(-1.5-s.mono_loss_lu),bass:positive(.8-s.low_correlation),balance:positive(Math.abs(l.lr_balance_db)-1.5),
  body:yes('low_mid_buildup')?positive(mid.dev_db-3.5):0,
  bite:positive(f.sibilance.p99_db+6),sub:positive(f.sub30_share_db+20),
  presence:positive(-3.5-pres.dev_db),top:positive(-5-air.dev_db)
 };
 const cues={dense:worst.start,loud:loud.start,peak:peakIndex/10,flat:flat.length?flat[0]/10:null,phase:low?.t??null};
 const info={duration:m.file.duration_s,hz:m.file.sample_rate,lufs:l.integrated_lufs,tp:l.true_peak_dbtp,lra:l.lra_lu,plr:l.plr_db,
  crest:l.crest_db,psrMin:worst.psr,psrMedian:med(w.map(x=>x.psr)),windows:w.length,cover,
  sub30:f.sub30_share_db,midHz:mid.fc,midDb:mid.dev_db,sibilance:f.sibilance.p99_db,presHz:pres.fc,presDb:pres.dev_db,topDb:air.dev_db,
  mono:s.mono_loss_lu,bass:s.low_correlation,side:s.side_mid_db,balance:l.lr_balance_db,low:s.low_side_mid_db,
  flatRuns:clip?l.flat_top_runs:0,peakBlocks:tp.length,phaseMin:low?.corr??null,negative:100*s.negative_window_fraction};
 for(let [k,v] of Object.entries({...raw,...info})){if(!['cover','phaseMin'].includes(k))assert(Number.isFinite(v),'Missing '+k)}
 return {raw,info,cues};
}
function calibrate(a){
 const values=Object.fromEntries(Object.values(axes).flat().map(k=>[k,a.map(v=>v.raw[k]).sort((a,b)=>a-b)]));
 return {version,axes,n:a.length,values};
}
function score(x,profile){
 assert.equal(profile.version,version);
 // For ties, count reference recordings with equally strong or stronger excursions.
 const ranks=Object.fromEntries(Object.entries(profile.values).map(([k,a])=>[k,100*(1+a.filter(v=>v>=x.raw[k]).length)/(a.length+1)]));
 const domains=Object.fromEntries(Object.entries(axes).map(([k,list])=>[k,mean(list.map(v=>ranks[v]))]));
 const technical=mean(Object.values(domains));
 assert(Number.isFinite(technical));
 return {...x,technical,domains,ranks};
}
function read(file){return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))}
module.exports={features,score,calibrate,mean,med,read,axes,version};
if(require.main===module){
 const input=process.argv.slice(2).flatMap(s=>fs.statSync(s).isDirectory()?fs.readdirSync(s).filter(x=>/\.(?:wav|flac|mp3)$/i.test(x)).sort().map(x=>path.join(s,x)):[s]);
 if(!input.length)throw Error('node score.cjs <WAV|FLAC|MP3|dir> [...]');
 const exe=process.env.MIXLENS_EXE||path.resolve(__dirname,'../mixlens-bin/mixlens.exe');
 const profile=read(path.join(__dirname,'profile.json'));
 const digest=require('node:crypto').createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
 if(digest!==profile.mixlens)console.error('MixLens binary differs from calibration; do not pool these results until checked.');
 for(const file of input){
  try{
   const m=JSON.parse(cp.execFileSync(exe,['analyze',path.resolve(file),'--master'],{windowsHide:true,encoding:'utf8',maxBuffer:64*1024**2}));
   assert.equal(m.schema,1);const r=score(features(m),profile);
   console.log(JSON.stringify({file:path.basename(file),version,mixlens:digest,...r}));
  }catch(e){console.error(path.basename(file),e.message);process.exitCode=1;}
 }
}
