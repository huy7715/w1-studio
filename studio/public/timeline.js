// Timeline edits go through the existing edit.json / undo / revision path.
let tlState={};
function tabTimeline(){
  const e=S.edit, root=$('#tabBody'), rate=fps(), W=e.sequence?.width||1080,H=e.sequence?.height||1920;
  if(!totalFrames()){
    root.innerHTML='<div class="card">Thêm đoạn video trước khi mở Timeline. <button class="btn" id="tlClips">Mở Clips</button></div>';
    $('#tlClips').onclick=()=>{S.tab='clips';renderProject();};return;
  }
  if(tlState.project!==S.name)tlState={project:S.name,frame:0,zoom:1,track:'clips',index:0};
  const st=tlState, clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
  const lanes=()=>({clips:e.clips,headlines:e.headlines||[],overlays:e.overlays||[],voice:e.voiceover?.lines||[],sfx:e.sfx||[],music:e.bgm?[e.bgm]:[]});
  const title={clips:'Video',headlines:'Chữ',overlays:'Overlay',voice:'Lời đọc',sfx:'SFX',music:'Nhạc'};
  const start=(it)=>it.start??it.from??it.at??0;
  const length=(it,k)=>k==='clips'?it.length:k==='music'?totalFrames():it.to!=null?it.to-it.from:Math.ceil((it.maxSeconds||.45)*rate);
  const item=()=>lanes()[st.track]?.[st.index];
  const labels=(it,k,i)=>k==='clips'?(e.sources?'S'+(streamRange(e,it.src).index+1)+' · ':'')+'#'+(i+1)+' · '+(it.length/rate).toFixed(2)+'s':k==='music'?'Nhạc nền · toàn video':it.text||it.sound||it.lines?.join(' ')||it.title||it.type;
  const byId=id=>root.querySelector('#tl'+id);
  const button=(id,t)=>`<button class="btn" id="tl${id}">${t}</button>`;
  root.innerHTML=`<div class="card" id="tl">
    <div class="top">
      <div class="viewer"><div class="screen" style="aspect-ratio:${W}/${H}"><video preload="auto" playsinline src="${media(e.source)}"></video><div id="tlWords"></div></div></div>
      <div class="inspector">
        <div class="tools">${button('Play','▶ Phát')}<output id="tlTime"></output>${button('Split','Tách · S')}${button('Delete','Xóa')}</div>
        <div class="tools">${button('Head','＋ Chữ')}${button('Overlay','＋ Overlay')}<select id="tlSound">${SFX.map(([v])=>`<option>${v}</option>`).join('')}</select>${button('Sfx','＋ SFX')}</div>
        <div class="tools">${button('Voice','＋ Lời đọc')}<select id="tlMusic" aria-label="Chọn nhạc nền"><option value="">Không nhạc nền</option></select></div>
        <div id="tlEdit"></div>
        <div class="tools">${button('Copy','Sao chép')}${button('Paste','Dán tại vạch')}${button('Preset','Lưu mẫu')}<select id="tlList"></select>${button('Apply','Chèn mẫu')}</div>
        <small class="hint">Xem nhanh hình và âm thanh gốc. Kéo chữ trên hình để đặt vị trí. Kiểm tra hiệu ứng, nhạc và giọng đọc trong bản dựng.</small>
      </div>
    </div>
    <div class="tools">${button('Prev','−1 frame')}${button('Next','+1 frame')}<label>Thu phóng</label><input type="range" min="1" max="16" id="tlZoom" value="${st.zoom}">
      <small id="tlWaveStatus">Đang đọc sóng âm…</small></div>
    <div id="tlSync"></div>
    <div class="workspace"><div class="legend"></div><div class="scroll"><div class="tracks"></div></div></div>
    <p class="hint">Bấm thước để tua · Kéo ＋ Chữ, Overlay, SFX xuống đây · Kéo thân clip để đổi thứ tự · Kéo mép để cắt · Nhấn Ctrl + Z để hoàn tác từng bước. Sóng âm lấy từ video nguồn. Thời lượng lời đọc và SFX trên thanh là ước lượng.</p>
  </div>`;
  const panel=byId(''), tracks=panel.querySelector('.tracks'),v=panel.querySelector('video'),scroll=panel.querySelector('.scroll');
  let wave,playing=false,animation,playingClip;
  function currentClip(){return e.clips.find(c=>c.start<=st.frame&&st.frame<c.start+c.length);}
  function pause(){playing=false;cancelAnimationFrame(animation);v.pause();byId('Play').textContent='▶ Phát';}
  function time(frame,seek=true){
    st.frame=clamp(Math.round(frame),0,totalFrames()-1);
    const c=currentClip();
    if(c&&seek&&v.readyState>=1)v.currentTime=(c.src+st.frame-c.start)/rate;
    const needle=tracks.querySelector('.needle');
    if(needle)needle.style.left=100*st.frame/totalFrames()+'%';
    byId('Time').textContent=(st.frame/rate).toFixed(2)+' / '+(totalFrames()/rate).toFixed(2)+' s';
    const visible=(e.headlines||[]).map((h,i)=>h.from<=st.frame&&st.frame<h.to?i:-1).filter(i=>i>=0);
    const sig=JSON.stringify([visible.map(i=>[i,e.headlines[i]]),st.track,st.index]);
    if(byId('Words').dataset.sig===sig)return;
    byId('Words').dataset.sig=sig;
    byId('Words').replaceChildren(...visible.map(i=>{
      const h=e.headlines[i],n=document.createElement('div');
      n.className='caption'+(st.track==='headlines'&&st.index===i?' sel':'');
      n.textContent=h.text;n.style.color=e.theme?.[h.color]||h.color||'white';
      n.style.fontSize=100*(h.size||74)/W+'cqw';
      n.style.left=50+100*(h.offsetX||0)/W+'%';n.style.top=100*(h.y??268)/H+'%';
      n.onpointerdown=ev=>{
        pause();ev.preventDefault();n.setPointerCapture(ev.pointerId);
        const rect=n.parentElement.parentElement.getBoundingClientRect();
        const x=h.offsetX||0,y=h.y??268;
        n.onpointermove=m=>{
          h.offsetX=clamp(Math.round(x+(m.clientX-ev.clientX)*W/rect.width),-W*.45,W*.45);
          h.y=clamp(Math.round(y+(m.clientY-ev.clientY)*H/rect.height),30,H-30);
          n.style.left=50+100*h.offsetX/W+'%';n.style.top=100*h.y/H+'%';
        };
        n.onpointerup=n.onpointercancel=()=>{n.onpointermove=null;st.track='headlines';st.index=i;commit();};
      };
      return n;
    }));
  }
  function playClip(){
    playingClip=currentClip();
    if(!playingClip)return pause();
    time(st.frame);v.play().catch(()=>{if(panel.isConnected)pause();});
  }
  function tick(){
    if(!panel.isConnected||!playing)return pause();
    if(!v.seeking && v.readyState>=2){
      const c=playingClip, f=Math.floor(v.currentTime*rate)-c.src;
      if(f>=c.length||v.ended){
        if(c.start+c.length>=totalFrames()){pause();time(0);return;}
        st.frame=c.start+c.length;playClip();
      }else time(c.start+Math.max(0,f),false);
    }
    animation=requestAnimationFrame(tick);
  }
  byId('Play').onclick=()=>{if(playing)return pause();sync?.stop();playing=true;byId('Play').textContent='Ⅱ Dừng';playClip();tick();};
  v.onloadedmetadata=()=>time(st.frame);
  function drawWave(){
    const canvas=tracks.querySelector('canvas');
    if(!wave||!canvas||!panel.isConnected)return;
    const width=canvas.width=Math.min(16000,Math.ceil(tracks.clientWidth)),ctx=canvas.getContext('2d');
    ctx.fillStyle='#60cfb4';
    const step=totalFrames()/width;
    for (const c of e.clips) {
      for(let x=Math.floor(c.start/step);x<(c.start+c.length)/step;x++){
        const f=c.src+Math.max(0,x*step-c.start);
        const a=Math.floor(f*wave.hz/rate),b=Math.ceil((f+step)*wave.hz/rate);
        let peak=0;
        for(let j=a;j<b;j++)peak=Math.max(peak,wave.peaks[j]||0);
        const h=clamp(peak*.42,1,38);ctx.fillRect(x,19-h/2,1,h);
      }
    }
  }
  function draw(){
    const total=totalFrames(),pct=f=>100*f/total+'%';
    const tickSize=Math.max(1,Math.ceil(total/rate*68/Math.max(200,scroll.clientWidth*st.zoom)));
    tracks.style.width=st.zoom*100+'%';
    let html='<div class="ruler">',legend='';
    for(let i=0;i<total/rate;i+=tickSize)html+=`<span style="left:${pct(i*rate)}">${i}s</span>`;
    html+='</div>';
    for(const [k,items] of Object.entries(lanes())){
      const height=k==='clips'?47:30,ends=[];
      let blocks='';
      items.forEach((it,i)=>{
        const from=start(it),len=Math.min(length(it,k),total-from),txt=labels(it,k,i);
        let row=ends.findIndex(end=>end<=from);
        if(row<0)row=ends.length;
        ends[row]=from+len;
        const edges=k==='clips'||it.to!=null;
        blocks+=`<button class="block ${k===st.track&&i===st.index?'sel':''}" data-i="${i}" title="${esc(txt)}"
          style="left:${pct(from)};width:${pct(len)};height:${height}px;top:${row*height}px">
          ${edges?'<i data-edge="left"></i>':''}<span>${esc(txt)}</span>${edges?'<i data-edge="right"></i>':''}</button>`;
      });
      const h=Math.max(1,ends.length)*height;
      html+=`<div class="lane" data-lane="${k}" style="height:${h}px">${blocks}</div>`;
      legend+=`<div style="height:${h}px">${title[k]}</div>`;
      if(k==='clips'){html+='<canvas height="38"></canvas>';legend+='<div style="height:38px">Sóng âm</div>';}
    }
    tracks.innerHTML=html+'<div class="needle"></div>';panel.querySelector('.legend').innerHTML=legend;
    drawWave();time(st.frame);inspect();
    paintMusic();
    sync?.render();
  }
  function commit(){
    pause();markDirty();
    if(!totalFrames())return tabTimeline();
    draw();
  }
  function inspect(){
    const it=item(),k=st.track;
    byId('Delete').disabled=!it||k==='music';
    byId('Copy').disabled=byId('Preset').disabled=!it||!['headlines','sfx','overlays'].includes(k);
    byId('Paste').disabled=!st.clipboard;
    const target=byId('Edit');
    target.innerHTML=it?`<h3>${title[k]} · ${st.index+1}</h3>`:'';
    if(!it)return;
    const form=document.createElement('div');form.className='tools';target.append(form);
    function field(label,value,set,type='text'){
      const inp=document.createElement('input');inp.type=type;inp.value=value;inp.setAttribute('aria-label',label);inp.placeholder=label;
      if(type==='number')inp.step='any';
      inp.onchange=()=>{if(inp.value.trim()){set(inp.value);commit();}else inspect();};
      form.append(label,inp);
    }
    if(k==='clips')field('Gain dB',it.gainDb??0,n=>it.gainDb=clamp(+n,-60,24),'number');
    if(k==='clips' && typeof it.caption==='string')field('Phụ đề',it.caption,v=>it.caption=v);
    if(k==='headlines'){
      field('Chữ',it.text,v=>it.text=v);
      field('Cỡ',it.size||74,n=>it.size=clamp(+n,16,86),'number');
      const color=document.createElement('select');
      for(const [v,t] of COLORS)color.add(new Option(t,v));color.value=it.color||'text';color.onchange=()=>{it.color=color.value;commit();};form.append(color);
    }
    if(k==='overlays'&&it.type==='kinetic')field('Nội dung',it.lines.join(' / '),v=>it.lines=v.split(' / ').filter(Boolean));
    if(k==='voice')field('Lời đọc',it.text,v=>it.text=v);
    if(k==='sfx'){
      const sounds=document.createElement('select');
      for(const {id,label} of S.status.sfx)sounds.add(new Option(label,id));
      sounds.value=it.sound;sounds.onchange=()=>{it.sound=sounds.value;commit();};form.append(sounds);
    }
    if(k==='music')field('Âm lượng %',Math.round((it.volume??.14)*100),n=>{e.bgm={...(typeof it==='string'?{file:it}:it),volume:clamp(+n,0,100)/100};},'number');
  }
  function frameAt(ev){const r=tracks.getBoundingClientRect();return clamp(Math.floor((ev.clientX-r.left)*totalFrames()/r.width),0,totalFrames()-1);}
  tracks.onpointerdown=ev=>{
    if(ev.button!==0)return;
    if(ev.target.closest('.musicPoint')) return;
    pause();ev.preventDefault();
    const block=ev.target.closest('.block'), edge=ev.target.dataset.edge;
    const anchor=frameAt(ev);
    if(block){
      st.track=block.parentElement.dataset.lane;st.index=+block.dataset.i;
      tracks.querySelector('.sel')?.classList.remove('sel');block.classList.add('sel');
    }
    time(anchor);inspect();tracks.setPointerCapture(ev.pointerId);
    const it=item(),k=st.track, old=block?.getBoundingClientRect().width;
    tracks.onpointermove=m=>{
      const diff=m.clientX-ev.clientX;
      if(!block || k==='music'){time(frameAt(m));return;}
      if(edge)block.style.width=Math.max(3,old+(edge==='left'?-diff:diff))+'px';
      if(edge!=='right')block.style.transform='translateX('+diff+'px)';
      time(frameAt(m));
    };
    tracks.onpointercancel=()=>{tracks.onpointermove=tracks.onpointerup=null;draw();};
    tracks.onpointerup=m=>{
      tracks.onpointermove=tracks.onpointerup=null;
      if(!block||k==='music')return;
      const total=totalFrames(),delta=Math.round((m.clientX-ev.clientX)*total/tracks.clientWidth);
      if(!delta || Math.abs(m.clientX-ev.clientX)<3)return draw();
      if(k==='clips'){
        if(edge)trimAt(e,st.index,edge,delta);
        else{
          const dest=e.clips.indexOf(currentClip());
          if(dest>=0 && dest!==st.index){
            rearrange(e,clips=>clips.splice(dest,0,clips.splice(st.index,1)[0]));st.index=dest;
          }
        }
        st.frame=it.start;
      }else if(it.to!=null){
        if(edge==='left')it.from=clamp(it.from+delta,0,it.to-1);
        else if(edge==='right')it.to=clamp(it.to+delta,it.from+1,total);
        else{const l=it.to-it.from;it.from=clamp(it.from+delta,0,total-l);it.to=it.from+l;}
        st.frame=it.from;
      }else st.frame=it.at=clamp(it.at+delta,0,total-1);
      commit();
    };
  };
  function add(k,it){
    st.track=k;st.index=(e[k]||=[]).push(it)-1;commit();
  }
  const range=()=>({from:st.frame,to:Math.min(totalFrames(),st.frame+s2f(3))});
  byId('Voice').onclick=()=>{
    const text=prompt('Lời đọc tại vị trí hiện tại')?.trim();
    if(!text)return;
    const voice=e.voiceover ||= {voice:'Minh Quân'};
    const lines=voice.lines ||= [];
    let i=lines.length+1;
    while(lines.some(l=>l.name?.toLowerCase()==='tl-'+i))i++;
    st.track='voice';st.index=lines.push({at:st.frame,text,name:'tl-'+i,maxSeconds:Math.min(4.5,(totalFrames()-st.frame)/rate)})-1;
    commit();
  };
  const music=byId('Music');
  const currentMusic=typeof e.bgm==='string'?e.bgm:e.bgm?.file||'';
  for(const b of S.status.bgm||[])music.add(new Option(b.name,b.path));
  if(currentMusic && !Array.from(music.options).some(o=>o.value===currentMusic))music.add(new Option(currentMusic.split('/').at(-1),currentMusic));
  music.value=currentMusic;
  const valid=t=>Math.round(t*rate)<totalFrames();
  function seekMusic(t){
    sync?.stop();pause();time(t*rate);
    scroll.scrollLeft=tracks.clientWidth*st.frame/totalFrames()-scroll.clientWidth/2;
  }
  function paintMusic(){
    const lane=tracks.querySelector('[data-lane=music]');
    if(!lane)return;
    lane.querySelectorAll('.musicPoint').forEach(b=>b.remove());
    for(const {timeSec:t,rank,color,label} of sync?.points(totalFrames()/rate)||[]){
      if(!valid(t))continue;
      const b=document.createElement('button');
      b.className='musicPoint';
      if(color){
        b.style.background=color;b.style.width='4px';b.style.height='55%';
      }
      b.title=(label||'Đến mốc #'+rank)+' · '+t.toFixed(2)+' s';
      b.setAttribute('aria-label',b.title);
      b.style.left=100*Math.round(t*rate)/totalFrames()+'%';
      b.onclick=()=>{if(color)sync.locate(t);seekMusic(t);};
      lane.append(b);
    }
  }
  const mountMusic=()=>W1Music.mount(byId('Sync'),music.value,null,{valid,pause,seek:seekMusic,refresh:paintMusic});
  let sync=mountMusic();
  music.onchange=()=>{
    if(music.value)e.bgm={file:music.value,volume:e.bgm?.volume??.14};
    else delete e.bgm;
    sync=mountMusic();
    st.track='music';st.index=0;commit();
  };
  for(const action of ['Head','Overlay','Sfx']){
    const b=byId(action);b.draggable=true;
    b.ondragstart=ev=>ev.dataTransfer.setData('text/w1-timeline',action);
  }
  tracks.ondragover=ev=>ev.preventDefault();
  tracks.ondrop=ev=>{
    ev.preventDefault();
    const action=ev.dataTransfer.getData('text/w1-timeline');
    if(['Head','Overlay','Sfx'].includes(action)){time(frameAt(ev));byId(action).click();}
  };
  byId('Head').onclick=()=>add('headlines',{...range(),text:'Tiêu đề',size:72,color:'highlight',pop:'soft'});
  byId('Overlay').onclick=()=>add('overlays',{...range(),type:'kinetic',lines:['Điểm nhấn'],y:600});
  byId('Sfx').onclick=()=>add('sfx',{at:st.frame,sound:byId('Sound').value});
  byId('Split').onclick=()=>{
    if(!splitAt(e,st.frame))return toast('Đặt vạch bên trong một clip để tách.','err');
    st.track='clips';st.index=e.clips.indexOf(currentClip());commit();
  };
  byId('Delete').onclick=()=>{
    if(!item()||st.track==='music')return;
    if(st.track==='clips'){
      if(!confirm('Xóa clip và các mốc thuộc đoạn này?'))return;
      rearrange(e,list=>list.splice(st.index,1));
    }else lanes()[st.track].splice(st.index,1);
    st.index=Math.max(0,st.index-1);commit();
  };
  byId('Prev').onclick=()=>{pause();time(st.frame-1);};
  byId('Next').onclick=()=>{pause();time(st.frame+1);};
  byId('Zoom').oninput=ev=>{st.zoom=+ev.target.value;draw();scroll.scrollLeft=st.frame/totalFrames()*tracks.clientWidth-scroll.clientWidth/2;};
  const storage='w1-timeline-presets-v1';
  function presets(){
    try {const list=JSON.parse(localStorage.getItem(storage)||'[]');return Array.isArray(list)?list:[];}catch{return [];}
  }
  function fillPresets(){
    const list=presets();
    byId('List').replaceChildren(...list.map((p,i)=>new Option(p.name,i)));
    byId('Apply').disabled=!list.length;
  }
  const copy=()=>({k:st.track,value:structuredClone(item()),rate});
  function paste(p){
    if(!p || !['headlines','overlays','sfx'].includes(p.k))return;
    const it=structuredClone(p.value);
    if(p.k==='sfx')it.at=st.frame;
    else{
      const len=Math.max(1,Math.round((it.to-it.from)*rate/p.rate));
      it.from=st.frame;it.to=Math.min(totalFrames(),it.from+len);
    }
    add(p.k,it);
  }
  byId('Copy').onclick=()=>{st.clipboard=copy();inspect();toast('Đã sao chép. Chọn vị trí trên thước rồi bấm Dán.');};
  byId('Paste').onclick=()=>paste(st.clipboard);
  byId('Preset').onclick=()=>{
    const name=prompt('Đặt tên mẫu dùng chung trên trình duyệt này')?.trim();if(!name)return;
    const list=presets();if(list.some(p=>p.name===name)&&!confirm('Ghi đè mẫu cùng tên?'))return;
    try{localStorage.setItem(storage,JSON.stringify([{name,...copy()},...list.filter(p=>p.name!==name)]));fillPresets();}
    catch{toast('Không thể lưu mẫu trên trình duyệt.','err');}
  };
  byId('Apply').onclick=()=>paste(presets()[+byId('List').value]);
  fillPresets();draw();
  api('GET','/api/waveform/'+encodeURIComponent(S.name)).then(data=>{
    if(!panel.isConnected)return;wave=data;drawWave();byId('WaveStatus').textContent='Sóng âm nguồn';
  }).catch(()=>{if(panel.isConnected)byId('WaveStatus').textContent='Không có sóng âm';});
}
