import { writePsdUint8Array } from "ag-psd";

// 移植自蒙版PSD生成器-v3 的电脑端、手机端和套装模板。每次排版独立保存推荐数据。
// 尺码推荐数据源（来源：尺码推荐表.xlsx，男装上衣/套装/裤子三表，7 档与尺码逐行对应）
// 单文件离线内置，运行时不依赖 xlsx 文件；女装表后续再补
const RECOMMEND_MEN={
  top:{
    ht:["5'5\" – 5'7\"","5'7\" – 5'9\"","5'9\" – 5'11\"","5'11\" – 6'1\"","6'1\" – 6'3\"","6'3\" and above","6'3\" and above"],
    wt:["105-125","125-150","150-175","175-200","200-225","225-250","250-275"]
  },
  suit:{
    ht:["5'5\" – 5'7\"","5'7\" – 5'9\"","5'9\" – 5'11\"","5'11\" – 6'1\"","6'1\" – 6'3\"","6'3\" and above","6'3\" and above"],
    wt:["105-125","125-150","150-175","175-200","200-225","225-250","250-275"]
  },
  pants:{
    ht:["5'5\" – 5'7\"","5'7\" – 5'9\"","5'9\" – 5'11\"","5'11\" – 6'1\"","6'1\" – 6'3\"","6'3\" and above","6'3\" and above"],
    wt:["105-125","125-150","150-175","175-200","200-225","225-250","250-275"]
  }
};
// 女装推荐表（来源：尺码推荐表.xlsx；女牛仔分字母码 7 档 / 数字码 0–18 共 10 档；女装其他裤子表后续再补）
const RECOMMEND_WOMEN={
  jeansLetter:{
    ht:["5'4\"–5'6\"","5'5\"–5'7\"","5'6\"–5'8\"","5'7\"–5'9\"","5'8\"–5'9\"","5'8\"–5'10\"","5'9\"–5'11\""],
    wt:["99-139","112-152","126-165","148-187","168-207","192-231","212-251"]
  },
  jeansNumeric:{
    ht:["5'3\"–5'5\"","5'3\"–5'5\"","5'4\"–5'6\"","5'5\"–5'7\"","5'6\"–5'8\"","5'6\"–5'8\"","5'7\"–5'9\"","5'7\"–5'9\"","5'7\"–5'9\"","5'8\"–5'10\""],
    wt:["93–132","101–141","108–148","117–157","126–165","132–172","143–183","154–194","165–205","179–218"]
  }
};
const RECOMMEND_HEAD=['Ht.(ft)','Wt.(lbs)'];
export const recommendations = { men: RECOMMEND_MEN.top, ...RECOMMEND_WOMEN };

export function layoutChart(secs, mobile, image, recommendation) {
  const RECOMMEND_HT = recommendation?.ht || [], RECOMMEND_WT = recommendation?.wt || [];
  function hasRec(){ return RECOMMEND_HT.length>0 && RECOMMEND_WT.length>0; }
  function recValue(arr, idx){ return arr[Math.min(idx, arr.length-1)]; }

  const W=1464;
  const LEFT=84, TABLE_RIGHT=1000, GX=1024, GY=60, GW=420;
  const INK='#1f2329', SUB='#6b7280', LINE='#e3e5ea';
  const SEP_COLOR='#565d68';
  const FONT='Arial,"Microsoft YaHei",sans-serif';
  const PS_FONT='ArialMT';
  const PS_FONT_BOLD='Arial-BoldMT';
  const rgb=hex=>{const n=parseInt(hex.slice(1),16);return {r:(n>>16)&255,g:(n>>8)&255,b:n&255};};
  const INK_RGB=rgb(INK), SUB_RGB=rgb(SUB), WHITE_RGB=rgb('#ffffff'), BLACK_RGB=rgb('#000000');
  const px=v=>({units:'Pixels',value:v});

  function mkCanvas(w,h,painter){
    const c=document.createElement('canvas'); c.width=Math.max(1,w); c.height=Math.max(1,h);
    const ctx=c.getContext('2d'); ctx.clearRect(0,0,c.width,c.height);
    if(painter) painter(ctx);
    return c;
  }
  // 智能对象 / 内嵌文件需要 GUID 格式 ID
  function uuid(){
    if(window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{
      const r=Math.random()*16|0, v=c==='x'?r:(r&3|8); return v.toString(16);
    });
  }
  // 线稿在右侧区域的定位几何（预览绘制与智能对象 transform 共用）
  // 高度优先撑满右侧区域，宽度等比缩放并水平居中；宽度超出画布/压到表格时再整体等比缩
  function garmentGeom(img,H,region){
    const GXr=region?region.GX:GX, GWr=region?region.GW:GW, GYr=region?(region.GY||GY):GY;
    const iw=img.naturalWidth||img.width, ih=img.naturalHeight||img.height;
    const GH=H-GYr*2;
    let s=GH/ih;
    let dw=iw*s, dh=GH;
    // 水平居中前提下，左缘不压表格、右缘不超画布；宽度超出再整体等比缩
    const availW=Math.max(0,Math.min(
      GWr-2*(TABLE_RIGHT+16-GXr),
      2*(W-8-GXr)-GWr
    ));
    if(dw>availW){ s=availW/iw; dw=iw*s; dh=ih*s; }
    const dx=GXr+(GWr-dw)/2, dy=GYr+(GH-dh)/2;
    return {iw,ih,dw,dh,dx,dy};
  }
  // 取生成原图字节，构造嵌入智能对象（linkedFiles + placedLayer）；失败返回 null 回退普通栅格
  async function fetchSmart(img, geom){
    if(!img||!img.src) return null;
    try{
      const resp=await fetch(img.src);
      if(!resp.ok) return null;
      const oblob=await resp.blob();
      const dataBytes=new Uint8Array(await oblob.arrayBuffer());
      if(!dataBytes||!dataBytes.length) return null;
      const g1=uuid(), g2=uuid();
      const isJpeg=oblob.type==='image/jpeg';
      return {
        file:{id:g1, name:isJpeg?'garment.jpg':'garment.png', type:isJpeg?'JPEG ':'PNG ', data:dataBytes},
        placed:{id:g1, placed:g2, type:'raster',
          transform:[geom.dx,geom.dy, geom.dx+geom.dw,geom.dy, geom.dx+geom.dw,geom.dy+geom.dh, geom.dx,geom.dy+geom.dh],
          width:geom.iw, height:geom.ih, resolution:{value:72,units:'Density'}}
      };
    }catch(e){ console.warn("无法嵌入智能对象，保留像素图层",e); return null; }
  }
  function fitSize(ctx,text,maxSize,minSize,maxW,weight){
    let size=maxSize;
    while(size>minSize){ ctx.font=weight+' '+size+'px '+FONT; if(ctx.measureText(text).width<=maxW) break; size-=1; }
    return size;
  }

  // 可编辑文字层（TySh / TypeLayer）
  function makeTextLayer(name, text, x, yBaseline, size, color, bold, justify, box, opts){
    opts=opts||{};
    const w=Math.max(1,box.right-box.left), h=Math.max(1,box.bottom-box.top);
    const style={
      font:{name:bold?PS_FONT_BOLD:PS_FONT,script:0,type:0,synthetic:0},
      fontSize:size,
      fauxBold:false,
      fauxItalic:false,
      horizontalScale:1,
      verticalScale:1,
      tracking:0,
      autoKerning:true,
      kerning:0,
      fillColor:color
    };
    if(opts.leading){ style.autoLeading=false; style.leading=opts.leading; }
    // 保留文字层的像素预览，避免尚未重排文字时显示空图层。
    const canvas=mkCanvas(Math.ceil(w),Math.ceil(h),ctx=>{
      ctx.font=(bold?'700 ':'400 ')+size+'px '+FONT;
      ctx.fillStyle='rgb('+color.r+','+color.g+','+color.b+')';
      ctx.textAlign=justify||'center';
      const leading=opts.leading||Math.round(size*1.25);
      text.split(/\r?\n/).forEach((line,i)=>{
        ctx.fillText(line,x-box.left,yBaseline-box.top+i*leading);
      });
    });
    return {
      name,
      left:box.left, top:box.top, right:box.right, bottom:box.bottom,
      opacity:255,
      canvas,
      text:{
        text,
        transform:[1,0,0,1,x,yBaseline],
        left:box.left, top:box.top, right:box.right, bottom:box.bottom,
        antiAlias:'smooth',
        orientation:'horizontal',
        paragraphStyle:{justification:justify||'center'},
        style,
        shapeType:'point',
        pointBase:[x,yBaseline],
        bounds:{left:px(box.left),top:px(box.top),right:px(box.right),bottom:px(box.bottom)}
      }
    };
  }

  function drawBackground(ctx,w,h){ ctx.fillStyle='#ffffff'; ctx.fillRect(0,0,w,h); }

  function drawTitle(ctx,w,m){
    const label='SIZE CHART', unit='(INCH)';
    const fs=m.titleFs||54, ufs=m.titleUnitFs||27;
    const suit=(m.titleCX!=null);
    ctx.textAlign='left';
    ctx.font='700 '+fs+'px '+FONT; const lw=ctx.measureText(label).width;
    ctx.font='400 '+ufs+'px '+FONT; const uw=ctx.measureText(unit).width;
    const gap=suit?Math.round(fs*0.55):36, total=lw+gap+uw;
    const x=(suit?m.titleCX:((LEFT+TABLE_RIGHT)/2))-total/2;
    if(suit){
      ctx.textBaseline='alphabetic';
      ctx.font='700 '+fs+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(label,x,m.titleBase);
      ctx.font='400 '+ufs+'px '+FONT; ctx.fillStyle=SUB; ctx.fillText(unit,x+lw+gap,m.titleBase);
    }else{
      ctx.textBaseline='middle';
      ctx.font='700 '+fs+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(label,x,m.titleY);
      ctx.font='400 '+ufs+'px '+FONT; ctx.fillStyle=SUB; ctx.fillText(unit,x+lw+gap,m.titleY+3);
    }
  }

  // 按行数/列数反推行高、字号、列宽（基准对齐模板 1464×600）
  function getMetrics(r, heads, withRecommend){
    const n=heads.length;
    const H=600, margin=36;
    const titleH=88, headH=56;
    // 行高按可用高度反推，夹在 [下限, 查表上限] 内，保证上下留白、不溢出画布
    const availH=H-margin*2;
    const rowCap = r<=4 ? 80 : r===5 ? 70 : r===6 ? 62 : r===7 ? 56 : r===8 ? 52 : 48;
    const rowH=Math.min(rowCap, Math.max(26, Math.round((availH-titleH-headH)/r)));
    const headBase = rowH>=56 ? 26 : rowH>=44 ? 23 : 21;
    const cellBase = rowH>=56 ? 25 : rowH>=44 ? 23 : 20;
    const firstW=130;
    const rest=(TABLE_RIGHT-LEFT)-firstW;
    // 部位列 + 推荐列（Ht/Wt）等宽均分，列间距均匀整齐；长词表头靠折行容纳
    const recN=withRecommend?2:0;
    const k=Math.max(1,n-1);
    const colTotal=k+recN;
    const colW=new Array(colTotal).fill(rest/colTotal);
    const cols=[]; let x=LEFT+firstW;
    colW.forEach(w=>{ cols.push(x+w/2); x+=w; });
    const recCols=colW.slice(k).map((_,i)=>cols[k+i]);
    // 测量块与推荐块之间的竖虚线 x 坐标（测量块右缘）
    const recSepX=LEFT+firstW+k*colW[0];
    const blockTop=margin;
    return {rowH, headBase, cellBase, colW:[firstW,...colW], cols:[LEFT+firstW/2,...cols], H, margin, titleH, headH, blockTop,
      recN, recCols, recColW: colW[k]||0, recSepX, withRecommend:!!withRecommend,
      titleY:blockTop+titleH/2, lineY:blockTop+titleH, headMid:blockTop+titleH+headH/2, top:blockTop+titleH+headH};
  }
  function layoutHeader(ctx, text, colW, base, fixedSize, minSize){
    const min=minSize||11;
    const size=fixedSize||base;
    ctx.font='600 '+size+'px '+FONT;
    const words=text.split(/\s+/).filter(Boolean);
    if(words.length===1){
      if(ctx.measureText(text).width<=colW-12) return {lines:[text], size, n:1};
      const s=fitSize(ctx,text,size,min,colW-12,'600');
      return {lines:[text], size:s, n:1};
    }
    // 首列尺码表头（SIZE (US)）保持单行，不参与折行
    if(/^SIZE\b/i.test(text)) return {lines:[text], size, n:1};
    // 两个及以上单词的测量维度表头强制折为两行（单层内换行）
    let best=null;
    for(let cut=1;cut<words.length;cut++){
      const a=words.slice(0,cut).join(' '), b=words.slice(cut).join(' ');
      const sa=fitSize(ctx,a,size,min,colW-12,'600');
      const sb=fitSize(ctx,b,size,min,colW-12,'600');
      const s=Math.min(sa,sb); // 两行共用同一档字号
      if(!best || s>best.size) best={lines:[a,b], size:s, n:2};
    }
    return best||{lines:[text], size:size, n:1};
  }
  // 段内统一表头字号：逐列探量取最小值，保证所有表头同档且不溢出
  function unifiedHeadSize(ctx, heads, colW, base, minSize){
    let s=base;
    heads.forEach((h,i)=>{ s=Math.min(s, layoutHeader(ctx,h,colW[i],base,undefined,minSize).size); });
    return s;
  }

  // 部位列等宽均分，列间距均匀整齐；总宽严格收敛到 avail
  function weightedCols(heads, x0, avail, minW){
    const k=Math.max(1,heads.length);
    const colW=new Array(k).fill(avail/k);
    const cols=[]; let x=x0;
    colW.forEach((w,i)=>{ cols.push(x+w/2); x+=w; });
    if(colW.length>1){ colW[colW.length-1]+=avail-colW.reduce((a,b)=>a+b,0); }
    return {colW, cols};
  }

  // 栅格预览（仅用于 PSB 内嵌合成图，图层本身仍是可编辑文字层）
  function drawTable(ctx,data,m){
    const heads=data.heads, rows=data.rows, n=heads.length;
    const {rowH, top, headBase, cellBase, colW, cols}=m;
    ctx.textBaseline='middle'; ctx.textAlign='center';
    const hs=unifiedHeadSize(ctx,heads,colW,headBase);
    heads.forEach((h,i)=>{
      const lay=layoutHeader(ctx,h,colW[i],headBase,hs);
      ctx.font='600 '+lay.size+'px '+FONT; ctx.fillStyle=INK;
      const mid=m.headMid, lh=Math.round(lay.size*1.25);
      if(lay.lines.length===1) ctx.fillText(lay.lines[0], cols[i], mid);
      else{ ctx.fillText(lay.lines[0], cols[i], mid-lh/2); ctx.fillText(lay.lines[1], cols[i], mid+lh/2); }
    });
    rows.forEach((r,ri)=>{
      const y=top+rowH*ri+rowH/2;
      r.forEach((v,ci)=>{
        if(v==='') return;
        const s=fitSize(ctx,v,cellBase,16,colW[ci]-12,'400');
        ctx.font='400 '+s+'px '+FONT; ctx.fillStyle=INK;
        ctx.fillText(v, cols[ci], y);
      });
    });
    // 右侧尺码推荐区（上衣模板）
    if(m.withRecommend){
      // 测量块与推荐块之间的竖虚线：表头顶 → 末行底部
      const y0=m.blockTop+m.titleH, y1=m.top+m.rowH*rows.length;
      ctx.strokeStyle=SEP_COLOR; ctx.lineWidth=1; ctx.setLineDash([5,5]);
      ctx.beginPath(); ctx.moveTo(m.recSepX,y0); ctx.lineTo(m.recSepX,y1); ctx.stroke();
      ctx.setLineDash([]);
      RECOMMEND_HEAD.forEach((h,i)=>{
        const cx=m.recCols[i], cw=m.recColW;
        const lay=layoutHeader(ctx,h,cw,headBase,hs);
        ctx.font='600 '+lay.size+'px '+FONT; ctx.fillStyle=INK;
        const mid=m.headMid, lh=Math.round(lay.size*1.25);
        if(lay.lines.length===1) ctx.fillText(lay.lines[0],cx,mid);
        else{ ctx.fillText(lay.lines[0],cx,mid-lh/2); ctx.fillText(lay.lines[1],cx,mid+lh/2); }
      });
      [RECOMMEND_HT,RECOMMEND_WT].forEach((arr,i)=>{
        const cx=m.recCols[i], cw=m.recColW;
        rows.forEach((_,ri)=>{
          const v=recValue(arr,ri);
          const y=top+rowH*ri+rowH/2;
          const s=fitSize(ctx,v,cellBase,16,cw-12,'400');
          ctx.font='400 '+s+'px '+FONT; ctx.fillStyle=INK;
          ctx.fillText(v,cx,y);
        });
      });
    }
  }

  function trimGarment(img){
    const iw=img.naturalWidth||img.width, ih=img.naturalHeight||img.height;
    if(!iw||!ih) return img;
    const c=mkCanvas(iw,ih), x=c.getContext('2d');
    x.drawImage(img,0,0,iw,ih);
    let data;
    try{ data=x.getImageData(0,0,iw,ih).data; }catch(e){ return img; } // 跨域污染读不到像素则保留原图
    const TH=235;
    let minX=iw,minY=ih,maxX=-1,maxY=-1;
    for(let yy=0;yy<ih;yy++){
      for(let xx=0;xx<iw;xx++){
        const i=(yy*iw+xx)*4;
        if(data[i+3] && (data[i]<TH||data[i+1]<TH||data[i+2]<TH)){
          if(xx<minX)minX=xx; if(xx>maxX)maxX=xx;
          if(yy<minY)minY=yy; if(yy>maxY)maxY=yy;
        }
      }
    }
    if(maxX<0) return img; // 全白，无内容
    const pad=Math.round(Math.min(iw,ih)*0.03);
    minX=Math.max(0,minX-pad); minY=Math.max(0,minY-pad);
    maxX=Math.min(iw-1,maxX+pad); maxY=Math.min(ih-1,maxY+pad);
    const cw=maxX-minX+1, ch=maxY-minY+1;
    const out=mkCanvas(cw,ch), ox=out.getContext('2d');
    ox.drawImage(c,minX,minY,cw,ch,0,0,cw,ch);
    out.src=out.toDataURL('image/png');
    out.naturalWidth=cw; out.naturalHeight=ch;
    return out;
  }

  function drawGarment(ctx,img,H,region){
    if(!img||img.hidden||!img.src) return;
    const g=garmentGeom(img,H,region);
    if(!g.iw||!g.ih) return;
    ctx.drawImage(img, g.dx, g.dy, g.dw, g.dh);
  }

  // 构造可编辑文字图层树（children 从下到上）
  function buildTextChildren(data, m, H, previewCtx){
    const heads=data.heads, rows=data.rows, n=heads.length;
    const {rowH, top, headBase, cellBase, colW, cols}=m;
    const textLayers=[];

    // 标题：主标题 + 单位（左对齐锚点，整体居中）
    const label='SIZE CHART', unit='(INCH)';
    previewCtx.font='700 54px '+FONT; const lw=previewCtx.measureText(label).width;
    previewCtx.font='400 27px '+FONT; const uw=previewCtx.measureText(unit).width;
    const gap=36, total=lw+gap+uw;
    const xLabel=(LEFT+TABLE_RIGHT)/2-total/2;
    textLayers.push(makeTextLayer('标题-SIZE CHART', label, xLabel, m.titleY, 54, INK_RGB, true, 'left',
      {left:LEFT, top:m.blockTop, right:TABLE_RIGHT, bottom:m.blockTop+m.titleH}));
    textLayers.push(makeTextLayer('标题-(INCH)', unit, xLabel+lw+gap, m.titleY+3, 27, SUB_RGB, false, 'left',
      {left:xLabel+lw, top:m.blockTop+18, right:TABLE_RIGHT, bottom:m.blockTop+m.titleH}));

    // 表头
    const hs=unifiedHeadSize(previewCtx,heads,colW,headBase);
    heads.forEach((h,i)=>{
      const lay=layoutHeader(previewCtx,h,colW[i],headBase,hs);
      const box={left:cols[i]-colW[i]/2, top:m.blockTop+m.titleH, right:cols[i]+colW[i]/2, bottom:m.blockTop+m.titleH+m.headH};
      const text=lay.lines.join('\n');
      const lh=Math.round(lay.size*1.25);
      const yBase=lay.lines.length===1 ? m.headMid+lay.size*0.35 : m.headMid-lh/2+lay.size*0.35;
      textLayers.push(makeTextLayer('表头-'+h, text, cols[i], yBase, lay.size, INK_RGB, true, 'center', box));
    });

    // 数据：每列一个文字层，层内逐行放该列各尺码值，固定行距对齐行高
    rows[0].forEach((_,ci)=>{
      const vals=rows.map(r=>r[ci]);
      const filled=vals.filter(v=>v!=='');
      if(!filled.length) return;
      const text=vals.map(v=>v===''?'':v).join('\n');
      const s=fitSize(previewCtx, filled.join(' '), cellBase, 16, colW[ci]-12, '400');
      const box={left:cols[ci]-colW[ci]/2, top:top, right:cols[ci]+colW[ci]/2, bottom:top+rowH*rows.length};
      const firstY=top+rowH/2+s*0.35;
      const headName=heads[ci]||('col'+ci);
      textLayers.push(makeTextLayer(headName, text, cols[ci], firstY, s, INK_RGB, false, 'center', box, {leading:rowH}));
    });

    // 右侧尺码推荐区（仅上衣模板）：Ht.(ft) / Wt.(lbs) 两列，默认推荐区间逐行对应
    if(m.withRecommend){
      RECOMMEND_HEAD.forEach((h,i)=>{
        const cx=m.recCols[i], cw=m.recColW;
        const lay=layoutHeader(previewCtx,h,cw,headBase,hs);
        const box={left:cx-cw/2, top:m.blockTop+m.titleH, right:cx+cw/2, bottom:m.blockTop+m.titleH+m.headH};
        const text=lay.lines.join('\n');
        const lh=Math.round(lay.size*1.25);
        const yBase=lay.lines.length===1 ? m.headMid+lay.size*0.35 : m.headMid-lh/2+lay.size*0.35;
        textLayers.push(makeTextLayer('表头-'+h, text, cx, yBase, lay.size, INK_RGB, true, 'center', box));
      });
      const rowsN=rows.length;
      [[RECOMMEND_HT,'推荐-Ht'],[RECOMMEND_WT,'推荐-Wt']].forEach((pair,i)=>{
        const arr=pair[0], name=pair[1];
        const cx=m.recCols[i], cw=m.recColW;
        const vals=rows.map((_,ri)=>recValue(arr,ri));
        const text=vals.join('\n');
        const s=fitSize(previewCtx, arr.join(' '), cellBase, 16, cw-12, '400');
        const box={left:cx-cw/2, top:top, right:cx+cw/2, bottom:top+rowH*rowsN};
        const firstY=top+rowH/2+s*0.35;
        textLayers.push(makeTextLayer(name, text, cx, firstY, s, INK_RGB, false, 'center', box, {leading:rowH}));
      });
      // 测量块与推荐块之间的竖虚线（PSD 内可独立选中）
      textLayers.push(suitVLineLayer(m.recSepX, m.blockTop+m.titleH, top+rowH*rowsN));
    }

    return textLayers;
  }

  // 套装部位表头排版：单行放得下就单行；放不下且是多词就拆两行；否则缩字号
  function partHeadLayout(ctx,text,colW,base,minSize){
    const maxW=colW-4;
    ctx.font='400 '+base+'px '+FONT;
    if(ctx.measureText(text).width<=maxW) return {lines:[text],size:base};
    const words=String(text||'').split(/\s+/).filter(Boolean);
    if(words.length>1){
      let best=null;
      for(let k=1;k<words.length;k++){
        const a=words.slice(0,k).join(' '), b=words.slice(k).join(' ');
        const sa=fitSize(ctx,a,base,minSize,maxW,'400');
        const sb=fitSize(ctx,b,base,minSize,maxW,'400');
        const s=Math.min(sa,sb);
        if(!best||s>best.size) best={lines:[a,b],size:s};
      }
      if(best) return best;
    }
    return {lines:[text],size:fitSize(ctx,text,base,minSize,maxW,'400')};
  }
  // ===== 套装 PC 模板（严格对齐参考图：标题 + 两条细线 / TOP·PANTS 深蓝条 / 左 SIZE(US) 两行 / 右 Ht·Wt）=====
  const SUIT_BAR='#1c2547';
  function suitMetrics(secs){
    const top=secs.top, pants=secs.pants;
    const r=Math.max(1, top.rows.length||pants.rows.length);
    const H=600, TBL_R=1181, GX0=1181, GW0=283, GY0=37;
    const RULE1=85, BAR_H=41, GAP=16, SIZE_W=145, REC_W=138, BOTTOM=590, HEAD=22;
    const topHeads=top.heads.slice(1), pantsHeads=pants.heads.slice(1);
    // 有双词表头（如 Inseam Length）时，表头带加高，保证两行都用满字号
    const twoWord=topHeads.concat(pantsHeads).some(h=>/\s/.test(String(h||'')));
    const RULE2=twoWord?187:169;
    const REC_W2=hasRec()?REC_W:0;
    const partsW=TBL_R-SIZE_W-GAP-REC_W2*2;
    // 列宽按表头文字自适应（长词如 Inseam Length 给更宽），总宽严格收敛到 partsW
    const meas=mkCanvas(1,1).getContext('2d');
    const need=t=>{
      meas.font='400 '+HEAD+'px '+FONT;
      const words=String(t||'').split(/\s+/).filter(Boolean);
      let w=0;
      words.forEach(x=>{ const mw=meas.measureText(x).width; if(mw>w) w=mw; });
      return w+22;
    };
    // 两组等宽（各 partsW/2，与参考图 TOP 145..517 / PANTS 533..905 一致），组内列宽按表头自适应
    const groupW=partsW/2;
    const fitGroup=heads=>{
      const n=Math.max(1,heads.length);
      let w=heads.map(h=>Math.max(58,Math.min(180,need(h))));
      if(!heads.length) return [groupW];
      for(let it=0;it<4;it++){
        const s=w.reduce((a,b)=>a+b,0)||1;
        w=w.map(v=>Math.max(58, v*groupW/s));
      }
      const s=w.reduce((a,b)=>a+b,0)||1;
      return w.map(v=>v*groupW/s);
    };
    const build=(x0,arr)=>{
      const g={x0,x1:x0+arr.reduce((a,b)=>a+b,0),colW:arr.slice(),cols:[]};
      let x=x0; arr.forEach(w=>{ g.cols.push(x+w/2); x+=w; });
      return g;
    };
    const topG=build(SIZE_W, fitGroup(topHeads));
    const pantsG=build(topG.x1+GAP, fitGroup(pantsHeads));
    const recG=hasRec()?{x0:pantsG.x1,x1:TBL_R,colW:[REC_W,REC_W],
      cols:[pantsG.x1+REC_W/2,pantsG.x1+REC_W*1.5]}
      :{x0:pantsG.x1,x1:pantsG.x1,colW:[0,0],cols:[pantsG.x1,pantsG.x1]};
    const withRec=hasRec();
    const rowH=Math.min(92, Math.max(40,(BOTTOM-RULE2)/r));
    const cellFs=Math.round(Math.min(28, Math.max(24, rowH*0.34)));
    const sizeFs=Math.min(cellFs,26);
    return {W, H, TBL_R, garm:{GX:GX0,GW:GW0,GY:GY0},
      rule1:RULE1, rule2:RULE2, barTop:RULE1, barH:BAR_H, barFs:24,
      sep1:topG.x1+GAP/2, sep2:recG.x0, sepTop:RULE1+BAR_H+1, sepBottom:BOTTOM,
      sizeX:35, sizeFs, headFs:HEAD, cellFs,
      headBase:RULE2-12, dataTop:RULE2, rowH, bottom:BOTTOM,
      titleCX:533, titleFs:52, titleUnitFs:26, titleBase:69,
      topG, pantsG, recG, withRec, topHeads, pantsHeads, r};
  }
  function drawSuitTable(ctx, secs, m){
    // 分段深蓝条 + 段名
    [[m.topG,'TOP'],[m.pantsG,'PANTS']].forEach(pair=>{
      const g=pair[0];
      ctx.fillStyle=SUIT_BAR; ctx.fillRect(g.x0,m.barTop,g.x1-g.x0,m.barH);
      ctx.textBaseline='middle'; ctx.textAlign='center';
      ctx.fillStyle='#ffffff'; ctx.font='700 '+m.barFs+'px '+FONT;
      ctx.fillText(pair[1],(g.x0+g.x1)/2,m.barTop+m.barH/2);
    });
    // 两条横细线 + 两条竖细线
    ctx.fillStyle=INK;
    ctx.fillRect(0,m.rule1,m.TBL_R,1);
    ctx.fillRect(0,m.rule2,m.TBL_R,1);
    ctx.fillRect(m.sep1,m.sepTop,1,m.sepBottom-m.sepTop);
    if(m.withRec) ctx.fillRect(m.sep2,m.sepTop,1,m.sepBottom-m.sepTop);
    // 左侧 SIZE(US) 两行
    ctx.textAlign='left'; ctx.textBaseline='alphabetic'; ctx.fillStyle=INK;
    ctx.font='400 '+m.sizeFs+'px '+FONT;
    ctx.fillText('SIZE', m.sizeX, m.rule1+34);
    ctx.fillText('(US)',  m.sizeX, m.rule1+68);
    // 部位表头（与数值同中轴居中；两个单词的一律拆两行，如 Inseam / Length）
    const drawHeads=(heads,g)=>{
      ctx.textAlign='center'; ctx.textBaseline='alphabetic'; ctx.fillStyle=INK;
      heads.forEach((h,i)=>{
        const x=g.cols[i];
        const words=String(h).split(/\s+/).filter(Boolean);
        if(words.length>1){
          ctx.font='400 '+m.headFs+'px '+FONT;
          const lh=Math.round(m.headFs*1.1);
          ctx.fillText(words[0], x, m.headBase-lh);
          ctx.fillText(words.slice(1).join(' '), x, m.headBase);
          return;
        }
        const lay=partHeadLayout(ctx,h,g.colW[i],m.headFs,13);
        ctx.font='400 '+lay.size+'px '+FONT;
        ctx.fillText(lay.lines[0]!==undefined?lay.lines[0]:h, x, m.headBase);
      });
    };
    drawHeads(m.topHeads,m.topG);
    drawHeads(m.pantsHeads,m.pantsG);
    // 右侧推荐表头（居中）
    if(m.withRec){
      ctx.textAlign='center'; ctx.textBaseline='alphabetic'; ctx.fillStyle=INK;
      ctx.font='400 '+m.headFs+'px '+FONT;
      RECOMMEND_HEAD.forEach((h,i)=>ctx.fillText(h, m.recG.cols[i], m.headBase));
    }
    // 数据行
    const paint=(rows,heads,g)=>{
      rows.forEach((row,ri)=>{
        const cy=m.dataTop+m.rowH*(ri+0.42);
        ctx.textBaseline='middle'; ctx.textAlign='left'; ctx.fillStyle=INK;
        ctx.font='400 '+m.cellFs+'px '+FONT;
        ctx.fillText(row[0], m.sizeX, cy);
        row.slice(1).forEach((v,ci)=>{
          if(v===''||ci>=heads.length) return;
          const s=fitSize(ctx,v,m.cellFs,13,g.colW[ci]-10,'400');
          ctx.textAlign='center'; ctx.font='400 '+s+'px '+FONT;
          ctx.fillText(v, g.cols[ci], cy);
        });
      });
    };
    paint(secs.top.rows, m.topHeads, m.topG);
    paint(secs.pants.rows, m.pantsHeads, m.pantsG);
    // 推荐值
    if(m.withRec) [RECOMMEND_HT,RECOMMEND_WT].forEach((arr,i)=>{
      secs.top.rows.forEach((_,ri)=>{
        const v=recValue(arr,ri);
        const cy=m.dataTop+m.rowH*(ri+0.42);
        const s=fitSize(ctx,v,m.cellFs,13,m.recG.colW[i]-10,'400');
        ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.font='400 '+s+'px '+FONT; ctx.fillStyle=INK;
        ctx.fillText(v, m.recG.cols[i], cy);
      });
    });
  }
  // 竖细线栅格层（PSD 内可独立选中）
  function suitVLineLayer(x, y0, y1){
    const h=Math.max(1,y1-y0);
    const cv=mkCanvas(1,h,c=>{
      c.fillStyle=INK; c.fillRect(0,0,1,h);
    });
    return {name:'竖线-分隔', canvas:cv, left:x, top:y0, right:x+1, bottom:y1, opacity:255};
  }
  function buildSuitChildren(secs, m, previewCtx){
    const out=[];
    // 标题
    const label='SIZE CHART', unit='(INCH)';
    previewCtx.font='700 '+m.titleFs+'px '+FONT; const lw=previewCtx.measureText(label).width;
    previewCtx.font='400 '+m.titleUnitFs+'px '+FONT; const uw=previewCtx.measureText(unit).width;
    const gap=m.titleFs*0.55, total=lw+gap+uw;
    const xLabel=m.titleCX-total/2;
    out.push(makeTextLayer('标题-SIZE CHART', label, xLabel, m.titleBase, m.titleFs, INK_RGB, true, 'left',
      {left:Math.round(xLabel), top:m.titleBase-m.titleFs, right:Math.round(xLabel+lw), bottom:m.titleBase+8}));
    out.push(makeTextLayer('标题-(INCH)', unit, Math.round(xLabel+lw+gap), m.titleBase, m.titleUnitFs, SUB_RGB, false, 'left',
      {left:Math.round(xLabel+lw+gap), top:m.titleBase-m.titleUnitFs, right:Math.round(xLabel+lw+gap+uw)+2, bottom:m.titleBase+6}));

    // 分段深蓝条（底+段名文字层）
    [[m.topG,'TOP'],[m.pantsG,'PANTS']].forEach(pair=>{
      const g=pair[0];
      out.push({name:'色块-'+pair[1], canvas:mkCanvas(Math.max(1,Math.round(g.x1-g.x0)),m.barH,c=>{
        c.fillStyle=SUIT_BAR; c.fillRect(0,0,g.x1-g.x0,m.barH);
      }), left:g.x0, top:m.barTop, right:g.x1, bottom:m.barTop+m.barH, opacity:255});
      out.push(makeTextLayer('段名-'+pair[1], pair[1], Math.round((g.x0+g.x1)/2), m.barTop+m.barH/2+m.barFs*0.35, m.barFs, WHITE_RGB, true, 'center',
        {left:g.x0, top:m.barTop, right:g.x1, bottom:m.barTop+m.barH}));
    });
    // 横线层
    [[0,m.rule1,m.TBL_R],[0,m.rule2,m.TBL_R]].forEach(r=>{
      out.push({name:'横线-分隔', canvas:mkCanvas(Math.round(r[2]),1,c=>{c.fillStyle=INK;c.fillRect(0,0,r[2],1);}),
        left:0, top:r[1], right:r[2], bottom:r[1]+1, opacity:255});
    });
    // 竖线层
    out.push(suitVLineLayer(m.sep1,m.sepTop,m.sepBottom));
    if(m.withRec) out.push(suitVLineLayer(m.sep2,m.sepTop,m.sepBottom));

    // 左侧 SIZE(US) 两行
    out.push(makeTextLayer('表头-SIZE', 'SIZE', m.sizeX, m.rule1+34, m.sizeFs, INK_RGB, false, 'left',
      {left:m.sizeX, top:m.rule1+6, right:m.sep1, bottom:m.rule1+40}));
    out.push(makeTextLayer('表头-(US)', '(US)', m.sizeX, m.rule1+68, m.sizeFs, INK_RGB, false, 'left',
      {left:m.sizeX, top:m.rule1+42, right:m.sep1, bottom:m.rule2}));

    // 部位表头
    // 表头文字层：文本框按“列中心 ± 半文字宽”，无论 PS 按居中还是按框左对齐，落点都在列中心
    const headGroup=(heads,g)=>{
      heads.forEach((h,i)=>{
        const cx=g.cols[i];
        const words=String(h).split(/\s+/).filter(Boolean);
        const lines=words.length>1?[words[0],words.slice(1).join(' ')]:[String(h)];
        let size=m.headFs;
        previewCtx.font='400 '+size+'px '+FONT;
        const maxW=()=>Math.max.apply(null,lines.map(t=>previewCtx.measureText(t).width));
        while(size>9 && maxW()>g.colW[i]-8){ size--; previewCtx.font='400 '+size+'px '+FONT; }
        const lh=Math.round(size*1.1);
        lines.forEach((ln,li)=>{
          const tw=Math.round(previewCtx.measureText(ln).width);
          const left=Math.round(cx-tw/2);
          const base=m.headBase-(lines.length-1-li)*lh;
          out.push(makeTextLayer('表头-'+ln+(li?'-2':''), ln, Math.round(cx), base, size, INK_RGB, false, 'center',
            {left, top:m.rule1+m.barH, right:left+tw, bottom:m.headBase+6}));
        });
      });
    };
    headGroup(m.topHeads,m.topG);
    headGroup(m.pantsHeads,m.pantsG);
    if(m.withRec) RECOMMEND_HEAD.forEach((h,i)=>{
      out.push(makeTextLayer('表头-'+h, h, Math.round(m.recG.cols[i]), m.headBase, m.headFs, INK_RGB, false, 'center',
        {left:Math.round(m.recG.x0+i*m.recG.colW[i]), top:m.headBase-m.headFs, right:Math.round(m.recG.x0+(i+1)*m.recG.colW[i]), bottom:m.headBase+6}));
    });

    // 数据列：每列一层
    const dataGroup=(rows,heads,g)=>{
      if(!rows.length) return;
      const sizeText=rows.map(r=>r[0]).join('\n');
      const sizeBox={left:m.sizeX, top:m.dataTop, right:m.sep1, bottom:m.dataTop+m.rowH*rows.length};
      out.push(makeTextLayer('尺码-SIZE', sizeText, m.sizeX, m.dataTop+m.rowH*0.42+m.cellFs*0.35, m.cellFs, INK_RGB, false, 'left', sizeBox, {leading:m.rowH}));
      heads.forEach((h,ci)=>{
        const vals=rows.map(r=>r[ci+1]||'');
        if(!vals.filter(v=>v!=='').length) return;
        const s=fitSize(previewCtx, vals.filter(v=>v!=='').join(' '), m.cellFs, 13, g.colW[ci]-10, '400');
        const box={left:Math.round(g.cols[ci]-g.colW[ci]/2), top:m.dataTop, right:Math.round(g.cols[ci]+g.colW[ci]/2), bottom:m.dataTop+m.rowH*rows.length};
        out.push(makeTextLayer(h, vals.join('\n'), Math.round(g.cols[ci]), m.dataTop+m.rowH*0.42+s*0.35, s, INK_RGB, false, 'center', box, {leading:m.rowH}));
      });
    };
    dataGroup(secs.top.rows, m.topHeads, m.topG);
    dataGroup(secs.pants.rows, m.pantsHeads, m.pantsG);
    // 推荐列
    if(m.withRec) [[RECOMMEND_HT,'推荐-Ht'],[RECOMMEND_WT,'推荐-Wt']].forEach((pair,i)=>{
      const rows=secs.top.rows;
      if(!rows.length) return;
      const arr=pair[0];
      const vals=rows.map((_,ri)=>recValue(arr,ri));
      const s=fitSize(previewCtx, vals.join(' '), m.cellFs, 13, m.recG.colW[i]-10, '400');
      const box={left:Math.round(m.recG.x0+i*m.recG.colW[i]), top:m.dataTop, right:Math.round(m.recG.x0+(i+1)*m.recG.colW[i]), bottom:m.dataTop+m.rowH*rows.length};
      out.push(makeTextLayer(pair[1], vals.join('\n'), Math.round(m.recG.cols[i]), m.dataTop+m.rowH*0.42+s*0.35, s, INK_RGB, false, 'center', box, {leading:m.rowH}));
    });
    return out;
  }

  // ===== 手机端 600×450 布局 =====
  // 无尺码推荐：标题居中带下横线 → 表格靠左 → 线稿靠右（参照女上衣参考图）
  function mobileNoRecLayout(data){
    const heads=data.heads, rows=data.rows, n=heads.length, r=rows.length;
    const W=600, H=450;
    const LEFT=24, GX=408, GW=168, GY=28, GH=394;
    const LINE_R=GX-16;
    const HEAD=15, CELL=16;
    const meas=mkCanvas(1,1).getContext('2d');
    // SIZE 列按最长标签自适应（如 4XL (28-30)），避免被压成小字
    meas.font='400 '+CELL+'px '+FONT;
    const sizeNeed=Math.max(0,...rows.map(rw=>meas.measureText(String(rw[0]||'')).width))+8;
    const sizeW=Math.min(104, Math.max(80, Math.round(sizeNeed)));
    const partsX=LEFT+sizeW, partsW=LINE_R-partsX;
    meas.font='600 '+HEAD+'px '+FONT;
    const needs=heads.slice(1).map(h=>Math.max(34, meas.measureText(String(h)).width+18));
    const sum=needs.reduce((a,b)=>a+b,0)||1;
    const ws = sum<=partsW ? needs.map(v=>v+(partsW-sum)/needs.length) : needs.map(v=>v*partsW/sum);
    const cols=[]; let x=partsX; ws.forEach(w=>{ cols.push(x+w/2); x+=w; });
    const titleBase=60, ruleY=84, headBase=118, dataTop=144, dataBottom=424;
    const rowH=(dataBottom-dataTop)/Math.max(1,r);
    return {W,H,noRec:true,LEFT,RIGHT:576,GX,GY,GW,GH,
      titleBase, titleCX:(LEFT+LINE_R)/2, titleFs:28, titleUnitFs:13,
      ruleY, headBase, headMid:headBase-4, top:dataTop, dataTop, lineY:ruleY,
      headFs:HEAD, cellBase:CELL, headMin:9, sizeX:LEFT, sizeW,
      colW:[sizeW].concat(ws), cols:[LEFT+sizeW/2].concat(cols),
      rowH, withRecommend:false, recN:0, recCols:[], recColW:0, recSepX:LINE_R};
  }
  function mobileLayout(data, withRecommend){
    if(!withRecommend) return mobileNoRecLayout(data);
    const heads=data.heads, rows=data.rows, n=heads.length, r=rows.length;
    const H=450, margin=16;
    const headH=26, titleH=46;
    // 线稿块：左上（参照 上装sj.psb，本体约 L25 T15 R184 B230）
    const GX=24, GY=14, GW=162, GH=216;
    // 表格自上而下：表头中心 ≈245，数据从 258 起
    const headTop=232, top=headTop+headH;
    const availData=H-margin-top;
    const rowH=Math.min(40, Math.max(20, Math.round(availData/r)));
    const L={W:600,H,LEFT:18,RIGHT:575,GX,GY,GW,GH,
      titleH,headH,rowH,
      titleY:188, headTop, lineY:headTop,
      headMid:headTop+headH/2, top};
    const firstW=64, rest=(L.RIGHT-L.LEFT)-firstW;
    // 部位列 + 推荐列（Ht/Wt）等宽均分
    const recN=withRecommend?2:0;
    const k=Math.max(1,n-1);
    const colTotal=k+recN;
    const colW=new Array(colTotal).fill(rest/colTotal);
    const cols=[]; let x=L.LEFT+firstW;
    colW.forEach(w=>{ cols.push(x+w/2); x+=w; });
    const recCols=colW.slice(k).map((_,i)=>cols[k+i]);
    const recSepX=L.LEFT+firstW+k*colW[0];
    return Object.assign(L,{colW:[firstW,...colW], cols:[L.LEFT+firstW/2,...cols], headBase:10, cellBase:11, headMin:7,
      recN, recCols, recColW:colW[k]||0, recSepX, withRecommend:!!withRecommend});
  }
  function drawMobileTitle(ctx,m){
    const label='SIZE CHART', unit='(INCH)';
    const fs=m.titleFs||24, ufs=m.titleUnitFs||13;
    if(m.titleCX!=null){
      const gap=Math.round(fs*0.4);
      ctx.textBaseline='alphabetic'; ctx.textAlign='left';
      ctx.font='700 '+fs+'px '+FONT; const lw=ctx.measureText(label).width;
      ctx.font='400 '+ufs+'px '+FONT; const uw=ctx.measureText(unit).width;
      const x=Math.round(m.titleCX-(lw+gap+uw)/2);
      ctx.font='700 '+fs+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(label,x,m.titleBase);
      ctx.font='400 '+ufs+'px '+FONT; ctx.fillStyle=SUB; ctx.fillText(unit,x+lw+gap,m.titleBase);
      return;
    }
    if(m.titleBase!=null){
      ctx.textBaseline='alphabetic'; ctx.textAlign='left';
      ctx.font='700 '+fs+'px '+FONT; const lw=ctx.measureText(label).width;
      ctx.font='400 '+ufs+'px '+FONT; const uw=ctx.measureText(unit).width;
      const x=m.titleX||156, gap=10;
      ctx.font='700 '+fs+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(label,x,m.titleBase);
      ctx.font='400 '+ufs+'px '+FONT; ctx.fillStyle=SUB; ctx.fillText(unit,x+lw+gap,m.titleBase);
      return;
    }
    ctx.textBaseline='middle'; ctx.textAlign='left';
    ctx.font='700 '+fs+'px '+FONT; const lw=ctx.measureText(label).width;
    ctx.font='400 '+ufs+'px '+FONT; const uw=ctx.measureText(unit).width;
    const gap=14, x=219;
    ctx.font='700 '+fs+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(label,x,m.titleY);
    ctx.font='400 '+ufs+'px '+FONT; ctx.fillStyle=SUB; ctx.fillText(unit,x+lw+gap,m.titleY+3);
  }
  function drawMobileTable(ctx,data,m){
    const heads=data.heads, rows=data.rows;
    if(m.noRec){
      // 标题下横线
      ctx.fillStyle=INK; ctx.fillRect(m.LEFT,m.ruleY,m.recSepX-m.LEFT,1);
      // 表头
      ctx.fillStyle=INK; ctx.textBaseline='alphabetic';
      heads.forEach((h,i)=>{
        if(i===0){ ctx.textAlign='left'; ctx.font='600 '+m.headFs+'px '+FONT; ctx.fillText(h,m.sizeX,m.headBase); return; }
        const lay=layoutHeader(ctx,h,m.colW[i],m.headFs,undefined,m.headMin);
        ctx.font='600 '+lay.size+'px '+FONT; ctx.textAlign='center';
        if(lay.lines.length===1){ ctx.fillText(lay.lines[0],m.cols[i],m.headBase); return; }
        const lh=Math.round(lay.size*1.2);
        ctx.fillText(lay.lines[0],m.cols[i],m.headBase-lh);
        ctx.fillText(lay.lines[1],m.cols[i],m.headBase);
      });
      // 数据
      ctx.textBaseline='middle'; ctx.fillStyle=INK;
      rows.forEach((r,ri)=>{
        const y=m.dataTop+m.rowH*(ri+0.5);
        r.forEach((v,ci)=>{
          if(v==='') return;
          ctx.font='400 '+m.cellBase+'px '+FONT;
          const s=fitSize(ctx,v,m.cellBase,8,m.colW[ci]-6,'400');
          ctx.font='400 '+s+'px '+FONT;
          if(ci===0){ ctx.textAlign='left'; ctx.fillText(v,m.sizeX,y); }
          else{ ctx.textAlign='center'; ctx.fillText(v,m.cols[ci],y); }
        });
      });
      return;
    }
    ctx.textBaseline='middle'; ctx.textAlign='center';
    const hs=unifiedHeadSize(ctx,heads,m.colW,m.headBase,m.headMin);
    heads.forEach((h,i)=>{
      const lay=layoutHeader(ctx,h,m.colW[i],m.headBase,hs,m.headMin);
      ctx.font='600 '+lay.size+'px '+FONT; ctx.fillStyle=INK;
      const mid=m.headMid, lh=Math.round(lay.size*1.25);
      if(lay.lines.length===1) ctx.fillText(lay.lines[0],m.cols[i],mid);
      else{ ctx.fillText(lay.lines[0],m.cols[i],mid-lh/2); ctx.fillText(lay.lines[1],m.cols[i],mid+lh/2); }
    });
    rows.forEach((r,ri)=>{
      const y=m.top+m.rowH*ri+m.rowH/2;
      r.forEach((v,ci)=>{
        if(v==='') return;
        const s=fitSize(ctx,v,m.cellBase,8,m.colW[ci]-6,'400');
        ctx.font='400 '+s+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(v,m.cols[ci],y);
      });
    });
    // 右侧尺码推荐区（上衣模板）
    if(m.withRecommend){
      const y0=m.headTop, y1=m.top+m.rowH*rows.length;
      ctx.strokeStyle=SEP_COLOR; ctx.lineWidth=1; ctx.setLineDash([5,5]);
      ctx.beginPath(); ctx.moveTo(m.recSepX,y0); ctx.lineTo(m.recSepX,y1); ctx.stroke();
      ctx.setLineDash([]);
      RECOMMEND_HEAD.forEach((h,i)=>{
        const cx=m.recCols[i], cw=m.recColW;
        const lay=layoutHeader(ctx,h,cw,m.headBase,hs,m.headMin);
        ctx.font='600 '+lay.size+'px '+FONT; ctx.fillStyle=INK;
        const mid=m.headMid, lh=Math.round(lay.size*1.25);
        if(lay.lines.length===1) ctx.fillText(lay.lines[0],cx,mid);
        else{ ctx.fillText(lay.lines[0],cx,mid-lh/2); ctx.fillText(lay.lines[1],cx,mid+lh/2); }
      });
      [RECOMMEND_HT,RECOMMEND_WT].forEach((arr,i)=>{
        const cx=m.recCols[i], cw=m.recColW;
        rows.forEach((_,ri)=>{
          const v=recValue(arr,ri);
          const y=m.top+m.rowH*ri+m.rowH/2;
          const s=fitSize(ctx,v,m.cellBase,8,cw-6,'400');
          ctx.font='400 '+s+'px '+FONT; ctx.fillStyle=INK; ctx.fillText(v,cx,y);
        });
      });
    }
  }
  function mobileGeom(img,m){
    const iw=img.naturalWidth||img.width, ih=img.naturalHeight||img.height;
    const GH=m.GH||(m.H-m.GY*2); let s=GH/ih; if(iw*s>m.GW) s=m.GW/iw;
    const dw=iw*s, dh=ih*s, dx=m.GX+(m.GW-dw)/2, dy=m.GY+(GH-dh)/2;
    return {iw,ih,dw,dh,dx,dy};
  }
  function drawMobileGarment(ctx,img,m){
    if(!img||img.hidden||!img.src) return;
    const g=mobileGeom(img,m);
    if(!g.iw||!g.ih) return;
    ctx.drawImage(img,g.dx,g.dy,g.dw,g.dh);
  }
  function buildMobileChildren(data,m,previewCtx){
    const heads=data.heads, rows=data.rows, n=heads.length;
    const out=[];
    const label='SIZE CHART', unit='(INCH)';
    if(m.noRec){
      const fs=m.titleFs, ufs=m.titleUnitFs, gap=Math.round(fs*0.4);
      previewCtx.font='700 '+fs+'px '+FONT; const lw=previewCtx.measureText(label).width;
      previewCtx.font='400 '+ufs+'px '+FONT; const uw=previewCtx.measureText(unit).width;
      const tx=Math.round(m.titleCX-(lw+gap+uw)/2);
      out.push(makeTextLayer('标题-SIZE CHART', label, tx, m.titleBase, fs, INK_RGB, true, 'left',
        {left:tx, top:m.titleBase-fs, right:tx+Math.round(lw), bottom:m.titleBase+6}));
      out.push(makeTextLayer('标题-(INCH)', unit, tx+lw+gap, m.titleBase, ufs, SUB_RGB, false, 'left',
        {left:Math.round(tx+lw+gap), top:m.titleBase-ufs, right:Math.round(tx+lw+gap+uw), bottom:m.titleBase+6}));
      heads.forEach((h,i)=>{
        if(i===0){
          previewCtx.font='600 '+m.headFs+'px '+FONT;
          const w=Math.round(previewCtx.measureText(h).width);
          out.push(makeTextLayer('表头-'+h, h, m.sizeX, m.headBase, m.headFs, INK_RGB, true, 'left',
            {left:m.sizeX, top:m.headBase-m.headFs, right:m.sizeX+w, bottom:m.headBase+4}));
          return;
        }
        const lay=layoutHeader(previewCtx,h,m.colW[i],m.headFs,undefined,m.headMin);
        previewCtx.font='600 '+lay.size+'px '+FONT;
        lay.lines.forEach((ln,li)=>{
          const base=m.headBase-(lay.lines.length-1-li)*Math.round(lay.size*1.2);
          const tw=Math.round(previewCtx.measureText(ln).width);
          const left=Math.round(m.cols[i]-tw/2);
          out.push(makeTextLayer('表头-'+ln+(li?'-2':''), ln, Math.round(m.cols[i]), base, lay.size, INK_RGB, true, 'center',
            {left, top:m.headBase-lay.size*2, right:left+tw, bottom:m.headBase+4}));
        });
      });
      heads.forEach((h,ci)=>{
        const vals=rows.map(r=>r[ci]);
        if(!vals.filter(v=>v!=='').length) return;
        previewCtx.font='400 '+m.cellBase+'px '+FONT;
        let s=m.cellBase;
        vals.filter(v=>v!=='').forEach(v=>{ s=Math.min(s, fitSize(previewCtx, v, m.cellBase, 8, m.colW[ci]-6, '400')); });
        const isSize=ci===0;
        const box=isSize
          ? {left:m.sizeX, top:m.dataTop, right:m.sizeX+m.sizeW, bottom:m.dataTop+m.rowH*rows.length}
          : {left:Math.round(m.cols[ci]-m.colW[ci]/2), top:m.dataTop, right:Math.round(m.cols[ci]+m.colW[ci]/2), bottom:m.dataTop+m.rowH*rows.length};
        out.push(makeTextLayer(h, vals.join('\n'), isSize?m.sizeX:Math.round(m.cols[ci]), m.dataTop+m.rowH*0.5+s*0.35, s, INK_RGB, false, isSize?'left':'center', box, {leading:Math.round(m.rowH)}));
      });
      return out;
    }
    previewCtx.font='700 24px '+FONT; const lw=previewCtx.measureText(label).width;
    previewCtx.font='400 13px '+FONT; const uw=previewCtx.measureText(unit).width;
    const gap=14;
    const xLabel=219;
    out.push(makeTextLayer('标题-SIZE CHART', label, xLabel, m.titleY, 24, INK_RGB, true, 'left',
      {left:m.GX, top:m.GY, right:m.RIGHT, bottom:m.GY+m.GH}));
    out.push(makeTextLayer('标题-(INCH)', unit, xLabel+lw+gap, m.titleY+3, 13, SUB_RGB, false, 'left',
      {left:xLabel+lw, top:m.GY+4, right:m.RIGHT, bottom:m.GY+m.GH}));
    const hs=unifiedHeadSize(previewCtx,heads,m.colW,m.headBase,m.headMin);
    heads.forEach((h,i)=>{
      const lay=layoutHeader(previewCtx,h,m.colW[i],m.headBase,hs,m.headMin);
      const box={left:m.cols[i]-m.colW[i]/2, top:m.headTop, right:m.cols[i]+m.colW[i]/2, bottom:m.headTop+m.headH};
      const text=lay.lines.join('\n');
      const lh=Math.round(lay.size*1.25);
      const yBase=lay.lines.length===1 ? m.headMid+lay.size*0.35 : m.headMid-lh/2+lay.size*0.35;
      out.push(makeTextLayer('表头-'+h, text, m.cols[i], yBase, lay.size, INK_RGB, true, 'center', box));
    });
    rows[0].forEach((_,ci)=>{
      const vals=rows.map(r=>r[ci]);
      const filled=vals.filter(v=>v!=='');
      if(!filled.length) return;
      const text=vals.map(v=>v===''?'':v).join('\n');
      const s=fitSize(previewCtx, filled.join(' '), m.cellBase, 8, m.colW[ci]-6, '400');
      const box={left:m.cols[ci]-m.colW[ci]/2, top:m.top, right:m.cols[ci]+m.colW[ci]/2, bottom:m.top+m.rowH*rows.length};
      const firstY=m.top+m.rowH/2+s*0.35;
      out.push(makeTextLayer(heads[ci]||('col'+ci), text, m.cols[ci], firstY, s, INK_RGB, false, 'center', box, {leading:m.rowH}));
    });

    // 右侧尺码推荐区（仅上衣模板）：Ht.(ft) / Wt.(lbs) 两列，默认推荐区间逐行对应
    if(m.withRecommend){
      RECOMMEND_HEAD.forEach((h,i)=>{
        const cx=m.recCols[i], cw=m.recColW;
        const lay=layoutHeader(previewCtx,h,cw,m.headBase,hs,m.headMin);
        const box={left:cx-cw/2, top:m.headTop, right:cx+cw/2, bottom:m.headTop+m.headH};
        const text=lay.lines.join('\n');
        const lh=Math.round(lay.size*1.25);
        const yBase=lay.lines.length===1 ? m.headMid+lay.size*0.35 : m.headMid-lh/2+lay.size*0.35;
        out.push(makeTextLayer('表头-'+h, text, cx, yBase, lay.size, INK_RGB, true, 'center', box));
      });
      const rowsN=rows.length;
      [[RECOMMEND_HT,'推荐-Ht'],[RECOMMEND_WT,'推荐-Wt']].forEach((pair,i)=>{
        const arr=pair[0], name=pair[1];
        const cx=m.recCols[i], cw=m.recColW;
        const vals=rows.map((_,ri)=>recValue(arr,ri));
        const text=vals.join('\n');
        const s=fitSize(previewCtx, arr.join(' '), m.cellBase, 8, cw-6, '400');
        const box={left:cx-cw/2, top:m.top, right:cx+cw/2, bottom:m.top+m.rowH*rowsN};
        const firstY=m.top+m.rowH/2+s*0.35;
        out.push(makeTextLayer(name, text, cx, firstY, s, INK_RGB, false, 'center', box, {leading:m.rowH}));
      });
      out.push(suitVLineLayer(m.recSepX, m.headTop, m.top+m.rowH*rowsN));
    }
    return out;
  }

  // ===== 手机端套装：TOP / PANTS 上下两块（左深蓝段名块 + 表头 + 数据 + 右侧 Ht/Wt）=====
  function mobileSuitMetrics(secs){
    const W=600, H=450;
    const LEFT=12, RIGHT=409, GX0=427, GW0=173, GY0=14;
    const sizeW=59, TAB_W=58, HEAD=11;
    const withRec=hasRec();
    const recW=withRec?67:0;
    const topHeads=secs.top.heads.slice(1), pantsHeads=secs.pants.heads.slice(1);
    const partsX=LEFT+sizeW, partsR=RIGHT-recW*2, partsW=partsR-partsX;
    const maxN=Math.max(1,topHeads.length,pantsHeads.length);
    const colW=partsW/maxN;
    const meas=mkCanvas(1,1).getContext('2d');
    meas.font='400 '+HEAD+'px '+FONT;
    const wordW=t=>{ let w=0; String(t||'').trim().split(/\s+/).forEach(s=>{ w=Math.max(w,meas.measureText(s).width); }); return w; };
    const needAt=i=>Math.max(24, Math.max(
      i<topHeads.length?wordW(topHeads[i])+4:0,
      i<pantsHeads.length?wordW(pantsHeads[i])+4:0));
    // 列宽按表头所需宽度分配，余量均摊，保证每列表头都能单行放下
    const needs=[]; for(let i=0;i<maxN;i++) needs.push(needAt(i));
    const sumNeed=needs.reduce((a,b)=>a+b,0)||1;
    let ws;
    if(sumNeed<=partsW){
      const extra=(partsW-sumNeed)/maxN;
      ws=needs.map(v=>v+extra);
    }else{
      ws=needs.map(v=>v*partsW/sumNeed);
    }
    const topWs=ws.slice(0,Math.max(1,topHeads.length));
    const pantsWs=ws.slice(0,Math.max(1,pantsHeads.length));
    const colsOf=arr=>{
      const out=[]; let x=partsX;
      arr.forEach(w=>{ out.push(x+w/2); x+=w; });
      return out;
    };
    const topCols=colsOf(topWs);
    const pantsCols=colsOf(pantsWs);
    const recG=withRec?{x0:partsR,x1:RIGHT,colW:[recW,recW],cols:[partsR+recW/2,partsR+recW*1.5]}
      :{x0:partsR,x1:partsR,colW:[0,0],cols:[partsR,partsR]};
    const n=Math.max(1, secs.top.rows.length||secs.pants.rows.length);
    // 双词表头（如 Inseam Length）拆两行居中：抬高表头带而不是缩字号
    const twoLine=[].concat(topHeads,pantsHeads).some(h=>String(h).trim().indexOf(' ')>0);
    const headOff=twoLine?26:19, dataOff=twoLine?33:28;
    const rowH=Math.min(29,(444-46-2*(22+dataOff)-4)/(2*n));
    const startY=46;
    const rule1Y=startY+22, head1Y=rule1Y+headOff, data1Y=rule1Y+dataOff;
    const rowsEnd1=data1Y+rowH*n;
    const tab2Y=rowsEnd1+4, rule2Y=tab2Y+22, head2Y=rule2Y+headOff, data2Y=rule2Y+dataOff, rowsEnd2=data2Y+rowH*n;
    return {W,H,LEFT,RIGHT,GX:GX0,GY:GY0,GW:GW0,
      sizeX:LEFT, sizeW, colW, cols:topCols, topCols, pantsCols, topWs, pantsWs, recG, maxN,
      topHeads, pantsHeads, twoLine,
      titleBase:42, titleFs:26, titleUnitFs:13, titleX:156,
      tabW:TAB_W, tabH:20,
      tab1Y:startY, rule1Y, head1Y, data1Y,
      tab2Y, rule2Y, head2Y, data2Y,
      rowH, rowsEnd1, rowsEnd2, withRec,
      headFs:HEAD, cellFs:11, tabFs:13, sepX:partsR};
  }
  function drawMobileSuitTable(ctx, secs, m){
    const blocks=[
      {label:'TOP', tabY:m.tab1Y, ruleY:m.rule1Y, headY:m.head1Y, dataY:m.data1Y, heads:m.topHeads, rows:secs.top.rows,
       cols:m.topCols, ws:(m.topWs.length?m.topWs:[m.colW])},
      {label:'PANTS', tabY:m.tab2Y, ruleY:m.rule2Y, headY:m.head2Y, dataY:m.data2Y, heads:m.pantsHeads, rows:secs.pants.rows,
       cols:m.pantsCols, ws:(m.pantsWs.length?m.pantsWs:[m.colW])}
    ];
    // 横向细线 + 右侧竖细线
    ctx.fillStyle=INK;
    ctx.fillRect(m.LEFT,m.rule1Y,m.RIGHT-m.LEFT,1);
    ctx.fillRect(m.LEFT,m.rule2Y,m.RIGHT-m.LEFT,1);
    if(m.withRec) ctx.fillRect(m.sepX,m.rule1Y,1,m.rowsEnd2-m.rule1Y);
    blocks.forEach(b=>{
      // 深蓝段名块
      ctx.fillStyle=SUIT_BAR; ctx.fillRect(m.LEFT,b.tabY,m.tabW,m.tabH);
      ctx.textBaseline='middle'; ctx.textAlign='center';
      ctx.fillStyle='#ffffff'; ctx.font='700 '+m.tabFs+'px '+FONT;
      ctx.fillText(b.label, m.LEFT+m.tabW/2, b.tabY+m.tabH/2);
      // SIZE(US) 表头
      ctx.textAlign='left'; ctx.textBaseline='alphabetic'; ctx.fillStyle=INK;
      ctx.font='400 '+m.headFs+'px '+FONT;
      ctx.fillText('SIZE(US)', m.sizeX, b.headY);
      // 部位表头（列内居中，与数据列中心对齐；双词强制折两行、不缩字号）
      b.heads.forEach((h,i)=>{
        const ws=b.ws[i]-2, x=b.cols[i];
        const words=String(h).trim().split(/\s+/);
        const lines=words.length>1?[words[0], words.slice(1).join(' ')]:[String(h)];
        let size=m.headFs;
        ctx.font='400 '+size+'px '+FONT;
        while(size>8 && Math.max.apply(null, lines.map(t=>ctx.measureText(t).width))>ws){ size--; ctx.font='400 '+size+'px '+FONT; }
        const lh=Math.round(size*1.15);
        ctx.textAlign='center'; ctx.textBaseline='alphabetic';
        if(lines.length===1) ctx.fillText(lines[0], x, b.headY);
        else { ctx.fillText(lines[0], x, b.headY-lh); ctx.fillText(lines[1], x, b.headY); }
      });
      // 右侧推荐表头（居中）
      if(m.withRec){
        ctx.textAlign='center'; ctx.font='400 '+m.headFs+'px '+FONT;
        RECOMMEND_HEAD.forEach((h,i)=>ctx.fillText(h, m.recG.cols[i], b.headY));
      }
      // 数据行
      b.rows.forEach((row,ri)=>{
        const cy=b.dataY+m.rowH*(ri+0.5);
        ctx.textBaseline='middle'; ctx.textAlign='left'; ctx.fillStyle=INK;
        ctx.font='400 '+m.cellFs+'px '+FONT;
        ctx.fillText(row[0], m.sizeX, cy);
        b.heads.forEach((h,ci)=>{
          const v=row[ci+1];
          if(v===undefined||v==='') return;
          ctx.font='400 '+m.cellFs+'px '+FONT;
          let wid='';
          b.rows.forEach(r=>{ const t=r[ci+1]; if(t&&ctx.measureText(t).width>ctx.measureText(wid).width) wid=t; });
          const s=fitSize(ctx, wid||v, m.cellFs, 8, b.ws[ci]-4,'400');
          ctx.textAlign='center'; ctx.font='400 '+s+'px '+FONT;
          ctx.fillText(v, b.cols[ci], cy);
        });
        if(m.withRec) [RECOMMEND_HT,RECOMMEND_WT].forEach((arr,i)=>{
          const v=recValue(arr,ri);
          const s=fitSize(ctx,v,m.cellFs,8,m.recG.colW[i]-6,'400');
          ctx.textAlign='center'; ctx.font='400 '+s+'px '+FONT;
          ctx.fillText(v, m.recG.cols[i], cy);
        });
      });
    });
  }
  function buildMobileSuitChildren(secs, m, previewCtx){
    const out=[];
    const label='SIZE CHART', unit='(INCH)';
    previewCtx.font='700 '+m.titleFs+'px '+FONT; const lw=previewCtx.measureText(label).width;
    previewCtx.font='400 '+m.titleUnitFs+'px '+FONT; const uw=previewCtx.measureText(unit).width;
    const gap=10;
    out.push(makeTextLayer('标题-SIZE CHART', label, m.titleX, m.titleBase, m.titleFs, INK_RGB, true, 'left',
      {left:m.titleX, top:m.titleBase-m.titleFs, right:m.titleX+Math.round(lw), bottom:m.titleBase+6}));
    out.push(makeTextLayer('标题-(INCH)', unit, Math.round(m.titleX+lw+gap), m.titleBase, m.titleUnitFs, SUB_RGB, false, 'left',
      {left:Math.round(m.titleX+lw+gap), top:m.titleBase-m.titleUnitFs, right:Math.round(m.titleX+lw+gap+uw)+2, bottom:m.titleBase+4}));

    const blocks=[
      {label:'TOP', tabY:m.tab1Y, ruleY:m.rule1Y, headY:m.head1Y, dataY:m.data1Y, heads:m.topHeads, rows:secs.top.rows,
       cols:m.topCols, ws:(m.topWs.length?m.topWs:[m.colW])},
      {label:'PANTS', tabY:m.tab2Y, ruleY:m.rule2Y, headY:m.head2Y, dataY:m.data2Y, heads:m.pantsHeads, rows:secs.pants.rows,
       cols:m.pantsCols, ws:(m.pantsWs.length?m.pantsWs:[m.colW])}
    ];
    // 细线层
    [m.rule1Y,m.rule2Y].forEach(y=>{
      out.push({name:'横线-分隔', canvas:mkCanvas(m.RIGHT-m.LEFT,1,c=>{c.fillStyle=INK;c.fillRect(0,0,m.RIGHT-m.LEFT,1);}),
        left:m.LEFT, top:y, right:m.RIGHT, bottom:y+1, opacity:255});
    });
    if(m.withRec) out.push(suitVLineLayer(m.sepX, m.rule1Y, m.rowsEnd2));

    blocks.forEach(b=>{
      // 深蓝段名块
      out.push({name:'色块-'+b.label, canvas:mkCanvas(m.tabW,m.tabH,c=>{c.fillStyle=SUIT_BAR;c.fillRect(0,0,m.tabW,m.tabH);}),
        left:m.LEFT, top:b.tabY, right:m.LEFT+m.tabW, bottom:b.tabY+m.tabH, opacity:255});
      out.push(makeTextLayer('段名-'+b.label, b.label, m.LEFT+Math.round(m.tabW/2), b.tabY+Math.round(m.tabH/2)+m.tabFs*0.35, m.tabFs, WHITE_RGB, true, 'center',
        {left:m.LEFT, top:b.tabY, right:m.LEFT+m.tabW, bottom:b.tabY+m.tabH}));
      // SIZE(US)
      out.push(makeTextLayer('表头-SIZE(US)-'+b.label, 'SIZE(US)', m.sizeX, b.headY, m.headFs, INK_RGB, false, 'left',
        {left:m.sizeX, top:b.headY-m.headFs, right:m.LEFT+m.sizeW, bottom:b.headY+4}));
      // 部位表头（列内居中，与数据列中心严格对齐；双词强制折两行、不缩字号）
      b.heads.forEach((h,i)=>{
        const cx=Math.round(b.cols[i]);
        const words=String(h).trim().split(/\s+/);
        const lines=words.length>1?[words[0], words.slice(1).join(' ')]:[String(h)];
        let size=m.headFs;
        previewCtx.font='400 '+size+'px '+FONT;
        while(size>8 && Math.max.apply(null, lines.map(t=>previewCtx.measureText(t).width))>b.ws[i]-2){ size--; previewCtx.font='400 '+size+'px '+FONT; }
        const lh=Math.round(size*1.15);
        const base=lines.length===1?b.headY:b.headY-lh;
        out.push(makeTextLayer('表头-'+h+'-'+b.label, lines.join('\n'), cx, base, size, INK_RGB, false, 'center',
          {left:Math.round(b.cols[i]-b.ws[i]/2), top:b.headY-size*2, right:Math.round(b.cols[i]+b.ws[i]/2), bottom:b.headY+4}));
      });
      if(m.withRec) RECOMMEND_HEAD.forEach((h,i)=>{
        out.push(makeTextLayer('表头-'+h+'-'+b.label, h, Math.round(m.recG.cols[i]), b.headY, m.headFs, INK_RGB, false, 'center',
          {left:Math.round(m.recG.x0+i*m.recG.colW[i]), top:b.headY-m.headFs, right:Math.round(m.recG.x0+(i+1)*m.recG.colW[i]), bottom:b.headY+4}));
      });
      // 数据
      if(b.rows.length){
        const rows=b.rows;
        const sizeText=rows.map(r=>r[0]).join('\n');
        out.push(makeTextLayer('尺码-'+b.label, sizeText, m.sizeX, b.dataY+m.rowH*0.5+m.cellFs*0.35, m.cellFs, INK_RGB, false, 'left',
          {left:m.sizeX, top:b.dataY, right:m.LEFT+m.sizeW, bottom:b.dataY+m.rowH*rows.length}, {leading:m.rowH}));
        b.heads.forEach((h,ci)=>{
          const vals=rows.map(r=>r[ci+1]||'');
          if(!vals.filter(v=>v!=='').length) return;
          const shown=vals.filter(v=>v!=='');
          previewCtx.font='400 '+m.cellFs+'px '+FONT;
          let wid=shown[0]||'';
          shown.forEach(v=>{ if(previewCtx.measureText(v).width>previewCtx.measureText(wid).width) wid=v; });
          const s=fitSize(previewCtx, wid, m.cellFs, 8, b.ws[ci]-4, '400');
          const box={left:Math.round(b.cols[ci]-b.ws[ci]/2), top:b.dataY, right:Math.round(b.cols[ci]+b.ws[ci]/2), bottom:b.dataY+m.rowH*rows.length};
          out.push(makeTextLayer(h+'-'+b.label, vals.join('\n'), Math.round(b.cols[ci]), b.dataY+m.rowH*0.5+s*0.35, s, INK_RGB, false, 'center', box, {leading:m.rowH}));
        });
        if(m.withRec) [[RECOMMEND_HT,'推荐-Ht'],[RECOMMEND_WT,'推荐-Wt']].forEach((pair,i)=>{
          const vals=rows.map((_,ri)=>recValue(pair[0],ri));
          previewCtx.font='400 '+m.cellFs+'px '+FONT;
          let wid=vals[0]||'';
          vals.forEach(v=>{ if(previewCtx.measureText(v).width>previewCtx.measureText(wid).width) wid=v; });
          const s=fitSize(previewCtx, wid, m.cellFs, 8, m.recG.colW[i]-6, '400');
          const box={left:Math.round(m.recG.x0+i*m.recG.colW[i]), top:b.dataY, right:Math.round(m.recG.x0+(i+1)*m.recG.colW[i]), bottom:b.dataY+m.rowH*rows.length};
          out.push(makeTextLayer(pair[1]+'-'+b.label, vals.join('\n'), Math.round(m.recG.cols[i]), b.dataY+m.rowH*0.5+s*0.35, s, INK_RGB, false, 'center', box, {leading:m.rowH}));
        });
      }
    });
    return out;
  }

  const data = secs.top.rows.length ? secs.top : secs.pants;
  const suit = secs.top.rows.length && secs.pants.rows.length;
  const m = mobile
    ? (suit ? mobileSuitMetrics(secs) : mobileLayout(data, hasRec()))
    : (suit ? suitMetrics(secs) : getMetrics(data.rows.length, data.heads, hasRec()));
  const width = mobile ? m.W : W, height = m.H;
  const clean = image && trimGarment(image);
  const bg = mkCanvas(width,height,ctx=>drawBackground(ctx,width,height));
  const garment = mkCanvas(width,height,ctx=>mobile ? drawMobileGarment(ctx,clean,m) : drawGarment(ctx,clean,height,m.garm));
  const canvas = mkCanvas(width,height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bg,0,0);
  ctx.drawImage(garment,0,0);
  ctx.save();
  if (mobile) drawMobileTitle(ctx,m);
  else drawTitle(ctx,width,m);
  ctx.restore();
  if (mobile) {
    if (suit) drawMobileSuitTable(ctx,secs,m);
    else drawMobileTable(ctx,data,m);
  } else if (suit) drawSuitTable(ctx,secs,m);
  else drawTable(ctx,data,m);

  async function encode(psb) {
    const text = mobile
      ? (suit ? buildMobileSuitChildren(secs,m,ctx) : buildMobileChildren(data,m,ctx))
      : (suit ? buildSuitChildren(secs,m,ctx) : buildTextChildren(data,m,height,ctx));
    const smart = clean && await fetchSmart(clean,mobile ? mobileGeom(clean,m) : garmentGeom(clean,height,m.garm));
    const bounds = { left:0, top:0, right:width, bottom:height };
    const children = [{ name:"背景", canvas:bg, ...bounds }];
    if (clean) children.push({name:"线稿图",canvas:garment,...bounds,...(smart ? {placedLayer:smart.placed} : {})});
    const title = layer => layer.name.startsWith("标题-");
    children.push({name:"标题",opened:true,...bounds,children:text.filter(title)},
      {name:"尺码表",opened:true,...bounds,children:text.filter(layer=>!title(layer))});
    return writePsdUint8Array({width,height,channels:3,bitsPerChannel:8,colorMode:3,
      imageData:ctx.getImageData(0,0,width,height),children,...(smart ? {linkedFiles:[smart.file]} : {})
    }, {compress:true,psb});
  }
  return {canvas,toPsd:()=>encode(false),toPsb:()=>encode(true)};
}
