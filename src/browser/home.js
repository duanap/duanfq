import { hasManagedSite, managedSite } from '../lib/published-site';
import { calendarDifference } from '../lib/site-contract';
import { $, all } from './dom';
import { icon } from '../lib/icons';
import { musicTracks } from '../lib/content';
import { get, save } from '../lib/storage';
import { artPath } from '../lib/art';
import { bindOptics } from './optics';

all('[data-icon]').forEach(b=>b.innerHTML=icon(b.dataset.icon))
let dark=get('mode')?get('mode')==='dark':managedSite.theme==='system'?matchMedia('(prefers-color-scheme: dark)').matches:managedSite.theme==='dark',slide=Number(managedSite.home.alternateFirst)
const mobile=matchMedia('(max-width:1023px),(max-height:500px)')
function art(n){return artPath(n,dark)}
function refresh(){
 document.documentElement.classList.toggle('dark',dark)
 $('#theme').innerHTML=icon(dark?'moon':'sun')
 $('#theme').ariaLabel=dark?'切换浅色模式':'切换深色模式'
 all('[data-art]').forEach(a=>{if(!mobile.matches||!a.closest('.extra'))a.src=art(a.dataset.art)})
 const cover = mobile.matches ? managedSite.home.mobile : managedSite.home.desktop
 const meadow = !slide && ['pet-wide','pet-narrow'].includes(cover)
 $('#land').src=art(slide?managedSite.home.alternate:meadow?(mobile.matches?'meadow-mobile':'meadow'):cover)
 $('#land').classList.toggle('meadow',meadow)
 $('#land').alt=slide?'窗边书桌上的三花猫':'草地上仰望天空的三花猫'
 all('#dots button').forEach((a,i)=>{a.classList.toggle('on',i===slide);a.setAttribute('aria-pressed',i===slide)})
}
$('#theme').onclick=()=>{
 const change=()=>{dark=!dark;save('mode',dark?'dark':'light');refresh()}
 if(!document.startViewTransition||matchMedia('(prefers-reduced-motion: reduce)').matches)return change()
 document.startViewTransition(change)
}
all('#dots button').forEach((a,i)=>a.onclick=()=>{slide=i;refresh()})
mobile.onchange=refresh
function clock(){
 const date=new Date(Date.now()+28800000),h=date.getUTCHours()
 $('#greeting').textContent=managedSite.home.greetings[h<6?0:h<12?1:h<18?2:3]
 const days=$('#days');if(days)days.textContent=calendarDifference(managedSite.anniversary,Date.now()).toLocaleString('en-US')
}
clock();setInterval(clock,60000);refresh()
const like=$('#like')
if(like&&!like.dataset.action)like.ariaPressed=get('like')||'false'
const dlg=$('dialog'),page=$('#page')
function active(n){all('nav button').forEach(b=>{if(b.dataset.go===n)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')})}
const songs=musicTracks.map(track=>track.title),audio=new Audio(),seek=$('.player input'),buttons=all('.controls button')
let song=0
audio.preload='none'
function select(k,start=true){
 if(!songs.length)return
 song=((k%songs.length)+songs.length)%songs.length
 const track=musicTracks[song];
 const favorite=$('#collectTrack')
 favorite.ariaPressed=String(get('fav:'+track.src)==='true')
 favorite.onclick=()=>{favorite.ariaPressed=String(favorite.ariaPressed!=='true');save('fav:'+track.src,favorite.ariaPressed)}
 audio.src=track.src;$('#track b').textContent=track.title
 if(hasManagedSite){$('#track small').textContent=track.author||managedSite.shortName;$('.player>img').src=art(track.cover||'ocean')}
 seek.value=0;seek.style.setProperty('--value','0%');if(start)startSong()
}
function startSong(){audio.play().catch(e=>{if(e.name!=='AbortError')$('#track b').textContent='请重试播放'})}
function state(){const action=audio.paused?'play':'pause';$('#play').innerHTML=icon(action);$('#play').ariaLabel=audio.paused?'播放':'暂停'}
audio.onplay=audio.onpause=state
audio.ontimeupdate=()=>{seek.value=1000*audio.currentTime/(audio.duration||1);seek.style.setProperty('--value',seek.value/10+'%')}
if(seek)seek.oninput=()=>{if(audio.duration)audio.currentTime=audio.duration*seek.value/1000}
if(buttons.length){
if(hasManagedSite){buttons[0].ariaPressed=String(managedSite.music.mode==='shuffle');audio.loop=managedSite.music.mode==='loop';buttons[4].ariaPressed=String(audio.loop)}
buttons[0].onclick=()=>{buttons[0].ariaPressed=buttons[0].ariaPressed==='true'?'false':'true'}
buttons[1].onclick=()=>select(song-1)
buttons[2].onclick=()=>audio.paused?startSong():audio.pause()
buttons[3].onclick=audio.onended=()=>select(song+1+(buttons[0].ariaPressed==='true'?Math.round(Math.random()):0))
buttons[4].onclick=()=>{audio.loop=!audio.loop;buttons[4].ariaPressed=audio.loop}
select(0,false)
}

import { setupDashboard } from './dashboard'
setupDashboard()
bindOptics(mobile);
export { art, mobile, like, dlg, page, active, songs, audio, song };
