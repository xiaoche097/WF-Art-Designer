import test from "node:test";
import assert from "node:assert/strict";
import { fromErp, parseChart } from "./data.js";

test("Excel input and inch conversion retain missing measurements", () => {
    const table = parseChart("Size\tChest\tLength\r\nS\t76.2\t\r\nM\t81.28\t50.8", "", "cm");
    assert.deepEqual(table.top.rows, [["S","30.0","--"],["M","32.0","20.0"]]);
});

test("ERP parts are transposed, filtered to available sizes and aligned across a suit", () => {
    const tables = fromErp({ sizes:["XS","M","L"],available:["m","L"],sections:{
        top:{rows:[{part:"Chest",values:[33,37,40]}]},
        pants:{rows:[{part:"Waist",values:[26,30,32]}]}
    }});
    const result = parseChart(tables.top,tables.pants,"inch");
    assert.deepEqual(result.top.rows,[["M (8-10)","37.0"],["L (12-14)","40.0"]]);
    assert.deepEqual(result.pants.rows,[["M (8-10)","30.0"],["L (12-14)","32.0"]]);
});

test("reject mismatched sizes, malformed values and empty imports", () => {
    assert.throws(()=>parseChart("Size,Chest\nS,30","Size,Waist\nL,32","inch"),/顺序/);
    for (const row of ["S,abc","S,0","S,--","S,34,32","S,30\nS,34"]) {
        assert.throws(()=>parseChart("Size,Chest\n"+row,"","inch"));
    }
    assert.throws(()=>fromErp({sizes:["S"],available:["M"]}),/不匹配/);
    assert.throws(()=>fromErp({sizes:[]}),/未返回/);
});
