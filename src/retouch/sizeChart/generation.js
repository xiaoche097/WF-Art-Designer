import reference from "./reference.png";
import { classifyGarment } from "../clothMask.js";
import { photoshop } from "../../bridge/uxpBridge.js";
import { GEN_RESULT_SETTINGS_CHANGED, readGenResultSettings } from "../../utils/sharedInteractionSettings.js";

export function mountGeneration(scope,panel,fetch){
  const $ = id => scope.getElementById(id);
  const sets = [];
  const shared = { models: [], model: null, wallet: null, pickSrc: null };
  // 图二（② 底图）默认参考图，页面打开即带入；可在框内重新上传替换
  const defaultRef2 = new Image();
  defaultRef2.src=reference;
  // 测量部位标签：选中项自动填入提示词括号；label 须与 ERP 表格英文部位一致用于匹配
  const TAGS=[
    {key:'LENGTH', label:'Length'},
    {key:'BUST',   label:'Bust'},
    {key:'WAIST',  label:'Waist'},
    {key:'HEM',    label:'Hem'},
    {key:'SHOULDER',label:'Shoulder'},
    {key:'SLEEVE', label:'Sleeve'},
    {key:'BICEP',  label:'Bicep'},
    {key:'CUFF',   label:'Cuff'},
    {key:'ARMHOLE',label:'Armhole'},
    {key:'NECKW',  label:'Neck width'},
    {key:'NECK',   label:'Neck'},
    {key:'HIPS',   label:'Hips'},
    {key:'THIGH',  label:'Thigh'},
    {key:'LEGOPEN',label:'Leg Opening'},
    {key:'FRISE',  label:'Front Rise'},
    {key:'INSEAM', label:'Inseam Length'},
    {key:'BACKLEN',label:'Back Length'}
  ];
  // 商品类型：单选，填入提示词「图一的___」
  const NOUNS=['上衣','套装','裙子','裤子','外套'];
  const PROMPT_PRE='参考图2。帮我将图一的';
  const PROMPT_SUF='生成的线稿图并标注好，字体要大一点，字号大小为20。不要有任何图案。';
  // 各品类默认勾选的部位（套装单独一套，提示词里分上装/下装两段）
  const NOUN_TAGS={
    '套装':['Length','Bust','Waist','Hem','Shoulder','Sleeve','Cuff']
  };
  // 通用默认部位：切到没有单独配置的品类时回到这一组
  const BASE_TAGS=['Length','Bust','Waist','Hem'];

  // 第 1 套提示词自动同步到其余套
  function broadcastPrompt(){
    if(sets.length<2) return;
    const v=sets[0].el('prompt').value;
    sets.slice(1).forEach(s=>{ s.el('prompt').value=v; });
  }
  // 第 1 套模型 + 参数配置自动同步到其余套
  function broadcastModel(){
    if(sets.length<2) return;
    const src=sets[0];
    const modelId=src.el('selModel').value;
    const pv=Object.assign({},src.st.paramValues);
    sets.slice(1).forEach(s=>{
      s.st.paramValues=Object.assign({},pv);
      s.el('selModel').value=modelId;
      s.refreshParams();
    });
  }

  /* ---------- 生成服务：织影 3210（LibTV 3220 已下线） ---------- */
  const SVCS={
    zp:{name:'织影', port:3210, api:'/__zp'}
  };
  let svc='zp';
  function svcConf(){ return SVCS[svc]; }
  function apiPath(p){ return svcConf().api+p; }

  function origin(){ return "http://127.0.0.1:"+svcConf().port; }
  function setSvc(name){
    if(!SVCS[name]) return;
    if(sets.some(s=>s.st.jobId || s.st.submitting)) return setStatus("请等待生成完成再切换服务","warn");
    $("loginRow").hidden=true;
    svc=name;
    scope.querySelectorAll('.svc-seg').forEach(b=>b.classList.toggle('on', b.dataset.svc===name));
    $('svcHint').textContent='模型来自 织影桥 3210';
    shared.models=[];
    sets.forEach(s=>populateModelSelect(s));
    ping();
  }
  function buildSvcSeg(){
    const mount=sets[0]&&sets[0].el('svcSegMount'); if(!mount||mount.childElementCount) return;
    [['zp','织影 · 3210']].forEach(([k,label])=>{
      const b=document.createElement('button');
      b.type='button'; b.className='seg svc-seg'+(svc===k?' on':''); b.dataset.svc=k; b.textContent=label;
      b.addEventListener('click',()=>setSvc(k));
      mount.appendChild(b);
    });
  }
  $('svcHint').textContent='模型来自 织影桥 3210';

  function setStatus(msg,type){ const s=$('status'); s.textContent=msg; s.className='status '+(type||''); }
  function setMaskStatus(el,msg,type){ const s=el('maskStatus'); s.textContent=msg; s.className='status '+(type||''); }

  /* ---------- 通用请求 ---------- */
  async function api(method, path, body, timeout){
    const opt={method, headers:{}};
    if(body){ opt.headers['Content-Type']='application/json'; opt.body=JSON.stringify(body); }
    const ctrl=new AbortController();
    const t=setTimeout(()=>ctrl.abort(), timeout||15000);
    opt.signal=ctrl.signal;
    try{
      const r=await fetch(origin()+path, opt);
      const j=await r.json();
      if(r.status>=400) throw new Error((j&&j.error)||('HTTP '+r.status));
      return j;
    }finally{ clearTimeout(t); }
  }

  function imgSrc(im){ if(im.src) return im.src; if(im.toDataURL) return im.toDataURL('image/jpeg',0.92); return ''; }
  function loadImageFromFile(file, cb){
    const reader=new FileReader();
    const im=new Image();
    im.onload=()=>cb(im);
    im.onerror=()=>{ setStatus('图片加载失败','err'); };
    reader.onerror=im.onerror; reader.onload=()=>{ im.src=reader.result; }; reader.readAsDataURL(file);
  }

  /* ================= 一套工作框 ================= */
  function createSet(baseImg, baseFile, idx){
    const tpl=scope.getElementById('tplSet').content.cloneNode(true);
    const root=tpl.querySelector('.grid');
    const block=document.createElement('div'); block.className='set-block';
    const head=document.createElement('div'); head.className='set-head'; head.innerHTML='工作框 <span class="set-tag">#'+(idx+1)+'</span>';
    block.appendChild(head); block.appendChild(root);
    const delBtn=document.createElement('button');
    delBtn.type='button'; delBtn.className='set-add set-del'; delBtn.title='删除这个工作框'; delBtn.textContent='−';
    delBtn.addEventListener('click',()=>removeSet(block));
    (root.querySelector('.card')||block).appendChild(delBtn);
    $('sets').appendChild(block);

    const el=r=>root.querySelector('[data-ref="'+r+'"]');
    const st={
      baseImg, origBaseImg:baseImg, baseFile: baseFile||(baseImg?('底图'+(idx+1)):null),
      ref2Img:defaultRef2, ref2File:'默认参考图', viewR2:false,
      /* 多图模式：refs=[{img,file}]，第 0 张就是底图（套装可拆成上衣/裤子分别给图） */
      multi:false, refs:[], refSlotCount:4,
      jobId:null, pollTimer:null, paramValues:{}, model:null,
      tagSel:{LENGTH:true,BUST:true,WAIST:true,HEM:true,SHOULDER:false},
      tagTouched:false,
      noun:'裙子'
    };
    const MAX_REFS=9;

    // 底图预览（未载入底图时留空，等用户在本框拖入）
    /* 当前大框显示 / 上传哪张图：false=① 底图，true=② 底图（图二） */
    function renderActive(){
      const multi=st.multi;
      el('tabsRow').style.display=multi?'none':'flex';
      el('bigdz').style.display=multi?'none':'';
      el('refGrid').hidden=!multi;
      el('prevBase').style.display=(!multi&&st.viewR2?!!st.ref2Img:!multi&&!!st.baseImg)?'block':'none';
      el('bigdz').style.display=(!multi&&((st.viewR2&&st.ref2Img)||(!st.viewR2&&st.baseImg)))?'none':'';
      el('modeSingle').classList.toggle('on',!multi);
      el('modeMulti').classList.toggle('on',multi);
      if(multi){ renderRefGrid(); }
      const img=st.viewR2?st.ref2Img:st.baseImg;
      const file=st.viewR2?st.ref2File:st.baseFile;
      if(!multi){
        if(img){
          el('imgBase').src=imgSrc(img);
          el('metaBase').textContent=(file?file+' · ':'')+img.width+' × '+img.height;
        }else{
          el('metaBase').textContent='';
        }
      }else{
        const first=st.refs[0];
        el('metaBase').textContent=first?(first.file+' · '+first.img.width+' × '+first.img.height+' · 共 '+st.refs.length+' 张'):'';
      }
      el('tabBase').classList.toggle('on',!st.viewR2);
      el('tabR2').classList.toggle('on',st.viewR2);
    }

    /* 多图模式：图一（大格=底图）+ 图二…图N + 添加参考图 */
    function renderRefGrid(){
      const grid=el('refGrid'); if(!grid) return;
      grid.innerHTML='';
      const slots=Math.max(4,Math.min(MAX_REFS,st.refSlotCount));
      for(let i=0;i<slots;i++){
        const ref=st.refs[i];
        const slot=document.createElement('div');
        slot.className='ref-slot'+(i===0?' wide':'');
        slot.innerHTML='<span class="slot-tag">图'+['一','二','三','四','五','六','七','八','九'][i]+(i===0?' · 底图':'')+'</span>';
        if(ref){
          const im=document.createElement('img'); im.src=imgSrc(ref.img); im.alt='参考图'+(i+1);
          slot.appendChild(im);
          const del=document.createElement('button');
          del.type='button'; del.className='slot-del'; del.textContent='×'; del.title='移除这张图';
          del.addEventListener('click',e=>{ e.stopPropagation(); removeRef(i); });
          slot.appendChild(del);
        }else{
          const hint=document.createElement('span');
          hint.className='slot-hint';
          hint.innerHTML='＋ 点击捕获图像<br>或拖入图片';
          slot.appendChild(hint);
        }
        slot.addEventListener('click',()=>pickRefInto(i));
        ['dragover','dragenter'].forEach(ev=>slot.addEventListener(ev,e=>{ e.preventDefault(); slot.classList.add('over'); }));
        ['dragleave','dragend'].forEach(ev=>slot.addEventListener(ev,()=>slot.classList.remove('over')));
        slot.addEventListener('drop',e=>{
          e.preventDefault(); slot.classList.remove('over');
          const files=Array.from((e.dataTransfer&&e.dataTransfer.files)||[]);
          if(!files.length) return;
          files.forEach((f,k)=>loadRefInto(i+k,f));
        });
        grid.appendChild(slot);
      }
      const add=document.createElement('button');
      add.type='button'; add.className='ref-add';
      add.textContent=st.refSlotCount>=MAX_REFS?'已达上限 '+MAX_REFS+' 张':'＋ 添加参考图';
      add.disabled=st.refSlotCount>=MAX_REFS;
      add.addEventListener('click',()=>{ st.refSlotCount=Math.min(MAX_REFS,st.refSlotCount+1); renderRefGrid(); });
      grid.appendChild(add);
    }
    let refPickerIndex=0;
    const refPicker=document.createElement('input');
    refPicker.type='file'; refPicker.accept='image/*'; refPicker.multiple=true; refPicker.style.display='none';
    root.appendChild(refPicker);
    function pickRefInto(i){ refPickerIndex=i; refPicker.click(); }
    refPicker.addEventListener('change',e=>{
      const list=Array.from(e.target.files||[]);
      refPicker.value='';
      list.forEach((f,k)=>loadRefInto(refPickerIndex+k,f));
    });
    function loadRefInto(i,file){
      if(!file) return;
      if(st.jobId||st.submitting) return setMaskStatus(el,'请等待生成完成再换图','warn');
      loadImageFromFile(file,im=>{
        while(st.refs.length<i) st.refs.push(null);
        st.refs[i]={img:im,file:file.name};
        st.refSlotCount=Math.min(MAX_REFS,Math.max(st.refSlotCount,i+2));
        if(i===0){ st.baseImg=im; st.origBaseImg=im; st.baseFile=file.name; classifyBase(); }
        renderActive();
        setStatus('工作框 #'+(idx+1)+' 参考图 '+st.refs.filter(Boolean).length+' 张','ok');
      });
    }
    function removeRef(i){
      st.refs.splice(i,1);
      const first=st.refs[0];
      if(i===0){ st.baseImg=first?first.img:null; st.origBaseImg=st.baseImg; st.baseFile=first?first.file:null; }
      renderActive();
      if(st.refs.filter(Boolean).length===0) setMaskStatus(el,'');
    }
    function setMulti(on){
      st.multi=!!on;
      if(st.multi&&st.refs.filter(Boolean).length===0&&st.baseImg){
        /* 切到多图时把已有底图放进图一，避免重复上传 */
        st.refs=[{img:st.baseImg,file:st.baseFile||'底图'}];
        st.refSlotCount=Math.max(4,st.refSlotCount);
      }
      renderActive();
    }

    /* 商品类型：单选，选中项填入提示词「图一的___」 */
    function setNoun(n){
      st.noun=n;
      // 该品类有自己的默认部位且用户没手动改过勾选时，套用默认部位
      if(!st.tagTouched){
        const want=NOUN_TAGS[n]||BASE_TAGS;
        TAGS.forEach(t=>{ st.tagSel[t.key]=want.includes(t.label); });
        buildTags();
      }
      const row=el('nounRow');
      Array.from(row.children).forEach(c=>c.classList.toggle('on',c.textContent===n));
      updatePrompt();
      $('sets').dispatchEvent(new CustomEvent('nounchange'));
    }
    function buildNouns(){
      const row=el('nounRow'); row.innerHTML='';
      NOUNS.forEach(n=>{
        const b=document.createElement('button');
        b.type='button'; b.className='chip'+(st.noun===n?' on':'');
        b.textContent=n;
        b.addEventListener('click',()=>setNoun(n));
        row.appendChild(b);
      });
    }

    /* 本地离线分类：用安装包内置的 SCHP 分割模型识别底图品类并自动选中（不依赖本机 3212） */
    async function classifyBase(){
      if(!st.baseImg) return;
      const original=st.baseImg, previous=st.noun;
      try{
        const canvas=document.createElement('canvas');
        canvas.width=st.baseImg.width; canvas.height=st.baseImg.height;
        const context=canvas.getContext('2d');
        context.drawImage(st.baseImg,0,0);
        const frame={
          width:canvas.width, height:canvas.height,
          pixels:context.getImageData(0,0,canvas.width,canvas.height).data
        };
        const result=await classifyGarment(frame);
        if(st.baseImg!==original || st.noun!==previous) return; // 期间已手动改品类：不覆盖
        if(!result){ setStatus('款式图衣物占比过低，请手动选品类','warn'); return; }
        setNoun(result.category);
      }catch(e){ setStatus('自动品类识别失败，请手动选品类','warn'); }
    }

    /* 取某一段表格里当前实际显示（未被置灰/隐藏）的部位名，按表头顺序、去重；数据来自 8090 页面 DOM */
    function segVisibleParts(key){
      const t=scope.querySelector('[data-section="'+key+'"] table.sc');
      if(!t) return [];
      const out=[];
      t.querySelectorAll('thead th[data-col]').forEach(th=>{
        if(th.classList.contains('col-off')) return;
        const lab=String(th.dataset.col||'').trim();
        if(lab&&!out.includes(lab)) out.push(lab);
      });
      return out;
    }

    /* 测量部位标签：选中=蓝色高亮，未选=灰色，选中项自动填入提示词括号 */
    function composePrompt(){
      const labels=TAGS.filter(t=>st.tagSel[t.key]).map(t=>t.label);
      // 套装：提示词分「上装显示的围度」「下装显示的围度」两段，各段按表格实际显示的部位走
      if(st.noun==='套装'){
        const def=NOUN_TAGS['套装'];
        const t=segVisibleParts('top'), p=segVisibleParts('pants');
        const tl=t.length?t:def, pl=p.length?p:def;
        return PROMPT_PRE+'{'+st.noun+'}'+PROMPT_SUF+'上装显示的围度为（'+tl.join('、')+'）。下装显示的围度为（'+pl.join('、')+'）。';
      }
      return PROMPT_PRE+'{'+st.noun+'}'+PROMPT_SUF+'（'+labels.join('、')+'）';
    }
    function updatePrompt(){
      el('prompt').value=composePrompt();
      broadcastPrompt();
    }
    function buildTags(){
      const row=el('tagRow'); row.innerHTML='';
      TAGS.forEach(t=>{
        const b=document.createElement('button');
        b.type='button'; b.className='chip'+(st.tagSel[t.key]?' on':'');
        b.textContent=t.key;
        b.addEventListener('click',()=>{
          st.tagSel[t.key]=!st.tagSel[t.key];
          st.tagTouched=true;
          b.classList.toggle('on',st.tagSel[t.key]);
          updatePrompt();
        });
        row.appendChild(b);
      });
    }

    /* 按 ERP 表格英文部位自动勾选对应标签；匹配不上的标签取消选中 */
    function syncTags(parts){
      const wanted=(parts||[]).map(p=>String(p||'').trim().toLowerCase());
      TAGS.forEach(t=>{ st.tagSel[t.key]=wanted.includes(t.label.toLowerCase()); });
      st.tagTouched=true;
      buildTags();
      updatePrompt();
    }

    function applyNewBase(img,name){
      st.baseImg=img; st.origBaseImg=img; st.baseFile=name;
      clearInterval(st.pollTimer); st.jobId=null;
      st.results=[]; st.pickSrc=null;
      el('result').classList.remove('show');
      el('resGrid').innerHTML='';
      const rm=el('resMain'); if(rm) rm.removeAttribute('src');
      setResStatus('');
      setMaskStatus(el,'');
      renderActive();
      classifyBase();
      setStatus('工作框 #'+(idx+1)+' 已换图：'+name,'ok');
    }
    function applyR2(img,name){
      st.ref2Img=img; st.ref2File=name;
      renderActive();
    }
    function handleSetFile(file){
      if(!file) return;
      if(st.jobId||st.submitting) return setMaskStatus(el,'请等待生成完成再换图','warn');
      loadImageFromFile(file,im=>{ st.viewR2?applyR2(im,file.name):applyNewBase(im,file.name); });
    }

    el('prevBase').onclick=()=>el('fileIn2').click();
    el('tabBase').addEventListener('click',()=>{ st.viewR2=false; renderActive(); });
    el('tabR2').addEventListener('click',()=>{ st.viewR2=true; renderActive(); });
    el('modeSingle').addEventListener('click',()=>setMulti(false));
    el('modeMulti').addEventListener('click',()=>setMulti(true));

    /* 大上传窗口：当前选中哪张图就传哪张；拖到预览图上也能直接替换 */
    const bigdz=el('bigdz'), fileIn2=el('fileIn2'), baseCard=el('baseCard');
    fileIn2.addEventListener('change',e=>{ const f=e.target.files[0]; if(f) handleSetFile(f); fileIn2.value=''; });
    ['dragover','dragenter'].forEach(ev=>baseCard.addEventListener(ev,e=>{ e.preventDefault(); e.dataTransfer.dropEffect='copy'; baseCard.classList.add('over'); }));
    baseCard.addEventListener('dragleave',e=>{ if(!baseCard.contains(e.relatedTarget)) baseCard.classList.remove('over'); });
    baseCard.addEventListener('drop',e=>{
      e.preventDefault(); baseCard.classList.remove('over');
      const files=Array.from((e.dataTransfer&&e.dataTransfer.files)||[]);
      if(!files.length) return;
      handleSetFile(files[0]);
      if(files.length>1){
        /* 多张一次拖进来：其余按参考格顺序补位（套装拆分常用） */
        if(!st.multi) setMulti(true);
        files.slice(1).forEach(f=>{
          let slot=-1;
          for(let i=1;i<Math.max(4,st.refSlotCount);i++){ if(!st.refs[i]){ slot=i; break; } }
          if(slot<0) slot=st.refs.filter(Boolean).length;
          if(slot>=0&&slot<MAX_REFS) loadRefInto(slot,f);
        });
      }
    });

    renderActive();
    buildNouns(); buildTags();
    updatePrompt();
    if(!defaultRef2.complete) defaultRef2.addEventListener('load',renderActive,{once:true});

    /* ----- 参数渲染 ----- */
    const PARAM_LABEL={batchSize:'生成数量',aspectRatio:'宽高比',resolution:'分辨率',thinkingLevel:'思考强度',searchMode:'Google 搜索',imageTool:'图片工具',background:'背景',size:'尺寸',quality:'画质'};
    const DEFAULT_PICK={aspectRatio:'2:3',resolution:'2K',batchSize:'4',thinkingLevel:'high',searchMode:'off',imageTool:'generate',background:'auto'};
    function renderParams(){
      const sel=el('selModel');
      const m=shared.models.find(x=>x.id===sel.value);
      st.model=m;
      const preset=st.paramValues||{};
      const row=el('paramRow'); row.innerHTML=''; st.paramValues={}; st.paramFields={};
      sel.disabled=!m;
      el('paramNotice').textContent=svc==='zp' && m ? '旧版织影桥可能只采用思考强度、搜索和图片工具的默认值。' : '';
      el('btnGenMask').disabled=el('btnRegenOne').disabled=!m;
      if(!m){
        sel.add(new Option('等待本机服务提供模型',''));
        if(svc==='zp') for(const key of Object.keys(DEFAULT_PICK)){
          const item=document.createElement('label');
          item.className='pitem';
          item.textContent=PARAM_LABEL[key];
          const field=document.createElement('select');
          field.disabled=true;
          field.add(new Option('待连接',''));
          item.appendChild(field);
          row.appendChild(item);
        }
        return;
      }
      if(!Array.isArray(m.params)) return;
      m.params.forEach(p=>{
        let opts=(p.options&&p.options.length)?p.options:null;
        if(p.id==='batchSize' && !opts){
          const maxN=Math.min(6,Number(p.max)||4);
          opts=[]; for(let i=1;i<=maxN;i++) opts.push({label:i+' 张',value:String(i)});
        }
        if(!opts||!opts.length) return;
        st.paramFields[p.id]=p.field||p.id;
        const label=p.label||p.displayName||PARAM_LABEL[p.id]||p.id;
        const wrap=document.createElement('div'); wrap.className='pitem';
        const lab=document.createElement('label'); lab.textContent=label; wrap.appendChild(lab);
        const ctrl=document.createElement('select'); ctrl.setAttribute('aria-label',label); ctrl.dataset.param=p.id;
        opts.forEach(o=>{
          const val=(o&&typeof o==='object')?(o.value??o.label):o;
          const lbl=(o&&typeof o==='object')?(o.label??o.value):o;
          if(val===undefined||val===null||val==='') return;
          const op=document.createElement('option'); op.value=val; op.textContent=lbl; ctrl.appendChild(op);
        });
        if(!ctrl.options.length) return;
        let def=(p.defaultValue!==undefined&&p.defaultValue!==null&&p.defaultValue!=='')?String(p.defaultValue):(ctrl.options[0]?ctrl.options[0].value:'');
        if(preset[p.id]!==undefined&&preset[p.id]!==null&&preset[p.id]!=='') def=String(preset[p.id]);
        const want=DEFAULT_PICK[p.id];
        if(want && preset[p.id]===undefined){
          const hit=[...ctrl.options].find(o=>o.value.toLowerCase()===String(want).toLowerCase());
          if(hit) def=hit.value;
        }
        if(def && [...ctrl.options].some(o=>o.value===def)) ctrl.value=def;
        ctrl.addEventListener('change',()=>{ st.paramValues[p.id]=ctrl.value; broadcastModel(); });
        st.paramValues[p.id]=ctrl.value;
        wrap.appendChild(ctrl); row.appendChild(wrap);
      });
    }

    /* ----- 蒙版：AI 生成 ----- */
    function imageDataUrl(im){
      const c=document.createElement('canvas'); c.width=im.width; c.height=im.height;
      c.getContext('2d').drawImage(im,0,0);
      return c.toDataURL('image/jpeg',0.92);
    }
    function baseDataUrl(){ return imageDataUrl(st.baseImg); }
    function ref2DataUrl(){ return st.ref2Img?imageDataUrl(st.ref2Img):null; }
    async function uploadRef(im){
      const j=await api('POST',apiPath('/refupload'),{b64:imageDataUrl(im),type:'image/jpeg'},60000);
      if(!j.ok||!j.file) throw new Error((j&&j.error)||'参考图上传失败');
      return j.file;
    }

    async function runGenerate(){
      if(!st.baseImg){ setMaskStatus(el,'请先载入底图','err'); return; }
      if(st.ref2Img && !st.ref2Img.naturalWidth) return setMaskStatus(el,'第二张底图未加载，请重新选择','err');
      if(!st.model) return setMaskStatus(el,"请连接服务并选择模型","err");
      if(st.submitting || st.jobId){ setMaskStatus(el,'上一次还在生成中…','warn'); return; }
      const prompt=el('prompt').value.trim();
      if(!prompt){ setMaskStatus(el,'先写提示词','err'); return; }
      setMaskStatus(el,svc==='ll'?'提交到 LibTV…':'上传底图参考…','');
      try{
        st.submitting=true;
        const pv=st.paramValues||{};
        const fields=st.paramFields||{};
        const modelId=el('selModel').value;
        let j;
        if(svc==='ll'){
          const body={
            prompt, modelId,
            batchSize:Number(pv.batchSize)||1,
            aspectRatio:pv.aspectRatio||'',
            resolution:pv.resolution||'',
            resField:fields.resolution||'quality',
            background:pv.background||'',
            params:Object.fromEntries(Object.entries(pv).map(([key,value])=>[fields[key]||key,value])),
            images:[baseDataUrl(), ...(ref2DataUrl()?[ref2DataUrl()]:[])]
          };
          const handled={batchSize:1,aspectRatio:1,resolution:1,background:1};
          const extra=[];
          Object.keys(pv).forEach(k=>{
            if(handled[k]||pv[k]===undefined||pv[k]==='') return;
            extra.push({field:fields[k]||k, value:pv[k]});
          });
          if(extra.length) body.extra=extra;
          j=await api('POST',apiPath('/gen'),body,120000);
        }else{
          /* 单图：底图 + 可选线稿参考；多图：图一…图N 全量上传（套装拆分用） */
          const order=st.multi
            ? st.refs.filter(Boolean).map(r=>r.img)
            : [st.baseImg, ...(st.ref2Img?[st.ref2Img]:[])];
          const files=[];
          for(const im of order){ if(im) files.push(await uploadRef(im)); }
          if(!files.length) throw new Error('请先载入底图');
          const body={
            prompt, modelId,
            batchSize:Number(pv.batchSize)||1,
            aspectRatio:pv.aspectRatio||'',
            resolution:pv.resolution||pv.size||pv.imageSize||pv.quality||'',
            size:pv.size||'',
            background:pv.background||'',
            quality:pv.quality||'',
            ...Object.fromEntries(Object.entries(pv).filter(([key])=>!['batchSize','aspectRatio','resolution','size','background','quality','prompt','files','modelId'].includes(key))),
            files
          };
          j=await api('POST',apiPath('/gen'),body,60000);
        }
        if(!j.ok||!j.id) throw new Error((j&&j.error)||'提交失败');
        st.failures=0; st.jobId=j.id;
        setMaskStatus(el,'已提交，等待出图…','');
        startPoll();
      }catch(e){ st.jobId=null; setMaskStatus(el,'生成失败：'+e.message,'err'); }finally{ st.submitting=false; }
    }
    // 任一工作框的「AI 生成蒙版」按钮 = 同时运行全部套
    el('btnGenMask').addEventListener('click',()=>{
      sets.forEach(s=>s.runGenerate());

    });

    /* 单独重生成：只跑这一套，其它工作框的缩略图、已选蒙版一律不动 */
    el('btnRegenOne').addEventListener('click',async()=>{
      if(st.jobId){ setMaskStatus(el,'这一套还在生成中，等它回来再点','warn'); return; }
      setMaskStatus(el,'单独重生成：提交中…','');
      await runGenerate();
      if(st.jobId) setStatus(`已单独提交 工作框 #${idx+1} 的生成任务，其它套不受影响`,'ok');
    });

    function startPoll(){
      clearInterval(st.pollTimer);
      st.pollTimer=setInterval(pollOnce,2000);
      pollOnce();
    }
    async function pollOnce(){
      if(!st.jobId || st.polling) return;
      st.polling=true;
      const job=st.jobId;
      try{
        const j=await api('GET',apiPath('/gen?id=')+encodeURIComponent(st.jobId),null,12000);
        if(st.jobId!==job) return;
        if(j.id && j.id!==job) throw Error("任务编号不匹配");
        if(!j.ok) throw Error(j.error||'查询失败');
        st.failures=0;
        if(j.status==='done'){
          clearInterval(st.pollTimer); st.jobId=null;
          let imgs=j.images||[];
          if(svc==='ll'){ imgs=await localizeLlImages(imgs); refreshWallet(); }
          renderThumbs(imgs);
          setMaskStatus(el,imgs.length?('完成 · '+imgs.length+' 张，点选一张'):'没有结果', imgs.length?'ok':'warn');
        }else if(j.status==='failed'){
          clearInterval(st.pollTimer); st.jobId=null;
          setMaskStatus(el,'失败：'+(j.error||''),'err');
        }else{
          setMaskStatus(el,(j.message||'生成中…')+(j.progress?(' '+j.progress+'%'):''),'');
        }
      }catch(e){ st.failures=(st.failures||0)+1; if(st.failures>=5){ clearInterval(st.pollTimer); st.jobId=null; setMaskStatus(el,'已停止查询，请在服务端核实任务：'+e.message,'err'); } }finally{ st.polling=false; }
    }

    const hostFix = url => url;
    async function localizeLlImages(imgs){
      const out=[];
      for(const im of imgs){
        const url=typeof im==='string'?im:(im&&im.url)||'';
        if(!url){ out.push(im); continue; }
        const obj=typeof im==='string'?{url}:Object.assign({},im);
        if(obj.local){ obj.local=hostFix(obj.local); out.push(obj); continue; }
        try{
          const g=await api('POST',apiPath('/graburl'),{url},60000);
          if(g&&g.ok&&g.local) obj.local=hostFix(g.local);
        }catch(e){ /* 取不回来就退回 CDN 地址 */ }
        out.push(obj);
      }
      return out;
    }

    function srcOf(im){ return typeof im==='string'?im:((im&&(im.local||im.url||im.thumb))||''); }

    /* 生成结果一图一键置入：本机路径 / file:// / http(s) 都交给宿主读字节再贴入文档 */
    function setResStatus(msg,type){ const s=el('resStatus'); if(!s) return; s.textContent=msg||''; s.className='status '+(type||''); }
    async function placeCurrentResult(){
      const cfg=readGenResultSettings();
      const src=st.pickSrc||(el('resMain')&&el('resMain').src);
      if(!src) return setResStatus('先选一张结果图','warn');
      if(!cfg.placePs) return setResStatus('已在「交互 → 生成结果」里关闭置入 PS','warn');
      if(!(scope.host&&scope.host.isConnected)) return setResStatus('置入 PS 只在 Photoshop 插件面板里可用','warn');
      setResStatus('置入中…','');
      try{
        el('btnResPlace').disabled=true;
        const r=await photoshop.commands.placeImageFromSource({src,placeOpts:{}});
        if(!r||!r.ok) throw Error('Photoshop 未确认置入');
        setResStatus(r.maskWarning?('已置入（提示：'+r.maskWarning+'）'):'已置入 Photoshop','ok');
      }catch(e){ setResStatus('置入失败：'+(e&&e.message||e),'err'); }
      finally{ const b=el('btnResPlace'); if(b) b.disabled=false; }
    }

    function applyResultVisibility(){
      const cfg=readGenResultSettings();
      const box=el('resGrid'), card=el('result'), place=el('btnResPlace'), zoom=el('btnResZoom');
      if(place) place.hidden=!cfg.placePs;
      if(zoom) zoom.hidden=false;
      if(!cfg.showResult){
        if(card) card.classList.remove('show');
        if(box){ box.hidden=true; }
        return;
      }
      if(box) box.hidden=false;
      if(card&&st.results&&st.results.length) card.classList.add('show');
    }

    function renderThumbs(imgs){
      const box=el('resGrid'); box.innerHTML='';
      const main=el('resMain'), mainBox=el('resMainBox'), meta=el('resMeta');
      st.results=(imgs||[]).slice();
      applyResultVisibility();
      const cfg=readGenResultSettings();
      if(!cfg.showResult) return;
      st.results.forEach((im,idx)=>{
        const t=document.createElement('button');
        t.className='thumb'; t.type='button';
        t.title='第 '+(idx+1)+' 张 · 点击查看'+(cfg.clickZoom?'（直接放大）':'');
        const pic=document.createElement('img');
        pic.crossOrigin='anonymous';
        pic.src=srcOf(im);
        pic.onerror=()=>{ t.classList.add('fail'); };
        t.appendChild(pic);
        const pick=(zoom)=>{
          const src=srcOf(im);
          st.pickSrc=src; shared.pickSrc=src;
          if(main){ main.src=src; }
          const gImg=scope.getElementById('scImg'), gPh=scope.getElementById('scImgPh'), gDrop=scope.getElementById('scImgDrop');
          if(gImg){
            gImg.src=src; gImg.hidden=false;
            if(gPh) gPh.hidden=true;
            const ico=gDrop&&gDrop.querySelector('.ico'); if(ico) ico.hidden=true;
          }
          box.querySelectorAll('.thumb').forEach(x=>x.classList.toggle('on',x===t));
          el('result').classList.add('show');
          if(meta) meta.textContent=(idx+1)+' / '+st.results.length;
          if(zoom&&readGenResultSettings().clickZoom&&panel.__openLightbox) panel.__openLightbox(src);
        };
        t.onclick=()=>pick(true);
        t.ondblclick=()=>{ if(panel.__openLightbox) panel.__openLightbox(srcOf(im)); };
        box.appendChild(t);
      });
      if(mainBox){
        mainBox.ondblclick=()=>{ if(main&&main.src&&panel.__openLightbox) panel.__openLightbox(main.src); };
      }
      if(st.results.length){
        const first=box.querySelector('.thumb'); if(first) first.click();
      }
    }

    const setObj={st,el,root,block,refreshParams:renderParams,runGenerate,syncTags,updatePrompt,
      applyResultVisibility,
      /* 粘贴 / 拖拽进来的一张图：优先补底图，其次补参考格 */
      importFile(file){
        if(!file) return;
        if(st.jobId||st.submitting) return setMaskStatus(el,'请等待生成完成再换图','warn');
        if(st.multi){
          let slot=-1;
          for(let i=0;i<Math.max(4,st.refSlotCount);i++){ if(!st.refs[i]){ slot=i; break; } }
          if(slot>=0) return loadRefInto(slot,file);
        }
        loadImageFromFile(file,im=>{ st.viewR2=false; applyNewBase(im,file.name); });
      },
      hasEmptyBase(){ return !st.baseImg; },
      hasEmptyRefSlot(){ return st.multi && st.refs.filter(Boolean).length<Math.max(4,st.refSlotCount); }
    };
    if(el('btnResZoom')) el('btnResZoom').addEventListener('click',()=>{ const src=st.pickSrc||(el('resMain')&&el('resMain').src); if(src&&panel.__openLightbox) panel.__openLightbox(src); });
    if(el('btnResPlace')) el('btnResPlace').addEventListener('click',placeCurrentResult);
    applyResultVisibility();
    sets.push(setObj);
    refreshSetChrome();
    populateModelSelect(setObj);
    el('prompt').addEventListener('input',()=>{ broadcastPrompt(); });
    if(sets.length>1){ broadcastPrompt(); broadcastModel(); }
    return setObj;
  }

  function addSet(){
    const s=createSet(null,null,sets.length);
    refreshSetChrome();
    const b=$('sets').lastElementChild;
    if(b&&b.scrollIntoView) b.scrollIntoView({behavior:'smooth',block:'center'});
    setStatus('已新增工作框 #'+sets.length+'，点它左边的上传窗口或拖入图片','ok');
    return s;
  }

  /* 删除某一个工作框（至少保留一个），删除后重排编号 */
  function removeSet(block){
    const i=sets.findIndex(s=>s.block===block);
    if(i<0) return;
    if(sets.length<=1){ setStatus('至少保留一个工作框','warn'); return; }
    const s=sets[i];
    if(s.st.jobId||s.st.submitting) return setStatus('请等待当前工作框生成完成','warn');
    if(i===0) { const next=sets[1].el('svcMini'); while(s.el('svcMini').firstChild) next.appendChild(s.el('svcMini').firstChild); sets[1].el('svcSegMount').append(...s.el('svcSegMount').children); }
    try{ if(s.st.pollTimer) clearInterval(s.st.pollTimer); }catch(e){}
    sets.splice(i,1);
    block.remove();
    refreshSetChrome();
    setStatus('已删除工作框，剩余 '+sets.length+' 个','ok');
  }

  /* 刷新编号 + 只剩一个框时隐藏删除按钮 */
  function refreshSetChrome(){
    sets.forEach((s,n)=>{
      const tag=s.block.querySelector('.set-head .set-tag');
      if(tag) tag.textContent='#'+(n+1);
      const del=s.block.querySelector('.set-del');
      if(del) del.hidden=sets.length<=1;
    });
  }

  function populateModelSelect(setObj){
    const st=setObj.st, el=setObj.el;
    const sel=el('selModel'); const keep=sel.value;
    sel.innerHTML='';
    shared.models.forEach(m=>{
      const o=document.createElement('option'); o.value=m.id; o.textContent=m.name; sel.appendChild(o);
    });
    const def=shared.models.find(m=>m.id===(svc==='ll'?'nebula-3':'gemini-nano-banana-3'))||shared.models[0];
    if(keep && shared.models.some(m=>m.id===keep)) sel.value=keep;
    else if(def) sel.value=def.id;
    sel.onchange=()=>{ setObj.refreshParams(); broadcastModel(); };
    setObj.refreshParams();
  }

  /* ================= 模型 / 服务（共享） ================= */
  async function ping(){
    const conf=svcConf();
    try{
      if(!scope.host.isConnected) return;
      const st=await api('GET',apiPath('/state'),null,6000);
      if(conf!==svcConf()) return;
      if(st.loggedIn){
        $('svcDot').classList.add('on');
        paintSvc('已连接 · '+(st.username||conf.name),'status ok');
        $('loginRow').hidden=true;
        $('loginRow').style.display='none';
        loadModels();
        if(svc==='ll') refreshWallet();
      }else{
        $('svcDot').classList.add('on');
        paintSvc(svc==='ll'?'LibTV 未登录：在浏览器登录代理页后重试':'服务已连接，未登录','status warn');
        $('inUser').value=st.username||'';
        $('loginRow').hidden=(svc==='ll');
        $('loginRow').style.display=(svc==='ll')?'none':'';
      }
    }catch(e){
      if(conf!==svcConf()) return;
      $('svcDot').classList.remove('on');
      paintSvc('连不上本地代理（'+conf.name+' '+conf.port+'）：'+(e.message||e)+' · 到 设置 → 本地服务 点【启动服务】','status err');
    }
  }

  /* 服务状态文案 + LibTV 算力余额（点击状态可手动刷新） */
  let svcBaseText='';
  function paintSvc(text,cls){
    svcBaseText=text;
    const s=$('svcStatus');
    if(cls) s.className=cls;
    const w=shared.wallet;
    s.textContent=text+(svc==='ll'&&w&&w.ok?(' · 算力 '+w.usable+(w.member?'（'+w.member+'）':'')):'');
    s.title=(svc==='ll'?'点击刷新算力余额':'');
  }
  async function refreshWallet(){
    if(svc!=='ll') return;
    try{
      const w=await api('GET','/__ll/wallet',null,15000);
      if(w&&w.ok){ shared.wallet=w; paintSvc(svcBaseText); }
    }catch(e){ /* 取不到余额不影响生成 */ }
  }

  async function loadModels(){
    const conf=svcConf();
    try{
      const j=await api('GET',apiPath('/models'),null,20000);
      if(conf!==svcConf()) return;
      let list=j.models||[];
      if(svc==='ll') list=list.filter(m=>(m.params||[]).some(p=>p.id==='aspectRatio'));
      shared.models=list;
      sets.forEach(s=>populateModelSelect(s));
    }catch(e){ setStatus('模型列表加载失败：'+e.message,'err'); }
  }

  $('btnLogin').addEventListener('click',async()=>{
    const u=$('inUser').value.trim(), p=$('inPass').value;
    if(!u||!p){ setStatus('请输入账号和密码','err'); return; }
    try{
      await api('POST',apiPath('/login'),{username:u,password:p},20000);
      $('inPass').value=''; ping();
    }catch(e){ setStatus('登录失败：'+e.message,'err'); }
  });

  // 供尺码表联动：按 ERP 表格英文部位自动勾选提示词部位标签
  panel.__syncPartTags=function(parts){ sets.forEach(s=>s.syncTags&&s.syncTags(parts)); };
  // 供尺码表联动：表格可见列变化后刷新提示词
  panel.__refreshPrompt=function(){ sets.forEach(s=>s.updatePrompt&&s.updatePrompt()); };

  /* 粘贴 / 拖拽导入：Ctrl+V 的图片 → 先补空底图，其次补参考格，都满了就新建工作框 */
  function importImageFile(file){
    if(!readGenResultSettings().pasteDrop){ setStatus('粘贴/拖拽导入已在「交互 → 生成结果」里关闭','warn'); return; }
    const empty=sets.find(s=>s.hasEmptyBase&&s.hasEmptyBase());
    if(empty) return empty.importFile(file);
    const withSlot=sets.find(s=>s.hasEmptyRefSlot&&s.hasEmptyRefSlot());
    if(withSlot) return withSlot.importFile(file);
    const s=addSet();
    setStatus('已新建工作框 #'+sets.length+' 接收粘贴的图片','ok');
    s.importFile(file);
  }
  const pasteHost=(scope.host&&scope.host.ownerDocument&&scope.host.ownerDocument.defaultView)||window;
  function onPaste(e){
    const items=e.clipboardData&&e.clipboardData.items;
    if(!items||!items.length) return;
    for(let i=0;i<items.length;i++){
      const it=items[i];
      if(!it.type||it.type.indexOf('image/')!==0) continue;
      const f=it.getAsFile&&it.getAsFile();
      if(f){ e.preventDefault(); importImageFile(f); }
      return;
    }
  }
  function onGenSettingsChanged(){ sets.forEach(s=>s.applyResultVisibility&&s.applyResultVisibility()); }
  try{
    pasteHost.addEventListener('paste',onPaste);
    pasteHost.addEventListener(GEN_RESULT_SETTINGS_CHANGED,onGenSettingsChanged);
  }catch(e){ /* 事件绑定失败不影响其它功能 */ }

  // 初始状态：一个空工作框，等用户把图片拖进来
  (function loadDefault(){
    createSet(null, null, 0);
    const mini=sets[0] && sets[0].el('svcMini');
    const box=scope.getElementById('svcCard');
    if(mini && box){ while(box.firstChild) mini.appendChild(box.firstChild); }
    buildSvcSeg();
    refreshSetChrome();
  })();

  ping();
  $("addSet").onclick=addSet;
  $("retrySvc").onclick=()=>setSvc(svc);
  return ()=>{
    try{
      pasteHost.removeEventListener('paste',onPaste);
      pasteHost.removeEventListener(GEN_RESULT_SETTINGS_CHANGED,onGenSettingsChanged);
    }catch(e){}
    sets.forEach(s=>clearInterval(s.st.pollTimer));
  };
}
