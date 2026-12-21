'use strict'
const view=$('#view'),mini=$('#mini')
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const btn=(action,body,cls='',label='')=>`<button class="${cls}" data-action="${esc(action)}" ${label?'aria-label="'+esc(label)+'"':''}>${body}</button>`
const link=(to,body,cls='')=>`<a ${body===icon('back')?'aria-label="'+(cls==='reverse'?'下一页':'上一页')+'"':''} href="#/${esc(to)}" class="${cls}">${body}</a>`
const ext=(url,body,cls='')=>`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="${cls}">${body}</a>`
const img=(key,alt='')=>`<img src="${art(key)}" data-art="${key}" alt="${esc(alt)}">`
const pad=n=>String(n).padStart(2,'0')
const dateText=d=>d.replace(/^(\d+)-(\d+)-(\d+)$/,'$1 年 $2 月 $3 日')
const join=(arr,f)=>arr.map(f).join('')
const tags=s=>s.split(' ')
const workNames=['地产物语','红心大战','自动隐藏桌面图标','自定义鼠标侧键','轻量文件分享','个人主页']
const slugs=['polytour','hearts','autohidecn','mouseside','quicksharecn','portal']
const inWork=i=>'works/'+slugs[i]
const galleries=[['polytour','scene2','scene3','scene4'],['hearts','cards'],['autohidecn'],['mouseside'],['quicksharecn'],['pet-wide','desk']]
const specs=[
 ['和朋友一起掷骰子、买地，建造自己的城市。','游戏模式','个人对抗','2v2 组队','游戏地图','经典','奇幻','仙境'],
 ['在绿色牌桌上，尽量避开红桃与黑桃皇后。','游戏类型','经典红心大战','四人牌局','桌面设计','手牌区','出牌区','红桃状态'],
 ['让桌面图标在需要时出现，给壁纸留一点空间。','适用平台','Windows','实现方式','原生 Win32','轻量工具'],
 ['把常用操作交给拇指，减少鼠标和键盘之间的切换。','适用平台','Windows','操作方式','鼠标侧键','快捷操作'],
 ['把文件送到另一台设备。','适用平台','Windows','操作方式','添加文件','分享'],
 ['记录作品、设计和日常。','适用设备','桌面','手机','界面','浅色','深色']]
const histories=[
 [['房间与组队体验','在同一处选择个人对抗或组队，房主可以在开始之前确认房间内的玩家。'],['地图切换与音效','把地图选择和棋盘预览放在一起，切换地图时同步显示对应场景。']],
 [['手牌选中提示','选中的牌轻轻抬起，便于确认花色。'],['红桃状态','在手机横屏布局补上红桃状态。']],
 [['安装体验','检查安装程序与托盘图标的一致性。'],['项目结构','整理中文更新记录与预览图。']],
 [['鼠标侧键提示','调整状态标识与按键的位置。'],['轻量化界面','集中显示两颗侧键对应的操作。']],
 [['文件状态','区别显示等待分享和分享完成。']],
 [['边缘光感','为桌面和手机增加柔和的环境反光。'],['独立素材','首页使用草地上熟睡的小狗插画。']]]
const postIds=['home-design','hearts-table','map-type','desktop','quiet','mouse','window','glass','garden','file','notes']
posts.push(
 ['一个轻量的 Windows 小工具','12-05','开发 工具','桌面上的留白','有时候只想看一眼壁纸。把临时文件收起来之后，余下的图标依然会切断画面。','找回图标','AutoHideCN 的出发点很简单。需要文件时，熟悉的桌面应该随时能回来。'],
 ['给自己留一块写字的地方','11-28','随笔 生活','一张桌子','把窗边的杂物挪开，摊开一本笔记。光照到纸面时，连铅笔的影子也像一道分隔线。','第一句话','总想等思路完整再写，后来发现，把问题先写下来更有用。'],
 ['拇指旁边的两个按钮','11-21','开发 设计 工具','从习惯出发','拇指碰到鼠标侧键的时候，视线还停在屏幕中央。这是很好的快捷入口。','避免误触','给两颗按键分别安排一个可撤销的动作，再试试哪个位置更顺手。'],
 ['午后四点的窗台','11-12','摄影 生活 随笔','等一阵风','阳光照过帘子，叶片的影子落在花盆上。风一来，墙上也跟着动。','留一点空白','我把花盆移到画面左边，空出来的墙面正好接住树影。'],
 ['玻璃边缘的光从哪里来','10-30','设计 前端 学习','光的方向','把同样粗的白边换成方向性的渐变，玻璃就有了朝向。','收住反射','高光最亮的位置放在左上角，剩下的亮度交给背景。'],
 ['棋盘上一间小房子','10-18','游戏开发 Polytour 设计','先看剪影','在棋盘上缩到几十个像素后，屋顶的角度比墙面的纹理重要。','把颜色留给屋顶','浅色墙、深色屋顶，能让眼睛快速分清不同建筑。'],
 ['分享文件的最后一步','10-06','开发 工具','结束之前','上传完成后，接下来最常做的事是复制链接。','安排焦点','把复制按钮放在文件名旁边，可以少一次寻找。'],
 ['把灵感记成小问题','09-15','随笔 学习','关掉空白页','每天只留下一个想弄明白的问题。','回头读','一周之后，能回答的问题变成笔记，剩余的问题留给下一周。'])
const extraSections=[
 ['在小屏幕上做减法','手机上只留一列。作品、文章和更新各占一张卡片，常用入口固定在拇指附近。切换到深色模式后，背景也同一片草地一起入夜。'],
 ['看看对手的位置','把三位对手摆在桌子的另外三边。轮到谁出牌，只需改变头像周围的亮度，不让头像跳动。'],
 ['留出安全区域','先在地块边缘预留一条不可占用的区域，再决定建筑能摆多大。房子升高之后，也不会遮住下一座城市的名字。'],
 ['减少打扰','隐藏时不要留下额外的悬浮窗口。托盘里一个小小的图标就够了。'],
 ['收尾','写到这里，把纸翻过来，明天还有一整页。'],
 ['看看结果','在常用软件之间切换几次，记下最容易混淆的操作，再回头调整映射。'],
 ['最后一张','傍晚再看一眼，窗边的光已经悄悄换了方向。'],
 ['测试深色背景','夜间同样的白线会亮得多。把反射层调低一点，文字就回到了视觉中心。'],
 ['回到棋盘','最后把建筑放回地图中，检查它有没有挡住价格。'],
 ['失败时','保留已选文件，给出重试的位置，让用户不用重新选择。'],
 ['留一条索引','给每条笔记加一两个标签，下一次遇到同类问题时就找得到。']]
const covers=['pet-narrow','hearts','scene5','autohidecn','article','mouseside','scene0','desk','scene2','quicksharecn','']
const cats=['设计','开发','开发','开发','随笔','开发','随笔','设计','设计','开发','随笔']
const articles=posts.map((p,i)=>({id:postIds[i],title:p[0],date:'2026-'+p[1],tags:tags(p[2]),category:cats[i],cover:covers[i],body:[[p[3],p[4]],[p[5],p[6]],extraSections[i]]}))
const moments=[
 ['12-18',momentText,'生活 摄影',['scene0','pet-narrow'],42,'窗台上的午后'],
 ['12-17','给 Polytour 的小房子换了新屋顶。你更喜欢哪一座？','Polytour 游戏开发 设计',['scene2','scene3','scene4'],128,'小房子的新屋顶'],
 ['12-16','把喜欢的歌又听了一遍。','音乐 生活',[],56,'循环播放的歌'],
 ['12-12','把牌桌上的手牌抬高一点，横屏时也能看到花色。','Hearts 游戏开发',['hearts'],25,'一张新的牌桌'],
 ['11-28','太阳落山前，书桌上的光最好看。','生活 随笔',['desk'],17,'窗边的光'],
 ['11-12','今天的云长得像山。','摄影 生活',['scene5'],18,'远山'],
 ['10-30','页面里最亮的地方，留给了卡片的左上角。','设计 前端 学习',[],8,'一点高光']
].map(([d,text,t,photos,likes,title],i)=>({date:'2026-'+d,text,tags:tags(t),photos,likes,title,id:'m'+(i+1)}))
const groups=[
 ['友链',[]],
 ['设计灵感',[['React Bits','交互动效与组件','reactbits.dev'],['Godly','网页设计灵感','godly.website'],['One Page Love','单页网站收藏','onepagelove.com']]],
 ['开发资源',[['GitHub','开源项目与协作','github.com'],['Astro','内容站点开发','astro.build'],['MDN','Web 开发文档','developer.mozilla.org/zh-CN/']]],
 ['独立博客',[['阮一峰的网络日志','技术与阅读','www.ruanyifeng.com/blog/'],['张鑫旭','前端开发笔记','www.zhangxinxu.com/wordpress/'],['Zwy','个人小站与链接','zwy.life/links']]],
 ['实用工具',[['Squoosh','图片压缩','squoosh.app'],['Excalidraw','手绘风格画板','excalidraw.com'],['Can I use','兼容性查询','caniuse.com']]],
 ['趣味网站',[['WindowSwap','看世界各地的窗景','www.window-swap.com'],['Neal.fun','网页小实验','neal.fun'],['Radio Garden','地球上的广播','radio.garden']]],
 ['博客聚合',[['开往','随机发现个人网站','www.travellings.cn'],['Feedly','订阅阅读','feedly.com'],['Inoreader','集中阅读订阅','www.inoreader.com']]]]
const blogPath='activity/blog',social='activity/moments'
let route='',q,section,album=[],photoIndex=0,currentMonth='',reading=Number(get('reading'))||(mobile.matches?16:17)
const feedPath=()=>route.startsWith(blogPath)?blogPath:social
const url=(path,fields={})=>{
 const params=new URLSearchParams()
 for(const [k,v] of Object.entries(fields))if(v)params.set(k,v)
 return path+(params.size?'?'+params:'')
}
const visit=to=>{if(location.hash==='#/'+to)render();else location.hash='/'+to}
const apply=fields=>url(route,{...Object.fromEntries(q),page:'',...fields})
const back=(to,label)=>btn('back:'+to,icon('back')+label,'return')
const genericTitle=(name,n)=>`<h1>${name} ${n==null?'':'<small>'+n+'</small>'}</h1>`
const wrap=(s,k='')=>`<div class="glass pane ${k}">${s}</div>`
function works(){
 const type=q.get('type'),list=[0,1,2,3].filter(i=>!type||(i<2?'game':'windows')===type)
 return genericTitle('我的作品',list.length)+`<div class="lineTabs">${join(['全部','游戏','Windows 工具'],(t,i)=>link(url('works',{type:['','game','windows'][i]}),t,(type||'')===['','game','windows'][i]?'current':''))}</div><div class="two">${join(list,i=>link(inWork(i),img(slugs[i],workNames[i])+`<span><b>${workNames[i]}</b><small>${projects[i][0]} · ${['多人在线地产桌游','经典 2.5D 牌桌','桌面整理','快捷操作'][i]}</small><strong>查看详情 ${icon('right')}</strong></span>${icon('out')}`,'glass work pane'))}</div>`
}
function detail(i){
 const p=projects[i],s=specs[i],gallery=galleries[i],logs=[[p[2],p[3]],...histories[i]],selected=q.get('release')||'1'
 const splits=[1,s.findIndex((x,j)=>j>1&&['游戏地图','桌面设计','实现方式','操作方式','界面'].includes(x)),s.length]
 return back('works','返回作品')+`<div class="detail">
 ${wrap(`<button class="mainPic" data-action="projectZoom" aria-label="放大插画">${img(gallery[0],p[0])}</button>
 <div class="thumbs">${gallery.length>1?join(gallery,(key,j)=>btn('thumb:'+j,img(key),j?'':'chosen','查看插画 '+(j+1))):''}</div>`,'gallery')}
 <div class="glass pane info"><div class="identity">${img(gallery[0])}<div><h1>${i===5?'个人主页':p[0]+' '+workNames[i]}</h1><p>${s[0]}</p></div></div>
 <div class="acts">${i===0?ext('https://play.duanap.cn','开始游戏 '+icon('out'),'solid'):''}${i===5?link('','回到首页','pill'):ext('https://github.com/duanap/'+p[0],'GitHub '+icon('out'),'pill')}${btn('release','更新日志','accent')}</div>
 <div class="facts">${join([0,1],j=>`<div><small>${s[splits[j]]}</small>${join(s.slice(splits[j]+1,splits[j+1]),(v,k)=>'<span>'+(i===0?icon(j?['layers','peak','spark'][k]:['game','people'][k]):'')+v+'</span>')}</div>`)}</div></div></div>
 <section class="glass pane releases"><h3>更新日志</h3>${logs.some((_,j)=>String(j+1)===selected)?'':'<small>此版本暂无记录</small>'}
 ${join(logs,(entry,j)=>`<details id="rel${j+1}" ${String(j+1)===selected?'open':''}><summary>${!j?'<mark>最新</mark>':''}${entry[0]}</summary><p>${entry[1]}</p></details>`)}</section>`
}

function cloud(items){
 const words=[...new Set(items.flatMap(a=>a.tags))]
 return wrap(join(words,w=>link(apply({tag:q.get('tag')===w?'':w,date:'',category:'',month:''}),w,q.get('tag')===w?'current':'')),'wordcloud')
}
function calendar(items){
 const dt=currentMonth||q.get('date')?.slice(0,7)||q.get('month')||items[0].date.slice(0,7)
 let [y,m]=dt.split('-').map(Number)
 const days=new Date(y,m,0).getDate(),off=(new Date(y,m-1,1).getDay()+6)%7
 const dates=items.map(a=>a.date)
 return `<div class="calendar" data-month="${dt}"><div>${btn('month:-1',icon('back'),'','上个月')}<b>${y} 年 ${m} 月</b>${btn('month:1',icon('back'),'reverse','下个月')}</div>
 <section>${join([...('一二三四五六日')],w=>'<small>'+w+'</small>')}${'<span></span>'.repeat(off)}${join(Array.from({length:days}),(_,i)=>{
 const d=dt+'-'+pad(i+1)
 return dates.includes(d)?link(apply({date:d===q.get('date')?'':d,month:'',tag:'',category:''}),i+1,q.get('date')===d?'picked':'hasPost'):'<span>'+ (i+1)+'</span>'
 })}</section></div>`
}
function sidebar(items,isBlog){
 return `<aside>${cloud(items)}${wrap(calendar(items),'calbox')}<div><h2>精选${isBlog?'文章':'动态'}</h2>${wrap(join(items.slice(0,3),a=>link((isBlog?'blog/':social+'/')+a.id,(isBlog?'':img(a.photos[0]||'ocean'))+'<span>'+a.title+'</span>'+(isBlog?'':'<small>'+a.date.slice(5)+'</small>'),'featured')),'features')}</div></aside>`
}
function cardPost(a){
 return link('blog/'+a.id,(a.cover?img(a.cover):'')+`<div><b>${a.title}</b><p>${a.body[0][1]}</p><small>${dateText(a.date).replace(/^.*?年 /,'')}　 ·　${a.category}</small></div>`,'glass pane postCard')
}
function responses(id){try{return JSON.parse(get('reply'+id)||'[]')}catch{return []}}
const heartKey=id=>id==='m1'?'like':'love'+id
function love(id){
 const liked=get(heartKey(id))==='true'
 return btn('love:'+id,icon('heart')+(moments.find(a=>a.id===id).likes+Number(liked)),liked?'loved':'',liked?'取消点赞':'点赞')
}
function moment(a){
 const replies=responses(a.id)
 return `<article class="glass pane status"><div class="author">${img('leaf')}<b>duanfq</b> <time>${dateText(a.date)}</time></div><p>${a.text}</p>
 <div class="photos">${join(a.photos,(name,j)=>btn('zoom:'+a.id+':'+j,img(name,a.title+' '+(j+1))))}</div>
 <div class="reaction">${btn('share:'+social+'/'+a.id,icon('share'),'','分享动态')}<span data-love="${a.id}">${love(a.id)}</span>${btn('reply:'+a.id,icon('comment')+'<span>'+replies.length+'</span>','','评论')}</div>
 <div id="reply-${a.id}" hidden class="discussion"><div>${join(replies,r=>'<p>我 · '+esc(r)+'</p>')}</div><form data-id="${a.id}"><input required maxlength="200" placeholder="写条评论，仅在本机保存" aria-label="评论内容"><button class="pill">保存</button></form></div></article>`
}
function feed(isBlog,id){
 const path=isBlog?blogPath:social,items=isBlog?articles:moments
 const tag=q.get('tag'),cat=q.get('category'),date=q.get('date'),month=q.get('month')
 const list=items.filter(a=>(!id||a.id===id)&&(!tag||a.tags.includes(tag))&&(!cat||a.category===cat)&&(!date||a.date===date)&&(!month||a.date.startsWith(month)))
 const max=Math.ceil(list.length/(isBlog?5:3)),num=Math.min(max||1,Math.max(1,parseInt(q.get('page'))||1)),count=isBlog?5:3
 const pager=max<=1?'':`<div class="pager">${num>1?link(apply({page:num-1}),icon('back')):''}${join(Array.from({length:max}),(_,i)=>link(apply({page:i+1}),i+1,i+1===num?'picked':''))}${num<max?link(apply({page:num+1}),icon('back'),'reverse'):''}</div>`
 const toTab=to=>tag?url(to,{tag}):to===path?path:(last[to]||to)
 return `<div class="glass switch">${link(toTab(social),'朋友圈',isBlog?'':'picked')}${link(toTab(blogPath),'博客',isBlog?'picked':'')}</div>
 <div class="columns"><div class="stream">${isBlog?`<div class="lineTabs">${join(['全部',...new Set(cats)],(c,i)=>link(url(blogPath,{category:i?c:''}),c,(cat||'全部')===c?'current':''))}${link(blogPath+'/archive',icon('calendar')+'归档','archive')}</div>`:''}
 ${id?back(social,'全部朋友圈'):''}
 ${tag||date||month?link(path,esc([tag,date,month].filter(Boolean).join(' · '))+'　×','pill filter'):''}
 <div class="${isBlog?'postList':'timeline'}">${join(list.slice((num-1)*count,num*count),isBlog?cardPost:moment)||wrap('没有符合条件的内容。'+link(path,'清空筛选','accent'))}</div>${pager}</div>${sidebar(items,isBlog)}</div>`
}
function archive(){
 return back(blogPath,'返回博客')+genericTitle('文章归档',articles.length)+wrap(join([...new Set(articles.map(a=>a.date.slice(0,7)))],m=>link(url(blogPath,{month:m}),m,'accent')+join(articles.filter(a=>a.date.startsWith(m)),a=>link('blog/'+a.id,a.title+'<small>'+a.date+'</small>','archiveItem'))),'archiveList')
}
function toc(a){
 return join(a.body,([title],i)=>btn('chapter:'+i,title,'chapter'))
}
function read(a){
 const i=articles.indexOf(a)
 return `<div class="columns reader"><div><div class="readingBar">${back(blogPath,'返回博客')}${btn('toc',icon('book')+'目录','pill mobileOnly') }${btn('font','Aa','pill','调整字号')}${btn('share:blog/'+a.id,icon('share'),'pill','分享文章')}</div>
 <article class="glass pane paper"><h1>${a.title}</h1><div class="metadata">duanfq　 ·　${dateText(a.date)}　 ·　${a.category}</div>
 ${a.cover?img(i===0?'pet-wide':a.cover):''}
 <div class="copy" style="font-size:${reading}px">${join(a.body,([title,text],j)=>`<section id="ch${j}"><h3>${title}</h3><p>${text}</p></section>`)}</div>
 <div class="articleTags">${join(a.tags,t=>link(url(blogPath,{tag:t}),'# '+t))}</div></article>
 <div class="related">${i>0?link('blog/'+articles[i-1].id,'上一篇 · '+articles[i-1].title):'<span></span>'}${i<articles.length-1?link('blog/'+articles[i+1].id,'下一篇 · '+articles[i+1].title):''}</div></div>
 <aside class="contents">${wrap('<h3>文章目录</h3>'+toc(a))}${btn('top',icon('right'),'pill up','回到顶部')}</aside></div>`
}
Object.assign(paths,{
 compass:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 7l-2 7-7 3 3-7Z',
 spark:'M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z',
 layers:'M2 8l10-6 10 6-10 6ZM2 12l10 6 10-6M2 16l10 6 10-6',
 atom:'M22 12a10 4 0 1 1-20 0 10 4 0 1 1 20 0M17 20.66a10 4 60 1 1-10-17.32A10 4 60 1 1 17 20.66M7 20.66A10 4 120 1 1 17 3.34 10 4 120 1 1 7 20.66M12 12h.1',
 code:'M7 6l-5 6 5 6M17 6l5 6-5 6M14 3l-4 18',
 pane:'M3 4h18v16H3ZM3 9h18M12 9v11',
 orbit:'M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M6 6a8 8 0 0 0 0 12M18 6a8 8 0 0 1 0 12M3 3q-5 9 0 18M21 3q5 9 0 18',
 rss:'M4 4a16 16 0 0 1 16 16M4 10a10 10 0 0 1 10 10M7 18a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
 pen:'M3 21l1-5L17 3q1-1 3 1t1 3L8 20ZM14 6l4 4',
 peak:'M2 20l7-14 4 8 3-5 6 11ZM7 10l2 2 2-2'
})
const glyphs=['atom','spark','heart','git','peak','code','book','pen','compass','layers','pen','search','pane','game','orbit','compass','rss','book']
function siteCard([title,desc,host]){
 const j=groups.flatMap(g=>g[1]).findIndex(x=>x[0]===title)
 const hue=[194,263,350,158,24,213,96,28,181,305,252,203,157,29,144,179,120,207][j]
 return ext('https://'+host,`<i style="--h:${hue}">${icon(glyphs[j])}</i><span><b>${title}</b><small>${desc}</small></span>${icon('out')}`,'glass pane resource')
}
function links(){
 const index=Number(q.get('group')||0)
 return '<h1 class="linkTitle">'+icon('compass')+' 好站</h1>'+`<div class="lineTabs groups">${join(groups,([label],i)=>link(url('links',{group:i}),label,index===i?'current':''))}</div>
 ${join(groups,([label,rows],i)=>`<section class="linkGroup" id="group${i}"><h2>${label}　${rows.length}</h2>${rows.length?'<div class="resources">'+join(rows,siteCard)+'</div>':wrap('暂未收录友链。'+btn('friend','交换友链','pill'),'emptyFriend')}</section>`)}${btn('friend','交换友链','pill swap')}`
}
function about(){
 return `<section class="glass pane aboutHero">${img('desk','窗边的书桌和三花猫')}<div><small>关于我</small><h1>你好，我是 <em>duanfq</em></h1><p>喜欢做能和朋友一起玩的游戏，<br>也写一些让日常操作更顺手的小工具。</p>${ext('https://github.com/duanap',icon('git')+' GitHub · duanap '+icon('out'),'pill')}</div></section>
 <h2 class="aboutHeading">我在做的事</h2><div class="two">${join([0,2],i=>wrap(`<div class="collage">${img(i?'autohidecn':'board')}${img(i?'mouseside':'cards')}</div><div><h3>${i?'让桌面更顺手':'和朋友玩一局'}</h3><p>${i?'把重复的桌面操作，变成一个顺手的小动作。':'掷骰子、买地，或者围坐在一张牌桌旁。'}</p>${join([i,i+1],n=>link(inWork(n),projects[n][0]+' '+icon('out'),'accent'))}</div>`,'aboutItem'))}</div>
 ${wrap(img('leaf')+'偶尔写写设计和开发中的小事。'+link(blogPath,'读我的博客','accent'),'aboutEnd')}`
}
paths.share='M20 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 11l5-4M9 13l5 4'
paths.comment='M21 11a9 8 0 0 1-12 8L4 21l1-5a9 8 0 1 1 16-5Z'
paths.calendar='M3 5h18v16H3ZM3 10h18M8 3v4m8-4v4'
paths.git='M9 21v-3C4 20 5 16 3 15m12 6v-4c0-1-.5-2-1-2 4-.5 6-2 6-6 0-1-.5-2-1.5-3 .5-1 .5-2 0-3l-4 2a12 12 0 0 0-5 0l-4-2q-.8 1.5 0 3C2 10 4 15 10 15q-1 1-1 3'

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
 ['作品',join(projects,(p,i)=>match(...p,workNames[i])?link(inWork(i),p[0]+' · '+workNames[i],'row'):'')],
 ['博客',join(articles,a=>match(a.title,a.tags,a.body)?link('blog/'+a.id,a.title,'row'):'')],
 ['朋友圈',join(moments,a=>match(a.text,a.tags)?link(social+'/'+a.id,a.text,'row'):'')],
 ['好站',join(groups,([cat,sites])=>join(sites,([n,d,h])=>match(cat,n,d)?ext('https://'+h,n+' · '+d,'row'):''))]]
 $('#results').innerHTML=join(results,([k,v])=>v?'<h4>'+k+'</h4>'+v:'')||'<p>没有找到相关内容，换个关键词试试。</p>'
}
function openSearch(){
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
function showMini(){mini.hidden=!route||audio.paused;mini.innerHTML=icon('pause')+songs[song];mini.ariaLabel='暂停 '+songs[song]}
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
 const next=location.hash.slice(2)
 const old=current
 current=next
 const [key,params]=next.split('?');route=key;q=new URLSearchParams(params)
 const [main,sub,id]=route.split('/')
 currentMonth=''
 document.body.classList.toggle('inside',!!route)
 view.hidden=!route
 let html='',title='',focus=''
 activeWork=slugs.indexOf(sub);activeArticle=articles.find(a=>a.id===sub)
 if(!route){section='首页'}
 else if(route==='works'){section=title='作品';html=works()}
 else if(main==='works'&&activeWork>=0){section='作品';title=projects[activeWork][0];html=detail(activeWork);if(q.has('release'))focus='rel'+Number(q.get('release'))}
 else if(route===blogPath+'/archive'){section='动态';title='文章归档';html=archive()}
 else if(main==='activity'&&['moments','blog'].includes(sub)){
 section='动态';title=sub==='blog'?'博客':'朋友圈';save('tab',sub)
 if(!id)last[route]=current
 html=feed(sub==='blog',id)
 }else if(main==='blog'&&activeArticle){section='动态';title=activeArticle.title;html=read(activeArticle);if(q.has('chapter'))focus='ch'+Number(q.get('chapter'))}
 else if(route==='links'){section=title='好站';html=links();if(q.has('group'))focus='group'+Number(q.get('group'))}
 else if(route==='about'){section=title='关于';html=about()}
 else{section='';title='找不到页面';html=wrap('没有找到这个页面。'+link('','返回首页','accent'))}
 view.innerHTML=html
 window.bindPanes?.()
 active(section);document.title=(title?title+' · ':'')+'duanfq · 个人门户 V1.4'
 like.ariaPressed=get('like')||'false'
 showMini()
 if(!restore)history.replaceState({from:old,local:!!old||location.hash!=='',path:current},'')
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
 if(n==='纪念日')return modal('纪念日',img('pair')+'<p>我们相恋了 '+$('#days').textContent+' 天。</p><small>示例日期从 2023 年 5 月 17 日起算。</small>')
 if(n==='窗边')return zoom(['scene0','pet-narrow'],0)
 if(/^p\d$/.test(n))return visit(inWork(+n[1]))
 if(/^r\d$/.test(n))return visit(inWork(+n[1])+'?release=1')
 if(/^b\d$/.test(n))return visit('blog/'+articles[+n[1]].id)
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
 const address=location.protocol==='file:'?'#/'+path:location.href.split('#')[0]+'#/'+path
 modal('分享',`<p>${location.protocol==='file:'?'离线版请同时发送 HTML 文件和以下页内路径。':'复制页面链接'}</p><input readonly aria-label="分享链接" value="${esc(address)}">${btn('copy','复制','tab')}`)
}
document.addEventListener('click',e=>{
 const target=e.target.closest('[data-go],[data-action],a')
 if(!target)return
 if(target.matches('a')){
 if(target.hash&&target.closest('dialog'))closeDialog()
 if(target.getAttribute('href')===location.hash){
   e.preventDefault()
   if(target.closest('.groups'))document.getElementById('group'+Number(q.get('group')))?.scrollIntoView({block:'start',behavior:calm.matches?'auto':'smooth'})
   else render()
 }
 return
 }
 if(target.dataset.go){
 if(target.closest('.moment'))return target.dataset.go==='窗边'?zoom(moments[0].photos,0):visit(social)
 if(target.dataset.go==='更新日志')return modal('更新日志',join([0,1,5],i=>link(inWork(i)+'?release=1',projects[i][0]+' · '+projects[i][2],'row')))
 return gotoHomeAction(target.dataset.go)
 }
 const [cmd,v,w]=target.dataset.action.split(':')
 if(cmd==='back'){
 const from=history.state?.from||''
 if(from===v||from.startsWith(v+'?')||from===blogPath+'/archive'&&v===blogPath){
   if(window===window.top)history.back()
   else {history.replaceState({path:from},'','#/'+from);render(true)}
 }
 else visit(v)
 }
 if(cmd==='thumb')choose(+v)
 if(cmd==='projectZoom')zoom(galleries[activeWork],Math.max(0,all('.thumbs button').findIndex(b=>b.classList.contains('chosen'))))
 if(cmd==='release'){$('.releases details').open=true;$('.releases').scrollIntoView({block:'center',behavior:calm.matches?'auto':'smooth'})}
 if(cmd==='month'){
 const [y,m]=$('.calendar').dataset.month.split('-').map(Number)
 currentMonth=new Date(Date.UTC(y,m-1+Number(v),1)).toISOString().slice(0,7)
 $('.calbox').innerHTML=calendar(route.startsWith(blogPath)?articles:moments)
 }
 if(cmd==='love'){
 const key=heartKey(v)
 save(key,get(key)!=='true');target.parentElement.innerHTML=love(v)
 }
 if(cmd==='reply'){const area=$('#reply-'+v);area.hidden=!area.hidden;if(!area.hidden)area.querySelector('input').focus()}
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
 if(cmd==='friend')modal('交换友链','<p>填写站点资料，生成可复制的友链名片。此 Demo 仅本地预览，不会提交。</p><form id="friendForm"><input required aria-label="站名" placeholder="站名" maxlength="40"><input type="url" required pattern="https?://.+" aria-label="网址" placeholder="https://"><input aria-label="一句话介绍" placeholder="一句话介绍" maxlength="60"><button class="tab">生成名片</button></form>')
})
document.addEventListener('submit',e=>{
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
render()

