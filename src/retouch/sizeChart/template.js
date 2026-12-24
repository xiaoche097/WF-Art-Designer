// 来自蒙版PSD生成器-v3，样式仅作用于尺码表的 Shadow DOM。
export const template = `<style>
  :host{
    --bg:#f3f4f6; --panel:#ffffff; --panel2:#f1f2f4; --line:#e3e5ea;
    --txt:#1f2329; --sub:#6b7280; --accent:#3f7fe8; --ok:#22a866; --warn:#d98a1f; --err:#e5484d;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  [hidden]{display:none!important}
  :host{background:var(--bg);color:var(--txt);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;display:block;min-width:0}
  .wrap{max-width:1760px;margin:0 auto}
  h1{font-size:22px;font-weight:700;margin-bottom:6px}
  .desc{color:var(--sub);font-size:13px;margin-bottom:22px;line-height:1.7}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:11px;align-items:stretch}
  @media(max-width:1000px){.grid{grid-template-columns:1fr 1fr}.param-grid{grid-template-columns:1fr 1fr}}
  @media(max-width:640px){.grid{grid-template-columns:1fr}.param-grid{grid-template-columns:1fr}}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px;height:100%;display:flex;flex-direction:column;min-width:0}
  .card.dragover{border-color:var(--accent);background:#e8f0ff}
  .card h2{font-size:15px;margin-bottom:4px}
  .card .hint{font-size:12px;color:var(--sub);margin-bottom:12px;line-height:1.6}
  .drop{border:1.5px dashed var(--line);border-radius:12px;min-height:150px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;cursor:pointer;transition:.15s;background:var(--panel2)}
  .drop:hover,.drop.over{border-color:var(--accent);background:#e8f0ff}
  .drop .ico{font-size:28px;opacity:.7}
  .drop .t{font-size:13px;color:var(--sub)}
  .drop input{display:none}
  .dz{border:1.5px dashed var(--line);border-radius:10px;min-height:96px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;cursor:pointer;transition:.15s;background:var(--panel2);margin-bottom:10px}
  .dz:hover,.dz.over{border-color:var(--accent);background:#e8f0ff}
  .dz .ico{font-size:22px;opacity:.75}
  .dz .t{font-size:12px;color:var(--sub);text-align:center;padding:0 10px;line-height:1.55}
  .dz input{display:none}
  .bigdz{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;cursor:pointer;border:1.5px dashed var(--line);border-radius:12px;background:var(--panel2);transition:.15s;flex:1;min-height:150px;padding:18px}
  .bigdz:hover,.bigdz.over{border-color:var(--accent);background:#e8f0ff}
  .bigdz .ico{color:var(--sub);opacity:.85;line-height:0}
  .bigdz .t{font-size:14px;color:var(--sub);text-align:center;line-height:1.9}
  .bigdz input{display:none}
  .img-tabs{display:flex;gap:8px;margin-bottom:12px}
  .img-mode{display:flex;gap:8px;align-items:center;margin-bottom:10px}
  .img-mode-label{font-size:12px;color:var(--sub);margin-right:2px}
  .mode-chip{background:var(--panel2);color:var(--sub);border:1px solid var(--line);padding:5px 12px;font-size:12px;font-weight:600;border-radius:8px;cursor:pointer}
  .mode-chip.on{background:#e8f0ff;border-color:#b8cdf5;color:#1f4fa3}
  .ref-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  .ref-grid .ref-slot{position:relative;border:1.5px dashed var(--line);border-radius:10px;background:var(--panel2);min-height:78px;display:flex;align-items:center;justify-content:center;cursor:pointer;overflow:hidden;padding:0}
  .ref-grid .ref-slot.wide{grid-column:1/-1;min-height:170px}
  .ref-grid .ref-slot:hover,.ref-grid .ref-slot.over{border-color:var(--accent);background:#f2f6ff}
  .ref-grid .ref-slot img{width:100%;height:100%;object-fit:contain;display:block}
  .ref-grid .ref-slot .slot-hint{font-size:12px;color:var(--sub);text-align:center;line-height:1.7;padding:8px}
  .ref-grid .ref-slot .slot-tag{position:absolute;left:6px;top:6px;font-size:11px;font-weight:700;color:#1f4fa3;background:rgba(232,240,255,.92);border-radius:6px;padding:1px 6px}
  .ref-grid .ref-slot .slot-del{position:absolute;right:6px;top:6px;width:20px;height:20px;border-radius:50%;border:1px solid var(--line);background:#fff;color:#c0392b;font-size:12px;line-height:1;cursor:pointer;padding:0}
  .ref-add{grid-column:1/-1;border:1px dashed var(--line);border-radius:10px;background:none;color:var(--sub);font-size:12px;padding:8px;cursor:pointer}
  .ref-add:hover{border-color:var(--accent);color:#1f4fa3}
  .img-tab{display:inline-flex;align-items:center;gap:6px;background:var(--panel2);color:var(--sub);border:1px solid var(--line);padding:6px 12px;font-size:13px;font-weight:600;border-radius:9px;cursor:pointer}
  .img-tab.on{background:var(--accent);color:#fff;border-color:var(--accent)}
  .img-tab:hover{border-color:var(--accent)}
  .tag-row{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 6px}
  .chip{background:var(--panel2);color:var(--sub);border:1px solid var(--line);padding:4px 8px;font-size:11px;font-weight:600;border-radius:8px;cursor:pointer;letter-spacing:.3px}
  .chip.on{background:var(--accent);color:#fff;border-color:var(--accent)}
  .chip:hover{border-color:var(--accent)}
  .preview{margin-top:12px;display:none;border-radius:10px;overflow:hidden;border:1px solid var(--line);background:#f1f2f4}
  .card.over .preview{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent) inset}
  .preview img{width:var(--zoom,100%);max-width:100%;max-height:440px;object-fit:contain;display:block;margin:0 auto}
  .meta{font-size:12px;color:var(--sub);margin-top:8px;word-break:break-all}
  .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:6px 0}
  .param-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:6px 0}
  .pitem{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
  .pitem label{font-size:11px;color:var(--sub)}
  .pitem select{background:var(--panel2);border:1px solid var(--line);border-radius:8px;color:var(--txt);padding:6px 8px;font-size:12px;min-width:0}
  textarea.inp{width:100%;background:var(--panel2);border:1px solid var(--line);border-radius:10px;color:var(--txt);padding:10px;font-size:13px;font-family:inherit;resize:vertical;min-height:48px}
  select.inp{background:var(--panel2);border:1px solid var(--line);border-radius:8px;color:var(--txt);padding:8px 10px;font-size:13px;flex:1;min-width:0}
  .zoom-row{display:flex;align-items:center;gap:12px;font-size:13px;color:var(--sub)}
  .zoom-row input[type=range]{flex:1;max-width:260px;accent-color:var(--accent)}
  .zoom-row .val{min-width:48px;text-align:right;color:var(--txt)}
  .zoom-row .num{width:62px;background:var(--panel2);border:1px solid var(--line);border-radius:6px;color:var(--txt);padding:5px 6px;font-size:12px;text-align:right}
  .zoom-row .num:focus{outline:none;border-color:var(--accent)}
  .zoom-row .unit{font-size:12px;color:var(--sub);margin-left:-6px}
  .preview-wrap{position:relative;margin-top:12px;border-radius:10px;overflow:hidden;border:1px solid var(--line);background:#f1f2f4;display:inline-block;max-width:100%;cursor:grab}
  .preview-wrap.grabbing{cursor:grabbing}
  .preview-wrap canvas{display:block;width:100%;max-width:100%;transform-origin:center center}
  .preview-wrap .overlay{position:absolute;inset:0;display:none}
  .preview-wrap .overlay.on{display:block}
  .btn-mask{background:var(--panel2);color:var(--txt);border:1px solid var(--line)}
  .btn-mask.on{background:var(--accent);color:#fff;border-color:var(--accent)}
  .seg{background:var(--panel2);color:var(--txt);border:1px solid var(--line);padding:5px 10px;font-size:11.5px;font-weight:600;border-radius:8px}
  .seg.on{background:var(--accent);color:#fff;border-color:var(--accent)}
  .opts{margin-top:18px;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px}
  .opts label{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--sub);margin:8px 0}
  .opts input[type=text]{background:var(--panel2);border:1px solid var(--line);border-radius:8px;color:var(--txt);padding:8px 10px;font-size:13px}
  .actions{margin-top:16px;display:flex;gap:12px;flex-wrap:wrap;align-items:center}
  .svc-mini{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;font-size:12px}
  .svc-mini .meta{color:var(--sub)}
  .svc-mini .login-row{margin-top:0}
  button{border:none;border-radius:10px;padding:12px 22px;font-size:14px;font-weight:600;cursor:pointer;transition:.15s}
  .primary{background:var(--accent);color:#fff}
  .primary:disabled{background:#b9c0cc;cursor:not-allowed}
  /* 主操作统一绿色：下载合并文件、转入调色工具 */
  .primary.go{background:var(--ok)}
  .ghost{background:var(--panel2);color:var(--txt);border:1px solid var(--line)}
  .btn-sm{padding:9px 14px;font-size:12px;border-radius:9px}
  .status{font-size:13px;margin-left:8px;cursor:pointer}
  .status.ok{color:var(--ok)} .status.err{color:var(--err)} .status.warn{color:var(--warn)}
  .result-card{display:none}
  .result-card.show{display:flex;flex-direction:column;height:auto}
  .legend{display:flex;gap:18px;margin-top:12px;font-size:12px;color:var(--sub);flex-wrap:wrap}
  .legend b{color:var(--txt)}
  .download{display:inline-flex;align-items:center;gap:8px;background:var(--ok);color:#fff;padding:12px 22px;border-radius:10px;font-weight:600;text-decoration:none}
  .download.disabled{background:#b9c0cc;pointer-events:none}
  .fileinfo{font-size:12px;color:var(--sub);margin-top:8px}
  .tool-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:12px}
  .dot{width:9px;height:9px;border-radius:50%;background:#666;display:inline-block}
  .dot.on{background:var(--ok)}
  .thumbs{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
  .thumb{width:84px;height:84px;border-radius:10px;overflow:hidden;border:2px solid var(--line);cursor:pointer;background:#f1f2f4;padding:0}
  .thumb.on{border-color:var(--accent)}
  .thumb img{width:100%;height:100%;object-fit:cover;display:block}
  .res-main{flex:1;min-height:220px;display:flex;align-items:center;justify-content:center;border-radius:10px;background:#fff;border:1px solid var(--line);overflow:hidden;margin-top:12px}
  .res-main img{max-width:100%;max-height:100%;object-fit:contain;display:block}
  .res-thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
  .res-thumbs .thumb{width:84px;height:84px;border-radius:10px;overflow:hidden;border:2px solid var(--line);cursor:pointer;background:#f1f2f4;padding:0}
  .res-thumbs .thumb.on{border-color:var(--accent)}
  .res-thumbs .thumb img{width:100%;height:100%;object-fit:contain;display:block}
  .res-count{font-size:12px;font-weight:400;color:var(--sub);margin-left:6px}
  .lightbox{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.86);display:flex;align-items:center;justify-content:center;padding:32px}
  .lightbox[hidden]{display:none}
  .lightbox img{max-width:92%;max-height:92%;border-radius:10px;object-fit:contain;box-shadow:0 10px 40px rgba(0,0,0,.6)}
  .lightbox .lb-close{position:absolute;top:18px;right:22px;width:40px;height:40px;border-radius:50%;background:var(--panel2);color:var(--txt);font-size:22px;line-height:1;display:flex;align-items:center;justify-content:center}
  .login-row{display:flex;gap:8px;margin-top:10px}
  .login-row input{background:var(--panel2);border:1px solid var(--line);border-radius:8px;color:var(--txt);padding:8px 10px;font-size:13px;flex:1;min-width:0}
  .set-block{position:relative;margin-bottom:26px;padding-bottom:6px}
  .set-block .card{position:relative}
  .set-head{font-size:14px;color:var(--sub);margin:0 0 10px;font-weight:600}
  .set-tag{color:var(--accent)}
  /* 每个工作框右下角的「+ / −」：新增一个空白工作框、删除当前工作框 */
  .set-add{position:absolute;right:12px;bottom:12px;width:34px;height:34px;border-radius:50%;
    display:flex;align-items:center;justify-content:center;line-height:1;font-size:22px;font-weight:400;
    background:var(--panel2);color:var(--txt);border:1px solid var(--line);cursor:pointer;
    transition:background .15s,border-color .15s,color .15s}
  .set-add:hover{background:var(--accent);border-color:var(--accent);color:#fff}
  .set-del{right:54px}
  .set-del:hover{background:var(--err);border-color:var(--err);color:#fff}
  .set-del[hidden]{display:none}
  /* 内嵌调色面板 */
  .color-bar{display:flex;gap:12px;align-items:center;margin-bottom:14px;flex-wrap:wrap}
  .color-bar h2{font-size:16px}
  .color-frame{width:100%;height:calc(100vh - 130px);border:1px solid var(--line);border-radius:14px;background:#fff}
  /* ===== 合并布局：上排 OCR+主工具，下排 表格+款式图 ===== */
  .merge-top{display:grid;grid-template-columns:1fr;gap:12px;align-items:stretch;margin-bottom:22px}
  .merge-bottom{display:grid;grid-template-columns:1fr 209px;gap:14px;align-items:start}
  .merge-main,.merge-table{min-width:0}
  .merge-side{display:flex;flex-direction:column;gap:12px;min-width:0;height:100%}
  @media(max-width:1000px){.merge-top,.merge-bottom{grid-template-columns:1fr}}
  .sc-drop{border:1.5px dashed var(--line);border-radius:12px;min-height:260px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;cursor:pointer;background:var(--panel2);overflow:hidden}
  .sc-drop:hover,.sc-drop.over{border-color:var(--accent);background:#e8f0ff}
  .sc-drop .ico{font-size:28px;opacity:.7}
  .sc-drop .t{font-size:13px;color:var(--sub);text-align:center;line-height:1.7;padding:0 12px}
  .sc-drop img{width:100%;height:180px;object-fit:contain;display:block}
  .sc-garment{min-height:250px}
  .sc-garment img{height:250px;object-fit:contain}
  .sc-status{font-size:13px;color:var(--sub);min-height:18px}
  .sc-status.err{color:var(--err)}
  .sc-status.ok{color:var(--ok)}
  .erp-conn{font-weight:600;white-space:nowrap}
  .erp-conn.ok{color:var(--ok)}
  .erp-conn.off{color:var(--sub)}
  .erp-conn.err{color:var(--err)}
  .sc-chips{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin:0 0 10px}
  .sc-title{text-align:center;font-size:20px;font-weight:700;letter-spacing:1px;margin:6px 0 12px}
  .sc-title .unit{font-size:12px;color:var(--sub);font-weight:400;margin-left:6px}
  .erp-links{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px;margin:0 0 10px}
  .link-box{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:9px;border:1px solid;min-width:0}
  .link-box.red,.link-box.yellow{border-color:var(--line);background:var(--panel2)}
  .link-label{font-size:12px;font-weight:600;color:var(--sub);white-space:nowrap}
  .link-url{flex:1;min-width:0;font-size:11px;color:var(--sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .link-box button{flex:none}
  .link-box button[disabled]{opacity:.45;cursor:not-allowed}
  .erp-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 8px}
  .erp-row input[type=text]{flex:1;min-width:150px;background:var(--panel2);border:1px solid var(--line);border-radius:9px;color:var(--txt);padding:9px 12px;font-size:13px}
  .erp-token{display:flex;gap:8px;margin-bottom:8px}
  .erp-login{margin:0 0 10px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--panel2)}
  .erp-login-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:2px}
  .erp-login-head strong{font-size:13px}
  .erp-login .login-row{margin-top:8px}
  .erp-scan-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px}
  .erp-scan-row .ghost{flex:1 1 150px}
  .erp-login .sc-status{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .erp-cap{width:96px;height:36px;flex:none;object-fit:contain;border-radius:6px;background:#fff;border:1px solid var(--line)}
  .erp-login input[type=text],.erp-login input[type=password]{flex:1;min-width:0;background:var(--panel2);border:1px solid var(--line);border-radius:9px;color:var(--txt);padding:9px 12px;font-size:12px}
  .erp-token-box{margin-top:8px;font-size:12px}
  .erp-token-box .login-row{margin-top:6px}
  .erp-token input[type=text],.erp-token input[type=password]{flex:1;background:var(--panel2);border:1px solid var(--line);border-radius:9px;color:var(--txt);padding:9px 12px;font-size:12px}
  .sc-table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px}
  .sc-main-col{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,0.78fr);gap:14px;align-items:start}
  .sc-rec{border:1px solid var(--line);border-radius:12px;overflow:hidden;min-width:0}
  .sc-rec .sc-seg-title{margin:0 14px 8px}
  table.sc.rec-table{min-width:0;width:100%;table-layout:fixed}
  table.sc.rec-table th:first-child{width:50%;text-align:center}
  table.sc.rec-table td:first-child{text-align:center;color:var(--txt);font-weight:400}
  table.sc.rec-table th{padding:13px 10px}
  table.sc.rec-table td{padding:12px 10px;white-space:nowrap}
  @media(max-width:1000px){.sc-main-col{grid-template-columns:1fr}}
  table.sc{width:100%;border-collapse:collapse;font-size:13px;min-width:640px;table-layout:fixed}
  table.sc th{padding:13px 10px;font-weight:600;color:var(--sub);border-bottom:1px solid var(--line);white-space:nowrap;text-align:center}
  table.sc th:first-child{text-align:left;width:17%}
  table.sc td{padding:12px 10px;border-bottom:1px solid var(--line);text-align:center;white-space:nowrap}
  table.sc td:first-child{text-align:left;color:var(--sub);font-weight:600}
  table.sc tr:last-child td{border-bottom:none}
  table.sc tr.hidden{display:none}
  table.sc th[data-col]{cursor:pointer}
  table.sc th.col-off{color:#b0b4bd;background:var(--panel2);opacity:.75}
  table.sc td.col-off{color:#c4c8d1}
  .sc-seg+.sc-seg{margin-top:20px}
  .sc-seg-title{font-size:13px;font-weight:600;color:var(--sub);letter-spacing:.5px;margin:0 4px 8px}
  .sc-rec .sc-seg-title{display:flex;align-items:center;gap:8px}
  .rec-tg{margin-left:auto;font:inherit;font-size:11px;font-weight:600;color:var(--sub);background:var(--panel2,#f5f6f8);border:1px solid var(--line);border-radius:6px;padding:2px 8px;cursor:pointer}
  .rec-tg:hover{color:var(--accent);border-color:var(--accent)}
  .rec-none{font-style:normal;font-weight:400;font-size:11px;color:#a8adb8}
  .sc-seg table.sc{border:1px solid var(--line);border-radius:10px;overflow:hidden}
  .seg.seg-pants{background:var(--panel2)}
  .seg.seg-pants.on{background:var(--accent);color:#fff;border-color:var(--accent)}
  .seg.seg-crowd{background:#eef2f7;color:#33415c;border-color:#dbe3ec;cursor:default}

  :host { --panel:var(--wf-surface,#1b2337); --panel2:var(--wf-surface-raised,#25304a); --bg:transparent; --txt:var(--wf-text,#eee); --line:var(--wf-border,#3d4964); --sub:var(--wf-muted,#b8c4db); --accent:#416fcb; --ok:#42b88c; --err:#e17c76; font-size:12px; container-type:inline-size; }
  .wrap,.merge-main,.merge-table,.set-block,.grid,.card,.pitem,.sc-table-wrap,.merge-side,.merge-bottom,.merge-top {min-width:0}
  .merge-bottom,.sc-main-col {grid-template-columns:minmax(0,1fr);gap:8px}
  .grid {grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
  .grid .result-card {grid-column:1/-1}
  .bigdz {min-height:170px;height:auto;flex:1}
  .card {padding:10px}
  .merge-top {margin-bottom:10px}
  .bigdz:hover,.sc-drop:hover,.preview {background:var(--panel2)}
  .sc-garment {min-height:100px}
  .sc-garment img {height:160px}
  .sc-garment:has(img:not([hidden])) .ico {display:none}
  .tool-row,.actions,.login-row,.svc-mini,.row {flex-wrap:wrap;gap:6px}
  .param-grid {grid-template-columns:repeat(auto-fit,minmax(min(108px,100%),1fr))}
  .pitem {color:var(--sub);font-size:11px}
  button:disabled,select:disabled {opacity:.65;cursor:not-allowed}
  .param-grid select,.erp-row input,.login-row input {min-width:0;max-width:100%}
  .erp-row input {flex:1 1 150px}
  .preview,summary {cursor:pointer}
  .status,.sc-status {overflow-wrap:anywhere}
  table.sc:not(.rec-table) {table-layout:auto;min-width:100%}
  table.sc td,table.sc th {padding:9px}
  #excel {margin:8px 0;color:var(--sub)}
  #excel summary {color:var(--txt);padding:8px 0}
  #excel p {margin:6px 0}
  #excel textarea,#excel select {background:var(--panel);border:1px solid var(--line);border-radius:6px;color:var(--txt);padding:7px}
  #excel textarea {width:100%;min-height:72px;resize:vertical;tab-size:10}
  select option {color:var(--txt);background:var(--panel)}
  @container(max-width:590px) {
    .grid,.erp-links {grid-template-columns:minmax(0,1fr)}
    .sc-chips {gap:4px}
    .erp-row input {flex-basis:100%}
    .card {padding:8px}
  }
</style>
<div class="wrap">

  <div class="merge-top">
    <div class="merge-main">
  <!-- 多套工作框容器 -->
  <div id="sets" style="margin-top:0"></div>

  <!-- 模板：一套三栏 -->
  <template id="tplSet">
    <div class="grid">
      <!-- ① 底图 -->
      <div class="card" data-ref="baseCard">
        <div class="img-mode">
          <span class="img-mode-label">参考图</span>
          <button type="button" class="mode-chip on" data-ref="modeSingle" title="一张底图 + 可选线稿参考图">单图</button>
          <button type="button" class="mode-chip" data-ref="modeMulti" title="套装可拆成上衣/裤子多张参考图">多图</button>
        </div>
        <div class="img-tabs" data-ref="tabsRow">
          <button type="button" class="img-tab on" data-ref="tabBase">① 底图</button>
          <button type="button" class="img-tab" data-ref="tabR2">② 底图</button>
        </div>
        <label class="bigdz" data-ref="bigdz">
          <span class="ico">
            <svg viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
              <rect x="7" y="10" width="34" height="28" rx="4"/>
              <circle cx="17" cy="19" r="3"/>
              <path d="M9 33l10-10 7 7 5-5 8 8"/>
            </svg>
          </span>
          <span class="t">点击上传图片<br>或将图片拖拽到此处</span>
          <input type="file" data-ref="fileIn2" accept="image/*">
        </label>
        <div class="ref-grid" data-ref="refGrid" hidden></div>
        <div class="preview" data-ref="prevBase"><img data-ref="imgBase" alt="底图预览"></div>
        <div class="meta" data-ref="metaBase"></div>
        <div class="svc-mini" data-ref="svcMini"></div>
      </div>

      <!-- ② AI 蒙版 -->
      <div class="card">
        <div class="row svc-seg-row" data-ref="svcSegMount" style="margin:0 0 8px"></div>
        <div class="tag-row" data-ref="nounRow"></div>
        <div class="tag-row" data-ref="tagRow"></div>
        <textarea class="inp" data-ref="prompt" placeholder="描述要标注的部位…"></textarea>
        <div class="row">
          <select class="inp" data-ref="selModel"><option value="">加载模型…</option></select>
        </div>
        <div class="param-grid" data-ref="paramRow"></div>
        <p class="meta" data-ref="paramNotice"></p>
        <div class="tool-row">
          <button class="primary" data-ref="btnGenMask" title="一键运行全部工作框">生成</button>
          <button class="ghost btn-sm" data-ref="btnRegenOne" title="只重新生成这一套，其它工作框完全不动">↻ 单独重生成</button>
          <span class="status" data-ref="maskStatus"></span>
        </div>
        <div class="res-thumbs" data-ref="resGrid"></div>
      </div>

      <!-- ③ 结果 -->
      <div class="card result-card" data-ref="result">
        <h2>③ 生成结果 <span class="res-count" data-ref="resMeta"></span></h2>
        <div class="res-main" data-ref="resMainBox"><img data-ref="resMain" alt="结果大图"></div>
        <div class="tool-row res-actions">
          <button class="ghost btn-sm" data-ref="btnResZoom" title="打开大图查看">🔍 放大查看</button>
          <button class="ghost btn-sm" data-ref="btnResPlace" title="把选中的结果放进当前 Photoshop 文档">⤵ 置入 PS</button>
          <span class="status" data-ref="resStatus"></span>
        </div>
      </div>
    </div>
  </template>

  <div class="actions"><button class="ghost" id="addSet">＋ 新增工作框</button><button class="ghost" id="retrySvc">刷新连接</button>
    <span class="status" id="status"></span>
  </div>

  <!-- 服务状态节点容器（初始化后移入第一套底图卡下方） -->
  <div id="svcCard" style="display:none">
    <span class="dot" id="svcDot"></span>
    <span class="status" id="svcStatus">检测本地服务…</span>
    <span class="meta" id="svcHint"></span>
    <div class="login-row" id="loginRow" hidden>
      <input type="text" id="inUser" placeholder="账号" autocomplete="username">
      <input type="password" id="inPass" placeholder="密码" autocomplete="current-password">
      <button class="ghost" id="btnLogin" style="padding:8px 14px">登录</button>
    </div>
  </div>
    </div><!-- /merge-main -->
  </div><!-- /merge-top -->

  <div class="merge-bottom">
    <div class="merge-table">
      <div class="sc-chips" id="scChips"></div>
      <div class="erp-links">
        <div class="link-box red">
          <span class="link-label">自检数据</span>
          <span class="link-url" id="linkSkc">--</span>
          <button type="button" class="ghost btn-sm" id="btnSkcLink" disabled>跳转</button>
        </div>
        <div class="link-box yellow">
          <span class="link-label">前台在售尺码</span>
          <span class="link-url" id="linkShop">--</span>
          <button type="button" class="ghost btn-sm" id="btnShopLink" disabled>跳转</button>
        </div>
      </div>
      <div class="sc-title">SIZE CHART <span class="unit">(INCH)</span></div>
      <div class="erp-row">
        <input type="text" id="erpSpu" placeholder="输入款号，如 EZtrd136" autocomplete="off">
        <button type="button" class="ghost btn-sm" id="btnErpFetch">从 ERP 取码</button>
        <button type="button" class="ghost btn-sm" id="btnErpCred" title="账号密码 + 验证码登录，或粘贴浏览器令牌">ERP 登录</button>
      </div>

      <div class="erp-login" id="erpLogin" hidden>
        <div class="erp-login-head">
          <strong>ERP 登录（erp.gzwfkj.com）</strong>
          <button type="button" class="ghost btn-sm" id="btnErpLoginClose">收起</button>
        </div>
        <div class="erp-scan-row">
          <button type="button" class="ghost btn-sm" id="btnErpScanOpen" title="在浏览器里完成钉钉扫码登录">① 打开 ERP 登录页</button>
          <button type="button" class="ghost btn-sm" id="btnErpScanSync" title="读取浏览器里刚扫码得到的登录态">② 我已扫码，同步登录态</button>
        </div>
        <div class="login-row">
          <input type="text" id="erpUser" placeholder="ERP 账号" autocomplete="username">
          <input type="password" id="erpPass" placeholder="密码" autocomplete="current-password">
        </div>
        <div class="login-row">
          <img id="erpCap" class="erp-cap" alt="验证码">
          <input type="text" id="erpCode" placeholder="输入验证码" autocomplete="off" maxlength="8">
          <button type="button" class="ghost btn-sm" id="btnErpCapReload">换一张</button>
        </div>
        <div class="login-row">
          <button type="button" class="primary" id="btnErpLogin">登录 ERP</button>
          <span class="sc-status" id="erpLoginMsg" role="status"></span>
        </div>
        <details class="erp-token-box"><summary>用浏览器令牌登录（免验证码）</summary>
          <div class="login-row">
            <input type="text" id="erpToken" placeholder="粘贴浏览器里的 access_token" autocomplete="off">
            <button type="button" class="ghost btn-sm" id="btnErpToken">保存令牌</button>
          </div>
        </details>
      </div>

      <div class="sc-status"><span id="erpConn" class="erp-conn"></span> <span id="erpStatus"></span></div>
      <div id="excel"></div>
      <div class="sc-main-col">
        <div class="sc-table-wrap" id="scTable"></div>
        <div class="sc-rec" id="scRec"></div>
      </div>
    </div>
    <aside class="merge-side">
      <label class="sc-drop sc-garment" id="scImgDrop">
        <span class="ico">＋</span>
        <span class="t" id="scImgPh">点击或拖拽上传款式图</span>
        <img id="scImg" hidden crossorigin="anonymous" alt="garment">
        <input type="file" id="scImgFile" accept="image/*" hidden>
      </label>
      <button type="button" class="ghost" id="clearImage">移除款式图</button>
      <div class="tool-row"><button class="ghost" id="previewPc">电脑端预览</button><button class="ghost" id="previewMobile">手机端预览</button></div>
      <div class="tool-row">
        <button type="button" class="primary" id="psdPc">下载电脑端 PSD</button>
        <button type="button" class="primary" id="psdMobile">下载手机端 PSD</button>
      </div>
      <p class="meta" id="psdHint">分层 PSD 使用 Arial。网页版下载后可用 Photoshop 打开。</p>
      <button type="button" class="ghost" id="btnExportPsb">导出电脑端 PSB（1464 × 600）</button>
      <button type="button" class="ghost" id="btnExportMobile">导出手机端 PSB（600 × 450）</button>
      <div class="sc-status" id="psbStatus" style="font-size:12px;color:var(--sub);min-height:18px"></div>
    </aside>
  </div>
</div>

<!-- 点击放大灯箱 -->
<div class="lightbox" id="lightbox" hidden>
  <button type="button" class="lb-close" id="lbClose" title="关闭">×</button>
  <img id="lbImg" alt="放大预览">
</div>
`;
