import { hasManagedSite, managedSite, siteTitle } from '../lib/published-site';
import { liveComments, liveInteractions } from '../lib/live-mode';
import { attachFriendApplication, bindLiveInteractions, showLiveDiscussion, toggleLiveReaction } from './live-interactions';
import { $, all } from './dom';
import { icon } from '../lib/icons';
import { get, save } from '../lib/storage';
import { projects, articles, getHomePosts, moments, groups, workNames, galleries, inWork, blogPath, social, hasWorksSnapshot, getProjectBySlug, getRecentChangelogs } from '../lib/content';
import { makeView, heartKey } from '../lib/view';
import { workReleasePath } from '../lib/published-works';
import { fromRouteLocation, resolveLegacyLocation, toRoutePath } from '../lib/routing';
import { art, mobile, like, dlg, page, active, songs, audio, song } from './home';
import { versionLabel } from '../lib/version';
const view=$('#view'),mini=$('#mini');
let route='',q,section,album=[],photoIndex=0,currentMonth='',reading=Number(get('reading'))||(mobile.matches?16:17)
const url=(path,fields={})=>{
 const params=new URLSearchParams()
 for(const [k,v] of Object.entries(fields))if(v)params.set(k,v)
 return path+(params.size?'?'+params:'')
}
const visit=to=>{const currentUrl=location.pathname+location.search;if(currentUrl!==toRoutePath(to))history.pushState({},'',toRoutePath(to));render()}
const viewData=()=>makeView({route,q,reading,currentMonth,art,get,last});
const {esc,btn,link,ext,img,join}=makeView({art,get});
const calendar=(...args)=>viewData().calendar(...args), love=id=>viewData().love(id), toc=a=>viewData().toc(a), responses=id=>viewData().responses(id);
const last={},offsets=new Map()
let current='',activeArticle,activeWork,chapterFrame,opening=false
history.scrollRestoration='manual'
function closeDialog(){if(dlg.open)dlg.close();dlg.classList.remove('zoomed')}
function modal(title,content){
 $('#back').hidden=true;$('#title').textContent=title;page.innerHTML=content
 if(!dlg.open)dlg.showModal()
 dlg.scrollTop=0
}
function doSearch(s){
 const term=s.trim().toLowerCase(),match=(...v)=>v.join(' ').toLowerCase().includes(term)
 const results=[
 ['作品',join(projects,(p,i)=>match(...p,workNames[i])?link(inWork(i),esc(p[0]+' · '+workNames[i]),'row'):'')],
 ['博客',join(articles,a=>match(a.title,a.tags,a.body)?link('blog/'+a.id,esc(a.title),'row'):'')],
 ['朋友圈',join(moments,a=>match(a.text,a.tags)?link(social+'/'+a.id,esc(a.text),'row'):'')],
 ['好站',join(groups,([cat,sites])=>join(sites,([n,d,h])=>match(cat,n,d)?ext('https://'+h,n+' · '+d,'row'):''))]]
 $('#results').innerHTML=join(results,([k,v])=>v?'<h4>'+k+'</h4>'+v:'')||'<p>没有找到相关内容，换个关键词试试。</p>'
}
function openSearch(){
 if(!managedSite.search)return
 modal('搜索','<input type="search" placeholder="搜索作品、博客、朋友圈、好站" aria-label="搜索内容"><div id="results"></div>')
 const box=$('#page input');box.focus();box.oninput=()=>doSearch(box.value);doSearch('')
}
function zoom(keys,i){
 if(!dlg.open){history.pushState({...history.state,zoom:true},'');dlg.classList.add('zoomed')}
 album=keys;photoIndex=(i+keys.length)%keys.length
 modal('插画预览　'+(photoIndex+1)+' / '+keys.length,img(keys[photoIndex],'插画预览')+(keys.length>1?btn('prevPhoto','上一张','tab')+btn('nextPhoto','下一张','tab'):''))
}
function dismiss(){if(history.state?.zoom)history.back();else closeDialog()}
$('#close').onclick=dismiss
dlg.oncancel=e=>{e.preventDefault();dismiss()}
dlg.onclick=e=>{const b=dlg.getBoundingClientRect();if(e.target===dlg&&(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom))dismiss()}
function showMini(){mini.hidden=!route||audio.paused;mini.innerHTML=icon('pause')+(songs[song]||'');mini.ariaLabel='暂停 '+(songs[song]||'')}
mini.onclick=()=>audio.pause();for(const event of ['play','pause','loadeddata'])audio.addEventListener(event,showMini)
function highlight(){
 const els=all('.copy section')
 if(!els.length)return
 let j=els.reduce((n,el,i)=>el.getBoundingClientRect().top<innerHeight*.35?i:n,0)
 if(scrollY+innerHeight>=document.documentElement.scrollHeight-1&&scrollY>20)j=els.length-1
 all('.contents .chapter').forEach((b,i)=>b.classList.toggle('now',i===j))
}
window.addEventListener('scroll',()=>{
 if(!opening)offsets.set(current,scrollY)
 cancelAnimationFrame(chapterFrame);chapterFrame=requestAnimationFrame(highlight)
},{passive:true})
const calm=matchMedia('(prefers-reduced-motion: reduce)')
function enterPage(old,restore){
 if(calm.matches||restore||!view.animate)return
 const previous=old.split('?')[0]
 if(previous===route&&route==='links')return
 const tab=previous.startsWith('activity/')&&route.startsWith('activity/')
 const target=tab?$('.stream'):route?view:$('main')
 if(!target)return
 const shift=tab&&previous!==route?'translateX('+(route===social?-8:8)+'px)':'translateY(6px)'
 target.getAnimations().forEach(a=>a.cancel())
 target.animate([{opacity:.58,transform:shift},{opacity:1,transform:'none'}],{duration:tab?190:235,easing:'cubic-bezier(.2,.75,.25,1)'})
 if(tab&&previous!==route) $('.switch .picked')?.animate([{transform:'translateX('+(route===social?12:-12)+'px)'},{transform:'none'}],{duration:200,easing:'ease-out'})
}
function render(restore=false){
 closeDialog()
 opening=true
 const next=fromRouteLocation(location)
 const old=current
 current=next
 const [key,params]=next.split('?');route=key;q=new URLSearchParams(params)
 const [main,sub,id]=route.split('/')
 currentMonth=''
 document.body.classList.toggle('inside',!!route)
 view.hidden=!route
  if(main==='activity'&&['moments','blog'].includes(sub)){save('tab',sub);if(!id)last[route]=current}
  const rendered=viewData().markup();
  const {html,title,focus}=rendered;
  ({section,activeArticle,activeWork}=rendered);
 view.innerHTML=html
 bindLiveInteractions(view,route)
 window.bindPanes?.()
 active(section);document.title=(title?title+' · ':'')+siteTitle+' '+versionLabel
 if(like&&!like.dataset.action)like.ariaPressed=get('like')||'false'
 if(like?.dataset.action&&!route)bindLiveInteractions(like.closest('.moment'),route)
 showMini()
 if(!restore)history.replaceState({from:old,local:!!old,path:current},'')
 const pos=restore||Object.values(last).includes(current)&&old.startsWith('activity/')&&route!==old.split('?')[0]?offsets.get(current)||0:0
 window.scrollTo(0,pos)
 if(focus&&!restore)document.getElementById(focus)?.scrollIntoView({block:route==='links'?'start':'center'})
 if(route==='links'&&q.has('group')){
   const bar=$('.groups'),item=$('.groups .current')
   if(item)bar.scrollLeft=item.offsetLeft-(bar.clientWidth-item.offsetWidth)/2
 }
 all('#view .picked,#view .lineTabs .current').forEach(el=>el.setAttribute('aria-current','page'))
 opening=false;highlight();enterPage(old,restore)
}
window.onpopstate=e=>{if(dlg.open&&dlg.classList.contains('zoomed')){closeDialog();return}if(e.state?.zoom&&album.length){dlg.classList.add('zoomed');modal('插画预览',img(album[photoIndex]));return}render(!!e.state?.path||e.state?.path==='')}
function gotoHomeAction(n){
 if(n==='搜索')return openSearch()
 if(n==='纪念日'&&hasManagedSite)return modal(managedSite.anniversary.name,img(managedSite.anniversary.figure)+'<p>'+esc($('#days')?.textContent||'0')+' 天</p>')
 if(n==='纪念日')return modal('纪念日',img('pair')+'<p>我们相恋了 '+$('#days').textContent+' 天。</p><small>示例日期从 2023 年 5 月 17 日起算。</small>')
 if(n==='窗边')return zoom(['scene0','pet-narrow'],0)
 if(n.startsWith('work:')){const work=getProjectBySlug(n.slice(5));if(work)return visit('works/'+work.slug)}
 if(n.startsWith('worklog:')){const [,slug,id]=n.split(':');if(getProjectBySlug(slug)?.changelog.some(log=>log.id===id))return visit(workReleasePath(slug,id))}
 if(/^p\d$/.test(n))return visit(inWork(+n[1]))
 if(/^r\d$/.test(n))return visit(inWork(+n[1])+'?release=1')
 if(/^b\d+$/.test(n)){const post=getHomePosts()[Number(n.slice(1))];if(post)return visit('blog/'+post.id)}
 if(n.startsWith('#')){
 const tag=n.slice(1),both=articles.some(a=>a.tags.includes(tag)),other=moments.some(a=>a.tags.includes(tag))
 return visit(url(both&&(!other||get('tab')!=='moments')?blogPath:social,{tag}))
 }
 visit({'首页':'','作品':'works','动态':get('tab')==='blog'?blogPath:social,'好站':'links','关于':'about','博客':blogPath,'更新日志':'works/polytour?release=1'}[n]||'')
}
function choose(j){
 const g=galleries[activeWork];j=(j+g.length)%g.length
 $('.mainPic').innerHTML=img(g[j],projects[activeWork][0]);all('.thumbs button').forEach((b,i)=>b.classList.toggle('chosen',i===j))
}
function share(path){
 const address=location.protocol==='file:'?'#/'+path:new URL(toRoutePath(path),location.origin).href
 modal('分享',`<p>${location.protocol==='file:'?'离线版请同时发送 HTML 文件和以下页内路径。':'复制页面链接'}</p><input readonly aria-label="分享链接" value="${esc(address)}">${btn('copy','复制','tab')}`)
}
document.addEventListener('click',e=>{
 const target=e.target.closest('[data-go],[data-action],a')
 if(!target)return
 if(target.matches('a')){
 if(!target.hasAttribute('data-portal')||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
 e.preventDefault();
 if(target.closest('dialog'))closeDialog();
 const destination=new URL(target.href,location.href);
 if(destination.pathname+destination.search===location.pathname+location.search&&target.closest('.groups'))document.getElementById('group'+Number(q.get('group')))?.scrollIntoView({block:'start',behavior:calm.matches?'auto':'smooth'});
 else visit(fromRouteLocation(destination));
 return;
 }
 if(target.dataset.go){
 if(target.closest('.moment')){
  const homeAction=target.dataset.go;
  if(homeAction.startsWith('moment-open:'))return visit(social+'/'+homeAction.slice('moment-open:'.length))
  if(homeAction.startsWith('moment-photo:')){
   const item=moments.find(entry=>entry.id===homeAction.slice('moment-photo:'.length))
   if(item?.photos.length)return zoom(item.photos,Math.max(0,item.photos.indexOf(item.cover)))
   return
  }
  return homeAction==='窗边'?zoom(moments[0].photos,0):visit(social)
 }
 if(target.dataset.go==='更新日志')return modal('更新日志',hasWorksSnapshot ? join(getRecentChangelogs().slice(0,hasManagedSite?managedSite.home.updates:undefined),entry=>link(entry.path,esc(entry.workName+' · '+entry.title),'row')) : join([0,1,5],i=>link(inWork(i)+'?release=1',projects[i][0]+' · '+projects[i][2],'row')))
 return gotoHomeAction(target.dataset.go)
 }
 const [cmd,v,w]=target.dataset.action.split(':')
 if(cmd==='back'){
 const from=history.state?.from||''
 if(from===v||from.startsWith(v+'?')||from===blogPath+'/archive'&&v===blogPath){
   if(window===window.top)history.back()
   else {history.replaceState({path:from},'',toRoutePath(from));render(true)}
 }
 else visit(v)
 }
 if(cmd==='thumb')choose(+v)
 if(cmd==='projectZoom')zoom(galleries[activeWork],Math.max(0,all('.thumbs button').findIndex(b=>b.classList.contains('chosen'))))
 if(cmd==='release'){const first=$('.releases details');if(first)first.open=true;$('.releases').scrollIntoView({block:'center',behavior:calm.matches?'auto':'smooth'})}
 if(cmd==='month'){
 const [y,m]=$('.calendar').dataset.month.split('-').map(Number)
 currentMonth=new Date(Date.UTC(y,m-1+Number(v),1)).toISOString().slice(0,7)
 $('.calbox').innerHTML=calendar(route.startsWith(blogPath)?articles:moments)
 }
 if(cmd==='love'){
 if(liveInteractions){void toggleLiveReaction(target,v);return}
 const key=heartKey(v)
 save(key,get(key)!=='true');target.parentElement.innerHTML=love(v)
 }
 if(cmd==='reply'){if(liveComments){showLiveDiscussion(view,v,target);return}const area=$('#reply-'+v);area.hidden=!area.hidden;if(!area.hidden)area.querySelector('input').focus()}
 if(cmd==='zoom')zoom(moments.find(a=>a.id===v).photos,+w)
 if(cmd==='prevPhoto'||cmd==='nextPhoto')zoom(album,photoIndex+(cmd==='nextPhoto'?1:-1))
 if(cmd==='top')window.scrollTo(0,0)
 if(cmd==='toc')modal('文章目录',toc(activeArticle))
 if(cmd==='chapter'){
 closeDialog();$('#ch'+v).scrollIntoView({block:'start'})
 all('.contents .chapter').forEach((b,i)=>b.classList.toggle('now',i===+v))
 }
 if(cmd==='font')modal('正文字号',join([16,17,20],(n,i)=>btn('size:'+n,['小','中','大'][i],n===reading?'tab selected':'tab')))
 if(cmd==='size'){reading=+v;save('reading',v);$('.copy').style.fontSize=v+'px';closeDialog()}
 if(cmd==='share')share(v)
 if(cmd==='copy'){
 const box=$('#page input');box.select()
 Promise.resolve().then(()=>navigator.clipboard.writeText(box.value)).then(()=>target.textContent='已复制').catch(()=>target.textContent='请手动复制选中内容')
 }
 if(cmd==='friend'){modal('交换友链','<p>填写站点资料，生成可复制的友链名片。此 Demo 仅本地预览，不会提交。</p><form id="friendForm"><input required aria-label="站名" placeholder="站名" maxlength="40"><input type="url" required pattern="https?://.+" aria-label="网址" placeholder="https://"><input aria-label="一句话介绍" placeholder="一句话介绍" maxlength="60"><button class="tab">生成名片</button></form>');if(liveInteractions)void attachFriendApplication(page)}
})
document.addEventListener('submit',e=>{
 if(e.target.matches("form[data-live-topic]"))return
 e.preventDefault();const form=e.target
 if(form.id==='friendForm'){modal('友链名片','<input readonly value="'+esc([...form.querySelectorAll('input')].map(el=>el.value).join(' · '))+'">'+btn('copy','复制','tab'));return}
 const id=form.dataset.id,val=form.querySelector('input').value.trim()
 if(!id||!val)return
 const messages=[...responses(id),val]
 save('reply'+id,JSON.stringify(messages))
 form.previousElementSibling.insertAdjacentHTML('beforeend','<p>我 · '+esc(val)+'</p>')
 form.closest('article').querySelector('.reaction button:last-child span').textContent=messages.length;form.reset()
})
document.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if(!dlg.open)openSearch()}
 if(['ArrowLeft','ArrowRight'].includes(e.key)){
 const delta=e.key==='ArrowLeft'?-1:1
 if(dlg.classList.contains('zoomed'))zoom(album,photoIndex+delta)
 else if(!dlg.open&&$('.gallery'))choose(all('.thumbs button').findIndex(b=>b.classList.contains('chosen'))+delta)
 else if(e.target.closest('.switch')){e.preventDefault();const i=route===social?1:0;all('.switch a')[i].click();requestAnimationFrame(()=>all('.switch a')[i]?.focus())}
 }
})
let startX,startY
document.addEventListener('touchstart',e=>{startX=e.touches.length===1?e.touches[0].clientX:null;startY=e.touches[0].clientY},{passive:true})
document.addEventListener('touchend',e=>{
 const d=startX-e.changedTouches[0].clientX
 if(startX==null||Math.abs(d)<44||Math.abs(d)<1.5*Math.abs(startY-e.changedTouches[0].clientY))return
 startX=null
 if(dlg.classList.contains('zoomed'))zoom(album,photoIndex+Math.sign(d))
 else if(!dlg.open&&e.target.closest('.mainPic'))choose(all('.thumbs button').findIndex(b=>b.classList.contains('chosen'))+Math.sign(d))
},{passive:true})
const oldPath=resolveLegacyLocation(location);
if(oldPath)history.replaceState(history.state,'',oldPath);
render();
