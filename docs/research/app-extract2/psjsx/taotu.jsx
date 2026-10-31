function log(msg) {
    var logFilePath = "E:/code/project/temu-system/electron-egg/logs/ps.txt";
    var f = new File(logFilePath);
    f.open("a");
    f.writeln(msg);
    f.close();
}

function closeAll() {
    while (app.documents.length) {
        app.activeDocument.close(SaveOptions.DONOTSAVECHANGES);
    }
}

function removeOtherLayers(parent, keepLayer) {
    for (var i = parent.layers.length - 1; i >= 0; i -= 1) {
        var layer = parent.layers[i];
        if (layer === keepLayer) {
            continue;
        }
        try {
            layer.allLocked = false;
        } catch (e) {}
        try {
            if (layer.typename === "ArtLayer" && layer.isBackgroundLayer) {
                layer.isBackgroundLayer = false;
            }
        } catch (e) {}
        try {
            layer.remove();
        } catch (e) {
            log("删除智能对象旧图层失败: " + layer.name + ", " + e.message);
        }
    }
}

function convertLinkedSmartObjectToEmbedded(doc, smartObjectLayer) {
    doc.activeLayer = smartObjectLayer;
    try {
        executeAction(
            stringIDToTypeID("placedLayerConvertToEmbedded"),
            undefined,
            DialogModes.NO
        );
        return doc.activeLayer;
    } catch (e) {
        return smartObjectLayer;
    }
}

function rasterizeLayerForSmartObjectSave(doc, layer) {
    doc.activeLayer = layer;
    try {
        layer.rasterize(RasterizeType.ENTIRELAYER);
    } catch (e) {
        log("栅格化智能对象内容失败: " + layer.name + ", " + e.message);
    }
    return doc.activeLayer;
}

// 打开并替换图层 - 保持智能对象属性
function openAndReplaceInSmartObject(
    smartObjectLayer,
    newContentFile,
    scaleMode,
    keepCanvasSize,
    alignmentMode,
    ppiAdjust
) {
    var originalParentDoc = app.activeDocument;
    originalParentDoc.activeLayer = smartObjectLayer;
    var idplacedLayerEditContents = stringIDToTypeID(
        "placedLayerEditContents"
    );
    executeAction(idplacedLayerEditContents, undefined, DialogModes.NO);
    var smartDoc = app.activeDocument;
    var pastedLayer = null;
    try {
        var idPlc = charIDToTypeID("Plc ");
        var desc = new ActionDescriptor();
        desc.putPath(charIDToTypeID("null"), new File(newContentFile));
        desc.putBoolean(charIDToTypeID("Lnk "), false);
        executeAction(idPlc, desc, DialogModes.NO);
        pastedLayer = smartDoc.activeLayer;
    } catch (e) {
        try {
            var placedDoc = app.open(newContentFile);
            placedDoc.selection.selectAll();
            placedDoc.selection.copy();
            placedDoc.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = smartDoc;
            smartDoc.paste();
            pastedLayer = smartDoc.activeLayer;
        } catch (e2) {
            smartDoc.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = originalParentDoc;
            throw new Error("导入图片失败: " + e2.message);
        }
    }

    var layer = smartDoc.activeLayer;
    try {
        layer.allLocked = false;
    } catch (e) {}

    var bounds = layer.bounds;
    var sourceWidth = bounds[2].value - bounds[0].value;
    var sourceHeight = bounds[3].value - bounds[1].value;
    var targetWidth = smartDoc.width.value;
    var targetHeight = smartDoc.height.value;
    if (!keepCanvasSize) {
        try {
            layer.trim(TrimType.TRANSPARENT, true, true, true, true);
            var trimmedBounds = layer.bounds;
            sourceWidth =
                trimmedBounds[2].value - trimmedBounds[0].value;
            sourceHeight =
                trimmedBounds[3].value - trimmedBounds[1].value;
        } catch (e) {}
    }

    var scaleX = 100;
    var scaleY = 100;
    if (
        scaleMode === "proportional" ||
        scaleMode === "fill"
    ) {
        scaleX = (targetWidth / sourceWidth) * 100;
        scaleY = (targetHeight / sourceHeight) * 100;
        var scale = Math.max(scaleX, scaleY);
        scaleX = scaleY = scale;
    } else if (scaleMode === "fit") {
        scaleX = (targetWidth / sourceWidth) * 100;
        scaleY = (targetHeight / sourceHeight) * 100;
        var scale = Math.min(scaleX, scaleY);
        scaleX = scaleY = scale;
    } else if (scaleMode === "exact") {
        scaleX = (targetWidth / sourceWidth) * 100;
        scaleY = (targetHeight / sourceHeight) * 100;
    } else if (scaleMode === "width") {
        scaleX = scaleY = (targetWidth / sourceWidth) * 100;
    } else if (scaleMode === "height") {
        scaleX = scaleY = (targetHeight / sourceHeight) * 100;
    } else {
        scaleX = (targetWidth / sourceWidth) * 100;
        scaleY = (targetHeight / sourceHeight) * 100;
        var scale = Math.max(scaleX, scaleY);
        scaleX = scaleY = scale;
    }
    if (
        Math.abs(scaleX - 100) > 0.01 ||
        Math.abs(scaleY - 100) > 0.01
    ) {
        try {
            layer.resize(scaleX, scaleY, AnchorPosition.MIDDLECENTER);
            alignLayer(smartDoc, layer, targetWidth, targetHeight, alignmentMode);
        } catch (e) {}
    }
    layer = rasterizeLayerForSmartObjectSave(smartDoc, layer);
    removeOtherLayers(smartDoc, layer);
    smartDoc.save();
    smartDoc.close(SaveOptions.DONOTSAVECHANGES);
}

function alignLayer(doc, layer, targetWidth, targetHeight, alignMode) {
    var bounds = layer.bounds;
    var layerWidth = bounds[2].value - bounds[0].value;
    var layerHeight = bounds[3].value - bounds[1].value;
    var layerLeft = bounds[0].value;
    var layerTop = bounds[1].value;
    var deltaX = 0;
    var deltaY = 0;
    alignMode = alignMode.toLowerCase();
    if (
        alignMode.indexOf("left") !== -1 ||
        alignMode === "left"
    ) {
        deltaX = -layerLeft;
    } else if (
        alignMode.indexOf("right") !== -1 ||
        alignMode === "right"
    ) {
        deltaX = targetWidth - layerWidth - layerLeft;
    } else {
        deltaX = (targetWidth - layerWidth) / 2 - layerLeft;
    }
    if (alignMode.indexOf("top") !== -1 || alignMode === "top") {
        deltaY = -layerTop;
    } else if (
        alignMode.indexOf("bottom") !== -1 ||
        alignMode === "bottom"
    ) {
        deltaY = targetHeight - layerHeight - layerTop;
    } else {
        deltaY = (targetHeight - layerHeight) / 2 - layerTop;
    }
    if (Math.abs(deltaX) > 0.1 || Math.abs(deltaY) > 0.1) {
        layer.translate(deltaX, deltaY);
    }
}


function exportWebPng(doc, outputName, outputFolder, format) {
    var webSaveFolder = new Folder(outputFolder);
    var webOutputPath = new File(
        webSaveFolder.fsName + "/" + outputName
    );
    var exportOptions = new ExportOptionsSaveForWeb();
    var lowerOutputName = outputName.toLowerCase();
    if (format === "png" || lowerOutputName.match(/\.png$/)) {
        exportOptions.format = SaveDocumentType.PNG;
        exportOptions.PNG8 = false;
        exportOptions.transparency = true;
    } else {
        exportOptions.format = SaveDocumentType.JPEG;
        exportOptions.quality = 80;
    }
    doc.exportDocument(
        webOutputPath,
        ExportType.SAVEFORWEB,
        exportOptions
    );
}

function findLayerByNameRecursive(parent, layerName) {
    for (var i = 0; i < parent.layers.length; i += 1) {
        var layer = parent.layers[i];
        if (layer.typename === "ArtLayer" && layer.name === layerName) {
            return layer;
        } else if (layer.typename === "LayerSet") {
            var found = findLayerByNameRecursive(layer, layerName);
            if (found) {
                return found;
            }
        }
    }
    return null;
}

function GetSmartObjectLayerCount(data) {
    app.preferences.rulerUnits = Units.PIXELS;
    // 不提示任何弹窗，以免卡住
    app.displayDialogs = DialogModes.NO;
    closeAll();

    var psdPath = data.psdPath;
    var layerPrefixName = data.layerPrefixName || "";

    var doc = app.open(File(psdPath));
    var smartObjetLayers = [];
    for (var k = 0; k < doc.layers.length; k += 1) {
        if (doc.layers[k].kind === LayerKind.SMARTOBJECT) {
            if (layerPrefixName && doc.layers[k].name.indexOf(layerPrefixName) === -1){
                continue;
            }
            smartObjetLayers.push(doc.layers[k]);
            continue;
        }
    }

    doc.close(SaveOptions.DONOTSAVECHANGES)

    return smartObjetLayers.length;
}

function Taotu(data) {
    app.preferences.rulerUnits = Units.PIXELS;
    // 不提示任何弹窗，以免卡住
    app.displayDialogs = DialogModes.NO;
    closeAll();

    var psdPath = data.psdPath;
    var imagePaths = data.imagePaths;
    var outputFolder = data.outputFolder;
    var outputName = data.outputName;
    // 图层前缀名称
    var layerPrefixName = data.layerPrefixName || "";
    // proportional: 按原图片等比例缩放 width: 按原图片宽度等比例缩放 height: 按原图片高度等比例缩放  exact: 按原图片大小缩放
    var scaleMode = data.scaleMode || "proportional";
    // 是否保留透明图四周空白 true 保留 false 不保留
    var keepCanvasSize = data.keepCanvasSize || false;
    // 对齐方式 topLeft topCenter topRight middleLeft middleCenter middleRight bottomLeft bottomCenter bottomRight
    var alignmentMode = data.alignmentMode || "middleCenter";
    // 是否自动调整分辨率差异
    var ppiAdjust = data.ppiAdjust || true;

    var doc = app.open(File(psdPath));

    try {
        var smartObjetLayers = [];
        for (var k = 0; k < doc.layers.length; k += 1) {
            if (doc.layers[k].kind === LayerKind.SMARTOBJECT) {
                if (layerPrefixName && doc.layers[k].name.indexOf(layerPrefixName) === -1){
                    continue;
                }
                smartObjetLayers.push(doc.layers[k]);
            }
        }

        if (imagePaths.length < smartObjetLayers.length){
            throw new Error("图片数量与图层数量不一致: " + imagePaths.length + "," + smartObjetLayers.length);
        }

        for (var i = 0; i < smartObjetLayers.length; i += 1) {
            var smartObjectLayer = smartObjetLayers[i];
            log("处理组: " + smartObjectLayer.name);
            log("处理组kind: " + smartObjectLayer.typename);
            smartObjectLayer = convertLinkedSmartObjectToEmbedded(doc, smartObjectLayer);
            openAndReplaceInSmartObject(
                smartObjectLayer,
                imagePaths[i],
                scaleMode,
                keepCanvasSize,
                alignmentMode,
                ppiAdjust
            );
            smartObjectLayer.visible = false;
        }

        exportWebPng(doc, outputName, outputFolder);

        return "success";
    }finally {
        doc.close(SaveOptions.DONOTSAVECHANGES)
    }
}
