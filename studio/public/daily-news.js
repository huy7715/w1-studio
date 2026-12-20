// Daily News owns its workspace. Gameplay retains its selection and edits when hidden.
(() => {
  const panel = $('#dailyWorkspace');
  const base = '/api/daily-news';
  let projects = [], slug = '', state, dirty = false, busy = false;
  let voice = 'ai', engine = 'omnivoice', speaker = 'w1play_main', elModel = 'eleven_flash_v2_5', tighten = true;
  let elInfo = null;
  let recorder, stream, clockId;
  const route = () => base + '/' + encodeURIComponent(slug);
  const asset = name => route() + '/asset/' + encodeURIComponent(name);
  const visible = () => !panel.classList.contains('hidden');
  const button = (id,label,primary=false) => '<button type="button" class="btn '+(primary?'primary':'ghost')+'" data-do="'+id+'">'+label+'</button>';
  const options = (values,current) => values.map(([v,t])=>'<option value="'+esc(v)+'" '+(current===v?'selected':'')+'>'+esc(t)+'</option>').join('');
  const script = () => state.news.segments.map(s=>s.text).filter(Boolean).join('\n\n');
  function field(obj,key,label,type='text') {
    const value = obj[key] ?? '';
    const content = type === 'textarea' ? '<textarea data-field="'+key+'">'+esc(Array.isArray(value)?value.join('\n'):value)+'</textarea>'
      : '<input data-field="'+key+'" type="'+type+'" '+(type==='range'?'min="0" max="1" step="0.01"':'')+' value="'+esc(value)+'">';
    return '<label>'+label+content+'</label>';
  }
  function segment(s,i) {
    return '<section class="card dn-segment" data-card="'+i+'"><header><h2>Card '+(i+1)+'</h2><span class="spacer"></span>'+
      button('up','↑')+button('down','↓')+button('delete','Delete')+'</header><div class="dn-fields">'+field(s,'tag','Tag')+
      field(s,'accent','Accent','color')+field(s,'source','Source citation')+field(s,'headline','Headline')+'</div>'+
      field(s,'bullets','Bullet points · one per line','textarea')+field(s,'text','Spoken script','textarea')+
      '<label class="dn-drop">'+(s.image?'<img alt="Card banner" src="'+asset(s.image)+'">':'')+
      'Drop a banner or choose an image<input type="file" data-image accept="image/jpeg,image/png,image/webp"></label></section>';
  }
  function outputHtml() {
    const out = state.output;
    const pub = out.published;
    const pubHtml = pub?.url
      ? '<div class="live-status ok" style="margin-top:10px"><b>✅ Đã upload YouTube</b> (' + esc(pub.privacy) +
        (pub.publishAt ? ' · Hẹn giờ: ' + esc(new Date(pub.publishAt).toLocaleString('vi-VN')) : '') + ')<div class="dn-bar">' +
        '<a class="btn small primary" href="' + esc(pub.url) + '" target="_blank" rel="noopener">▶ Mở video</a>' +
        '<a class="btn small ghost" href="' + esc(pub.studioUrl) + '" target="_blank" rel="noopener">⚙ Studio</a></div></div>'
      : '';
    const uploadHtml = out.video
      ? '<hr class="live-hr"><div class="dn-bar" style="margin:6px 0">' +
        '<select data-dn-privacy style="width:auto"><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select>' +
        '<input type="datetime-local" data-dn-publish title="Hẹn giờ đăng (để trống = đăng ngay)" style="width:auto">' +
        button('upload-yt', '🚀 Upload YouTube', true) +
        button('connect-yt', '🔗 Connect') +
        '</div>'
      : '';
    return '<h2>Output preview</h2>' +
      (out.video ? '<video controls playsinline preload="metadata" src="' + route() + '/output/final.mp4?v=' + out.video + '"></video>' : '<p class="hint">Your rendered Short will appear here.</p>') +
      (out.uploadText ? '<div class="dn-bar">' + button('copy', '📋 Copy upload text') + '</div>' : '') +
      uploadHtml + pubHtml;
  }
  function draw() {
    const news = state?.news;
    panel.innerHTML = '<div class="dn-wrap"><header class="dn-bar"><h1>Daily News</h1>'+button('game','Gameplay Shorts')+
      '<span class="spacer"></span>'+button('new','＋ New Daily News')+'</header>'+
      (projects.length?'<label>Project<select data-switch>'+options(projects.map(p=>[p.slug,p.title || p.slug]),slug)+'</select></label>':'')+
      (!news?'<p>Create a Daily News project to start your first bulletin.</p>':
        '<div class="dn-bar">'+button('save',dirty?'Save changes':'Save')+button('render','Render Short',true)+button('folder','Open output folder')+'</div>'+
        '<div class="dn-columns"><div><header class="dn-bar"><h2>News cards</h2>'+button('draft','✨ Auto-draft from notes')+'</header>'+
        news.segments.map(segment).join('')+button('add','＋ Add card')+'</div><aside>'+
        '<section class="card"><h2>Voice</h2><label>Narration<select data-mode>'+options([['mic','Mic (recommended)'],['ai','AI voice']],voice)+'</select></label>'+
        (voice==='mic'?'<details open><summary>Teleprompter</summary><div class="dn-script"></div></details><div class="dn-bar">'+button('record','● Record')+
        button('stop','Stop')+'<output data-time>0:00</output></div><label>Upload a take<input data-audio type="file" accept=".m4a,.wav,.mp3,.webm,.ogg"></label>'+
        '<label class="dn-check"><input data-tight type="checkbox" '+(tighten?'checked':'')+'> Tighten pauses</label>'+button('polish','Polish &amp; Tighten Pauses')+
        '<div data-take></div>':'<label>Engine<select data-engine>'+options([['vieneu','Vieneu (Local)'],['omnivoice','OmniVoice (CUDA)'],['elevenlabs','ElevenLabs (Cloud)']],engine)+'</select></label>'+
        (engine==='elevenlabs'
          ? '<label>Model<select data-el-model>'+options([['eleven_flash_v2_5','Flash v2.5 (0.5x · VI)'],['eleven_turbo_v2_5','Turbo v2.5 (0.5x · VI)'],['eleven_v3','Eleven v3 (1x · VI)'],['eleven_v4','Eleven v4 (1x · VI)']],elModel)+'</select></label>'+
            '<label>Voice'+(elInfo?.voices?.length?'<select data-speaker>'+options(elInfo.voices.map(v=>[v.id,v.name]),speaker)+'</select>':'<input data-speaker value="'+esc(speaker)+'" placeholder="Liam or voice_id">')+'</label>'+
            (elInfo?.subscription?'<p class="hint">Credits: '+elInfo.subscription.used.toLocaleString()+' / '+elInfo.subscription.limit.toLocaleString()+' ('+esc(elInfo.subscription.tier)+')</p>':'')
          : '<label>Speaker<input data-speaker value="'+esc(speaker)+'"></label>'))+
        '</section><section class="card"><h2>Music &amp; publishing</h2><label>Background music<select data-field="bgm">'+
        options([['','Studio default'],...state.bgm.map(f=>[f,f.split(/[\\/]/).pop()])],news.bgm || '')+'</select></label>'+
        field(news,'bgmVolume','Music volume','range')+field(news,'channelName','Channel')+field(news,'dateLabel','Date label')+
        field(news,'badgeText','Badge')+field(news,'ctaText','Call to action')+field(news,'youtubeTitle','YouTube title')+
        field(news,'youtubeDescription','Description','textarea')+field(news,'hashtags','Hashtags')+'</section><section class="card dn-output">'+outputHtml()+'</section></aside></div>')+'</div>';
    if (news && voice==='mic') {
      $('.dn-script',panel).textContent = script() || 'Add spoken text to your cards.';
      $('[data-do="stop"]',panel).disabled = true;
      showTake();
    }
  }
  function showTake() {
    const el = $('[data-take]',panel);
    if (!el) return;
    const file = state.audio.tight || state.audio.input;
    el.innerHTML = file?'<p>'+ (state.audio.tight?'Polished take':'Original take')+'</p><audio controls src="'+asset(file)+'?v='+Date.now()+'"></audio>':'';
  }
  function changed() {
    dirty = true;
    $('[data-do="save"]',panel).textContent = 'Save changes';
  }
  function guard() {
    if (busy || recorder) { toast('Finish the current operation first.'); return false; }
    return true;
  }
  window.dailyNewsLeave = () => {
    if (!visible()) return true;
    if (!guard()) return false;
    panel.classList.add('hidden'); $('#main').classList.remove('hidden');
    $('#dailyNewsBtn').setAttribute('aria-expanded','false');
    return true;
  };
  async function select(name) {
    const next = name ? await api('GET',base+'/'+encodeURIComponent(name)) : null;
    state=next; slug=name; dirty=false; draw();
  }
  async function task(fn) {
    if (!guard()) return;
    busy=true; panel.inert=true;
    try { await fn(); } catch(e) { toast(e.message,'err'); }
    finally { busy=false; panel.inert=false; }
  }
  $('#dailyNewsBtn').onclick = () => {
    if (window.livestreamLeave && !window.livestreamLeave()) return;
    $('#main').classList.add('hidden'); panel.classList.remove('hidden');
    $('#dailyNewsBtn').setAttribute('aria-expanded','true');
    if (!state) task(async()=>{ projects=await api('GET',base); await select(projects[0]?.slug || ''); });
  };
  async function save() {
    const response = await fetch(route(),{method:'PUT',headers:{'Content-Type':'application/json','If-Match':state.revision},body:JSON.stringify(state.news)});
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 409 && result.error?.startsWith('Another tab') &&
        confirm('Another tab saved changes. Discard your local edits and load its version?')) await select(slug);
      throw Error(result.error || 'Save failed.');
    }
    state.revision=result.revision; dirty=false;
    const project=projects.find(p=>p.slug===slug);
    if (project) {
      project.title=state.news.youtubeTitle || slug;
      $('[data-switch]',panel).selectedOptions[0].textContent=project.title;
    }
    $('[data-do="save"]',panel).textContent='Save';
  }
  async function upload(file,seg) {
    if (!file) return;
    if (seg && dirty) await save();
    const query = new URLSearchParams({filename:file.name});
    if (seg) query.set('segId',seg.id);
    const response = await fetch(route()+'/'+(seg?'upload-image':'upload-audio')+'?'+query,{method:'POST',body:file,headers:{'If-Match':state.revision}});
    const data=await response.json();
    if (!response.ok) throw Error(data.error || 'Upload failed.');
    state.revision=data.revision;
    if (seg) { seg.image=data.filename; draw(); }
    else { state.audio=data.audio; showTake(); }
  }
  function release() {
    stream?.getTracks().forEach(t=>t.stop()); clearInterval(clockId); recorder=null; stream=null;
  }
  async function record() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error('Recording is unavailable in this browser. Upload an audio take.');
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    try {
      const mime=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(m=>MediaRecorder.isTypeSupported(m));
      if (!mime) throw Error('Upload a take or record in Edge or Chrome.');
      recorder=new MediaRecorder(stream,{mimeType:mime});
      const chunks=[],start=Date.now();
      recorder.ondataavailable=e=>{if(e.data.size) chunks.push(e.data);};
      recorder.onstop=()=>{
        release();
        task(async()=>{
          const ext=mime.includes('webm')?'webm':mime.includes('ogg')?'ogg':'m4a';
          const file=new File(chunks,'recording.'+ext,{type:mime});
          try {
            await upload(file);
            draw(); toast('Recording saved.','ok');
          } catch (error) {
            draw();
            const link=document.createElement('a');
            link.href=URL.createObjectURL(file); link.download=file.name;
            link.textContent='Download this recording';
            $('[data-take]',panel).append(link);
            throw error;
          }
        });
      };
      recorder.start(1000);
      $('[data-do="record"]',panel).disabled=true; $('[data-do="stop"]',panel).disabled=false;
      clockId=setInterval(()=>{const t=Math.floor((Date.now()-start)/1000);$('[data-time]',panel).textContent=Math.floor(t/60)+':'+String(t%60).padStart(2,'0');},250);
    } catch(e) { release(); throw e; }
  }
  panel.oninput=e=>{
    const el=e.target, key=el.dataset.field;
    if (el.matches('[data-speaker]')) speaker=el.value;
    if (!key) return;
    const card=el.closest('[data-card]');
    const model=card?state.news.segments[+card.dataset.card]:state.news;
    model[key]=key==='bullets'?el.value.split(/\r?\n/).filter(Boolean):key==='bgmVolume'?Number(el.value):el.value;
    if (key==='text' && $('.dn-script',panel)) $('.dn-script',panel).textContent=script();
    changed();
  };
  panel.onchange=e=>{
    const el=e.target;
    if (el.matches('[data-mode]')) { if (!guard()) {el.value=voice;return;} voice=el.value;draw(); }
    if (el.matches('[data-engine]')) {
      engine=el.value;
      if (engine==='elevenlabs') {
        if (speaker==='Minh Quân') speaker='TX3LPaxmHKxFdv7VOQHJ';
        if (!elInfo) api('GET',base+'/_elevenlabs').then(r=>{elInfo=r;draw();}).catch(()=>{});
      }
      draw();
    }
    if (el.matches('[data-el-model]')) elModel=el.value;
    if (el.matches('select[data-speaker]')) speaker=el.value;
    if (el.matches('[data-tight]')) tighten=el.checked;
    if (el.matches('[data-switch]')) {
      const name=el.value; el.value=slug;
      if (!dirty || confirm('Discard unsaved Daily News edits?')) task(()=>select(name));
    }
    if (el.matches('[data-image],[data-audio]')) {
      const card=el.closest('[data-card]');
      task(()=>upload(el.files[0],card && state.news.segments[+card.dataset.card]));
    }
  };
  panel.ondragover=e=>{if(e.target.closest('.dn-drop'))e.preventDefault();};
  panel.ondrop=e=>{
    const card=e.target.closest('.dn-drop')?.closest('[data-card]');
    if(card){e.preventDefault();task(()=>upload(e.dataTransfer.files[0],state.news.segments[+card.dataset.card]));}
  };
  panel.onclick=e=>{
    const el=e.target.closest('[data-do]');
    if (!el) return;
    const action=el.dataset.do;
    if(action==='game') return window.dailyNewsLeave();
    if(action==='stop') {if(recorder?.state==='recording') recorder.stop();return;}
    task(async()=>{
      if(action==='new') {
        const raw=prompt('Project name (letters, numbers and hyphens)',new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}));
        if(!raw || (dirty && !confirm('Discard unsaved Daily News edits?'))) return;
        const name=raw.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/gi,'d').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
        if(!name) throw Error('Enter a valid project name.');
        await api('POST',base,{slug:name}); projects=await api('GET',base); await select(name);return;
      }
      if(action==='save'){await save();toast('Daily News saved.','ok');return;}
      if(action==='record') return record();
      if(action==='polish'){
        toast('Polishing the recording…');
        const r=await api('POST',route()+'/polish-audio',{tightenPauses:tighten});
        state.audio=(await api('GET',route())).audio;showTake();
        toast(r.reused?'Using the existing polished take.':r.originalSeconds.toFixed(1)+'s → '+r.polishedSeconds.toFixed(1)+'s · '+r.trimmedPauses+' pauses tightened','ok');return;
      }
      if(action==='render'){
        if(dirty) await save();
        onJobState(await api('POST',route()+'/render',{voice,engine,speaker,model:elModel,useTightAudio:true,expectedRevision:state.revision}));return;
      }
      if(action==='folder'){if(!state.output.video) throw Error('Render this project to create its output.');return api('POST','/api/open',{path:state.output.dir});}
      if(action==='copy'){await navigator.clipboard.writeText(state.output.uploadText);toast('Upload text copied.','ok');return;}
      if(action==='connect-yt'){
        const j=await api('POST','/api/youtube/auth',{});
        onJobState(j); $('#logDrawer')?.classList.remove('hidden'); return;
      }
      if(action==='upload-yt'){
        if(dirty) await save();
        const privacy=$('[data-dn-privacy]',panel)?.value || 'private';
        const rawSched=($('[data-dn-publish]',panel)?.value || '').trim();
        const publishAt=rawSched ? new Date(rawSched).toISOString() : undefined;
        if(privacy==='public' && !publishAt && !confirm('Publish Daily News "'+slug+'" publicly on YouTube?')) return;
        const j=await api('POST',route()+'/upload-youtube',{privacy,...(publishAt?{publishAt}:{})});
        onJobState(j); $('#logDrawer')?.classList.remove('hidden'); return;
      }
      if(action==='draft'){
        const notes=await notesDialog();
        if(!notes) return;
        toast('Drafting with OpenRouter (Free)…');
        Object.assign(state.news,await api('POST',route()+'/draft-ai',{notes}));changed();draw();
        toast('Draft ready — review and save.','ok');return;
      }
      const cards=state.news.segments,i=Number(el.closest('[data-card]')?.dataset.card);
      if(action==='add') cards.push({id:'card-'+crypto.randomUUID(),tag:'TIN GAME',accent:'#ff4655',source:'',headline:'',bullets:[],text:''});
      else if(action==='delete'){if(cards.length===1) throw Error('Keep at least one news card.');cards.splice(i,1);}
      else if(action==='up' && i>0) cards.splice(i-1,0,cards.splice(i,1)[0]);
      else if(action==='down' && i<cards.length-1) cards.splice(i+1,0,cards.splice(i,1)[0]);
      else return;
      changed();draw();
    });
  };
  function notesDialog() {
    const dialog=document.createElement('dialog');dialog.className='dialog';
    dialog.innerHTML='<form method="dialog"><h2>Draft from news notes</h2><label>Notes and sources<textarea required rows="8"></textarea></label><p class="hint">Generating replaces the cards and YouTube copy in your editor. Review before saving.</p><div class="dn-bar"><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="draft">Generate draft</button></div></form>';
    document.body.append(dialog);dialog.showModal();
    return new Promise(resolve=>dialog.onclose=()=>{const notes=dialog.returnValue==='draft' && $('textarea',dialog).value;dialog.remove();resolve(notes);});
  }
  window.addEventListener('daily-render-finished',async({detail})=>{
    if(detail.project!==slug || detail.status!=='done')return;
    const name=slug;
    try {const fresh=await api('GET',route());if(slug===name){state.output=fresh.output;$('.dn-output',panel).innerHTML=outputHtml();}}
    catch(e){toast(e.message,'err');}
  });
  window.addEventListener('beforeunload',e=>{if(dirty || recorder){e.preventDefault();e.returnValue='';}});
  document.addEventListener('keydown',e=>{if(visible() && (e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='s'){e.preventDefault();if(dirty)task(save);}});
})();
