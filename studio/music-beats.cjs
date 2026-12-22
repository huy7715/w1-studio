const fs = require('node:fs');
const path = require('node:path');
const {promisify} = require('node:util');
const run = promisify(require('node:child_process').execFile);
let pending;
const cache = new Map();
async function beats(cfg,file){
  const stat=fs.statSync(file);
  const key=JSON.stringify([file,stat.mtimeMs,stat.size]);
  if(cache.has(key)) return cache.get(key);
  if(pending){
    if(pending.key===key) return pending.task;
    throw Object.assign(Error('AI đang phân tích bài khác. Vui lòng thử lại sau.'),{status:429});
  }
  const home=path.join(cfg.root,'tools','w1-music');
  const tmp=path.join(home,'cache');
  const py=path.join(home,'Scripts','python.exe');
  if(!fs.existsSync(py)) throw Object.assign(Error('Chưa cài môi trường w1-music.'),{status:503});
  fs.mkdirSync(tmp,{recursive:true});
  const task=run(py,['-I','-B',path.join(__dirname,'music-beats.py'),cfg.ffmpeg,file],{
    windowsHide:true,timeout:240000,cwd:home,
    env:{...process.env,TEMP:tmp,TMP:tmp,NUMBA_CACHE_DIR:path.join(tmp,'numba'),TORCH_HOME:path.join(tmp,'torch')}
  }).then(({stdout})=>{
    const data=JSON.parse(stdout);
    if(!data.error){
      if(cache.size>=24)cache.delete(cache.keys().next().value);
      cache.set(key,data);
    }
    return data;
  }).catch(err=>{
    console.error('Beat This!',String(err.stderr||err.message).slice(-1000));
    return {error:'Không phân tích được nhịp. Kiểm tra nhạc và môi trường w1-music.'};
  }).finally(()=>{pending=null;});
  pending={key,task};
  return task;
}
module.exports={beats};
