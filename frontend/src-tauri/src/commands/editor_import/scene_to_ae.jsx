(function (job) {
    var project = app.project;
    var comp = project && project.activeItem;
    if (!(comp instanceof CompItem)) {
        alert("AMVerge: Open a composition in After Effects and send the scene again.");
        return;
    }
    var at = comp.time;
    if (at < 0 || at >= comp.duration) {
        alert("AMVerge: Move the playhead inside the composition.");
        return;
    }
    var file = new File(job.path);
    if (!file.exists && job.path.indexOf("%") !== -1) file = new File(job.path.replace(/%/g, "%25"));
    var footage = null, layer = null, imported = false;
    app.beginUndoGroup("AMVerge - Send scene to After Effects");
    try {
        for (var i = 1; i <= project.numItems; i++) {
            var item = project.item(i);
            if (item instanceof FootageItem && item.file && !item.footageMissing &&
                item.file.fsName.toLowerCase() === file.fsName.toLowerCase()) {
                footage = item;
                break;
            }
        }
        if (!footage) {
            var options = new ImportOptions(file);
            options.sequence = false;
            options.importAs = ImportAsType.FOOTAGE;
            footage = project.importFile(options);
            imported = true;
        }
        var dt = footage.frameDuration;
        if (!footage.hasVideo || !(dt > 0)) throw new Error("No video track found.");
        var start = Math.round(job.start / dt) * dt;
        var end = Math.min(footage.duration, Math.round(job.end / dt) * dt);
        if (end <= start) throw new Error("Scene outside the source duration.");
        layer = comp.layers.add(footage);
        layer.startTime = at - start;
        layer.inPoint = at;
        layer.outPoint = at + (end - start);
    } catch (err) {
        try { if (layer) layer.remove(); } catch (_) {}
        try { if (imported && footage) footage.remove(); } catch (_) {}
        alert("AMVerge: " + err.toString());
    } finally {
        app.endUndoGroup();
    }
})
