#target photoshop

(function () {
    var doc = app.activeDocument;
    var name = "白底检验 · WF";
    var s = stringIDToTypeID;
    if (doc.mode !== DocumentMode.RGB) throw Error("白底检验需要 RGB 颜色模式。");

    var before = doc.activeHistoryState;
    try {
        var top = doc.layers[0];
        for (var i = 0; i < doc.layers.length; i++) {
            var layer = doc.layers[i];
            if (layer.name === name && layer.typename === "ArtLayer" && layer.kind === LayerKind.CURVES) {
                if (!layer.visible && i > 0) layer.move(top, ElementPlacement.PLACEBEFORE);
                layer.visible = !layer.visible;
                return;
            }
        }

        // An active selection would become a partial adjustment mask.
        var selected = false;
        try { selected = !!doc.selection.bounds; } catch (noSelection) {}
        var saved;
        if (selected) {
            saved = doc.channels.add();
            doc.selection.store(saved);
            doc.selection.deselect();
        }
        doc.activeLayer = top;
        doc.activeChannels = doc.componentChannels;
        var make = new ActionDescriptor();
        var target = new ActionReference();
        target.putClass(s("adjustmentLayer"));
        make.putReference(s("null"), target);
        var options = new ActionDescriptor();
        options.putString(s("name"), name);
        options.putObject(s("type"), s("curves"), new ActionDescriptor());
        make.putObject(s("using"), s("adjustmentLayer"), options);
        executeAction(s("make"), make, DialogModes.NO);

        var check = doc.activeLayer;
        if (check.typename !== "ArtLayer" || check.kind !== LayerKind.CURVES) throw Error("无法创建检验曲线。");
        if (doc.layers[0].id !== check.id) check.move(top, ElementPlacement.PLACEBEFORE);
        var inputs = [0, 28, 57, 91, 125, 154, 185, 207, 232, 255];
        var points = new ActionList();
        for (var j = 0; j < inputs.length; j++) {
            var point = new ActionDescriptor();
            point.putDouble(s("horizontal"), inputs[j]);
            point.putDouble(s("vertical"), j % 2 ? 255 : 0);
            points.putObject(s("paint"), point);
        }
        var channel = new ActionReference();
        channel.putEnumerated(s("channel"), s("channel"), s("composite"));
        var adjustment = new ActionDescriptor();
        adjustment.putReference(s("channel"), channel);
        adjustment.putList(s("curve"), points);
        var adjustments = new ActionList();
        adjustments.putObject(s("curvesAdjustment"), adjustment);
        var curves = new ActionDescriptor();
        curves.putEnumerated(s("presetKind"), s("presetKindType"), s("presetKindCustom"));
        curves.putList(s("adjustment"), adjustments);
        var current = new ActionReference();
        current.putEnumerated(s("adjustmentLayer"), s("ordinal"), s("targetEnum"));
        var set = new ActionDescriptor();
        set.putReference(s("null"), current);
        set.putObject(s("to"), s("curves"), curves);
        executeAction(s("set"), set, DialogModes.NO);
        if (saved) {
            doc.selection.load(saved);
            saved.remove();
        }
    } catch (error) {
        doc.activeHistoryState = before;
        throw error;
    }
})();
