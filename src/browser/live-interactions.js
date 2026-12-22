import { liveComments, liveInteractions, readOnlyComments, readOnlyFriends } from '../lib/live-mode';
import { icon } from '../lib/icons';

const state = new WeakMap();
const momentEndpoint = (mode, id) => '/api/v1/' + mode + '/moment/' + encodeURIComponent(id);
const commentEndpoint = (kind,id) => '/api/v1/comments/' + kind + '/' + encodeURIComponent(id);
const validId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const api = async (path, options={}) => {
  const response=await fetch(path,{...options,credentials:options.credentials??'same-origin',headers:{Accept:'application/json',...options.headers}});
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data)throw new Error(data?.error?.message||'暂时无法连接互动服务');
  return data;
};
const node=(name,text='',css='')=>{
  const el=document.createElement(name);
  el.textContent=text;
  if(css)el.className=css;
  return el;
};
const json=(body,method='POST')=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function paintReaction(button,value){
  button.classList.toggle('loved',value.active);
  button.setAttribute('aria-label',value.active?'取消点赞':'点赞');
  button.setAttribute('aria-pressed',String(value.active));
  button.removeAttribute('title');
  button.innerHTML=icon('heart');
  button.append(String(value.count));
  state.set(button,value);
}
async function loadReaction(button,id){
  button.disabled=true;
  try{paintReaction(button,(await api(momentEndpoint('reactions',id))).data);}
  catch{
    button.title='点赞状态暂无法读取，点按重新同步';
    button.setAttribute('aria-label','重新同步点赞状态');
    button.append('—');
  }finally{button.disabled=false;}
}
export async function toggleLiveReaction(button,id){
  if(!liveInteractions||!validId.test(id)||button.disabled)return;
  const value=state.get(button);
  if(!value){await loadReaction(button,id);return;}
  button.disabled=true;
  try{paintReaction(button,(await api(momentEndpoint('reactions',id),json({active:!value.active},'PUT'))).data);}
  catch(error){button.title=error.message;button.setAttribute('aria-description',error.message);}
  finally{button.disabled=false;}
}
function input(form,label,attributes){
  const wrapper=node('label',label);
  const field=node('input');
  for(const [k,v]of Object.entries(attributes))field.setAttribute(k,v);
  wrapper.append(field);
  form.append(wrapper);
  return field;
}
function commentsArea(kind,id,momentButton){
  const area=node('div','','discussion');
  const list=node('div','','live-comment-list');
  const hint=node('p');
  hint.setAttribute('role','status');
  const form=node('form');
  form.dataset.liveTopic='1';
  form.hidden=true;
  const nickname=input(form,'昵称',{name:'nickname',required:'',maxlength:'40',autocomplete:'nickname'});
  const text=input(form,'评论',{name:'comment',required:'',maxlength:'2000',placeholder:'提交后经审核公开'});
  const contact=input(form,'联系方式（可选，仅管理员可见）',{name:'contact',maxlength:'128'});
  const send=node('button','发送','pill');
  send.type='submit';form.append(send);
  area.append(list,hint);
  if(!readOnlyComments)area.append(form);
  let next=1,canComment=false,triggerParent=null,loading=false;
  const loadMore=node('button','查看更多','pill');
  loadMore.type='button';loadMore.hidden=true;area.append(loadMore);
  const cancelReply=node('button','取消回复','pill');
  cancelReply.type='button';cancelReply.hidden=true;form.append(cancelReply);
  function replyTo(comment){
    triggerParent=comment?.id??null;
    cancelReply.hidden=!triggerParent;
    hint.textContent=triggerParent?'回复 '+comment.nickname:'';
    if(triggerParent)text.focus();
  }
  cancelReply.addEventListener('click',()=>replyTo(null));
  const endpoint=commentEndpoint(kind,id);
  function renderComment(item){
    const line=node('article','','live-comment');
    line.append(node('strong',item.nickname),node('p',item.text));
    if(canComment){
      const button=node('button','回复','pill');
      button.type='button';button.addEventListener('click',()=>replyTo(item));line.append(button);
    }
    return line;
  }
  async function read(reset){
    if(loading)return;
    loading=true;loadMore.disabled=true;
    if(reset&&readOnlyComments)hint.textContent='正在读取已审核评论…';
    try {
      const page=reset?1:next;
      const result=await api(endpoint+'?page='+page,readOnlyComments?{credentials:'omit'}:{});
      if(!Array.isArray(result.data)||typeof result.canComment!=='boolean'||typeof result.pagination?.hasMore!=='boolean')
        throw new Error('评论数据格式不正确。');
      canComment=!readOnlyComments&&result.canComment;
      if(reset){list.replaceChildren();replyTo(null);}
      for(const item of result.data)list.append(renderComment(item));
      next=page+1;
      loadMore.hidden=!result.pagination.hasMore;
      form.hidden=!canComment;
      if(readOnlyComments)
        hint.textContent=!result.data.length&&reset?'还没有已审核评论。当前仅供阅读。':'当前仅供阅读。';
      else if(!result.data.length&&reset)hint.textContent=canComment?'还没有已审核评论。':'评论已关闭。';
      else if(reset)hint.textContent=canComment?'':'评论已关闭。';
      if(momentButton){
        const count=momentButton.querySelector('span');
        if(count)count.textContent=String(list.children.length)+(loadMore.hidden?'':'+');
      }
    } catch(error){
      hint.textContent=readOnlyComments?'暂时无法读取评论。':error.message;
      if(reset){canComment=false;form.hidden=true;}
    } finally {loading=false;loadMore.disabled=false;}
  }
  loadMore.addEventListener('click',()=>{void read(false);});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(readOnlyComments||send.disabled||!canComment)return;
    send.disabled=true;
    try {
      await api(endpoint,json({nickname:nickname.value.trim(),text:text.value.trim(),contact:contact.value.trim(),...(triggerParent?{parent:triggerParent}:{})}));
      form.reset();replyTo(null);hint.textContent='评论已提交，审核通过后公开。';
    } catch(error){hint.textContent=error.message;}
    finally{send.disabled=false;}
  });
  area.portalLoad=async ()=>{await read(true);};
  return area;
}

export function bindLiveInteractions(root, route){
  if(!root)return;
  if(liveInteractions){
    for(const button of root.querySelectorAll('button[data-action^="love:"]')){
      const id=button.dataset.action.split(':')[1];
      if(validId.test(id))void loadReaction(button,id);
    }
  }
  if((liveInteractions||readOnlyFriends)&&route==='links'){
    const section=root.querySelector('[data-live-friends]');
    if(section)void loadFriends(section);
  }
  if(liveComments&&route.startsWith('blog/')){
    const id=route.split('/')[1],paper=root.querySelector('.paper');
    if(validId.test(id)&&paper){
      const section=node('section','','live-blog-comments');
      section.append(node('h2','评论'));
      const area=commentsArea('post',id);
      section.append(area);paper.append(section);
      void area.portalLoad();
    }
  }
}

export function showLiveDiscussion(root,id,button){
  if(!validId.test(id))return;
  const current=root.querySelector('#reply-'+id);
  if(!current)return;
  if(current.portalLoad){current.hidden=!current.hidden;return;}
  const area=commentsArea('moment',id,button);
  area.id=current.id;current.replaceWith(area);void area.portalLoad();
}

export async function attachFriendApplication(dialog){
  const panel=node('section','','discussion');
  const status=node('p','正在查询友链申请是否开放。');
  status.setAttribute('role','status');
  panel.append(status);dialog.append(panel);
  try{
    const config=await api('/api/v1/friends');
    if(!dialog.contains(panel))return;
    if(!config.canApply){status.textContent='站点目前未开放在线申请，可继续生成名片。';return;}
    status.textContent='也可直接提交申请，经站长审核再公开。';
    const form=node('form');
    form.dataset.liveTopic='1';
    const name=input(form,'网站名称',{required:'',maxlength:'80'});
    const site=input(form,'网站地址',{type:'url',required:'',maxlength:'1024'});
    const description=input(form,'网站简介',{required:'',maxlength:'500'});
    const contact=input(form,'联系信息（不公开）',{maxlength:'128'});
    const confirm=node('button','提交申请','tab');confirm.type='submit';form.append(confirm);
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(confirm.disabled)return;
      confirm.disabled=true;
      try{
        await api('/api/v1/friend-applications',json({name:name.value.trim(),url:site.value.trim(),summary:description.value.trim(),contact:contact.value.trim()}));
        form.reset();status.textContent='申请已提交，等待审核。';
      }catch(error){status.textContent=error.message;}
      finally{confirm.disabled=false;}
    });
    panel.append(form);
  } catch(error){status.textContent=error.message;}
}

async function loadFriends(section){
  const existing=section.querySelector('.resources');
  const render=existing??node('div','','resources');
  const heading=section.querySelector('h2');
  const fallback=section.querySelector('.emptyFriend');
  const count=render.childElementCount;
  let page=1, displayed=0;
  const control=node('button','查看更多友链','pill');
  const request=async ()=>{
    control.disabled=true;
    try {
      const result=await api('/api/v1/friends?page='+page,readOnlyFriends?{credentials:'omit'}:{});
      if(!section.isConnected)return;
      if(!Array.isArray(result.data)||typeof result.pagination?.hasMore!=='boolean')
        throw new Error('无效友链数据');
      if(readOnlyFriends&&fallback)fallback.textContent='暂未收录已审核友链。';
      for(const item of result.data){
        let link;
        try{link=new URL(item.url);}catch{continue;}
        if(!['https:','http:'].includes(link.protocol)||link.username||link.password)continue;
        const card=node('a','','glass pane resource');
        const glyph=node('i');
        const description=node('span');
        glyph.innerHTML=icon('out');
        description.append(node('b',item.name),node('small',item.summary));
        card.href=link.href;card.target='_blank';card.rel='noopener noreferrer nofollow';
        card.append(glyph,description);
        render.append(card);displayed++;
      }
      if(displayed&&!existing&&!render.isConnected){fallback?.remove();heading.after(render);}
      if(displayed){heading.textContent='友链 · '+(count+displayed)+(result.pagination.hasMore?'+':'');}
      if(result.pagination.hasMore&&!control.isConnected)(render.isConnected?render:heading).after(control);
      else if(!result.pagination.hasMore)control.remove();
      page++;
    }catch{
      if(readOnlyFriends&&fallback?.isConnected)fallback.textContent='暂时无法读取已审核友链。';
      // 完整模式后端离线时保留已有静态友链及名片生成。
    }finally{control.disabled=false;}
  };
  control.type='button';control.addEventListener('click',()=>{void request();});
  await request();
}