const {spawn}=require('node:child_process');
const fs=require('node:fs');
const cache=new Map();
let running=0;
// Decode mono samples progressively. Keep only 50 peaks per second, bounded for long VODs.
function waveform(ffmpeg,file){
  const stat=fs.statSync(file);
  const key=JSON.stringify([file,stat.size,stat.mtimeMs]);
  if(cache.has(key))return cache.get(key);
  if(running>=2) throw Object.assign(Error('Đang phân tích hai nguồn. Thử lại sau.'),{status:429});
  running++;
  const result=new Promise((resolve,reject)=>{
    const proc=spawn(ffmpeg,['-v','error','-nostdin','-i',file,'-map','0:a:0','-ac','1','-ar','8000','-f','u8','pipe:1'],
      {windowsHide:true,stdio:['ignore','pipe','ignore'],timeout:300000});
    const peaks=[];
    let n=0,max=0,step=160;
    proc.stdout.on('data',bytes=>{
      for(const b of bytes){
        max=Math.max(max,Math.abs(b-128));
        if(++n===step){
          peaks.push(max); n=max=0;
          if(peaks.length===360000){
            for(let i=0;i<180000;i++)peaks[i]=Math.max(peaks[i*2],peaks[i*2+1]);
            peaks.length=180000;step*=2;
          }
        }
      }
    });
    proc.on('error',reject);
    proc.on('close',code=>{
      if(code!==0) return reject(Object.assign(Error('Không đọc được âm thanh nguồn.'),{status:422}));
      if(n)peaks.push(max);
      resolve({hz:8000/step,peaks});
    });
  }).finally(()=>running--);
  cache.set(key,result);
  result.catch(()=>cache.delete(key));
  if(cache.size>5)cache.delete(cache.keys().next().value);
  return result;
}
module.exports={waveform};
