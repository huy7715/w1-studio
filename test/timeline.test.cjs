const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {cfg}=require('../pipeline/lib.cjs');
const {splitAt,rearrange,trimAt}=require('../studio/public/timeline-core.js');
const {waveform}=require('../studio/waveform.cjs');
function temp(t){
  const root=fs.mkdtempSync(path.join(cfg.root,'qa-marker-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}
function fixture(){
  return {sequence:{fps:30,width:1080,height:1920},_source:{seconds:20},
    clips:[{src:60,start:0,length:90,keys:{scale:[[0,100],[80,180]]}},{src:300,start:90,length:60}],
    headlines:[{from:10,to:115,text:'A'}],overlays:[{from:20,to:50,type:'kinetic',lines:['B']}],
    voiceover:{lines:[{at:100,text:'voice'}]},sfx:[{at:8},{at:40}],chatZooms:[{src:200,start:5,length:30}],
    counter:{steps:[[0,90,1],[90,150,2]]},markers:[[95,'hit']],cta:{from:124}};
}
test('split preserves frame continuity, keyframes and absolute cues',()=>{
  const e=fixture(),prior=structuredClone(e);
  assert.equal(splitAt(e,0),false);assert.equal(splitAt(e,90),false);
  assert(splitAt(e,40));
  assert.deepEqual(e.clips.map(c=>[c.start,c.src,c.length]),[[0,60,40],[40,100,50],[90,300,60]]);
  assert.deepEqual(e.clips[1].keys.scale,[[40,140],[80,180]]);
  assert.deepEqual(e.headlines,prior.headlines);assert.deepEqual(e.voiceover,prior.voiceover);
});
test('left trim maps overlays, zooms, voice, counters and markers by surviving source frames',()=>{
  const e=fixture();trimAt(e,0,'left',15);
  assert.equal(e.clips[0].src,75);assert.equal(e.clips[1].start,75);
  assert.deepEqual(e.sfx,[{at:25}]);assert.equal(e.overlays[0].from,5);
  assert.deepEqual(e.chatZooms,[{src:210,start:0,length:20}]);
  assert.equal(e.voiceover.lines[0].at,85);assert.equal(e.markers[0][0],80);
  assert.equal(e.counter.steps[1][0],75);assert.equal(e.cta.from,109);
  assert.deepEqual(e.clips[0].keys.scale[0],[0,115]);
});
test('reorder preserves absolute keyframes and splits ranges over moved clips',()=>{
  const e=fixture();rearrange(e,clips=>clips.reverse());
  assert.deepEqual(e.clips[1].keys.scale,[[60,100],[140,180]]);
  assert.deepEqual(e.headlines.map(i=>[i.from,i.to]),[[0,25],[70,150]]);
  assert.equal(e.voiceover.lines[0].at,10);
  assert.equal(e.overlays[0].from,80);
});
test('trim respects source bounds and short limit, keeps at least one frame',()=>{
  const e=fixture();trimAt(e,0,'left',-900);assert.equal(e.clips[0].src,0);
  trimAt(e,1,'right',9000);assert.equal(e.clips[1].length,300);
  trimAt(e,1,'right',-9000);assert.equal(e.clips[1].length,1);
  e._source.seconds=600;trimAt(e,1,'right',10000);assert.equal(e.clips[1].start+e.clips[1].length,5400);
});
test('source waveform measures quiet and loud samples, caches duplicate requests',async t=>{
  if(!fs.existsSync(cfg.ffmpeg))return t.skip('FFmpeg missing');
  const dir=temp(t),wav=path.join(dir,'levels.wav');
  const pcm=Buffer.alloc(16000,128);pcm.fill(200,8000);
  require('node:child_process').execFileSync(cfg.ffmpeg,['-v','error','-f','u8','-ar','8000','-ac','1','-i','pipe:0',wav],{input:pcm,windowsHide:true});
  const a=waveform(cfg.ffmpeg,wav);
  assert.equal(a,waveform(cfg.ffmpeg,wav));
  const {peaks,hz}=await a;
  assert.equal(hz,50);assert.equal(peaks.length,100);assert.equal(peaks[5],0);assert(peaks[75]>50);
});

test('source captions are partitioned once on a split',()=>{
  const e=fixture();
  e.clips[0].caption='Một hai ba bốn';
  splitAt(e,45);
  assert.equal(e.clips[0].caption,'Một hai');
  assert.equal(e.clips[1].caption,'ba bốn');
});
