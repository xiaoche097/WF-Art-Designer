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

function section(text, name, unit) {
    const lines = text.trim().split(/\r?\n/).filter(line => line.trim());
    const cells = lines.map(line => line.split(line.includes("\t") ? "\t" : /[,，]/).map(v => v.trim()));
    const [heads, ...rows] = cells;
    if (heads.length < 2 || !rows.length || heads.some(h => !h)) throw Error(name + "需要表头、尺码和部位数据");
    if (new Set(heads).size !== heads.length) throw Error(name + "的表头不能重复");
    const sizes = new Set();
    heads[0] = "SIZE (US)";
    const values = rows.map(([size,...parts],i) => {
        if (!size || sizes.has(size.toUpperCase()) || parts.length !== heads.length - 1)
            throw Error(name + "第 " + (i+2) + " 行尺码为空、重复或列数不符");
        sizes.add(size.toUpperCase());
        const numbers = parts.map(value => {
            if (!value || value === "--") return "--";
            if (!/^\d*\.?\d+$/.test(value) || !Number.isFinite(Number(value)) || Number(value)<=0)
                throw Error(name + " " + size + " 的测量值须为正数或 --");
            return (Number(value) / (unit === "cm" ? 2.54 : 1)).toFixed(1);
        });
        if (numbers.every(v=>v==="--")) throw Error(name + " " + size + " 缺少测量值");
        return [size,...numbers];
    });
    return {heads,rows:values};
}

export function parseChart(top, pants, unit) {
    const empty = {heads:[],rows:[]};
    if (!top.trim() && !pants.trim()) throw Error("请先填写尺码数据");
    const a = top.trim() ? section(top,"主表",unit) : empty;
    const b = pants.trim() ? section(pants,"裤子",unit) : empty;
    if (a.rows.length && b.rows.length && (a.rows.length !== b.rows.length || a.rows.some((r,i)=>r[0]!==b.rows[i][0])))
        throw Error("套装上下表的尺码和顺序需一致");
    return {top:a,pants:b};
}

export function fromErp(data) {
    if (!Array.isArray(data?.sizes) || !data.sizes.length) throw Error("ERP 未返回尺码");
    const key = value => String(value).split("(")[0].trim().toUpperCase();
    const active = new Set((data.available || []).map(key));
    const indices = data.sizes.map((_,i)=>i).filter(i=>!active.size || active.has(key(data.sizes[i])));
    if (!indices.length) throw Error("在售尺码和测量表不匹配，请核对款号");
    function convert(parts) {
        if (!parts?.length) return "";
        if (parts.some(p=>!p.part || !Array.isArray(p.values))) throw Error("ERP 部位数据不完整");
        return [["SIZE (US)",...parts.map(p=>p.part)],...indices.map(i=>[
            normSizeLabel(data.sizes[i]),...parts.map(p=>p.values[i] ?? "--")
        ])].map(row=>row.join("\t")).join("\n");
    }
    const top = convert(data.sections?.top?.rows ?? data.rows);
    const pants = convert(data.sections?.pants?.rows);
    parseChart(top,pants,"inch");
    return {top:top || pants,pants:top ? pants : ""};
}
