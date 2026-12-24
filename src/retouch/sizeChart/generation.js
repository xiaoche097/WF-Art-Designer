import reference from "./reference.png";

export function mountGeneration(scope,panel,fetch){
  const $ = id => scope.getElementById(id);
  const sets = [];
  const shared = { models: [], model: null, wallet: null };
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

  /* ---------- 生成服务：织影 3210 / LibTV 3220 ---------- */
  const SVCS={
    zp:{name:'织影', port:3210, api:'/__zp'},
    ll:{name:'LibTV', port:3220, api:'/__ll'}
  };
  let svc='zp';
  const CLF_HOST="127.0.0.1";
  const CLF_URL='http://'+CLF_HOST+':3212';
  function svcConf(){ return SVCS[svc]; }
  function apiPath(p){ return svcConf().api+p; }

  function origin(){ return "http://127.0.0.1:"+svcConf().port; }
  function setSvc(name){
    if(!SVCS[name]) return;
    if(sets.some(s=>s.st.jobId || s.st.submitting)) return setStatus("请等待生成完成再切换服务","warn");
    $("loginRow").hidden=true;
    svc=name;
    scope.querySelectorAll('.svc-seg').forEach(b=>b.classList.toggle('on', b.dataset.svc===name));
    $('svcHint').textContent='模型来自 '+(name==='ll'?'LibTV 桥 3220':'织影桥 3210');
    shared.models=[];
    shared.wallet=(name==='ll')?shared.wallet:null;
    sets.forEach(s=>populateModelSelect(s));
    ping();
  }
  function buildSvcSeg(){
    const mount=sets[0]&&sets[0].el('svcSegMount'); if(!mount||mount.childElementCount) return;
    [['zp','织影 · 3210'],['ll','LibTV · 3220']].forEach(([k,label])=>{
      const b=document.createElement('button');
      b.type='button'; b.className='seg svc-seg'+(svc===k?' on':''); b.dataset.svc=k; b.textContent=label;
      b.addEventListener('click',()=>setSvc(k));
      mount.appendChild(b);
    });
  }
  if($('svcStatus')) $('svcStatus').addEventListener('click',()=>{ if(svc==='ll') refreshWallet(); });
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
      jobId:null, pollTimer:null, paramValues:{}, model:null,
      tagSel:{LENGTH:true,BUST:true,WAIST:true,HEM:true,SHOULDER:false},
      tagTouched:false,
      noun:'裙子'
    };

    // 底图预览（未载入底图时留空，等用户在本框拖入）
    /* 当前大框显示 / 上传哪张图：false=① 底图，true=② 底图（图二） */
    function renderActive(){
      const img=st.viewR2?st.ref2Img:st.baseImg;
      const file=st.viewR2?st.ref2File:st.baseFile;
      if(img){
        el('bigdz').style.display='none';
        el('imgBase').src=imgSrc(img);
        el('prevBase').style.display='block';
        el('metaBase').textContent=(file?file+' · ':'')+img.width+' × '+img.height;
      }else{
        el('bigdz').style.display='flex';
        el('prevBase').style.display='none';
        el('metaBase').textContent='';
      }
      el('tabBase').classList.toggle('on',!st.viewR2);
      el('tabR2').classList.toggle('on',st.viewR2);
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

    /* 本地离线分类：识别底图品类并自动选中（服务未启动则经织影桥后台拉起，再等待就绪；失败保留手动） */
    async function classifyBase(){
      if(!st.baseImg) return;
      const original=st.baseImg, previous=st.noun;
      const ZP='http://'+CLF_HOST+':3210';
      // 先唤醒分类服务（未监听则后台 detached 拉起）
      try{ await fetch(ZP+'/__zp/clfbridge'); }catch(e){}
      let ready=false;
      for(let i=0;i<30;i++){
        try{ const h=await fetch(CLF_URL+'/health'); if(h.ok){ ready=true; break; } }catch(e){}
        await new Promise(res=>setTimeout(res,1000));
      }
      if(!ready) return setStatus("分类服务未连接，请手动选品类","warn"); // 服务未就绪：保留当前手动选择
      const b64=imageDataUrl(st.baseImg);
      try{
        const r=await fetch(CLF_URL+'/classify',{
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({b64})
        });
        const j=await r.json();
        if(st.baseImg===original && st.noun===previous && j.ok && NOUNS.includes(j.category)) setNoun(j.category);
      }catch(e){ setStatus('自动分类失败，请手动选择品类','warn'); }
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
      el('result').classList.remove('show');
      el('resGrid').innerHTML='';
      const rm=el('resMain'); if(rm) rm.removeAttribute('src');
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

    /* 大上传窗口：当前选中哪张图就传哪张；拖到预览图上也能直接替换 */
    const bigdz=el('bigdz'), fileIn2=el('fileIn2'), baseCard=el('baseCard');
    fileIn2.addEventListener('change',e=>{ const f=e.target.files[0]; if(f) handleSetFile(f); fileIn2.value=''; });
    ['dragover','dragenter'].forEach(ev=>baseCard.addEventListener(ev,e=>{ e.preventDefault(); e.dataTransfer.dropEffect='copy'; baseCard.classList.add('over'); }));
    baseCard.addEventListener('dragleave',e=>{ if(!baseCard.contains(e.relatedTarget)) baseCard.classList.remove('over'); });
    baseCard.addEventListener('drop',e=>{ e.preventDefault(); baseCard.classList.remove('over'); const f=e.dataTransfer.files&&e.dataTransfer.files[0]; if(f) handleSetFile(f); });

    renderActive();
    buildNouns(); buildTags();
    updatePrompt();
    if(!defaultRef2.complete) defaultRef2.addEventListener('load',renderActive,{once:true});

    /* ----- 参数渲染 ----- */
    const PARAM_LABEL={batchSize:'生成数量',aspectRatio:'宽高比',resolution:'分辨率',thinkingLevel:'思考强度',searchMode:'Google 搜索',imageTool:'图片工具',background:'背景',size:'尺寸',quality:'画质'};
    const DEFAULT_PICK={aspectRatio:'2:3',resolution:'1K',batchSize:'4',thinkingLevel:'high',searchMode:'off',imageTool:'generate',background:'auto'};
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
          const files=[await uploadRef(st.baseImg)];
          if(st.ref2Img) files.push(await uploadRef(st.ref2Img));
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

    function renderThumbs(imgs){
      const box=el('resGrid'); box.innerHTML='';
      const main=el('resMain'), mainBox=el('resMainBox');
      imgs.forEach((im)=>{
        const t=document.createElement('button');
        t.className='thumb'; t.type='button';
        const pic=document.createElement('img');
        pic.crossOrigin='anonymous';
        pic.src=srcOf(im);
        pic.onerror=()=>{ t.classList.add('fail'); };
        t.appendChild(pic);
        const pick=()=>{
          const src=srcOf(im);
          if(main){ main.src=src; }
          const gImg=scope.getElementById('scImg'), gPh=scope.getElementById('scImgPh'), gDrop=scope.getElementById('scImgDrop');
          if(gImg){
            gImg.src=src; gImg.hidden=false;
            if(gPh) gPh.hidden=true;
            const ico=gDrop&&gDrop.querySelector('.ico'); if(ico) ico.hidden=true;
          }
          box.querySelectorAll('.thumb').forEach(x=>x.classList.toggle('on',x===t));
        };
        t.onclick=pick;
        t.ondblclick=()=>{ panel.__openLightbox(srcOf(im)); };
        box.appendChild(t);
      });
      if(mainBox){
        mainBox.ondblclick=()=>{ if(main&&main.src) panel.__openLightbox(main.src); };
      }
      if(imgs.length){
        el('result').classList.add('show');
        const first=box.querySelector('.thumb'); if(first) first.click();
      }
    }

    const setObj={st,el,root,block,refreshParams:renderParams,runGenerate,syncTags,updatePrompt};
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
      paintSvc('连不上本地代理（'+conf.name+' '+conf.port+'）：'+(e.message||e),'status err');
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
  return ()=>sets.forEach(s=>clearInterval(s.st.pollTimer));
}
