const $=s=>document.querySelector(s),all=s=>Array.from(document.querySelectorAll(s))
const paths={
home:'M3 11 12 3l9 8v10h-6v-7H9v7H3Z',game:'M7 6h10q3 0 4 5l1 6c0 4-3 4-6-1H8c-3 5-6 5-6 1l1-6q1-5 4-5ZM6 11h4M8 9v4m7-1h.3m2-2h.3',
people:'M16 21v-2a6 5 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 7m1 3q4 1 4 6',
book:'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15',
person:'M17 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M4 22q0-7 8-7t8 7',
search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
moon:'M20 15A9 9 0 0 1 9 3a9.5 9.5 0 1 0 11 12Z',
heart:'M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6Z',out:'M5 19 19 5M7 5h12v12',right:'M3 12h18m-8-8 8 8-8 8',back:'M15 5l-7 7 7 7',close:'M5 5l14 14M5 19 19 5',
play:'M7 4v16l13-8Z',pause:'M7 5h2v14H7Zm8 0h2v14h-2Z',prev:'M5 5v14m14 0L6 12l13-7Z',next:'M19 5v14M5 5l13 7-13 7Z',repeat:'M18 3l3 3-3 3M3 11q0-5 5-5h13M6 15l-3 3 3 3m15-8q0 5-5 5H3',shuffle:'M2 6h3c6 0 8 12 13 12h3l-3-3m3 3-3 3M2 18h3q3 0 5-4m4-5q2-3 4-3h3l-3-3m3 3-3 3'}
function icon(k){return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="'+(['play','pause'].includes(k)?'currentColor':'none')+'" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'}
const nav=['首页','作品','动态','好站','关于']
$('nav').innerHTML=nav.map((n,i)=>'<button data-go="'+n+'">'+icon(['home','game','people','book','person'][i])+n+'</button>').join('')
all('[data-icon]').forEach(b=>b.innerHTML=icon(b.dataset.icon))
const memory=new Map(),get=k=>{if(memory.has(k))return memory.get(k);try{return localStorage.getItem('mint.'+k)}catch{}},save=(k,v)=>{memory.set(k,String(v));try{localStorage.setItem('mint.'+k,v)}catch{}}
let dark=get('mode')?get('mode')==='dark':matchMedia('(prefers-color-scheme: dark)').matches,slide=0
const mobile=matchMedia('(max-width:1023px),(max-height:500px)')
function art(n){if(n.startsWith("scene")||["board","cards","ocean"].includes(n))return "assets/art/"+n+".webp";return 'assets/art/'+(dark?'dark':'light')+'/'+n+(n==='leaf'?'.svg':'.webp')}
function refresh(){
 document.documentElement.classList.toggle('dark',dark)
 $('#theme').innerHTML=icon(dark?'moon':'sun')
 $('#theme').ariaLabel=dark?'切换浅色模式':'切换深色模式'
 all('[data-art]').forEach(a=>{if(!mobile.matches||!a.closest('.extra'))a.src=art(a.dataset.art)})
 $('#land').src=art(slide?'desk':mobile.matches?'pet-narrow':'pet-wide')
 $('#land').alt=slide?'窗边书桌上的三花猫':'草地上蜷睡的小狗'
 all('#dots button').forEach((a,i)=>{a.classList.toggle('on',i===slide);a.setAttribute('aria-pressed',i===slide)})
}
$('#theme').onclick=()=>{
 const change=()=>{dark=!dark;save('mode',dark?'dark':'light');refresh()}
 if(!document.startViewTransition||matchMedia('(prefers-reduced-motion: reduce)').matches)return change()
 document.startViewTransition(change)
}
all('#dots button').forEach((a,i)=>a.onclick=()=>{slide=i;refresh()})
mobile.onchange=refresh
const projects=[
['Polytour','多人在线大富翁游戏','移动端地图优化','调整城市名和价格的间距，让建筑与地块信息各有自己的位置。','游戏开发'],
['Hearts','经典红桃牌游戏（2.5D）','牌桌布局更新','把出牌区移向视线中心，重新安排横屏时手牌与玩家头像的距离。','游戏开发'],
['AutoHideCN','桌面图标自动隐藏工具','图标与版本管理','整理桌面工具图标和版本说明。','工具'],
['MouseSide','鼠标侧键快捷操作','鼠标侧键图标','改进按键高亮。','工具'],
['QuickShareCN','轻量文件分享工具','分享进度','区分等待分享、上传中和分享完成三种状态。','工具'],
['个人主页','薄荷色的个人小站','首页改版','新增跨项目更新日志，手机首页保留最常用的内容。','前端']]
const posts=[
['个人主页的设计思路','12-18','设计 前端 随笔','从留白开始','打开首页，先看到草地上的小狗，再看到可以点开的作品。把标题放到卡片外，视线就能沿着同一条边自然向下移动。','让玻璃轻一点','边缘只留一道细光，卡片下方加一层很浅的阴影。到了手机上，隐藏标签云和纪念日，把空间留给文章和更新。'],
['Hearts 牌桌布局笔记','12-16','Hearts 游戏开发 设计','给手牌留出空间','在手机横屏时，最容易被手指挡住的恰好是牌面。选中的牌向上抬一点，就能在松手之前看清花色。','牌桌的中心','把上一轮的统计移到边缘，桌面中央只留下本轮打出的牌。'],
['地图上的文字排版','12-12','Polytour 游戏开发 学习','地名也属于棋盘','尝试把地名像印刷一样贴在地块上。建筑可以向上生长，价格和城市名称始终留在前缘。','缩小再看','先在手机上检查最长的城市名，再决定字号和建筑的边界。']]
const momentText='给主页换了一片草地，小狗也有了晒太阳的地方。'
const go=(id,label)=>'<button class="row" data-go="'+id+'">'+label+'</button>'
const pic=n=>'<img data-art="'+n+'" alt="">'
const cover=i=>pic(i===5?'leaf':projects[i][0].toLowerCase())
const projectRow=i=>go('p'+i,cover(i)+'<span><b>'+projects[i][0]+'</b><small>'+projects[i][1]+'</small></span><i class="out">'+icon('out')+'</i>')
const blogRow=i=>go('b'+i,'<span>'+posts[i][0]+'</span><time>'+posts[i][1]+'</time>')
const logRow=i=>go('r'+i,cover(i)+'<span>'+projects[i][0]+' · '+projects[i][2]+'</span>'+icon('right'))
$('#projects').innerHTML=[0,1].map(projectRow).join('')
$('#updates').innerHTML=[0,1,5].map(logRow).join('')
$('#blog').innerHTML=posts.map((_,i)=>blogRow(i)).join('')
$('#tags').innerHTML=['Polytour','Hearts','设计','前端','游戏开发','随笔','学习','摄影','生活'].map(t=>'<button data-go="#'+t+'">'+t+'</button>').join('')
function clock(){
 const date=new Date(Date.now()+28800000),h=date.getUTCHours()
 $('#greeting').textContent=h<6?'Good Night 🌙':h<12?'Good Morning ☀️':h<18?'Good Afternoon ☀️':'Good Evening 🌙'
 $('#days').textContent=(Math.floor((+date-Date.UTC(2023,4,17))/86400000)+1).toLocaleString('en-US')
}
clock();setInterval(clock,60000);refresh()
const like=$('#like')
like.ariaPressed=get('like')||'false'
like.onclick=()=>{like.ariaPressed=like.ariaPressed==='true'?'false':'true';save('like',like.ariaPressed)}
const dlg=$('dialog'),page=$('#page')
function active(n){all('nav button').forEach(b=>{if(b.dataset.go===n)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')})}
const songs=['草地微风','窗边小调','月下萤火'],audio=new Audio(),seek=$('.player input'),buttons=all('.controls button')
let song=0
function select(k,start=true){song=(k+3)%3;audio.src='assets/audio/song'+song+'.mp3';$('#track b').textContent=songs[song];seek.value=0;seek.style.setProperty('--value','0%');if(start)startSong()}
function startSong(){audio.play().catch(e=>{if(e.name!=='AbortError')$('#track b').textContent='请重试播放'})}
function state(){const action=audio.paused?'play':'pause';$('#play').innerHTML=icon(action);$('#play').ariaLabel=audio.paused?'播放':'暂停'}
audio.onplay=audio.onpause=state
audio.ontimeupdate=()=>{seek.value=1000*audio.currentTime/(audio.duration||1);seek.style.setProperty('--value',seek.value/10+'%')}
seek.oninput=()=>{if(audio.duration)audio.currentTime=audio.duration*seek.value/1000}
buttons[0].onclick=()=>{buttons[0].ariaPressed=buttons[0].ariaPressed==='true'?'false':'true'}
buttons[1].onclick=()=>select(song-1)
buttons[2].onclick=()=>audio.paused?startSong():audio.pause()
buttons[3].onclick=audio.onended=()=>select(song+1+(buttons[0].ariaPressed==='true'?Math.round(Math.random()):0))
buttons[4].onclick=()=>{audio.loop=!audio.loop;buttons[4].ariaPressed=audio.loop}
select(0,false)

// On the landing page use transparent miniatures, keeping covers in the details.
for(const block of ['projects','updates']){
 const rows=all('#'+block+' .row img')
 ;['board','cards'].forEach((key,i)=>{
  rows[i].removeAttribute('data-art')
  rows[i].src='assets/art/'+key+'.webp'
 })
}

// V1.2 • bend only the edge pixels using a rounded-rectangle distance field.
// The falloff is zero inside the panel. Labels never enter the filter.
;(()=>{
 const banner=$('.banner'),vista=$('.vista'),land=$('#land')
 const aura=new Image()
 aura.alt=''
 aura.className='aura'
 $('.hero').prepend(aura)
 const sync=()=>{aura.src=land.src}
 land.addEventListener('load',sync)
 sync()
 const ns='http://www.w3.org/2000/svg'
 function svg(tag,props,parent){
   const el=document.createElementNS(ns,tag)
   for(const [key,val] of Object.entries(props))el.setAttribute(key,val)
   parent.append(el)
   return el
 }
 const bank=svg('svg',{width:0,height:0,'aria-hidden':true},document.body)
 bank.style.cssText='position:absolute;inset:0;pointer-events:none'
 const defs=svg('defs',{},bank)
 const reduced=matchMedia('(prefers-reduced-motion:reduce), (prefers-reduced-transparency:reduce)')
 const pointer=matchMedia('(hover:hover) and (pointer:fine)')
 const live=CSS.supports('backdrop-filter','url("#edge")')
 const cache=new Map()
 function lens(w,h,r,d){
   const key=[w,h,r,d].join('-')
   if(cache.has(key))return cache.get(key)
   const canvas=document.createElement('canvas')
   canvas.width=w;canvas.height=h
   const ctx=canvas.getContext('2d'),map=ctx.createImageData(w,h),buf=map.data
   new Uint32Array(buf.buffer).fill(0xff808080)
   for(let y=0;y<h;y++){
     const cy=y+.5-h/2,sy=Math.sign(cy),qy=Math.abs(cy)-h/2+r
     for(let x=0;x<w;x++){
       if(y>r+d&&y<h-r-d&&x>r+d&&x<w-r-d){x=w-r-d-1;continue}
       const cx=x+.5-w/2,sx=Math.sign(cx),qx=Math.abs(cx)-w/2+r
       const nx=Math.max(qx,0),ny=Math.max(qy,0),l=Math.hypot(nx,ny)
       const depth=r-l-Math.min(0,Math.max(qx,qy))
       if(depth<=0||depth>=d)continue
       const u=depth/d
       const power=123*(1-u)**2*Math.sin(Math.PI*Math.sqrt(u))
       const i=(y*w+x)*4
       buf[i]=128-sx*(l?nx/l:Number(qx>qy))*power
       buf[i+1]=128-sy*(l?ny/l:Number(qy>=qx))*power
     }
   }
   ctx.putImageData(map,0,0)
   const uri=canvas.toDataURL()
   if(cache.size>16)cache.clear()
   cache.set(key,uri)
   return uri
 }
 const targets=[banner,...all('.card,.player,header,nav')]
 const createLens=(el,i)=>{
   const photo=el===banner
   const rim=document.createElement('span')
   rim.className='liquid-rim'
   rim.ariaHidden='true'
   el.append(rim)
   const id='glassLens'+i
   const f=svg('filter',{id,x:0,y:0,width:'100%',height:'100%','color-interpolation-filters':'sRGB'},defs)
   const fe=svg('feImage',{preserveAspectRatio:'none',result:'field',width:'100%',height:'100%'},f)
   const displacement=svg('feDisplacementMap',{in:'SourceGraphic',in2:'field',xChannelSelector:'R',yChannelSelector:'G'},f)
   let size=''
   function fit(){
     const disabled=el.matches('header')?mobile.matches:el.matches('nav')?!mobile.matches:false
     rim.hidden=disabled
     rim.style.display=disabled||photo?'none':''
     const w=el.clientWidth,h=el.clientHeight
     if(disabled||!w||!h||(!photo&&!live))return
     const r=Math.min(Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius)),Math.floor(Math.min(w,h)/2))
     const d=photo?(mobile.matches?9:14):7
     const sig=[w,h,r,d].join()
     if(size===sig)return
     size=sig
     const url=lens(w,h,r,d)
     const ready=new Image()
     ready.onload=()=>{
       if(sig!==size)return
       fe.setAttribute('href',url)
       displacement.setAttribute('scale',photo?d*.84:5)
       if(photo)vista.style.filter='url(#'+id+')'
       else rim.style.backdropFilter='url(#'+id+') blur(1px) saturate(118%)'
     }
     ready.src=url
   }
   let frame=0
   el.addEventListener('pointermove',e=>{
     if(reduced.matches||!pointer.matches||frame)return
     frame=requestAnimationFrame(()=>{
       frame=0
       const b=el.getBoundingClientRect()
       const x=(e.clientX-b.left)/b.width,y=(e.clientY-b.top)/b.height
       el.style.setProperty('--gx',x*100+'%')
       el.style.setProperty('--gy',(y<.5?0:100)+'%')
       el.style.setProperty('--roll',(x-.5)*32+'deg')
     })
   })
   el.addEventListener('pointerleave',()=>{
     cancelAnimationFrame(frame);frame=0
     for(const k of ['--gx','--gy','--roll'])el.style.removeProperty(k)
   })
   fit.dispose=()=>{cancelAnimationFrame(frame);f.remove();rim.remove()}
   return fit
 }
 const list=targets.map(createLens)
 let extras=[],watch
 window.bindPanes=()=>{
   watch?.disconnect()
   extras.forEach(f=>f.dispose())
   const panes=all('#view .pane:not(.releases):not(.resource)').filter(el=>el.clientHeight<800).slice(0,9)
   extras=panes.map((el,i)=>createLens(el,'Page'+i))
   if(typeof ResizeObserver!=='undefined'){
     watch=new ResizeObserver(resize)
     panes.forEach(el=>watch.observe(el))
   }
   resize()
 }
 let timer
 const resize=()=>{clearTimeout(timer);timer=setTimeout(()=>[...list,...extras].forEach(f=>f()),115)}
 if(typeof ResizeObserver!=='undefined'){
   const observer=new ResizeObserver(resize)
   targets.forEach(el=>observer.observe(el))
 }
 window.addEventListener('resize',resize)
 resize()
})()
