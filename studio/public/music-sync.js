const W1Music = (() => {
  const cache = new Map();
  const normalize = f => f.replaceAll('\\','/').toLowerCase();
  async function analyze(file, signal) {
    const response = await fetch(media(file), {signal});
    if (!response.ok) throw Error('Không đọc được file nhạc.');
    const buffer = await new OfflineAudioContext(1,1,24000).decodeAudioData(await response.arrayBuffer());
    signal.throwIfAborted();
    const samples = buffer.getChannelData(0).slice();
    for (let c=1; c<buffer.numberOfChannels; c++) {
      const channel = buffer.getChannelData(c);
      for (let i=0;i<samples.length;i++) samples[i]+=(channel[i]-samples[i])/(c+1);
    }
    const worker = new Worker('/music-detect.js');
    try {
      const result = await new Promise((resolve,reject) => {
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
        worker.onerror = () => reject(Error('Không chạy được bộ phân tích.'));
        worker.onmessage = e => resolve(e.data);
        worker.postMessage({samples,rate:buffer.sampleRate},[samples.buffer]);
      });
      return {...result,durationSec:buffer.duration};
    } finally { worker.terminate(); }
  }

  function mount(root,file,audio,timeline) {
    root.disposeMusic?.();
    root.hidden = !file;
    root.replaceChildren();
    if (!file) return;
    const key = normalize(file)+'|'+(S.status.bgm||[]).find(b=>normalize(b.path)===normalize(file))?.mtime;
    const controller = new AbortController();
    const {signal} = controller;
    root.classList.add('musicSync');
    root.innerHTML = '<div><button class="btn small detect">Tìm cao trào</button> <button class="btn small ai">Bắt nhịp AI</button> <span class="hint" role="status"></span></div>'+
      '<div class="results" hidden><div class="beatTools" hidden><strong></strong> <select aria-label="Loại mốc nhạc"><option value="downbeats">Phách đầu ô</option><option value="strong">Nhịp mạnh</option><option value="beats">Tất cả nhịp</option><option value="double">Nhịp ×2 (nội suy)</option><option value="off">Chỉ cao trào</option></select> <button class="btn small prevBeat">‹ Trước</button> <button class="btn small nextBeat">Sau ›</button> <button class="btn small hearBeat">▶ Nghe mốc</button> <output></output></div><canvas width="1000" height="68"></canvas><div class="marks"></div>'+
      '<button class="btn small ghost save">Tải mốc JSON</button></div>';
    const q = s=>root.querySelector(s);
    if (!audio) {
      audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'none';
      audio.src = media(file);
      q('.results').prepend(audio);
    }
    const canvas = q('canvas'), ctx = canvas.getContext('2d'), status = q('[role=status]');
    let result = cache.get(key), end = Infinity;
    function stop() { end=Infinity; audio.pause(); }
    const observer = new MutationObserver(()=>{ if(!root.isConnected) root.disposeMusic(); });
    observer.observe(document.body,{childList:true,subtree:true});
    root.disposeMusic = ()=>{ observer.disconnect(); controller.abort(); stop(); };
    const mode=q('select'), colors={beats:'#52caff',downbeats:'#c29aff',strong:'#62e5b4',double:'#89d4ff'};
    let cursor=0;
    function times(){
      const ai=result?.ai;
      if(!ai)return [];
      if(mode.value==='double'){
        return ai.beats.flatMap((t,i,list)=>i?[(list[i-1]+t)/2,t]:[t]);
      }
      return ai[mode.value]||[];
    }
    function updateCursor(){
      const t=times()[cursor];
      q('output').textContent=t==null?'':(cursor+1)+'/'+times().length+' · '+t.toFixed(2)+' s';
      q('.prevBeat').disabled=t==null || cursor===0;
      q('.nextBeat').disabled=t==null || cursor>=times().length-1;
      q('.hearBeat').disabled=t==null;
    }
    let loopStart=0;
    function selectBeat(i,listen=false){
      cursor=i;
      updateCursor();
      const t=times()[i];
      if(t==null)return;
      stop();
      if(timeline?.valid(t+loopStart))timeline.seek(t+loopStart);
      if(listen){
        end=t+2;audio.currentTime=Math.max(0,t-1);
        audio.play().catch(()=>{if(!signal.aborted) status.textContent='Không phát được nhạc.'});
      }else audio.currentTime=t;
      draw();
    }
    q('.prevBeat').onclick=()=>selectBeat(cursor-1);
    q('.nextBeat').onclick=()=>selectBeat(cursor+1);
    q('.hearBeat').onclick=()=>selectBeat(cursor,true);
    mode.onchange=()=>{
      result.mode=mode.value;
      q('strong').style.color=colors[mode.value]||'#ffc451';
      cursor=0;loopStart=0;updateCursor();draw();timeline?.refresh();
    };
    function draw() {
      if (!result) return;
      const {bars,marks,durationSec} = result;
      ctx.clearRect(0,0,1000,68);
      ctx.fillStyle='#719aba';
      for(let i=0;i<bars.length;i++){
        const h=Math.min(33,bars[i]*65);
        ctx.fillRect(i,34-h,1,2*h);
      }
      ctx.fillStyle=colors[mode.value]||'#52caff';
      for(const t of times())ctx.fillRect(t/durationSec*1000,0,2,24);
      ctx.fillStyle='#ffc451';
      for(const m of marks) ctx.fillRect(m.timeSec/durationSec*1000,0,3,68);
      ctx.fillStyle='#4fffd3';
      ctx.fillRect(audio.currentTime/durationSec*1000,0,3,68);
    }
    audio.addEventListener('timeupdate',()=>{
      if(audio.currentTime>=end) stop();
      draw();
    },{signal});
    audio.addEventListener('play',()=>timeline?.pause(),{signal});
    canvas.onclick = e=>{
      end=Infinity;
      const target=e.offsetX/canvas.clientWidth*result.durationSec;
      const list=times();
      if(list.length && e.offsetY<canvas.clientHeight/2){
        selectBeat(list.reduce((best,t,i)=>Math.abs(t-target)<Math.abs(list[best]-target)?i:best,0));
      }else audio.currentTime=target;
    };
    function render() {
      if(!result) return;
      q('.results').hidden=false;
      q('.detect').textContent='Quét lại';
      status.textContent=result.marks.length ? 'Nghe từ 2 giây trước mốc · #1 mạnh nhất'+(timeline?' · Bấm vạch vàng trên thanh Nhạc để đến mốc trong từng vòng lặp.':'') : 'Chưa thấy điểm tăng năng lượng rõ.';
      if(result.ai){
        const {beats,downbeats,bpm,strong}=result.ai;
        mode.value=result.mode||'downbeats';
        q('.beatTools').hidden=false;
        q('strong').textContent=(bpm?bpm+' BPM · ':'')+beats.length+' nhịp · '+downbeats.length+' đầu ô · '+strong.length+' nhịp mạnh';
        q('strong').style.color=colors[mode.value]||'#ffc451';
        status.textContent='Beat This! + Librosa · Bấm nửa trên sóng âm để chọn nhịp gần nhất. Vạch vàng là cao trào.';
        updateCursor();
      }
      q('.marks').replaceChildren();
      for(const {timeSec:t,rank} of result.marks){
        const group=document.createElement('span');
        const listen=document.createElement('button');
        listen.className='btn small';
        listen.textContent='▶ #'+rank+' · '+Math.floor(t/60)+':'+(t%60).toFixed(2).padStart(5,'0');
        listen.onclick=()=>{
          end=t+3;
          audio.currentTime=t-2;
          audio.play().catch(()=>{if(!signal.aborted) status.textContent='Không phát được nhạc.'});
        };
        group.append(listen);
        if(timeline){
          const jump=document.createElement('button');
          jump.className='btn small ghost';
          jump.disabled=!timeline.valid(t);
          jump.textContent=jump.disabled?'Ngoài video':'Đến mốc';
          jump.onclick=()=>{stop();timeline.seek(t);};
          group.append(jump);
        }
        q('.marks').append(group);
      }
      draw();
    }
    async function scan(ai){
      const button=q('.detect');
      button.disabled=q('.ai').disabled=true;
      status.textContent=ai?'Đang bắt nhịp bằng Beat This! + Librosa…':'Đang phân tích nhạc…';
      try {
        const data=ai&&result?{...result}:await analyze(file,signal);
        if(ai){
          data.ai=await api('POST','/api/music-beats',{file});
          data.mode='downbeats';
        }else if(result?.ai){
          data.ai=result.ai;data.mode=result.mode;
        }
        cursor=0;
        if(signal.aborted || !root.isConnected) return;
        loopStart=0;result=data;
        if(cache.size>=12) cache.delete(cache.keys().next().value);
        cache.set(key,result);
        render();
        timeline?.refresh();
      } catch(err) {
        if(!signal.aborted) status.textContent=ai?'AI: '+err.message:'Không phân tích được. Hãy thử MP3 hoặc WAV.';
      } finally { button.disabled=q('.ai').disabled=false; }
    };
    q('.detect').onclick=()=>scan(false);
    q('.ai').onclick=()=>scan(true);
    q('.save').onclick=()=>{
      const report={file:file.split(/[\\/]/).at(-1),durationSec:result.durationSec,marks:result.marks,...(result.ai?{ai:result.ai}:{})};
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
      a.download=report.file+'.markers.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),2000);
    };
    render();
    function points(seconds) {
      if (!(result?.durationSec>0)) return [];
      const points=[];
      for(let offset=0;offset<seconds;offset+=result.durationSec){
        for(const t of times()){
          if(t+offset<seconds) points.push({timeSec:t+offset,color:colors[mode.value],label:mode.selectedOptions[0].text});
        }
        for(const m of result.marks){
          const timeSec=offset+m.timeSec;
          if(timeSec<seconds) points.push({...m,timeSec});
        }
      }
      return points;
    }
    function locate(t){
      const list=times();
      if(list.length){
        const local=t%result.durationSec;
        loopStart=t-local;
        cursor=list.reduce((best,v,i)=>Math.abs(v-local)<Math.abs(list[best]-local)?i:best,0);
        updateCursor();
      }
    }
    return {stop,render,points,locate};
  }
  return {mount};
})();
