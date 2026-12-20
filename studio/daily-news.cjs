const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const imageExt = /^\.(jpe?g|png|webp)$/i;
const audioExt = /^\.(wav|webm|ogg|m4a|mp3)$/i;

function readOpenRouterConfig() {
  let apiKey = (process.env.OPENROUTER_API_KEY || '').trim();
  let model = (process.env.OPENROUTER_MODEL || '').trim();
  try {
    const fccEnv = path.join(os.homedir(), '.fcc', '.env');
    if (fs.existsSync(fccEnv)) {
      for (const line of fs.readFileSync(fccEnv, 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (!apiKey && t.startsWith('OPENROUTER_API_KEY=')) {
          let raw = t.slice('OPENROUTER_API_KEY='.length).trim();
          try { raw = JSON.parse(raw); } catch {}
          if (typeof raw === 'string' && raw.startsWith('[')) { try { raw = JSON.parse(raw); } catch {} }
          apiKey = Array.isArray(raw) ? String(raw[0] || '').trim() : String(raw || '').replace(/^["']|["']$/g, '').trim();
        } else if (!model && t.startsWith('MODEL=')) {
          const m = t.slice('MODEL='.length).trim().replace(/^["']|["']$/g, '');
          if (m.startsWith('open_router/')) model = m.slice('open_router/'.length);
        }
      }
    }
  } catch {}
  return { apiKey, model: model || 'openrouter/free' };
}

function extractJson(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const a = cleaned.indexOf('{'), b = cleaned.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(cleaned.slice(a, b + 1));
  throw new Error('No JSON object found');
}

module.exports = function dailyRoutes({ cfg, BGM_DIR, safeName, safeFilename, authorizedPath, readBody,
  readSecrets, send, serveFile, HttpError, startRender, rendering, uploadOptions, startUpload }) {
  const root = path.resolve(cfg.root, 'daily-news');
  const locks = new Set();
  const reject = (message, status = 400) => { throw new HttpError(status, message); };
  function local(base, ...parts) {
    const file = path.resolve(base, ...parts);
    const resolved = authorizedPath(file, [base]);
    if (path.relative(file, resolved)) reject('Redirected project files are unsupported.', 403);
    return file;
  }
  function write(file, data) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, data, { flag: 'wx' });
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  const save = (file, news) => write(file, JSON.stringify(news, null, 2) + '\n');
  function revision(file, source = fs.readFileSync(file)) {
    const hash = createHash('sha256').update(source);
    // Each upload replaces the file atomically, even for a same-size retake.
    const media = local(path.dirname(file), 'media');
    if (stat(media)) {
      for (const name of fs.readdirSync(media).sort()) {
        if (!/^mic_uploaded\.(wav|webm|ogg|m4a|mp3)$/i.test(name)) continue;
        const s = fs.statSync(local(media, name), { bigint: true });
        hash.update([name, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':'));
      }
    }
    return hash.digest('hex');
  }
  const stat = file => fs.statSync(file, { throwIfNoEntry: false });
  function bgms() {
    if (!stat(BGM_DIR)) return [];
    return fs.readdirSync(BGM_DIR, { withFileTypes: true }).filter(e => e.isFile() &&
      safeFilename(e.name) && audioExt.test(path.extname(e.name))).map(e => local(BGM_DIR, e.name));
  }
  function validate(news, dir, outputSlug) {
    if (news.slug !== outputSlug) reject('The output slug cannot change.');
    safeName(news.slug);
    for (const field of ['channelName','dateLabel','badgeText','ctaText','youtubeTitle','youtubeDescription','hashtags','bgm']) {
      if (news[field] != null && typeof news[field] !== 'string') reject('Invalid '+field+'.');
    }
    if (news.bgm && !bgms().some(file => path.resolve(news.bgm) === file)) reject('Choose an available music track.');
    if (news.bgmVolume != null && !(Number.isFinite(news.bgmVolume) && news.bgmVolume >= 0 && news.bgmVolume <= 1)) reject('Invalid music volume.');
    if (!Array.isArray(news.segments) || !news.segments.length || news.segments.length > 50) reject('Use 1–50 segments.');
    const ids = new Set();
    for (const seg of news.segments) {
      if (!seg || typeof seg !== 'object') reject('Invalid segment.');
      const fields = ['id','tag','accent','source','image','headline','bullets','text'];
      if (Object.keys(seg).some(key => !fields.includes(key))) reject('Unsupported segment field.');
      for (const field of ['tag','accent','source','image','headline']) {
        if (seg[field] != null && typeof seg[field] !== 'string') reject('Invalid card '+field+'.');
      }
      safeName(seg.id);
      if (ids.has(seg.id.toLowerCase())) reject('Each segment needs a unique ID.');
      ids.add(seg.id.toLowerCase());
      if (typeof seg.text !== 'string' || !Array.isArray(seg.bullets) || seg.bullets.some(b => typeof b !== 'string')) reject('Invalid segment script or bullets.');
      if (seg.image) {
        if (!safeFilename(seg.image) || !imageExt.test(path.extname(seg.image))) reject('Invalid banner filename.');
        local(dir, seg.image);
      }
    }
  }
  async function binary(req, limit) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) reject('Upload is too large.', 413);
      chunks.push(chunk);
    }
    if (!size) reject('The upload is empty.');
    return Buffer.concat(chunks);
  }
  function audioState(dir) {
    const media = local(dir, 'media');
    const files = stat(media) ? fs.readdirSync(media, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name) : [];
    const takes = files.filter(f => /^mic_(uploaded|raw)\.(webm|ogg|wav|mp3|m4a)$/i.test(f));
    takes.sort((a,b) => stat(local(media,b)).mtimeMs - stat(local(media,a)).mtimeMs);
    const tight = stat(local(media,'mic_tight.wav'));
    return { raw: takes.find(f => /^mic_raw/i.test(f)) || null, input: takes[0] || null,
      tight: tight && (!takes.length || tight.mtimeMs >= stat(local(media,takes[0])).mtimeMs) ? 'mic_tight.wav' : null };
  }
  function info(slug) {
    const dir = local(root, safeName(slug));
    const file = local(dir,'news.json');
    const source = fs.readFileSync(file,'utf8');
    const news = JSON.parse(source);
    news.slug ??= slug;
    const outputDir = local(cfg.output, safeName(news.slug));
    const final = stat(local(outputDir,'final.mp4'));
    return { dir, file, news, source, outputDir, final };
  }
  return async function handle(req, res, parts, url) {
    const [slug, action, filename] = parts;
    const method = req.method;
    const reply = data => send(res,200,data);
    const missing = () => reject('Daily News route not found.',404);
    local(cfg.root,'daily-news');
    if (!parts.length) {
      fs.mkdirSync(root,{ recursive:true });
      if (method === 'GET') {
        const projects = [];
        for (const item of fs.readdirSync(root,{withFileTypes:true})) {
          if (!item.isDirectory()) continue;
          try {
            const {news,file,final} = info(item.name);
            projects.push({slug:item.name,title:news.youtubeTitle || item.name,dateLabel:news.dateLabel,
              updatedAt:stat(file).mtimeMs,hasOutputVideo:!!final});
          } catch (err) { console.warn('Skipping Daily News project:',item.name,err.message); }
        }
        return reply(projects.sort((a,b) => b.updatedAt-a.updatedAt));
      }
      if (method !== 'POST') return missing();
      const body = await readBody(req);
      const name = safeName(body.slug);
      const output = safeName('daily-news-' + name);
      const dir = local(root,name);
      if (stat(dir) || stat(local(cfg.output,output)) || stat(local(cfg.projects,output))) reject('That project name is already in use.',409);
      const news = {slug:output,channelName:'W1 PLAY',dateLabel:new Date().toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}),
        badgeText:'TIN GAME HÔM NAY',ctaText:'Đăng ký W1 PLAY để xem tin game mỗi ngày!',bgmVolume:0.13,
        youtubeTitle:'',youtubeDescription:'',hashtags:'#shorts #tingame #w1play',
        segments:['MỞ ĐẦU','TIN GAME','KẾT'].map((tag,i)=>({id:'card-'+(i+1),tag,accent:'#ff4655',source:'',headline:'',bullets:[],text:''}))};
      fs.mkdirSync(dir);
      try { save(local(dir,'news.json'),news); } catch (error) { fs.rmdirSync(dir); throw error; }
      return send(res,201,{slug:name});
    }
    if (slug === '_elevenlabs' && method === 'GET') {
      const apiKey = (process.env.ELEVENLABS_API_KEY || '').trim();
      if (!apiKey) return reply({ configured: false, voices: [], subscription: null });
      try {
        const [vRes, sRes] = await Promise.all([
          fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': apiKey } }),
          fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': apiKey } }),
        ]);
        const voices = vRes.ok ? ((await vRes.json()).voices || []).map(v => ({ id: v.voice_id, name: v.name, category: v.category })) : [];
        const sub = sRes.ok ? await sRes.json() : null;
        return reply({
          configured: true,
          voices,
          subscription: sub ? { tier: sub.tier, used: sub.character_count, limit: sub.character_limit } : null,
        });
      } catch (err) {
        return reply({ configured: true, voices: [], subscription: null, error: err.message });
      }
    }
    const {dir,file,news,source,outputDir,final} = info(slug);
    const media = local(dir,'media');
    if (parts.length > 3) return missing();
    if (method === 'GET' || method === 'HEAD') {
      if (!action) {
        const upload = local(outputDir,'upload.txt');
        const pubFile = local(outputDir,'published.json');
        let published = null;
        if (stat(pubFile)) { try { published = JSON.parse(fs.readFileSync(pubFile,'utf8')); } catch {} }
        return reply({news,revision:revision(file,source),bgm:bgms(),audio:audioState(dir),output:{dir:outputDir,video:final?.mtimeMs || null,
          cover:!!stat(local(outputDir,'cover.jpg')),
          published,
          uploadText:stat(upload) ? fs.readFileSync(upload,'utf8') : null,captions:!!stat(local(outputDir,'captions.srt'))}});
      }
      if (action === 'output' && filename === 'final.mp4') return serveFile(req,res,local(outputDir,filename));
      if (action === 'asset' && safeFilename(filename)) {
        if (/^mic_(raw|uploaded|tight)\.(wav|webm|ogg|m4a|mp3)$/i.test(filename)) return serveFile(req,res,local(media,filename));
        if (imageExt.test(path.extname(filename))) return serveFile(req,res,local(dir,filename));
      }
      return missing();
    }
    if (filename) return missing();
    const key = dir.toLowerCase();
    if (locks.has(key) || rendering(slug)) reject('Wait for the current project operation to finish.',409);
    locks.add(key);
    try {
      const header = req.headers['if-match'];
      const initial = revision(file,source);
      const checkRevision = (expected = header) => {
        if (!expected || expected !== initial || revision(file) !== initial) {
          reject('Another tab changed this project (or revision missing). Reopen it before continuing.', 409);
        }
      };
      if (header || method === 'PUT' || action === 'upload-image' || action === 'upload-audio') checkRevision();
      if (!action && method === 'PUT') {
        const next = await readBody(req);
        checkRevision();
        validate(next,dir,news.slug);
        save(file,next);
        return reply({ok:true,revision:revision(file)});
      }
      if (method !== 'POST') return missing();
      if (action === 'upload-image' || action === 'upload-audio') {
        const name = url.searchParams.get('filename') || req.headers['x-filename'];
        const types = {'image/jpeg':'.jpg','image/webp':'.webp','image/png':'.png','audio/mp4':'.m4a','audio/wav':'.wav',
          'audio/webm':'.webm','audio/ogg':'.ogg','audio/mpeg':'.mp3'};
        if (name && !safeFilename(name)) reject('Invalid upload filename.');
        const ext = name ? path.extname(name).toLowerCase() : types[(req.headers['content-type'] || '').split(';')[0]];
        if (action === 'upload-image') {
          if (!imageExt.test(ext)) reject('Choose a JPG, PNG or WebP banner.');
          const id = safeName(url.searchParams.get('segId'));
          const seg = news.segments.find(s => s.id === id);
          if (!seg) reject('Segment not found.',404);
          const dest = 'banner-' + randomUUID() + ext;
          const data = await binary(req,16*1024*1024);
          checkRevision();
          write(local(dir,dest),data);
          seg.image = dest;
          try { save(file,news); } catch (err) { fs.unlinkSync(local(dir,dest)); throw err; }
          return reply({filename:dest,revision:revision(file)});
        }
        if (!audioExt.test(ext)) reject('Unsupported audio format.');
        const data = await binary(req,96*1024*1024);
        checkRevision();
        fs.mkdirSync(media,{recursive:true});
        const dest = 'mic_uploaded' + ext;
        write(local(media,dest),data);
        for (const f of fs.readdirSync(media)) {
          if (f !== dest && /^mic_uploaded\.(wav|webm|ogg|m4a|mp3)$/i.test(f)) fs.rmSync(local(media,f),{force:true});
        }
        return reply({filename:dest,revision:revision(file),audio:audioState(dir)});
      }
      const body = await readBody(req);
      const audio = audioState(dir);
      if (action === 'polish-audio') {
        if (!audio.input && !audio.tight) reject('Record or upload a take first.');
        const target = local(media,'mic_tight.wav');
        if (!audio.input) {
          const {stdout} = await run(cfg.ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',target],{windowsHide:true});
          return reply({originalSeconds:+stdout.trim(),polishedSeconds:+stdout.trim(),trimmedPauses:0,reused:true});
        }
        const args = [path.join(cfg.pipeline,'polish_mic.py'),local(media,audio.input),target];
        if (body.tightenPauses === false) args.push('--keep-pauses');
        try {
          const {stdout} = await run(cfg.python,args,{windowsHide:true,timeout:600000});
          return reply(JSON.parse(stdout));
        } catch { reject('Could not polish this take. Use a readable audio recording under ten minutes.',422); }
      }
      if (action === 'render') {
        checkRevision(body.expectedRevision ?? header);
        validate(news,dir,news.slug);
        if (news.segments.some(s => !s.text.trim())) reject('Add spoken text to every card before rendering.');
        if (stat(local(cfg.projects,news.slug))) reject('Output belongs to a Gameplay project.',409);
        const {voice='ai',engine='omnivoice',speaker='w1play_main',model='eleven_flash_v2_5'} = body;
        if (!['mic','ai'].includes(voice) || !['vieneu','omnivoice','elevenlabs'].includes(engine) || !safeFilename(speaker) || speaker.length>80) reject('Invalid voice settings.');
        const args = [dir,'--voice',voice,'--engine',engine,'--speaker',speaker];
        if (engine === 'elevenlabs' && /^eleven_[a-z0-9_]+$/i.test(String(model || ''))) args.push('--model', String(model));
        if (voice === 'mic') {
          const take = (body.useTightAudio !== false && audio.tight) || audio.input;
          if (!take) reject('Record or upload a take, or choose AI voice.');
          args.push('--audio',local(media,take));
        }
        for (const name of ['timeline.json','captions.srt','remotion-props.json']) local(dir,name);
        for (const name of ['mic_full.wav',...news.segments.map(s=>'VO '+s.id+'.wav')]) local(media,name);
        for (const name of ['final.mp4','rendering.partial.mp4','captions.srt','upload.txt']) local(outputDir,name);
        return reply(startRender(slug,args));
      }
      if (action === 'upload-youtube') {
        if (!final) reject('Render the Daily News Short before uploading.');
        let opts;
        try { opts = uploadOptions(body); } catch (err) { reject(err.message); }
        const args = ['--daily-news', slug, '--privacy', opts.privacy];
        if (opts.publishAt) args.push('--publish-at', opts.publishAt);
        if (opts.noThumbnail) args.push('--no-thumbnail');
        return reply(startUpload(slug, args));
      }
      if (action === 'draft-ai') {
        if (typeof body.notes !== 'string' || !body.notes.trim() || body.notes.length>20000) reject('Enter up to 20,000 characters of news notes.');
        const prompt = 'Use only the supplied notes and citations. Write natural conversational Vietnamese for a 45-55 second gaming news Short. Return ONLY valid raw JSON (no markdown fences) with keys: youtubeTitle (string, under 60 chars, include #shorts), youtubeDescription (string), hashtags (string), segments (array of 3-4 objects with tag, source, headline, bullets (array of 2-3 short strings), text (natural spoken Vietnamese)). Notes:\n'+body.notes;
        const or = readOpenRouterConfig();
        let rawText = '';
        if (or.apiKey) {
          const response = await fetch('https://openrouter.ai/api/v1/chat/completions',{
            method:'POST',
            headers:{
              'Content-Type':'application/json',
              'Authorization':'Bearer '+or.apiKey,
              'HTTP-Referer':'http://127.0.0.1:4747',
              'X-Title':'W1 Studio Daily News',
            },
            signal:AbortSignal.timeout(90000),
            body:JSON.stringify({
              model: or.model,
              messages:[{role:'user',content:prompt}],
              temperature:0.6,
            })});
          if (!response.ok) reject('OpenRouter draft failed (HTTP '+response.status+'). Try again in a moment.',502);
          const result = await response.json();
          rawText = result.choices?.[0]?.message?.content || '';
        } else {
          const {geminiApiKey,geminiModel} = readSecrets();
          if (!geminiApiKey) reject('Configure OPENROUTER_API_KEY in Free Claude Code (~/.fcc/.env) or set a Gemini API key in Studio settings.');
          const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+geminiModel+':generateContent',{
            method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':geminiApiKey},signal:AbortSignal.timeout(90000),
            body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{responseMimeType:'application/json'}})});
          if (!response.ok) reject('Gemini draft failed (HTTP '+response.status+'). Check the selected model and key.',502);
          const result = await response.json();
          rawText = result.candidates?.[0]?.content?.parts?.map(p=>p.text || '').join('') || '';
        }
        try {
          const draft = extractJson(rawText);
          const segments = draft.segments.map((s,i)=>({id:'card-'+(i+1),accent:'#ff4655',tag:String(s.tag||''),source:String(s.source||''),
            headline:String(s.headline||''),bullets:Array.isArray(s.bullets)?s.bullets.map(b=>String(b||'').trim()).filter(Boolean):[],text:String(s.text||'')}));
          validate({...news,segments},dir,news.slug);
          return reply({segments,youtubeTitle:String(draft.youtubeTitle||''),youtubeDescription:String(draft.youtubeDescription||''),hashtags:String(draft.hashtags||'')});
        } catch { reject('AI returned an incomplete draft. Try again.',502); }
      }
      return missing();
    } finally { locks.delete(key); }
  };
};

