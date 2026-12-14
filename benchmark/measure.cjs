// YuE2 Studio / ACE Music • offline research bench. No network, no model code.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.dirname(__dirname),bin=path.join(__dirname,'bin');
const oaa=process.env.OAA_HOME||path.join(bin,'oaa');
const lens=process.env.MIXLENS_EXE||path.join(bin,'mixlens.exe');
const ffexe=process.env.FFMPEG_EXE||'ffmpeg.exe';
const args=process.argv.slice(2),pool=args[0]==='--pool';
if(!args.length || (pool && args.length!==1)){
 console.error('node measure.cjs --pool  |  node measure.cjs output_dir file.wav [more.wav | directory ...]');
 process.exit(2);
}
const target=pool?path.join(__dirname,'results'):path.resolve(args.shift());
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const inputs=pool?read(path.join(root,'listen.json')).map(t=>{
 assert(/^(?:(?:stock|audio)-(?:4|8|16)|sfg-(?:5|6|8|16))-[123]-abc$/.test(t.id)&&t.uri===t.id+'.wav','Unexpected pool track');
 return path.join(root,t.uri);
}):args.flatMap(p=>fs.statSync(p).isDirectory()?fs.readdirSync(p).sort().filter(n=>/\.wav$/i.test(n)).map(n=>path.resolve(p,n)):[path.resolve(p)]);
if(!inputs.length || inputs.some(n=>!n.toLowerCase().endsWith('.wav')))throw Error('WAV input required');
assert.equal(new Set(inputs.map(p=>path.basename(p).toLowerCase())).size,inputs.length,'Repeated filename in series');
if(!pool&&fs.existsSync(target)&&fs.readdirSync(target).length)throw Error('Choose a new or empty result directory');
fs.mkdirSync(target,{recursive:true});
const save=fs.mkdtempSync(path.join(os.tmpdir(),'yue2-audio-'));
process.env.PATH=path.join(oaa,'lib')+';'+process.env.PATH;
function exec(cmd,args,ok=[0]){const r=spawnSync(cmd,args,{windowsHide:true,encoding:'utf8',maxBuffer:32*1024*1024}); if(!ok.includes(r.status))throw Error(r.error||r.stderr.slice(-700));return r}
const ff=(...arg)=>exec(ffexe,['-nostdin','-hide_banner','-nostats',...arg])
function sha(p){
 const fd=fs.openSync(p,'r'),hash=crypto.createHash('sha256'),chunk=Buffer.allocUnsafe(1024*1024);
 try {let n;while((n=fs.readSync(fd,chunk,0,chunk.length,null)))hash.update(chunk.subarray(0,n));return hash.digest('hex')} finally {fs.closeSync(fd)}
}
function analyze(file) {
 const out=path.join(save,path.basename(file,'.wav')+'.oaa.json')
 exec(path.join(oaa,'bin/oaa.exe'),['-q','--target','streaming-14','--format','json','--timeline','--output='+out,file],[0,2])
 const v=JSON.parse(fs.readFileSync(out))
 assert.equal(v.source.sample_rate,48000);assert.equal(v.source.channels,2);assert.equal(v.compliance.checks.length,3);assert(v.source.duration_seconds>=3,"Need at least 3 seconds");return v
}
function pick(s,re){const m=s.match(re);assert(m&&Number.isFinite(+m[1]),re+' '+s.slice(-300));return +m[1]}
function median(a){const sorted=a.slice().sort((a,b)=>a-b),n=sorted.length;assert(n);return (sorted[n>>1]+sorted[(n-1)>>1])/2}

function measure(file) {
 const digest=sha(file);
 const v=analyze(file),m=v.measurements
 assert(Number.isFinite(m.odr_s_min)&&Number.isFinite(m.lufs_i)&&m.lufs_i>-70,'No measurable programme');
 const af=f=>ff('-i',file,'-af',f,'-f','null','-')
 const stats=af('drmeter=length=3,astats=metadata=0:measure_perchannel=RMS_level+Flat_factor+Peak_count+Peak_level:measure_overall=none,silencedetect=n=-70dB:d=0.25,ebur128=peak=true:framelog=verbose').stderr
 const fft=af('aspectralstats=win_size=4096:win_func=hann:overlap=0.5:measure=rolloff+centroid+flatness,ametadata=print:file=-').stdout
 const bands=ff('-i',file,'-filter_complex','[0:a]acrossover=split=12000 16000:order=20th[b0][b1][b2];[b0]anullsink;[b1]astats@air=measure_overall=RMS_level:measure_perchannel=none[o1];[b2]astats@high=measure_overall=RMS_level:measure_perchannel=none[o2]','-map','[o1]','-map','[o2]','-f','null','-').stderr
 const spectrum={};for(const [,ch,key,num] of fft.matchAll(/lavfi\.aspectralstats\.(1|2)\.(rolloff|centroid|flatness)=(.+)/g)){if(Number.isFinite(+num))(spectrum[key+ch]??=[]).push(+num)}
 const spec=Object.fromEntries(Object.entries(spectrum).map(([k,a])=>[k,median(a)]));assert.equal(Object.keys(spec).length,6)
 const silence=Array.from(stats.matchAll(/silence_end: ([-.\d]+) \| silence_duration: ([-.\d]+)/g),([_,end,length])=>({end:+end,length:+length})).filter(x=>x.end-x.length>.05&&x.end<v.source.duration_seconds-.05)
 const stereoRms=Array.from(stats.matchAll(/RMS level dB: ([-.\d]+)/g),x=>+x[1]);assert.equal(stereoRms.length,2)
 const band=(txt,re)=>{const a=txt.match(re);return a&&Number.isFinite(+a[1])?+a[1]:null}
 const aux={dr:/Overall DR: [-.\d]/.test(stats)?pick(stats,/Overall DR: ([-.\d]+)/):null,stereoRms,silence,...spec,band12_16:band(bands,/astats@air[^\n]*RMS level dB: ([-.\d]+)/),band16_24:band(bands,/astats@high[^\n]*RMS level dB: ([-.\d]+)/),lufs:pick(stats,/\bI:\s*([-.\d]+) LUFS/),truePeak:pick(stats,/Peak:\s*([-.\d]+) dBFS/)}
 const ml=JSON.parse(exec(lens,['analyze',file,'--master']).stdout);
 const {low_corr_windows,...stereo}=ml.stereo;
 const rms=10*Math.log10(stereoRms.reduce((a,b)=>a+10**(b/10),0)/2);
 const rel=x=>Number.isFinite(x)?x-rms:null;
 const music={stereo,crest_db:ml.loudness.crest_db,balance_db:ml.loudness.lr_balance_db,
   mid_octaves:ml.spectrum.octave_share,mid_tilt:ml.spectrum.tilt_db_per_oct,
   rms_db:rms,air_rel:rel(aux.band12_16),high_rel:rel(aux.band16_24)};
 // OAA ODR-S is the meter here. Preset levels are from MeterPlugs, not an aesthetic rating.
 const score={dynamics:[8,10,12,14].filter(n=>m.odr_s_min>=n).length,
  margin_lu:m.odr_s_min-8,tp_margin_db:-1-m.true_peak_max};
 assert([score.margin_lu,score.tp_margin_db,m.odr_i,stereo.mono_loss_lu,stereo.correlation].every(Number.isFinite),'Incomplete analysis');
 return {sha256:digest,tool:v.tool,pcm:v.source.bits_per_sample,duration_s:v.source.duration_seconds,
  ...m,ffmpeg:aux,music,score};
}
const rows=[],errors=[],output=(n,x)=>fs.writeFileSync(path.join(target,n),JSON.stringify(x,null,2)+'\n');
const csvCell=v=>typeof v==='number'?String(v):'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
try{
 const ffpath=path.isAbsolute(ffexe)?ffexe:exec('where.exe',[ffexe]).stdout.split(/\r?\n/)[0];
 const protocol={protocol:'YuE2-Master/1',runner:sha(__filename),node:process.version,
   ffmpeg:ff('-version').stdout.split(/\r?\n/)[0],ffmpeg_sha256:sha(ffpath),
   oaa_sha256:sha(path.join(oaa,'bin/oaa.exe')),oaa_engine_sha256:sha(path.join(oaa,'lib/oaa_engine.dll')),mixlens_sha256:sha(lens)};
 for(const file of inputs){
  const name=path.basename(file);
  try{
   const a=measure(file),s=a.music.stereo;
   output(name+'.json',a);
   rows.push({name,sha256:a.sha256,seconds:a.duration_s,pcm:a.pcm,lufs_i:a.lufs_i,true_peak_dbtp:a.true_peak_max,
    lra_lu:a.lra,plr_lu:a.odr_i,odr_s_min_lu:a.odr_s_min,dynamics_level:a.score.dynamics,
    margin_8_lu:a.score.margin_lu,tp_margin_minus1:a.score.tp_margin_db,dr:a.ffmpeg.dr,crest_db:a.music.crest_db,
    stereo_corr:s.correlation,corr_below120:s.low_correlation,ms_side_to_mid_db:s.side_mid_db,mono_delta_lu:s.mono_loss_lu,
    neg_window_pct:s.negative_window_fraction*100,lr_db:a.music.balance_db,
    band_12_16_relative_db:a.music.air_rel,band_16_24_relative_db:a.music.high_rel,mid_slope_db_oct:a.music.mid_tilt,
    ...Object.fromEntries(a.music.mid_octaves.map(b=>['mid_'+b.lo+'_'+b.hi+'_db',b.share_db]))});
   console.log(rows.length+'/'+inputs.length,name);
  }catch(e){errors.push({name,error:e.message});console.error(name,e.message.slice(0,180))}
 }
 output('report.json',{protocol,rows,errors});
 if(rows.length){
  const columns=Object.keys(rows[0]);
  fs.writeFileSync(path.join(target,'report.csv'),'\uFEFF'+[columns,...rows.map(r=>columns.map(k=>r[k]))].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n');
 }
 if(errors.length)process.exitCode=1;
}finally{
 // Only delete the temporary OAA output this run created.
 for(const n of fs.readdirSync(save))if(n.endsWith('.oaa.json'))fs.unlinkSync(path.join(save,n));
 fs.rmdirSync(save);
}
