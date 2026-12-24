// ==================== SHARED HELPERS ====================
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ==================== TOP NAV TABS ====================
const navTabs = document.querySelectorAll(".nav-tab");
const logoTopActions = document.getElementById("logoTopActions");

navTabs.forEach((btn) => {
  btn.onclick = () => {
    const target = btn.dataset.tab;
    navTabs.forEach((b) => b.classList.toggle("active", b === btn));
    document.getElementById("tab-logo").classList.toggle("hidden", target !== "logo");
    document.getElementById("tab-bg").classList.toggle("hidden", target !== "bg");
    document.getElementById("tab-image").classList.toggle("hidden", target !== "image");
    document.getElementById("tab-pdf").classList.toggle("hidden", target !== "pdf");
    logoTopActions.classList.toggle("hidden", target !== "logo");
    if (target === "logo" && state.activeIndex >= 0 && state.viewMode === "edit") {
      requestAnimationFrame(syncMaskCanvasOverlay);
    }
  };
});

// ==================== TAB 1: AI LOGO REMOVER ====================
const state = {
  items: [],
  activeIndex: -1,
  tool: "rect",
  drawing: false,
  startPt: null,
  currentStroke: null,
  viewMode: "edit",
};

const els = {
  fileInput: document.getElementById("fileInput"),
  dropZone: document.getElementById("dropZone"),
  emptyState: document.getElementById("emptyState"),
  editorWrap: document.getElementById("editorWrap"),
  imageCanvas: document.getElementById("imageCanvas"),
  maskCanvas: document.getElementById("maskCanvas"),
  resultPreviewImg: document.getElementById("resultPreviewImg"),
  thumbStrip: document.getElementById("thumbStrip"),
  currentFileLabel: document.getElementById("currentFileLabel"),
  toolRect: document.getElementById("toolRect"),
  toolBrush: document.getElementById("toolBrush"),
  undoBtn: document.getElementById("undoBtn"),
  clearBtn: document.getElementById("clearBtn"),
  brushSize: document.getElementById("brushSize"),
  brushSizeVal: document.getElementById("brushSizeVal"),
  autoGeminiMaskBtn: document.getElementById("autoGeminiMaskBtn"),
  autoGeminiRunBtn: document.getElementById("autoGeminiRunBtn"),
  applyAllBtn: document.getElementById("applyAllBtn"),
  methodSelect: document.getElementById("methodSelect"),
  radiusInput: document.getElementById("radiusInput"),
  radiusVal: document.getElementById("radiusVal"),
  expandInput: document.getElementById("expandInput"),
  expandVal: document.getElementById("expandVal"),
  outputFormat: document.getElementById("outputFormat"),
  previewBtn: document.getElementById("previewBtn"),
  clearAllImagesBtn: document.getElementById("clearAllImagesBtn"),
  processAllBtn: document.getElementById("processAllBtn"),
  downloadSingleBtn: document.getElementById("downloadSingleBtn"),
  downloadZipBtn: document.getElementById("downloadZipBtn"),
  statusText: document.getElementById("statusText"),
  tabEdit: document.getElementById("tabEdit"),
  tabResult: document.getElementById("tabResult"),
};

function setStatus(msg) {
  els.statusText.textContent = msg;
}

function getSettings() {
  return {
    method: els.methodSelect.value,
    radius: Number(els.radiusInput.value),
    expandPx: Number(els.expandInput.value),
    outputFormat: els.outputFormat.value,
  };
}

async function addFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;

  setStatus(`Loading ${files.length} image(s)...`);
  for (const file of files) {
    const dataUrl = await readFileAsDataUrl(file);
    const imgEl = await loadImage(dataUrl);
    state.items.push({
      id: crypto.randomUUID(),
      name: file.name,
      imageData: dataUrl,
      width: imgEl.naturalWidth,
      height: imgEl.naturalHeight,
      imgEl,
      shapes: [],
      resultDataUrl: null,
      resultName: null,
    });
  }

  if (state.activeIndex === -1) state.activeIndex = 0;
  els.emptyState.classList.add("hidden");
  els.editorWrap.classList.remove("hidden");
  els.thumbStrip.classList.remove("hidden");
  els.clearAllImagesBtn.disabled = false;
  els.autoGeminiMaskBtn.disabled = false;
  els.autoGeminiRunBtn.disabled = false;
  els.applyAllBtn.disabled = false;
  els.previewBtn.disabled = false;
  els.processAllBtn.disabled = false;
  els.downloadZipBtn.classList.add("hidden");

  renderActive();
  renderThumbs();
  setStatus(`Loaded ${state.items.length} image(s). Click 'Auto-Remove Gemini' or draw a mask.`);
}

function syncMaskCanvasOverlay() {
  const rect = els.imageCanvas.getBoundingClientRect();
  const parentRect = els.imageCanvas.parentElement.getBoundingClientRect();
  els.maskCanvas.style.width = `${rect.width}px`;
  els.maskCanvas.style.height = `${rect.height}px`;
  els.maskCanvas.style.left = `${rect.left - parentRect.left}px`;
  els.maskCanvas.style.top = `${rect.top - parentRect.top}px`;
}

function drawMaskOverlay(previewRect = null) {
  const item = state.items[state.activeIndex];
  if (!item) return;

  const ctx = els.maskCanvas.getContext("2d");
  const w = els.maskCanvas.width;
  const h = els.maskCanvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "rgba(255, 72, 72, 0.52)";
  ctx.strokeStyle = "rgba(255, 72, 72, 0.9)";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const drawShape = (s) => {
    if (s.type === "rect") {
      ctx.fillRect(s.x * w, s.y * h, s.w * w, s.h * h);
      ctx.lineWidth = 2;
      ctx.strokeRect(s.x * w, s.y * h, s.w * w, s.h * h);
    } else if (s.type === "stroke" && s.points.length > 0) {
      const lw = Math.max(2, s.size * Math.max(w, h) * 2);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(s.points[0][0] * w, s.points[0][1] * h);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i][0] * w, s.points[i][1] * h);
      }
      if (s.points.length === 1) ctx.lineTo(s.points[0][0] * w + 0.1, s.points[0][1] * h);
      ctx.stroke();
    }
  };

  for (const s of item.shapes) drawShape(s);
  if (state.currentStroke) drawShape(state.currentStroke);
  if (previewRect) drawShape(previewRect);
}

function setViewMode(mode) {
  state.viewMode = mode;
  const item = state.items[state.activeIndex];
  const showResult = mode === "result" && item && item.resultDataUrl;

  els.tabEdit.classList.toggle("active", !showResult);
  els.tabResult.classList.toggle("active", showResult);
  els.imageCanvas.classList.toggle("hidden", showResult);
  els.maskCanvas.classList.toggle("hidden", showResult);
  els.resultPreviewImg.classList.toggle("hidden", !showResult);

  if (showResult) {
    els.resultPreviewImg.src = item.resultDataUrl;
  } else {
    requestAnimationFrame(syncMaskCanvasOverlay);
  }
}

function renderActive() {
  const item = state.items[state.activeIndex];
  if (!item) return;

  els.currentFileLabel.textContent = `${item.name} (${item.width} × ${item.height})`;
  els.imageCanvas.width = item.width;
  els.imageCanvas.height = item.height;
  els.maskCanvas.width = item.width;
  els.maskCanvas.height = item.height;

  const ctx = els.imageCanvas.getContext("2d");
  ctx.clearRect(0, 0, item.width, item.height);
  ctx.drawImage(item.imgEl, 0, 0);

  els.tabResult.disabled = !item.resultDataUrl;
  if (item.resultDataUrl) {
    els.downloadSingleBtn.href = item.resultDataUrl;
    els.downloadSingleBtn.download = item.resultName || `clean_${item.name}`;
    els.downloadSingleBtn.classList.remove("hidden");
  } else {
    els.downloadSingleBtn.classList.add("hidden");
  }
  setViewMode(state.viewMode === "result" && item.resultDataUrl ? "result" : "edit");
  drawMaskOverlay();
  requestAnimationFrame(syncMaskCanvasOverlay);
}

function resetToEmptyState() {
  state.items = [];
  state.activeIndex = -1;
  state.drawing = false;
  state.startPt = null;
  state.currentStroke = null;
  state.viewMode = "edit";

  els.fileInput.value = "";
  els.emptyState.classList.remove("hidden");
  els.editorWrap.classList.add("hidden");
  els.thumbStrip.classList.add("hidden");
  els.thumbStrip.innerHTML = "";
  els.clearAllImagesBtn.disabled = true;
  els.autoGeminiMaskBtn.disabled = true;
  els.autoGeminiRunBtn.disabled = true;
  els.applyAllBtn.disabled = true;
  els.previewBtn.disabled = true;
  els.processAllBtn.disabled = true;
  els.downloadSingleBtn.classList.add("hidden");
  els.downloadZipBtn.classList.add("hidden");
  els.tabResult.disabled = true;
  els.currentFileLabel.textContent = "";
  setStatus("Cleared all images. Drop new images to get started.");
}

function removeImageAt(idx) {
  if (idx < 0 || idx >= state.items.length) return;
  const removed = state.items.splice(idx, 1)[0];
  els.downloadZipBtn.classList.add("hidden");
  if (state.items.length === 0) return resetToEmptyState();

  if (state.activeIndex >= state.items.length) state.activeIndex = state.items.length - 1;
  else if (idx < state.activeIndex) state.activeIndex -= 1;

  const active = state.items[state.activeIndex];
  state.viewMode = active.resultDataUrl ? "result" : "edit";
  renderActive();
  renderThumbs();
  setStatus(`Removed ${removed.name}. ${state.items.length} image(s) remaining.`);
}

function renderThumbs() {
  els.thumbStrip.innerHTML = "";
  state.items.forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = `thumb-card${idx === state.activeIndex ? " active" : ""}`;
    card.onclick = () => {
      state.activeIndex = idx;
      state.viewMode = item.resultDataUrl ? "result" : "edit";
      renderActive();
      renderThumbs();
    };

    const removeBtn = document.createElement("button");
    removeBtn.className = "thumb-remove";
    removeBtn.type = "button";
    removeBtn.title = `Remove ${item.name}`;
    removeBtn.textContent = "×";
    removeBtn.onclick = (e) => {
      e.stopPropagation();
      removeImageAt(idx);
    };
    card.appendChild(removeBtn);

    const img = document.createElement("img");
    img.src = item.resultDataUrl || item.imageData;
    card.appendChild(img);

    const name = document.createElement("div");
    name.className = "thumb-name";
    name.textContent = item.name;
    card.appendChild(name);

    if (item.resultDataUrl) {
      const badge = document.createElement("span");
      badge.className = "thumb-badge done";
      badge.textContent = "Clean";
      card.appendChild(badge);

      const dl = document.createElement("a");
      dl.className = "thumb-dl";
      dl.href = item.resultDataUrl;
      dl.download = item.resultName || `clean_${item.name}`;
      dl.textContent = "Save";
      dl.onclick = (e) => e.stopPropagation();
      card.appendChild(dl);
    } else if (item.shapes.length > 0) {
      const badge = document.createElement("span");
      badge.className = "thumb-badge masked";
      badge.textContent = "Masked";
      card.appendChild(badge);
    }

    els.thumbStrip.appendChild(card);
  });
}

function getNormalizedPos(evt) {
  const rect = els.maskCanvas.getBoundingClientRect();
  return [
    Math.min(1, Math.max(0, (evt.clientX - rect.left) / rect.width)),
    Math.min(1, Math.max(0, (evt.clientY - rect.top) / rect.height)),
  ];
}

els.maskCanvas.addEventListener("pointerdown", (evt) => {
  const item = state.items[state.activeIndex];
  if (!item) return;
  els.maskCanvas.setPointerCapture(evt.pointerId);
  state.drawing = true;
  const pt = getNormalizedPos(evt);
  if (state.tool === "rect") {
    state.startPt = pt;
  } else {
    const brushRel = Number(els.brushSize.value) / Math.max(item.width, item.height);
    state.currentStroke = { type: "stroke", size: brushRel, points: [pt] };
    drawMaskOverlay();
  }
});

els.maskCanvas.addEventListener("pointermove", (evt) => {
  if (!state.drawing) return;
  const pt = getNormalizedPos(evt);
  if (state.tool === "rect" && state.startPt) {
    drawMaskOverlay({
      type: "rect",
      x: state.startPt[0],
      y: state.startPt[1],
      w: pt[0] - state.startPt[0],
      h: pt[1] - state.startPt[1],
    });
  } else if (state.tool === "brush" && state.currentStroke) {
    state.currentStroke.points.push(pt);
    drawMaskOverlay();
  }
});

els.maskCanvas.addEventListener("pointerup", (evt) => {
  if (!state.drawing) return;
  state.drawing = false;
  const item = state.items[state.activeIndex];
  const pt = getNormalizedPos(evt);

  if (state.tool === "rect" && state.startPt) {
    const w = pt[0] - state.startPt[0];
    const h = pt[1] - state.startPt[1];
    if (Math.abs(w) > 0.002 && Math.abs(h) > 0.002) {
      item.shapes.push({
        type: "rect",
        x: Math.min(state.startPt[0], pt[0]),
        y: Math.min(state.startPt[1], pt[1]),
        w: Math.abs(w),
        h: Math.abs(h),
      });
    }
    state.startPt = null;
  } else if (state.tool === "brush" && state.currentStroke) {
    item.shapes.push(state.currentStroke);
    state.currentStroke = null;
  }

  item.resultDataUrl = null;
  els.tabResult.disabled = true;
  els.downloadSingleBtn.classList.add("hidden");
  drawMaskOverlay();
  renderThumbs();
});

els.clearAllImagesBtn.onclick = () => state.items.length && resetToEmptyState();
els.toolRect.onclick = () => {
  state.tool = "rect";
  els.toolRect.classList.add("active");
  els.toolBrush.classList.remove("active");
};
els.toolBrush.onclick = () => {
  state.tool = "brush";
  els.toolBrush.classList.add("active");
  els.toolRect.classList.remove("active");
};
els.undoBtn.onclick = () => {
  const item = state.items[state.activeIndex];
  if (!item || !item.shapes.length) return;
  item.shapes.pop();
  item.resultDataUrl = null;
  els.tabResult.disabled = true;
  els.downloadSingleBtn.classList.add("hidden");
  drawMaskOverlay();
  renderThumbs();
};
els.clearBtn.onclick = () => {
  const item = state.items[state.activeIndex];
  if (!item) return;
  item.shapes = [];
  item.resultDataUrl = null;
  els.tabResult.disabled = true;
  els.downloadSingleBtn.classList.add("hidden");
  drawMaskOverlay();
  renderThumbs();
};

function getGeminiShapesForSize(width, height, padPx = 8) {
  const isLarge = width > 1024 && height > 1024;
  const size = isLarge ? 96 : 48;
  const margin = isLarge ? 64 : 32;
  const x1 = Math.max(0, width - margin - size - padPx);
  const y1 = Math.max(0, height - margin - size - padPx);
  const x2 = Math.min(width, width - margin + padPx);
  const y2 = Math.min(height, height - margin + padPx);
  return [{ type: "rect", x: x1 / width, y: y1 / height, w: (x2 - x1) / width, h: (y2 - y1) / height }];
}

function applyGeminiMaskToAll() {
  state.items.forEach((it) => {
    it.shapes = getGeminiShapesForSize(it.width, it.height);
    it.resultDataUrl = null;
  });
  els.tabResult.disabled = true;
  renderActive();
  renderThumbs();
  setStatus(`Auto-masked Gemini corner watermark on all ${state.items.length} image(s).`);
}

els.autoGeminiMaskBtn.onclick = () => state.items.length && applyGeminiMaskToAll();
els.autoGeminiRunBtn.onclick = async () => {
  if (!state.items.length) return;
  applyGeminiMaskToAll();
  await els.processAllBtn.onclick();
};
els.applyAllBtn.onclick = () => {
  const current = state.items[state.activeIndex];
  if (!current || !current.shapes.length) {
    setStatus("Draw a mask on the current image first, then click Apply Mask to All.");
    return;
  }
  const cloned = JSON.parse(JSON.stringify(current.shapes));
  state.items.forEach((it) => {
    it.shapes = JSON.parse(JSON.stringify(cloned));
    it.resultDataUrl = null;
  });
  renderThumbs();
  setStatus(`Applied mask to all ${state.items.length} images.`);
};

els.brushSize.oninput = () => (els.brushSizeVal.textContent = els.brushSize.value);
els.radiusInput.oninput = () => (els.radiusVal.textContent = els.radiusInput.value);
els.expandInput.oninput = () => (els.expandVal.textContent = els.expandInput.value);
els.tabEdit.onclick = () => setViewMode("edit");
els.tabResult.onclick = () => setViewMode("result");

els.previewBtn.onclick = async () => {
  const item = state.items[state.activeIndex];
  if (!item || !item.shapes.length) return setStatus("Draw a mask over the logo first.");

  els.previewBtn.disabled = true;
  setStatus(`Generating preview for ${item.name}...`);
  try {
    const resp = await fetch("/api/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item: { id: item.id, name: item.name, imageData: item.imageData, shapes: item.shapes },
        settings: getSettings(),
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Preview failed");
    item.resultDataUrl = data.dataUrl;
    item.resultName = data.name;
    els.tabResult.disabled = false;
    els.downloadSingleBtn.href = item.resultDataUrl;
    els.downloadSingleBtn.download = item.resultName;
    els.downloadSingleBtn.classList.remove("hidden");
    setViewMode("result");
    renderThumbs();
    setStatus(`Preview ready for ${item.name} (${data.width}×${data.height}).`);
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    els.previewBtn.disabled = false;
  }
};

els.processAllBtn.onclick = async () => {
  if (!state.items.length) return;
  if (!state.items.some((i) => i.shapes.length > 0)) {
    return setStatus("No masks drawn yet. Click 'Auto-Remove Gemini' or draw a mask first.");
  }

  els.processAllBtn.disabled = true;
  els.autoGeminiRunBtn.disabled = true;
  els.downloadZipBtn.classList.add("hidden");
  setStatus(`Processing ${state.items.length} image(s) simultaneously...`);

  try {
    const resp = await fetch("/api/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: state.items.map((it) => ({
          id: it.id,
          name: it.name,
          imageData: it.imageData,
          shapes: it.shapes,
        })),
        settings: getSettings(),
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Batch processing failed");

    const byId = new Map(data.items.map((r) => [r.id, r]));
    state.items.forEach((it) => {
      const res = byId.get(it.id);
      if (res) {
        it.resultDataUrl = res.dataUrl;
        it.resultName = res.name;
      }
    });

    els.downloadZipBtn.href = data.zipUrl;
    els.downloadZipBtn.classList.remove("hidden");
    renderActive();
    renderThumbs();
    setViewMode("result");
    setStatus(`Done! Cleaned ${data.count} image(s) at full resolution. Click 'Download All (.ZIP)'.`);
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    els.processAllBtn.disabled = false;
    els.autoGeminiRunBtn.disabled = false;
  }
};

els.fileInput.addEventListener("change", (e) => addFiles(e.target.files));
els.dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  els.dropZone.classList.add("dragover");
});
els.dropZone.addEventListener("dragleave", () => els.dropZone.classList.remove("dragover"));
els.dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  els.dropZone.classList.remove("dragover");
  addFiles(e.dataTransfer.files);
});
window.addEventListener("resize", () => {
  if (state.viewMode === "edit" && state.activeIndex >= 0) syncMaskCanvasOverlay();
});

// ==================== CLIPBOARD PASTE (CTRL+V & BUTTON) ====================
let pastedCounter = 1;

function makePastedFile(blob) {
  const mime = blob.type || "image/png";
  const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
  const name = `pasted_${pastedCounter++}.${ext}`;
  return new File([blob], name, { type: mime });
}

function getActiveTabName() {
  const active = document.querySelector(".nav-tab.active");
  return active ? active.dataset.tab : "logo";
}

function routePastedFiles(files) {
  if (!files.length) return;
  const tab = getActiveTabName();
  if (tab === "image") {
    addImgToolFiles(files);
  } else if (tab === "bg") {
    addBgFiles(files);
  } else {
    addFiles(files);
  }
}

async function pasteFromClipboardButton() {
  const tab = getActiveTabName();
  const report = (msg) => {
    if (tab === "image") imgEls.status.textContent = msg;
    else if (tab === "bg") bgEls.status.textContent = msg;
    else setStatus(msg);
  };

  if (!navigator.clipboard || !navigator.clipboard.read) {
    report("Press Ctrl+V to paste an image from your clipboard.");
    return;
  }
  try {
    const clipItems = await navigator.clipboard.read();
    const files = [];
    for (const clipItem of clipItems) {
      const imgType = clipItem.types.find((t) => t.startsWith("image/"));
      if (imgType) {
        const blob = await clipItem.getType(imgType);
        files.push(makePastedFile(blob));
      }
    }
    if (!files.length) {
      report("No image found in clipboard. Copy an image first, then press Paste or Ctrl+V.");
      return;
    }
    routePastedFiles(files);
  } catch (err) {
    report("Clipboard permission blocked — press Ctrl+V anywhere on the page to paste.");
  }
}

document.getElementById("pasteLogoBtn")?.addEventListener("click", pasteFromClipboardButton);
document.getElementById("pasteBgBtn")?.addEventListener("click", pasteFromClipboardButton);
document.getElementById("pasteImgToolBtn")?.addEventListener("click", pasteFromClipboardButton);

window.addEventListener("paste", (e) => {
  const tag = (document.activeElement?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea") return;

  const items = e.clipboardData?.items;
  if (!items) return;
  const files = [];
  for (const it of items) {
    if (it.kind === "file" && it.type.startsWith("image/")) {
      const f = it.getAsFile();
      if (f) {
        files.push(f.name && f.name !== "image.png" ? f : makePastedFile(f));
      }
    }
  }
  if (files.length > 0) {
    e.preventDefault();
    routePastedFiles(files);
  }
});

// ==================== TAB 2: LOSSLESS AI BG REMOVER ====================
const bgState = { items: [], activeIndex: -1, viewMode: "orig" };
const bgEls = {
  input: document.getElementById("bgInput"),
  dropZone: document.getElementById("bgDropZone"),
  empty: document.getElementById("bgEmpty"),
  editorWrap: document.getElementById("bgEditorWrap"),
  fileLabel: document.getElementById("bgFileLabel"),
  previewImg: document.getElementById("bgPreviewImg"),
  thumbStrip: document.getElementById("bgThumbStrip"),
  tabOrig: document.getElementById("bgTabOrig"),
  tabResult: document.getElementById("bgTabResult"),
  dlSingle: document.getElementById("bgDownloadSingleBtn"),
  dlZip: document.getElementById("bgDownloadZipBtn"),
  runBtn: document.getElementById("bgRunBtn"),
  clearBtn: document.getElementById("bgClearBtn"),
  mode: document.getElementById("bgMode"),
  colorGroup: document.getElementById("bgColorGroup"),
  colorInput: document.getElementById("bgColorInput"),
  format: document.getElementById("bgOutputFormat"),
  edgeShift: document.getElementById("bgEdgeShift"),
  edgeShiftVal: document.getElementById("bgEdgeShiftVal"),
  feather: document.getElementById("bgFeather"),
  featherVal: document.getElementById("bgFeatherVal"),
  decontaminate: document.getElementById("bgDecontaminate"),
  status: document.getElementById("bgStatusText"),
};

bgEls.edgeShift.oninput = () => (bgEls.edgeShiftVal.textContent = bgEls.edgeShift.value);
bgEls.feather.oninput = () => (bgEls.featherVal.textContent = bgEls.feather.value);
bgEls.mode.onchange = () => {
  const isColor = bgEls.mode.value === "color";
  bgEls.colorGroup.classList.toggle("hidden", !isColor);
};
document.querySelectorAll(".swatch").forEach((sw) => {
  sw.onclick = () => (bgEls.colorInput.value = sw.dataset.color);
});

function setBgView(mode) {
  bgState.viewMode = mode;
  const item = bgState.items[bgState.activeIndex];
  if (!item) return;
  const showRes = mode === "result" && item.resultDataUrl;
  bgEls.tabOrig.classList.toggle("active", !showRes);
  bgEls.tabResult.classList.toggle("active", showRes);
  bgEls.previewImg.src = showRes ? item.resultDataUrl : item.imageData;
}

bgEls.tabOrig.onclick = () => setBgView("orig");
bgEls.tabResult.onclick = () => setBgView("result");

function renderBgActive() {
  const item = bgState.items[bgState.activeIndex];
  if (!item) return;
  bgEls.fileLabel.textContent = `${item.name} (${item.width} × ${item.height})`;
  bgEls.tabResult.disabled = !item.resultDataUrl;
  if (item.resultDataUrl) {
    bgEls.dlSingle.href = item.resultDataUrl;
    bgEls.dlSingle.download = item.resultName || `nobg_${item.name}`;
    bgEls.dlSingle.classList.remove("hidden");
  } else {
    bgEls.dlSingle.classList.add("hidden");
  }
  setBgView(bgState.viewMode === "result" && item.resultDataUrl ? "result" : "orig");
}

function resetBgState() {
  bgState.items = [];
  bgState.activeIndex = -1;
  bgState.viewMode = "orig";
  bgEls.input.value = "";
  bgEls.empty.classList.remove("hidden");
  bgEls.editorWrap.classList.add("hidden");
  bgEls.thumbStrip.classList.add("hidden");
  bgEls.thumbStrip.innerHTML = "";
  bgEls.runBtn.disabled = true;
  bgEls.clearBtn.disabled = true;
  bgEls.dlSingle.classList.add("hidden");
  bgEls.dlZip.classList.add("hidden");
  bgEls.status.textContent = "Cleared all images. Drop images or paste (Ctrl+V).";
}

function renderBgThumbs() {
  bgEls.thumbStrip.innerHTML = "";
  bgState.items.forEach((it, idx) => {
    const card = document.createElement("div");
    card.className = `thumb-card${idx === bgState.activeIndex ? " active" : ""}`;
    card.onclick = () => {
      bgState.activeIndex = idx;
      bgState.viewMode = it.resultDataUrl ? "result" : "orig";
      renderBgActive();
      renderBgThumbs();
    };

    const rm = document.createElement("button");
    rm.className = "thumb-remove";
    rm.textContent = "×";
    rm.onclick = (e) => {
      e.stopPropagation();
      bgState.items.splice(idx, 1);
      bgEls.dlZip.classList.add("hidden");
      if (!bgState.items.length) return resetBgState();
      if (bgState.activeIndex >= bgState.items.length) bgState.activeIndex = bgState.items.length - 1;
      else if (idx < bgState.activeIndex) bgState.activeIndex -= 1;
      renderBgActive();
      renderBgThumbs();
    };
    card.appendChild(rm);

    const img = document.createElement("img");
    img.src = it.resultDataUrl || it.imageData;
    card.appendChild(img);

    const nm = document.createElement("div");
    nm.className = "thumb-name";
    nm.textContent = it.name;
    card.appendChild(nm);

    if (it.resultDataUrl) {
      const badge = document.createElement("span");
      badge.className = "thumb-badge done";
      badge.textContent = "No BG";
      card.appendChild(badge);

      const dl = document.createElement("a");
      dl.className = "thumb-dl";
      dl.href = it.resultDataUrl;
      dl.download = it.resultName;
      dl.textContent = "Save";
      dl.onclick = (e) => e.stopPropagation();
      card.appendChild(dl);
    }
    bgEls.thumbStrip.appendChild(card);
  });
}

async function addBgFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  for (const file of files) {
    const dataUrl = await readFileAsDataUrl(file);
    const imgEl = await loadImage(dataUrl);
    bgState.items.push({
      id: crypto.randomUUID(),
      name: file.name,
      width: imgEl.naturalWidth,
      height: imgEl.naturalHeight,
      imageData: dataUrl,
      resultDataUrl: null,
      resultName: null,
    });
  }
  if (bgState.activeIndex === -1) bgState.activeIndex = 0;
  bgEls.empty.classList.add("hidden");
  bgEls.editorWrap.classList.remove("hidden");
  bgEls.thumbStrip.classList.remove("hidden");
  bgEls.runBtn.disabled = false;
  bgEls.clearBtn.disabled = false;
  bgEls.dlZip.classList.add("hidden");
  renderBgActive();
  renderBgThumbs();
  bgEls.status.textContent = `Loaded ${bgState.items.length} image(s). Click 'Remove Background (All)'.`;
}

bgEls.input.onchange = (e) => addBgFiles(e.target.files);
bgEls.dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  bgEls.dropZone.classList.add("dragover");
});
bgEls.dropZone.addEventListener("dragleave", () => bgEls.dropZone.classList.remove("dragover"));
bgEls.dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  bgEls.dropZone.classList.remove("dragover");
  addBgFiles(e.dataTransfer.files);
});
bgEls.clearBtn.onclick = () => bgState.items.length && resetBgState();

bgEls.runBtn.onclick = async () => {
  if (!bgState.items.length) return;
  bgEls.runBtn.disabled = true;
  bgEls.dlZip.classList.add("hidden");
  bgEls.status.textContent = `Removing backgrounds from ${bgState.items.length} image(s) with IS-Net AI...`;
  try {
    const resp = await fetch("/api/remove-bg", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: bgState.items.map((it) => ({ id: it.id, name: it.name, imageData: it.imageData })),
        options: {
          bgMode: bgEls.mode.value,
          bgColor: bgEls.colorInput.value,
          outputFormat: bgEls.format.value,
          edgeShift: Number(bgEls.edgeShift.value),
          featherPx: Number(bgEls.feather.value),
          decontaminate: bgEls.decontaminate.checked,
        },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Background removal failed");

    const byId = new Map(data.items.map((r) => [r.id, r]));
    bgState.items.forEach((it) => {
      const r = byId.get(it.id);
      if (r) {
        it.resultDataUrl = r.dataUrl;
        it.resultName = r.name;
      }
    });
    bgState.viewMode = "result";
    bgEls.dlZip.href = data.zipUrl;
    bgEls.dlZip.classList.remove("hidden");
    renderBgActive();
    renderBgThumbs();
    bgEls.status.textContent = `Done! Removed background from ${data.count} image(s) losslessly.`;
  } catch (err) {
    bgEls.status.textContent = `Error: ${err.message}`;
  } finally {
    bgEls.runBtn.disabled = false;
  }
};

// ==================== TAB 3: IMAGE TOOLS ====================
const imgState = { items: [] };
const imgEls = {
  input: document.getElementById("imgToolInput"),
  dropZone: document.getElementById("imgDropZone"),
  empty: document.getElementById("imgEmpty"),
  list: document.getElementById("imgFileList"),
  format: document.getElementById("imgTargetFormat"),
  quality: document.getElementById("imgQuality"),
  qualityVal: document.getElementById("imgQualityVal"),
  resizeMode: document.getElementById("imgResizeMode"),
  pctField: document.getElementById("imgPctField"),
  scalePct: document.getElementById("imgScalePct"),
  scalePctVal: document.getElementById("imgScalePctVal"),
  exactFields: document.getElementById("imgExactFields"),
  aspectField: document.getElementById("imgAspectField"),
  width: document.getElementById("imgWidth"),
  height: document.getElementById("imgHeight"),
  keepAspect: document.getElementById("imgKeepAspect"),
  rotate: document.getElementById("imgRotate"),
  flip: document.getElementById("imgFlip"),
  grayscale: document.getElementById("imgGrayscale"),
  runBtn: document.getElementById("imgRunBtn"),
  downloadBtn: document.getElementById("imgDownloadBtn"),
  clearBtn: document.getElementById("imgClearBtn"),
  status: document.getElementById("imgStatusText"),
};

imgEls.quality.oninput = () => (imgEls.qualityVal.textContent = imgEls.quality.value);
imgEls.scalePct.oninput = () => (imgEls.scalePctVal.textContent = imgEls.scalePct.value);
imgEls.resizeMode.onchange = () => {
  const mode = imgEls.resizeMode.value;
  imgEls.pctField.classList.toggle("hidden", mode !== "percent");
  imgEls.exactFields.classList.toggle("hidden", mode !== "exact");
  imgEls.aspectField.classList.toggle("hidden", mode !== "exact");
};

function renderImgToolList() {
  const has = imgState.items.length > 0;
  imgEls.empty.classList.toggle("hidden", has);
  imgEls.list.classList.toggle("hidden", !has);
  imgEls.runBtn.disabled = !has;
  imgEls.clearBtn.disabled = !has;
  imgEls.list.innerHTML = "";

  imgState.items.forEach((it, idx) => {
    const card = document.createElement("div");
    card.className = "grid-card";

    const rm = document.createElement("button");
    rm.className = "thumb-remove";
    rm.textContent = "×";
    rm.onclick = () => {
      imgState.items.splice(idx, 1);
      imgEls.downloadBtn.classList.add("hidden");
      renderImgToolList();
    };
    card.appendChild(rm);

    const img = document.createElement("img");
    img.src = it.resultUrl || it.imageData;
    card.appendChild(img);

    const name = document.createElement("div");
    name.className = "grid-meta";
    name.textContent = it.resultName || it.name;
    card.appendChild(name);

    const meta = document.createElement("div");
    meta.className = it.newSize ? "grid-size" : "grid-meta";
    meta.textContent = it.newSize
      ? `${formatBytes(it.origSize)} → ${formatBytes(it.newSize)} (${it.outW}×${it.outH})`
      : `${formatBytes(it.origSize)} • ${it.width}×${it.height}`;
    card.appendChild(meta);

    if (it.resultUrl) {
      const a = document.createElement("a");
      a.className = "btn btn-secondary";
      a.href = it.resultUrl;
      a.download = it.resultName;
      a.textContent = "Save";
      card.appendChild(a);
    }

    imgEls.list.appendChild(card);
  });
}

async function addImgToolFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  for (const file of files) {
    const dataUrl = await readFileAsDataUrl(file);
    const imgEl = await loadImage(dataUrl);
    imgState.items.push({
      id: crypto.randomUUID(),
      name: file.name,
      origSize: file.size,
      width: imgEl.naturalWidth,
      height: imgEl.naturalHeight,
      imageData: dataUrl,
      resultUrl: null,
      resultName: null,
      newSize: null,
      outW: null,
      outH: null,
    });
  }
  imgEls.downloadBtn.classList.add("hidden");
  renderImgToolList();
  imgEls.status.textContent = `Loaded ${imgState.items.length} image(s). Choose options and click Convert.`;
}

imgEls.input.onchange = (e) => addImgToolFiles(e.target.files);
imgEls.dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  imgEls.dropZone.classList.add("dragover");
});
imgEls.dropZone.addEventListener("dragleave", () => imgEls.dropZone.classList.remove("dragover"));
imgEls.dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  imgEls.dropZone.classList.remove("dragover");
  addImgToolFiles(e.dataTransfer.files);
});
imgEls.clearBtn.onclick = () => {
  imgState.items = [];
  imgEls.input.value = "";
  imgEls.downloadBtn.classList.add("hidden");
  renderImgToolList();
  imgEls.status.textContent = "Cleared all images.";
};

imgEls.runBtn.onclick = async () => {
  if (!imgState.items.length) return;
  imgEls.runBtn.disabled = true;
  imgEls.downloadBtn.classList.add("hidden");
  imgEls.status.textContent = `Processing ${imgState.items.length} image(s)...`;

  try {
    const resp = await fetch("/api/image-tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: imgState.items.map((it) => ({ id: it.id, name: it.name, imageData: it.imageData })),
        options: {
          format: imgEls.format.value,
          quality: Number(imgEls.quality.value),
          resizeMode: imgEls.resizeMode.value,
          scalePct: Number(imgEls.scalePct.value),
          width: Number(imgEls.width.value) || 0,
          height: Number(imgEls.height.value) || 0,
          keepAspect: imgEls.keepAspect.checked,
          rotate: Number(imgEls.rotate.value),
          flip: imgEls.flip.value,
          grayscale: imgEls.grayscale.checked,
        },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Conversion failed");

    if (data.mode === "zip") {
      data.items.forEach((res, i) => {
        if (imgState.items[i]) {
          imgState.items[i].resultUrl = res.dataUrl;
          imgState.items[i].resultName = res.name;
          imgState.items[i].newSize = res.newSize;
          imgState.items[i].outW = res.width;
          imgState.items[i].outH = res.height;
        }
      });
      imgEls.downloadBtn.textContent = "Download All (.ZIP)";
      imgEls.status.textContent = `Done! Converted ${data.count} image(s) to ${imgEls.format.value.toUpperCase()}.`;
    } else {
      imgEls.downloadBtn.textContent = `Download ${data.downloadName}`;
      imgEls.status.textContent = `Done! Combined ${data.count} image(s) into PDF (${formatBytes(data.outputSize)}).`;
    }

    imgEls.downloadBtn.href = data.downloadUrl;
    imgEls.downloadBtn.download = data.downloadName;
    imgEls.downloadBtn.classList.remove("hidden");
    renderImgToolList();
  } catch (err) {
    imgEls.status.textContent = `Error: ${err.message}`;
  } finally {
    imgEls.runBtn.disabled = false;
  }
};

// ==================== TAB 3: PDF TOOLS ====================
const pdfState = { files: [] };
const pdfEls = {
  input: document.getElementById("pdfInput"),
  dropZone: document.getElementById("pdfDropZone"),
  empty: document.getElementById("pdfEmpty"),
  list: document.getElementById("pdfFileList"),
  action: document.getElementById("pdfAction"),
  pagesField: document.getElementById("pdfPagesField"),
  pagesInput: document.getElementById("pdfPagesInput"),
  rotateField: document.getElementById("pdfRotateField"),
  rotateSelect: document.getElementById("pdfRotateSelect"),
  toImgFields: document.getElementById("pdfToImgFields"),
  imgFormat: document.getElementById("pdfImgFormat"),
  imgDpi: document.getElementById("pdfImgDpi"),
  passField: document.getElementById("pdfPassField"),
  passwordInput: document.getElementById("pdfPasswordInput"),
  runBtn: document.getElementById("pdfRunBtn"),
  downloadBtn: document.getElementById("pdfDownloadBtn"),
  clearBtn: document.getElementById("pdfClearBtn"),
  status: document.getElementById("pdfStatusText"),
};

function updatePdfOptionFields() {
  const act = pdfEls.action.value;
  pdfEls.pagesField.classList.toggle("hidden", !["extract", "remove"].includes(act));
  pdfEls.rotateField.classList.toggle("hidden", act !== "rotate");
  pdfEls.toImgFields.classList.toggle("hidden", act !== "pdf_to_images");
  pdfEls.passField.classList.toggle("hidden", !["protect", "unlock"].includes(act));
}
pdfEls.action.onchange = updatePdfOptionFields;
updatePdfOptionFields();

function renderPdfList() {
  const has = pdfState.files.length > 0;
  pdfEls.empty.classList.toggle("hidden", has);
  pdfEls.list.classList.toggle("hidden", !has);
  pdfEls.runBtn.disabled = !has;
  pdfEls.clearBtn.disabled = !has;
  pdfEls.list.innerHTML = "";

  pdfState.files.forEach((f, idx) => {
    const row = document.createElement("div");
    row.className = "pdf-row";

    const info = document.createElement("div");
    info.className = "pdf-info";
    info.innerHTML = `<div class="pdf-title">${idx + 1}. ${f.name}</div><div class="pdf-sub">${formatBytes(f.size)}</div>`;
    row.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "pdf-actions";

    const up = document.createElement("button");
    up.className = "btn btn-secondary";
    up.textContent = "↑";
    up.disabled = idx === 0;
    up.onclick = () => {
      [pdfState.files[idx - 1], pdfState.files[idx]] = [pdfState.files[idx], pdfState.files[idx - 1]];
      renderPdfList();
    };
    actions.appendChild(up);

    const down = document.createElement("button");
    down.className = "btn btn-secondary";
    down.textContent = "↓";
    down.disabled = idx === pdfState.files.length - 1;
    down.onclick = () => {
      [pdfState.files[idx + 1], pdfState.files[idx]] = [pdfState.files[idx], pdfState.files[idx + 1]];
      renderPdfList();
    };
    actions.appendChild(down);

    const rm = document.createElement("button");
    rm.className = "btn btn-danger";
    rm.textContent = "×";
    rm.onclick = () => {
      pdfState.files.splice(idx, 1);
      pdfEls.downloadBtn.classList.add("hidden");
      renderPdfList();
    };
    actions.appendChild(rm);

    row.appendChild(actions);
    pdfEls.list.appendChild(row);
  });
}

async function addPdfFiles(fileList) {
  const files = Array.from(fileList).filter(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (!files.length) return;
  for (const file of files) {
    const data = await readFileAsDataUrl(file);
    pdfState.files.push({ name: file.name, size: file.size, data });
  }
  pdfEls.downloadBtn.classList.add("hidden");
  renderPdfList();
  pdfEls.status.textContent = `Loaded ${pdfState.files.length} PDF file(s).`;
}

pdfEls.input.onchange = (e) => addPdfFiles(e.target.files);
pdfEls.dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  pdfEls.dropZone.classList.add("dragover");
});
pdfEls.dropZone.addEventListener("dragleave", () => pdfEls.dropZone.classList.remove("dragover"));
pdfEls.dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  pdfEls.dropZone.classList.remove("dragover");
  addPdfFiles(e.dataTransfer.files);
});
pdfEls.clearBtn.onclick = () => {
  pdfState.files = [];
  pdfEls.input.value = "";
  pdfEls.downloadBtn.classList.add("hidden");
  renderPdfList();
  pdfEls.status.textContent = "Cleared all PDFs.";
};

pdfEls.runBtn.onclick = async () => {
  if (!pdfState.files.length) return;
  pdfEls.runBtn.disabled = true;
  pdfEls.downloadBtn.classList.add("hidden");
  pdfEls.status.textContent = "Processing PDF locally...";

  try {
    const resp = await fetch("/api/pdf-tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: pdfEls.action.value,
        files: pdfState.files.map((f) => ({ name: f.name, data: f.data })),
        options: {
          pages: pdfEls.pagesInput.value,
          rotate: Number(pdfEls.rotateSelect.value),
          format: pdfEls.imgFormat.value,
          dpi: Number(pdfEls.imgDpi.value),
          password: pdfEls.passwordInput.value,
        },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "PDF operation failed");

    pdfEls.downloadBtn.href = data.downloadUrl;
    pdfEls.downloadBtn.download = data.downloadName;
    pdfEls.downloadBtn.textContent = `Download ${data.downloadName}`;
    pdfEls.downloadBtn.classList.remove("hidden");

    const extra = data.origSize
      ? ` (${formatBytes(data.origSize)} → ${formatBytes(data.outputSize)})`
      : ` (${formatBytes(data.outputSize)})`;
    pdfEls.status.textContent = `Done! ${data.pages} page(s)${extra}.`;
  } catch (err) {
    pdfEls.status.textContent = `Error: ${err.message}`;
  } finally {
    pdfEls.runBtn.disabled = false;
  }
};
