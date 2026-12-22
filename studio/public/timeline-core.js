function rearrange(e,change) {
  const oldTotal = e.clips.reduce((m,c)=>Math.max(m,c.start+c.length),0);
  const oldClips = e.clips.map((clip) => ({ clip, start: clip.start, src: clip.src, length: clip.length }));
  change(e.clips);
  let newTotal = 0;
  for (const clip of e.clips) {
    clip.start = newTotal;
    newTotal += clip.length;
  }
  const retained = new Set(e.clips);
  const spans = oldClips.filter(({clip})=>retained.has(clip)).map(({clip,start,src,length})=>{
    const shift = clip.src-src;
    const from = start+Math.max(0,shift);
    const to = start+Math.min(length,shift+clip.length);
    const dest = clip.start+Math.max(0,-shift);
    if (clip.keys && (dest!==from || shift || clip.length!==length))
      clip.keys=windowKeys(clip.keys,from,to,dest-from);
    return {from,to,dest};
  });
  const movePoints = (list) => list.flatMap((item) => {
    const span = spans.find(({ from, to }) => item.at >= from && item.at < to);
    return span ? [{ ...item, at: span.dest + item.at - span.from }] : [];
  });
  const moveRanges = (list, zoom) => list.flatMap((item) => {
    const start = zoom ? item.start : item.from;
    const end = zoom ? start + item.length : item.to;
    const parts = spans.flatMap(({ from, to, dest }) => {
      const begin = Math.max(from, start);
      const finish = Math.min(to, end);
      return begin < finish ? [{ start: dest + begin - from, length: finish - begin, offset: begin - start }] : [];
    }).sort((left, right) => left.start - right.start);
    const merged = [];
    for (const part of parts) {
      const last = merged.at(-1);
      if (last && last.start + last.length === part.start && (!zoom || last.offset + last.length === part.offset)) last.length += part.length;
      else merged.push(part);
    }
    return merged.map((part) => zoom
      ? { ...item, start: part.start, length: part.length, src: item.src + part.offset }
      : { ...item, from: part.start, to: part.start + part.length });
  });

  if (Array.isArray(e.overlays)) e.overlays=moveRanges(e.overlays,false);
  if (Array.isArray(e.markers)) e.markers=movePoints(e.markers.map(([at,...rest])=>({at,rest}))).map(({at,rest})=>[at,...rest]);
  if (Array.isArray(e.counter?.steps)) e.counter.steps=moveRanges(e.counter.steps.map(([from,to,...data])=>({from,to,data})),false)
    .map(({from,to,data})=>[from,to,...data]).sort((a,b)=>a[0]-b[0]);
  if (Array.isArray(e.headlines)) e.headlines = moveRanges(e.headlines, false);
  if (Array.isArray(e.voiceover?.lines)) e.voiceover.lines = movePoints(e.voiceover.lines);
  if (Array.isArray(e.sfx)) e.sfx = movePoints(e.sfx);
  if (Array.isArray(e.chatZooms)) e.chatZooms = moveRanges(e.chatZooms, true);
  if (e.cta) {
    if (!newTotal) delete e.cta;
    else {
      const distance = Math.max(1, oldTotal - (Number.isFinite(e.cta.from) ? e.cta.from : 0));
      e.cta.from = Math.min(newTotal - 1, Math.max(0, newTotal - distance));
    }
  }
}

// FilmCraft key times are absolute program frames. Interpolate the boundary on a split.
function windowKeys(keys,from,to,delta) {
  const result={...keys};
  for(const [key,track] of Object.entries(keys)){
    if(!Array.isArray(track)||!track.length||!track.every(p=>Array.isArray(p)&&Number.isFinite(p[0]))) continue;
    const at=f=>{
      const i=track.findIndex(p=>p[0]>=f);
      if(i===-1)return track.at(-1)[1];
      if(i===0 || track[i][0]===f)return track[i][1];
      const [a,x]=track[i-1],[b,y]=track[i], k=(f-a)/(b-a);
      return Array.isArray(x)?x.map((n,j)=>n+k*(y[j]-n)):x+k*(y-x);
    };
    const inside=track.filter(([f])=>f>=from&&f<to);
    if(track[0][0]<from && inside[0]?.[0]!==from)inside.unshift([from,at(from)]);
    if(track.at(-1)[0]>=to && inside.at(-1)?.[0]!==to-1)inside.push([to-1,at(to-1)]);
    result[key]=inside.map(([f,...rest])=>[f+delta,...rest]);
  }
  return result;
}
function splitAt(e,frame) {
  const i=e.clips.findIndex(c=>c.start<frame && frame<c.start+c.length);
  if(i<0 || !Number.isSafeInteger(frame)) return false;
  const a=e.clips[i],len=frame-a.start;
  const b={...structuredClone(a),src:a.src+len,start:frame,length:a.length-len};
  if (typeof a.caption==='string' && a.caption.trim()) {
    const words=a.caption.trim().split(/\s+/);
    const where=Math.round(words.length*len/a.length);
    a.caption=words.slice(0,where).join(' ');
    b.caption=words.slice(where).join(' ');
  }
  a.length=len;
  if(a.keys){
    b.keys=windowKeys(a.keys,frame,frame+b.length,0);
    a.keys=windowKeys(a.keys,a.start,frame,0);
  }
  e.clips.splice(i+1,0,b);
  return true;
}
// Every cut is expressed in sequence frames, even with 60fps media in a Short.
function streamRange(edit, frame) {
  const rate = edit.sequence?.fps || 30;
  const sources = edit.sources;
  if (!Array.isArray(sources) || !sources.length) return {index:0, first:0, limit:Infinity, name:''};
  const index = Math.max(0,sources.findLastIndex(s => Math.round(s.start*rate)<=frame));
  const s = sources[index];
  return {index, first:Math.round(s.start*rate), limit:Math.round(s.end*rate), name:String(s.file).split('/').pop()};
}
function trimAt(edit,i,edge,delta){
  const c=edit.clips[i], left=edge==='left', fps=edit.sequence?.fps||30;
  const {first,limit}=streamRange(edit,c.src);
  const max=Number.isFinite(limit)?limit:Math.floor((edit._source?.seconds??((c.src+c.length)/fps))*fps);
  const total=edit.clips.reduce((a,v)=>a+v.length,0);
  const spare=(edit.sequence?.width||1080)>(edit.sequence?.height||1920)?Infinity:Math.max(0,180*fps-total);
  const shift=left ? Math.max(-spare,first-c.src,Math.min(c.length-1,delta)):
    Math.min(spare,max-c.src-c.length,Math.max(1-c.length,delta));
  if(!Number.isSafeInteger(shift)||!shift)return false;
  rearrange(edit,()=>{if(left)c.src+=shift;c.length+=left?-shift:shift;});
  return true;
}
if(typeof module!=='undefined')module.exports={streamRange,rearrange,trimAt,splitAt,windowKeys};
