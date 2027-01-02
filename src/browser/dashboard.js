import { $, all } from './dom'
import { get, save } from '../lib/storage'

export function setupDashboard() {
  let offset=0
  const refresh=()=>{
    const d=new Date(Date.now()+8*3600000)
    const pad=x=>String(x).padStart(2,'0')
    const week='日一二三四五六'
    $('#nowClock').textContent=pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())
    $('#nowDate').textContent='周'+week[d.getUTCDay()]+' · '+(d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日'
    const first=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+offset,1))
    $('#today').textContent=first.getUTCFullYear()+' / '+pad(first.getUTCMonth()+1)
    const cells=[...'一二三四五六日',...Array((first.getUTCDay()+6)%7).fill('')]
    first.setUTCMonth(first.getUTCMonth()+1,0)
    for(let i=1;i<=first.getUTCDate();i++)cells.push(i)
    $('#dates').replaceChildren(...cells.map(day=>{
      const el=document.createElement('span')
      el.textContent=day
      if(!offset&&day===d.getUTCDate())el.setAttribute('aria-current','date')
      return el
    }))
  }
  refresh()
  setInterval(refresh,30000)
  $('#today').onclick=()=>{offset=0;refresh()}
  $('#earlier').onclick=()=>{offset--;refresh()}
  $('#later').onclick=()=>{offset++;refresh()}
  const cities={'杭州':[30.27,120.15],'昆明':[25.04,102.71],'保山':[25.12,99.17],'北京':[39.9,116.4],'上海':[31.23,121.47],'广州':[23.13,113.26],'深圳':[22.55,114.06],'成都':[30.67,104.06]}
  const prefs=document.createElement('dialog')
  prefs.className='preferences'
  prefs.innerHTML='<h3>显示设置</h3><button id="switchSkin">切换浅色 / 深色</button><label>天气城市<select><option value="">关闭天气</option></select></label><p>选择后连接 <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> 获取该城市气温，不读取设备定位。</p><button id="donePrefs">完成</button>'
  prefs.addEventListener('close',()=>{if(!prefs.open)prefs.remove()})
  const select=prefs.querySelector('select')
  for(const city of Object.keys(cities))select.add(new Option(city,city))
  select.value=get('city')||''
  let serial=0
  async function weather(){
    const id=++serial,city=select.value,coords=cities[city]
    let temp='天气',mark='⛅',place='选择城市'
    if(coords){
      try{
        const r=await fetch('https://api.open-meteo.com/v1/forecast?latitude='+coords[0]+'&longitude='+coords[1]+'&current=temperature_2m,weather_code,is_day',{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(6500)})
        const {current:c}=await r.json()
        if(!Number.isFinite(c.temperature_2m))throw Error()
        temp=Math.round(c.temperature_2m)+'°C'
        mark=c.weather_code>=51?'🌧':c.weather_code>=1?'⛅':c.is_day?'☀️':'🌙'
        place=city+' · Open-Meteo'
      }catch{place=city+' · 暂不可用'}
    }
    if(id!==serial)return
    all('.temp').forEach(el=>el.textContent=temp)
    all('.skyMark').forEach(el=>el.textContent=mark)
    $('#place').textContent=place
  }
  all('.weather,.prefs').forEach(el=>el.onclick=()=>{document.body.append(prefs);prefs.showModal()})
  prefs.querySelector('#switchSkin').onclick=()=>$('#theme').click()
  prefs.querySelector('#donePrefs').onclick=()=>prefs.close()
  select.onchange=()=>{save('city',select.value);weather()}
  weather()
}
