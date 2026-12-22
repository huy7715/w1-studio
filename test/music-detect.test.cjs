const {test}=require('node:test');
const assert=require('node:assert/strict');
const detect=require('../studio/public/music-detect.js');
const rate=24000;
test('silence and short tracks yield no cuts',()=>{
  for(const n of [0,rate,10*rate]) assert.deepEqual(detect(new Float32Array(n),rate).marks,[]);
});
test('a sustained bass lift lands on the attack, with no adjacent duplicate',()=>{
  const x=Float32Array.from({length:10*rate},(_,i)=>Math.sin(i*2*Math.PI*100/rate)*(i<5*rate?.02:.6));
  assert.deepEqual(detect(x,rate).marks,[{timeSec:5,rank:1}]);
});
