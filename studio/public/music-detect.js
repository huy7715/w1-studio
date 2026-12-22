// Mono PCM in, times in seconds relative to the untrimmed song.
function detect(x,sr){
  const hop=Math.round(sr/100), n=Math.floor(x.length/hop), dt=hop/sr
  const level=[],bass=[],high=[],attack=[],peaks=[]
  const alpha=1-Math.exp(-2*Math.PI*150/sr)
  let low=0,prev=0
  for(let i=0;i<n;i++){
    let e=0,b=0,h=0
    for(let j=i*hop;j<(i+1)*hop;j++){
      const v=x[j]
      low+=alpha*(v-low)
      e+=v*v;b+=low*low;h+=(v-prev)**2;prev=v
    }
    const db=a=>10*Math.log10(1e-9+a/hop)
    level.push(db(e));bass.push(db(b));high.push(db(h))
    const rise=a=>Math.max(0,Math.min(18,a[i]-a[Math.max(0,i-3)]))
    attack.push(.45*rise(level)+.35*rise(bass)+.2*rise(high))
    peaks.push(Math.sqrt(e/hop))
  }
  const prefix=a=>{const p=[0];for(const v of a)p.push(p.at(-1)+Math.max(-65,v));return p}
  const l=prefix(level),b=prefix(bass),h=prefix(high)
  const mean=(p,i,j)=>(p[j]-p[i])/(j-i)
  const sorted=level.slice().sort((a,b)=>a-b), loud=sorted[Math.floor(n*.8)]
  const options=[]
  for(let i=200;i+300<n;i++){
    if(attack[i]<2 || attack[i]<Math.max(...attack.slice(i-5,i+6)))continue
    const after=mean(l,i,i+180)
    if(after<Math.max(-50,loud-6))continue
    const gain=p=>Math.min(14,mean(p,i,i+180)-mean(p,i-180,i))
    const lift=.4*gain(l)+.4*gain(b)+.2*gain(h)
    if(lift<2)continue
    const score=lift+.28*attack[i]+.5*(after-loud)
    options.push({timeSec:+(i*dt).toFixed(3),score})
  }
  const marks=[]
  for(const m of options.sort((a,b)=>b.score-a.score)){
    if(m.score<4 || marks.length===8)break
    if(marks.every(v=>Math.abs(v.timeSec-m.timeSec)>6))
      marks.push({timeSec:m.timeSec,rank:marks.length+1})
  }
  return {marks,peaks}
}

if(typeof module !== 'undefined') module.exports=detect
else self.onmessage=({data})=>{
  const {marks,peaks}=detect(data.samples,data.rate)
  const bars=new Float32Array(1000)
  for(let i=0;i<peaks.length;i++){
    const bin=Math.floor(i*bars.length/peaks.length)
    bars[bin]=Math.max(bars[bin],peaks[i])
  }
  self.postMessage({marks,bars})
}
