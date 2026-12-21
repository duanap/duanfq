import { $, all } from './dom';
// V1.2：通过圆角矩形距离场折射边缘。
// 面板内部的位移为零，文字不进入滤镜。
export function bindOptics(mobile) {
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
   let refreshInitialNav=el.matches('nav')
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
       if(refreshInitialNav){
         refreshInitialNav=false
         // 在真实的初次折射完成后刷新同一个固定导航层；同一任务原位移动，不隐藏导航。
         requestAnimationFrame(()=>requestAnimationFrame(()=>{
           if(!mobile.matches||!el.isConnected||el.contains(document.activeElement))return
           const parent=el.parentNode, next=el.nextSibling
           parent.removeChild(el)
           parent.insertBefore(el,next)
         }))
       }
     }
     ready.src=url
   }
   const events=new AbortController()
   const signal=events.signal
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
   },{signal})
   el.addEventListener('pointerleave',()=>{
     cancelAnimationFrame(frame);frame=0
     for(const k of ['--gx','--gy','--roll'])el.style.removeProperty(k)
   },{signal})
   fit.dispose=()=>{events.abort();size='';cancelAnimationFrame(frame);f.remove();rim.remove()}
   return fit
 }
 const list=targets.map(createLens)
 let extras=[],watch
 window.bindPanes=()=>{
   watch?.disconnect()
   extras.forEach(f=>f.dispose())
   const panes=all('#view .pane:not(.releases):not(.resource)').filter(el=>el.getClientRects().length && el.clientHeight<800).slice(0,9)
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
}