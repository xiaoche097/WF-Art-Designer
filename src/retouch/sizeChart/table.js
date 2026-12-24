import {fromErp, parseChart} from "./data.js";
import {recommendations} from "./layout.js";
import {safeOpenExternal} from "../../utils/safeOpenExternal.js";

function escapeCell(value) {
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}

export function mountTable(scope,panel,fetch,erpApi){
  const $=id=>scope.getElementById(id);

  let current=null;
  const selected=new Set();
  function keyOf(label){return String(label).replace(/\s*\(.*\)/,'').toLowerCase();}

  // 字母码补全民营区间：ERP 只给 XS/S/M/L 时，默认按标准尺码表补成 “XS (0-2)” 这类写法
  const SIZE_RANGE={'3XS':'(0)','2XS':'(0)','XS':'(0-2)','S':'(4-6)','M':'(8-10)','L':'(12-14)','XL':'(16-18)','2XL':'(20-22)','3XL':'(24-26)','4XL':'(28-30)','5XL':'(32-34)','6XL':'(36-38)'};
  function normSizeLabel(s){
    const t=String(s==null?'':s).trim();
    if(!t) return t;
    if(/\(\s*\d+\s*(-\s*\d+\s*)?\)/.test(t)) return t;   // 已带数字区间，原样保留
    if(/^\d+(\.\d+)?$/.test(t)) return t;                // 数字码（28/30）不动
    const key=t.replace(/[\s-]/g,'').toUpperCase();
    const r=SIZE_RANGE[key];
    return r ? (key+' '+r) : t;
  }
  function normSizes(list){ return (list||[]).map(normSizeLabel); }

  // 品类判定：套装=套装；裤子=品类名含「裤」；其余一律按上衣处理（帽衫/卫衣/T恤/衬衫/外套等）
  panel.classifyProduct=function(p){
    p=p||{};
    const text=String((p.category_parent||'')+' '+(p.category_name||'')+' '+(p.fabric||'')).toLowerCase();
    const suitFlag=String(p.is_suit||'').toLowerCase();
    const suitDesc=String(p.is_suit_desc||'');
    const isSuit=suitFlag==='yes' || (suitDesc!=='否' && /是|套装/.test(suitDesc)) || text.includes('套装');
    const isPants=text.includes('裤');
    const crowd=normalizeCrowd(p);
    const isJeans=/牛仔|jeans/.test(text);
    let catType;
    if(isSuit) catType='suit';
    else if(crowd==='女' && isJeans) catType='womenJeans';
    else if(isPants) catType='pants';
    else catType='top';
    return {isSuit, isPants, isTop:!isSuit&&!isPants, crowd, isJeans, catType};
  };

  // 人群归一化：优先中文男/女，英文兜底；无法识别返回空串
  function normalizeCrowd(p){
    const c=String((p&&p.crowd_desc)||'');
    if(/女|women|woman|female|lady|girl/i.test(c)) return '女';
    if(/男|men|man|male|boy/i.test(c)) return '男';
    return '';
  }

  // 默认短裤核准数据（上传新截图后自动覆盖）
  const DEFAULT={sizes:['XS (0-2)','S (4-6)','M (8-10)','L (12-14)','XL (16-18)','2XL (20-22)','3XL (24-26)'],sections:{
    top:{label:'上衣 (TOP)',rows:[]},
    pants:{label:'裤子 (PANTS)',rows:[
      {part:'Length',values:[]},
      {part:'Waist',values:[]},
      {part:'Hips',values:[]},
      {part:'Thigh',values:[]},
      {part:'Leg Opening',values:[]},
      {part:'Front Rise',values:[]},
      {part:'Inseam Length',values:[]}
    ]}
  }};

  function currentNoun(){
    const row=scope.querySelector('[data-ref="nounRow"]');
    const on=row&&row.querySelector('.chip.on');
    return on?on.textContent.trim():'';
  }
  function normSections(data){
    if(data.sections&&data.sections.top){
      return {top:data.sections.top, pants:data.sections.pants||{label:'裤子 (PANTS)',rows:[]}};
    }
    return {top:{label:'上衣 (TOP)',rows:data.rows||[]}, pants:{label:'裤子 (PANTS)',rows:[]}};
  }
  let segPantsVisible=true;
  // 列隐藏：按段记录被隐藏的部位名；隐藏列前端置灰、导出时排除
  const hiddenCols={top:new Set(), pants:new Set()};

  // 模板固定采用部位白名单：上装 Length/Shoulder/Bust/Sleeve；下装 Length/Waist/Hip/Inseam；女牛仔 Length/Waist/Front Rise/Leg Opening/Hip/Inseam
  const TOP_WHITELIST=['length','shoulder','bust','sleeve'];
  const PANTS_WHITELIST=['length','waist','hip','inseam'];
  const JEANS_WHITELIST=['length','waist','front rise','leg opening','hip','inseam'];
  const normPart=s=>String(s||'').toLowerCase().replace(/[\s_\/()-]/g,'');
  function segAllowed(wl,part){
    const n=normPart(part);
    return wl.some(k=>n.includes(normPart(k)));
  }

  const RECOMMEND_HEAD=['Ht.(ft)','Wt.(lbs)'];
  function recValue(arr, idx){ return arr[Math.min(idx, arr.length-1)]; }
  // 推荐区开关：auto=按品类/人群自动判断；off=强制隐藏（用户手动关掉）
  function recMode(){ try{ return localStorage.getItem('scRecMode')||'auto'; }catch(e){ return 'auto'; } }
  function setRecMode(v){ try{ localStorage.setItem('scRecMode',v); }catch(e){} }
  function recDataOf(catType, crowd){
    if(current?.manual) return recommendations[current.mode] || null;
    if(catType==='womenJeans'){
      const kind=($('erpSpu').dataset.jeansKind)||'letter';
      return kind==='numeric'?recommendations.jeansNumeric:recommendations.jeansLetter;
    }
    // 女装除女牛仔外暂无推荐表 → 不出推荐区（等补表后再开）
    if(crowd==='女') return null;
    return recommendations.men;
  }
  function recSetOf(catType, crowd){
    if(recMode()==='off') return null;
    return recDataOf(catType, crowd);
  }

  function segBlock(segKey, seg, sizes){
    const rows=seg.rows||[];
    const segLabel=escapeCell(seg.label||(segKey==='top'?'上衣 (TOP)':'裤子 (PANTS)'));
    const thHtml=rows.map(r=>{
      const off=hiddenCols[segKey].has(r.part);
      return '<th data-col="'+escapeCell(r.part)+'" class="'+(off?'col-off':'')+'">'+escapeCell(r.part)+'</th>';
    }).join('');
    const thead='<thead><tr><th>SIZE (US)</th>'+thHtml+'</tr></thead>';
    let tbody='<tbody>';
    if(rows.length){
      sizes.forEach((sizeLabel,j)=>{
        const key=keyOf(sizeLabel);
        const tds=rows.map((r,ci)=>{
          const off=hiddenCols[segKey].has(r.part);
          const v=(r.values&&r.values[j]!=null)?r.values[j]:null;
          return '<td class="'+(off?'col-off':'')+'">'+(v==null||v==='--'?'--':Number(v).toFixed(1))+'</td>';
        }).join('');
        tbody+='<tr data-size="'+escapeCell(key)+'"><td>'+escapeCell(sizeLabel)+'</td>'+tds+'</tr>';
      });
    }
    tbody+='</tbody>';
    return '<div class="sc-seg" data-section="'+segKey+'">'+
      '<div class="sc-seg-title">'+segLabel+'</div>'+
      '<table class="sc">'+thead+tbody+'</table></div>';
  }

  // 右侧尺码推荐预览：仅上衣款显示，行与测量表可见行对齐
  function renderRec(){
    const wrap=$('scRec');
    const catType=$('erpSpu').dataset.catType||'top';
    const crowd=$('erpSpu').dataset.crowd||'';
    const data=recDataOf(catType, crowd);
    const rec=recMode()==='off'?null:data;
    if(!rec){
      wrap.style.display='';
      if(data){
        wrap.innerHTML='<div class="sc-seg-title"><span>尺码推荐（已隐藏）</span>'+
          '<button type="button" class="rec-tg" id="recTg">显示</button></div>';
        const b=wrap.querySelector('#recTg');
        if(b) b.addEventListener('click',()=>{ setRecMode('auto'); renderRec(); });
      }else{
        wrap.innerHTML='<div class="sc-seg-title"><span>尺码推荐</span><em class="rec-none">本款无推荐表 · 不显示</em></div>';
      }
      return;
    }
    wrap.style.display='';
    wrap.dataset.hasrec='1';
    const isErp=!!(current&&(current._erp||current.manual));
    wrap.style.display='';
    let table=scope.querySelector('[data-section="top"] table.sc');
    let trs=table?[...table.querySelectorAll('tbody tr[data-size]')]:[];
    if(!trs.length){
      table=scope.querySelector('[data-section="pants"] table.sc');
      trs=table?[...table.querySelectorAll('tbody tr[data-size]')]:[];
    }
    if(!trs.length){
      const sizes=(current&&current.sizes)||[];
      trs=sizes.map(s=>({dataset:{size:keyOf(s)},classList:{contains:()=>false}}));
    }
    const head='<thead><tr><th>Ht.(ft)</th><th>Wt.(lbs)</th></tr></thead>';
    let body='<tbody>';
    trs.forEach((tr,ri)=>{
      const hid=tr.classList.contains('hidden');
      const ht=isErp?recValue(rec.ht,ri):'--';
      const wt=isErp?recValue(rec.wt,ri):'--';
      body+='<tr data-size="'+escapeCell(tr.dataset.size)+'" class="'+(hid?'hidden':'')+'"><td>'+ht+'</td><td>'+wt+'</td></tr>';
    });
    body+='</tbody>';
    wrap.innerHTML='<div class="sc-seg-title"><span>尺码推荐</span><button type="button" class="rec-tg" id="recTg">隐藏</button></div><table class="sc rec-table">'+head+body+'</table>';
    const tg=wrap.querySelector('#recTg');
    if(tg) tg.addEventListener('click',()=>{ setRecMode('off'); renderRec(); });
  }

  function applyColVisibility(seg){
    const table=scope.querySelector('[data-section="'+seg+'"] table.sc');
    if(!table) return;
    const set=hiddenCols[seg];
    [...table.querySelectorAll('thead th')].forEach((th,i)=>{
      const col=th.dataset.col;
      const off=!!col&&set.has(col);
      th.classList.toggle('col-off',off);
      table.querySelectorAll('tbody td:nth-child('+(i+1)+')').forEach(td=>td.classList.toggle('col-off',off));
    });
  }

  // 把当前可见部位同步到上方标注 chip：隐藏列不再标注，恢复则重新标注（单向：表格 -> chip）
  function syncVisiblePartsToTags(){
    if(typeof panel.__syncPartTags!=='function') return;
    const parts=[];
    ['top','pants'].forEach(seg=>{
      const t=scope.querySelector('[data-section="'+seg+'"] table.sc');
      if(!t || t.closest('[data-section]').style.display==='none') return;
      t.querySelectorAll('th[data-col]').forEach(x=>{
        if(!x.classList.contains('col-off')) parts.push(x.dataset.col);
      });
    });
    panel.__syncPartTags(parts);
  }

  function render(data){
    current=data;
    segPantsVisible=true;
    const secs=normSections(data);
    current._secs=secs;
    // 品类判定：非裤、非套装即上衣；仅上衣款按上装白名单置灰非采用部位（前端灰显，导出排除）
    const catParent=((data.product&&data.product.category_parent)||'');
    const cls=panel.classifyProduct(data.product);
    const spuInput=scope.getElementById('erpSpu'); if(spuInput){
      spuInput.dataset.catParent=catParent; spuInput.dataset.isTop=cls.isTop?'1':'0'; spuInput.dataset.catType=cls.catType;
      spuInput.dataset.crowd=cls.crowd||'';
      const sz=normSizes(data.sizes||[]).map(s=>String(s).trim());
      const isNumeric=sz.length>0 && sz.every(s=>/^\d+(\.\d+)?$/.test(s));
      spuInput.dataset.jeansKind=isNumeric?'numeric':'letter';
    }
    hiddenCols.top.clear(); hiddenCols.pants.clear();
    const pantsWl = cls.catType==='womenJeans' ? JEANS_WHITELIST : PANTS_WHITELIST;
    // 该品类没有专属尺码推荐表时，不做部位列裁剪：所有部位列全部默认显示
    const noRecTable = !recDataOf(cls.catType, cls.crowd);
    if(data.manual || noRecTable){
      // 全列显示，不置灰
    }else if(cls.isSuit){
      // 套装：上衣段按上装部位白名单，裤子段按下装部位白名单，其余隐藏
      (secs.top.rows||[]).forEach(r=>{ if(!segAllowed(TOP_WHITELIST,r.part)) hiddenCols.top.add(r.part); });
      (secs.pants.rows||[]).forEach(r=>{ if(!segAllowed(PANTS_WHITELIST,r.part)) hiddenCols.pants.add(r.part); });
    }else if(cls.isPants){
      // 裤子单款：数据可能挂 top 段或 pants 段；女牛仔用牛仔白名单，其余用普通下装白名单
      (secs.top.rows||[]).forEach(r=>{ if(!segAllowed(pantsWl,r.part)) hiddenCols.top.add(r.part); });
      (secs.pants.rows||[]).forEach(r=>{ if(!segAllowed(pantsWl,r.part)) hiddenCols.pants.add(r.part); });
    }else{
      (secs.top.rows||[]).forEach(r=>{ if(!segAllowed(TOP_WHITELIST,r.part)) hiddenCols.top.add(r.part); });
    }
    const sizes=data.manual ? data.sizes : normSizes(data.sizes||[]);
    selected.clear();
    const avail=(data.available||[]).map(keyOf);
    sizes.forEach(l=>{ const k=keyOf(l); if(!avail.length||avail.includes(k)) selected.add(k); });
    const table=$('scTable');
    table.innerHTML=segBlock('top', secs.top, sizes)+segBlock('pants', secs.pants, sizes);
    buildChips();
    applySectionVisibility();
    applyFilter();
    applyColVisibility('top');
    applyColVisibility('pants');
    renderRec();
    if(panel.__refreshPrompt) panel.__refreshPrompt();
  }
  function applySectionVisibility(){
    const top=scope.querySelector('[data-section="top"]');
    const pants=scope.querySelector('[data-section="pants"]');
    const hasTop=(current._secs.top.rows||[]).length>0;
    const hasPants=(current._secs.pants.rows||[]).length>0;
    if(top) top.style.display=hasTop?'':'none';
    if(pants){
      // 裤子段按 ERP 数据有无显示，不随上面品类选择变化
      const show = hasPants && (segPantsVisible || !hasTop);
      pants.style.display=show?'':'none';
    }
    // 套装两段之间留 20px 间隔；单个可见段（单款裤子/上衣）顶边对齐右侧推荐块，不带上间距
    let firstShown=false;
    [top,pants].forEach(seg=>{
      if(!seg||seg.style.display==='none') return;
      seg.style.marginTop=firstShown?'20px':'0';
      firstShown=true;
    });
    const btn=$('btnPantsSeg');
    if(btn){
      // 套装裤子按钮仅套装（上衣、裤子两段都有数据）显示；单件款不显示
      btn.style.display=(hasTop && hasPants)?'':'none';
      btn.classList.toggle('on', segPantsVisible);
    }
  }
  function buildChips(){
    const box=$('scChips');
    box.innerHTML='';
    (current.sizes||[]).forEach(label=>{
      const key=keyOf(label);
      const b=document.createElement('button');
      b.type='button';
      b.className='seg'+(selected.has(key)?' on':'');
      b.dataset.size=key;
      b.textContent=key.toUpperCase();
      box.appendChild(b);
    });
    let btn=box.querySelector('#btnPantsSeg');
    if(!btn){
      btn=document.createElement('button');
      btn.type='button'; btn.id='btnPantsSeg'; btn.className='seg seg-pants';
      btn.textContent='套装裤子';
      btn.addEventListener('click',()=>{ segPantsVisible=!segPantsVisible; applySectionVisibility(); syncVisiblePartsToTags(); });
      box.appendChild(btn);
    }
    let crowd=box.querySelector('#btnCrowd');
    if(!crowd){
      crowd=document.createElement('button');
      crowd.type='button'; crowd.id='btnCrowd'; crowd.className='seg seg-crowd'; crowd.disabled=true;
      box.appendChild(crowd);
    }
    const c=normalizeCrowd(current&&current.product);
    crowd.style.display=c?'':'none';
    crowd.textContent=c;
  }
  function applyFilter(){
    scope.querySelectorAll('#scTable tr[data-size]').forEach(tr=>{
      tr.classList.toggle('hidden', !selected.has(tr.dataset.size));
    });
    scope.querySelectorAll('#scRec tr[data-size]').forEach(tr=>{
      tr.classList.toggle('hidden', !selected.has(tr.dataset.size));
    });
  }
  $('scChips').addEventListener('click',e=>{
    const b=e.target.closest('button[data-size]'); if(!b) return;
    const key=b.dataset.size;
    if(selected.has(key)) selected.delete(key); else selected.add(key);
    b.classList.toggle('on', selected.has(key));
    applyFilter();
  });
  // 点部位列头切换隐藏/显示；隐藏列变灰、导出时排除
  $('scTable').addEventListener('click',e=>{
    const th=e.target.closest('th[data-col]'); if(!th) return;
    const seg=th.closest('[data-section]').dataset.section;
    const col=th.dataset.col;
    const set=hiddenCols[seg];
    if(set.has(col)) set.delete(col); else set.add(col);
    applyColVisibility(seg);
    syncVisiblePartsToTags();
    if(panel.__refreshPrompt) panel.__refreshPrompt();
  });

  function bindPreview(dropId,fileId,phId,imgId){
    const drop=$(dropId),input=$(fileId),ph=$(phId),img=$(imgId);
    function show(file){
      if(!file||file.type.indexOf('image')!==0) return;
      const rd=new FileReader();
      rd.onload=e=>{img.src=e.target.result;img.hidden=false;ph.hidden=true;};
      rd.readAsDataURL(file);
    }
    input.addEventListener('change',()=>show(input.files[0]));
    drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('over');});
    drop.addEventListener('dragleave',()=>drop.classList.remove('over'));
    drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('over');show(e.dataTransfer.files[0]);});
  }
  bindPreview('scImgDrop','scImgFile','scImgPh','scImg');

  // ===== 本地桥取 ERP 尺码表 =====
  const erpStatus=$('erpStatus');
  const erpConn=$('erpConn');

  // 自检数据 / 前台在售尺码 两条跳转链接
  const linkSkcEl=$('linkSkc'), linkShopEl=$('linkShop');
  const btnSkc=$('btnSkcLink'), btnShop=$('btnShopLink');
  let skcUrl='', shopUrl='';
  function setErpLinks(skcId, shopId){
    skcUrl=skcId?('https://erp.gzwfkj.com/productManage/productionDocumentation/skcDocument/detail?id='+skcId+'&status=enabled&from=prd'):'';
    shopUrl=shopId?('https://erp.gzwfkj.com/commodityManage/shopList/shop_details?id='+shopId+'&original=PurchaseOrderCheck'):'';
    linkSkcEl.textContent=skcUrl||'--';
    linkShopEl.textContent=shopUrl||'--';
    btnSkc.disabled=!skcUrl;
    btnShop.disabled=!shopUrl;
  }
  btnSkc.addEventListener('click',()=>{ if(skcUrl) panel.open(skcUrl,'_blank'); });
  btnShop.addEventListener('click',()=>{ if(shopUrl) panel.open(shopUrl,'_blank'); });

  function setConn(state, text){
    erpConn.className='erp-conn '+state;
    erpConn.textContent=text;
  }

  /* ---------- ERP 登录：插件内直连，验证码由用户手填 ---------- */
  let erpCaptchaKey='';
  function erpMsg(text, isErr){
    const el=$('erpLoginMsg');
    if(!el) return;
    el.classList.toggle('err', !!isErr);
    el.textContent=text||'';
  }
  async function reloadErpCaptcha(){
    erpMsg('正在获取验证码…');
    try{
      const cap=await erpApi.captcha();
      if(!cap || !cap.image) throw Error((cap&&cap.error)||'获取验证码失败');
      erpCaptchaKey=cap.key||'';
      $('erpCap').src=cap.image;
      $('erpCode').value='';
      erpMsg('');
    }catch(error){ erpMsg(error.message||String(error), true); }
  }
  async function openErpLogin(reason){
    const box=$('erpLogin');
    if(!box) return;
    box.hidden=false;
    if(reason){ erpMsg(reason, true); }
    try{
      const st=await erpApi.status();
      if(st&&st.username&&!$('erpUser').value) $('erpUser').value=st.username;
    }catch(_){}
    await reloadErpCaptcha();
    $('erpCode').focus();
  }
  async function submitErpLogin(){
    const username=$('erpUser').value.trim();
    const password=$('erpPass').value;
    const captcha=$('erpCode').value.trim();
    if(!username||!password) return erpMsg('请填写 ERP 账号和密码', true);
    if(!captcha) return erpMsg('请填写验证码', true);
    $('btnErpLogin').disabled=true;
    erpMsg('正在登录…');
    try{
      const r=await erpApi.login({username,password,captcha,key:erpCaptchaKey});
      if(!r||!r.ok) throw Error((r&&r.error)||'登录失败');
      $('erpLogin').hidden=true;
      $('erpPass').value='';
      erpStatus.classList.remove('err');
      erpStatus.textContent='已登录 ERP，可填写款号取码。';
      refreshCredStatus();
    }catch(error){
      erpMsg(error.message||String(error), true);
      await reloadErpCaptcha();
    }finally{ $('btnErpLogin').disabled=false; }
  }
  async function saveErpToken(){
    const token=$('erpToken').value.trim();
    if(!token) return erpMsg('请粘贴浏览器里的 access_token', true);
    $('btnErpToken').disabled=true;
    try{
      const r=await erpApi.saveToken({token});
      if(!r||!r.ok) throw Error((r&&r.error)||'保存失败');
      $('erpToken').value='';
      $('erpLogin').hidden=true;
      erpStatus.classList.remove('err');
      erpStatus.textContent='已保存浏览器令牌，可直接取码。';
      refreshCredStatus();
    }catch(error){ erpMsg(error.message||String(error), true); }
    finally{ $('btnErpToken').disabled=false; }
  }

  async function syncErpScan(){
    $('btnErpScanSync').disabled=true;
    erpMsg('正在读取浏览器登录态…');
    try{
      const r=await erpApi.syncScan();
      if(!r||!r.ok) throw Error((r&&r.error)||'没有可用的登录态');
      $('erpLogin').hidden=true;
      erpStatus.classList.remove('err');
      const exp=r.exp?('（有效期至 '+new Date(r.exp).toLocaleDateString('zh-CN')+'）'):'';
      erpStatus.textContent='已同步浏览器登录态'+exp+'，可直接取码。';
      refreshCredStatus();
    }catch(error){
      let text=error.message||String(error);
      if(/3215/.test(text)) text='登录态同步服务未启动：请运行 scripts/zhiying-bridge/register-task.ps1';
      erpMsg(text, true);
    }finally{ $('btnErpScanSync').disabled=false; }
  }

  async function refreshCredStatus(){
    try{
      const st=await erpApi.status();
      if(st&&st.ok&&st.hasToken){
        setConn('ok','● ERP 已登录'+(st.username?(' · '+st.username):'')+' · 取码直连 ERP');
      }else if(st&&st.ok&&st.hasCred){
        setConn('off','○ 已存 ERP 账号，令牌失效 · 点「ERP 登录」');
      }else{
        setConn('off','○ 未登录 ERP · 点「ERP 登录」');
      }
      return st;
    }catch(error){
      setConn('err','● ERP 不可用');
      erpStatus.classList.add('err');
      erpStatus.textContent='ERP 直连失败：'+(error.message||String(error));
      return null;
    }
  }
  async function fetchErp(){
    const spu=$('erpSpu').value.trim();
    if($('btnErpFetch').disabled) return;
    if(!spu){ erpStatus.classList.add('err'); erpStatus.textContent='请输入款号'; return; }
    erpStatus.classList.remove('err');
    erpStatus.textContent='正在从 ERP 取码…';
    setErpLinks(null,null);
    try{
      $('btnErpFetch').disabled=true;
      const data=await erpApi.size(spu);
      if(!data||!data.ok){
        if(data&&data.needLogin) openErpLogin('取码需要 ERP 登录：'+(data.error||''));
        throw Error((data&&data.error)||'取码失败');
      }
      fromErp(data);
      const secs=data.sections||{top:{rows:data.rows||[]},pants:{rows:[]}};
      const topRows=(secs.top&&secs.top.rows)||[];
      const pantsRows=(secs.pants&&secs.pants.rows)||[];
      if(!topRows.length && !pantsRows.length){ erpStatus.classList.add('err'); erpStatus.textContent='未取到尺码数据'; return; }
      const mapRows=rs=>rs.map(r=>({part:r.part, values:r.values}));
      render({
        _erp:true,
        sizes:normSizes(data.sizes), available:data.available, product:data.product,
        sections:{
          top:{label:(secs.top&&secs.top.label)||'上衣 (TOP)', rows:mapRows(topRows)},
          pants:{label:(secs.pants&&secs.pants.label)||'裤子 (PANTS)', rows:mapRows(pantsRows)}
        }
      });
      setErpLinks(data.skc_doc_id, data.shop_id);
      const mainRows=topRows.length?topRows:pantsRows;
      syncVisiblePartsToTags();
      let msg='已取 '+data.model_spu+'：'+mainRows.length+' 个部位、'+data.sizes.length+' 个码';
      if(topRows.length&&pantsRows.length) msg+='；裤子段 '+pantsRows.length+' 个部位';
      if(data.available&&data.available.length) msg+='，在售 '+data.available.length+' 码已勾选';
      if(data.skipped&&data.skipped.length) msg+='，已跳过拉量行 '+data.skipped.length+' 项';
      erpStatus.classList.remove('err');
      erpStatus.textContent=msg+'，请人工核对。';
    }catch(err){
      erpStatus.classList.add('err');
      erpStatus.textContent='取码失败：'+(err.message||String(err));
    }
    finally { $('btnErpFetch').disabled=false; }
  }
  $('btnErpFetch').addEventListener('click',fetchErp);
  $('erpSpu').addEventListener('keydown',e=>{if(e.key==='Enter')fetchErp();});
  $('btnErpCred').onclick=()=>{ erpStatus.textContent=''; openErpLogin(); };
  $('btnErpScanOpen').onclick=async()=>{
    erpMsg('已打开登录页：扫码完成并保持登录后，回来点「② 我已扫码，同步登录态」。');
    const ok=await safeOpenExternal('https://erp.gzwfkj.com/login');
    if(!ok) erpMsg('打开浏览器失败，请手动访问 erp.gzwfkj.com/login', true);
  };
  $('btnErpScanSync').onclick=syncErpScan;
  $('btnErpCapReload').onclick=()=>reloadErpCaptcha();
  $('btnErpLogin').onclick=submitErpLogin;
  $('btnErpToken').onclick=saveErpToken;
  $('erpCode').addEventListener('keydown',e=>{if(e.key==='Enter')submitErpLogin();});
  $('btnErpLoginClose').onclick=()=>{ $('erpLogin').hidden=true; };
  refreshCredStatus();

  scope.getElementById("sets").addEventListener('nounchange',()=>{ if(current) applySectionVisibility(); });
  render(DEFAULT);

  $("excel").innerHTML = `
    <details><summary>从 Excel 粘贴尺码数据</summary>
      <p>首行为表头，首列为尺码。套装的两张表须使用相同尺码顺序。</p>
      <textarea id="excelTop" wrap="off" aria-label="单件或上衣" placeholder="Size,Chest,Length&#10;S,36,25&#10;M,38,26"></textarea>
      <textarea id="excelPants" wrap="off" aria-label="套装裤子" placeholder="套装裤子（选填）&#10;Size,Waist,Inseam"></textarea>
      <div class="tool-row">
        <select id="unit" aria-label="单位"><option value="inch">英寸</option><option value="cm">厘米转英寸</option></select>
        <select id="mode" aria-label="推荐表"><option value="">不推荐</option><option value="men">男装</option>
          <option value="jeansLetter">女牛仔 · 字母码</option><option value="jeansNumeric">女牛仔 · 数字码</option></select>
        <button type="button" class="primary" id="applyExcel">应用表格</button>
      </div>
      <p id="excelStatus" role="status"></p>
    </details>
    <p>点击尺码筛选行，点击表头切换测量部位。灰色列不导出。</p>`;
  $("applyExcel").onclick=()=>{
    try {
      const {top,pants}=parseChart($("excelTop").value,$("excelPants").value,$("unit").value);
      const rows=top.rows.length ? top.rows : pants.rows;
      const convert=table=>({rows:table.heads.slice(1).map((part,i)=>({part,values:table.rows.map(row=>row[i+1])}))});
      const mode=$("mode").value;
      if(mode && rows.length>recommendations[mode].ht.length) throw Error("尺码数超过推荐表档数，请关闭推荐");
      setRecMode("auto");
      render({manual:true,mode,sizes:rows.map(row=>row[0]),sections:{top:convert(top),pants:convert(pants)}});
      setErpLinks(null,null);
      erpStatus.textContent="";
      syncVisiblePartsToTags();
      $("excelStatus").textContent="已应用 "+rows.length+" 个尺码";
    } catch(error) { $("excelStatus").textContent=error.message; }
  };

  return function readChart() {
    if(current===DEFAULT) throw Error("请先从 ERP 取码或应用 Excel 表格");
    if(!selected.size) throw Error("请至少选中一个尺码");
    function read(key){
      const block=scope.querySelector('[data-section="'+key+'"]');
      if(block.style.display==="none") return {heads:[],rows:[]};
      const heads=[...block.querySelectorAll("th:not(.col-off)")].map(cell=>cell.textContent);
      if(heads.length<2) throw Error("请为每个表格至少保留一个部位");
      const rows=[...block.querySelectorAll("tr[data-size]:not(.hidden)")].map(row=>
        [...row.querySelectorAll("td:not(.col-off)")].map(cell=>cell.textContent));
      if(!rows.length || rows.some(row=>row.slice(1).every(val=>val==="--"))) throw Error("已选尺码缺少测量值，请核对");
      return {heads,rows};
    }
    const sections={top:read("top"),pants:read("pants")};
    const {catType,crowd}=$("erpSpu").dataset;
    const rec=recSetOf(catType,crowd);
    const positions=current.sizes.map((size,i)=>selected.has(keyOf(size)) ? i : -1).filter(i=>i>=0);
    if(rec && positions.some(i=>i>=rec.ht.length)) throw Error("所选尺码超出推荐表档数，请隐藏推荐");
    const recommendation=rec && {ht:positions.map(i=>rec.ht[i]),wt:positions.map(i=>rec.wt[i])};
    return {sections,recommendation};
  };
}
