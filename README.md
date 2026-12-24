# LogoRemover — Open-Source Local AI Image & PDF Toolkit

A fast, **100% offline**, zero-quality-loss web app for **batch AI logo/watermark removal**, **image conversion & editing** (iLoveIMG-style), and **PDF manipulation** (iLovePDF-style). Everything runs locally in your browser via a lightweight Python server — your files are never uploaded to any cloud.

## Features

### 1. AI Logo & Watermark Remover
- **LaMa AI (ONNX Runtime)** — crop-based full-resolution inpainting that reconstructs textures cleanly (no 2.5 GB PyTorch install required).
- **Zero quality loss outside the mask** — only masked pixels are replaced; every other pixel stays byte-for-byte identical at full original resolution.
- **1-Click Auto-Remove Gemini** — automatically detects and masks the standard Gemini bottom-right sparkle watermark across dozens of images simultaneously.
- **Box & Brush masking** — Undo, Clear, **Apply Mask to All Images**, **Clear All**, per-image **`×` remove**, **Clipboard `Paste` / `Ctrl+V`**, and single-image **`Download`**.
- **Fallback engines** — OpenCV `Telea` and `Navier-Stokes`.
- **Multi-threaded batch processing** with individual download or **Download All (.ZIP)**.

### 2. Lossless AI Background Remover
- **IS-Net (`isnet-general-use.onnx`, 1024×1024)** — high-resolution segmentation for sharp edges on portraits, sarees, cars, and product photos.
- **Pro Edge Refinement** — anti-halo foreground color decontamination, edge choke/expand (`-3` to `+3 px`), and smooth feathering.
- **Output Options** — transparent **Lossless PNG**, **Lossless WEBP**, or **Solid Color BG** (with color picker + quick swatches), single-image **`Download`**, and batch **`.ZIP`**.

### 3. Batch Image Tools (iLoveIMG-style)
- **Format Converter:** `PNG`, `JPG`, `WEBP`, `BMP`, `TIFF`, `GIF`, `ICO`
- **Resize:** By width/height or percentage (`%`) with optional aspect-ratio lock
- **Compress:** Adjustable quality slider with before/after file size comparison
- **Transform:** Rotate (`90°`, `180°`, `270°`), flip horizontal/vertical, grayscale
- **Images → PDF:** Combine multiple images into a single PDF
- **Batch `.ZIP` export**

### 3. PDF Tools (iLovePDF-style)
- **Merge PDFs** into one document
- **Split / Extract Pages** (by page range like `1-3, 5` or one PDF per page as `.ZIP`)
- **Remove Pages** by page numbers/ranges
- **PDF → Images** (`PNG`, `JPG`, `WEBP` at `100 / 150 / 200 / 300` DPI as `.ZIP`)
- **Rotate PDF** (`90°`, `180°`, `270°`)
- **Compress PDF** (stream deflation & garbage collection)
- **Protect PDF** (AES-256 password encryption) & **Unlock PDF**

---

## Quick Start

### Windows (One-Click)
Double-click `RUN_LOGO_REMOVER.bat`. It automatically:
1. Picks a compatible Python version (**Python 3.10–3.14**, recommended: **Python 3.12** — note that `onnxruntime` does not yet provide wheels for Python 3.15)
2. Installs missing packages (and gracefully falls back to OpenCV + Image/PDF tools if `onnxruntime` isn't available on your Python version)
3. Downloads `models/lama_fp32.onnx` (~198 MB) if not already present
4. Opens `http://127.0.0.1:8765` in your browser

### Manual Setup (Windows / macOS / Linux)
> **Requirement:** Python **3.10–3.14** (recommended: **Python 3.12**). Python 3.15 is not yet supported by `onnxruntime`.

```bash
git clone https://github.com/Latronboy/LogoRemover.git
cd LogoRemover
pip install -r requirements.txt
python scripts/download_model.py
python server.py
```
Then open **http://127.0.0.1:8765**.

---

## Note on Model Weights
`models/lama_fp32.onnx` (~198 MB) is excluded from Git via `.gitignore` because it exceeds GitHub's 100 MB file limit. Run `python scripts/download_model.py` (or `RUN_LOGO_REMOVER.bat`) to download it once.

## Project Structure
```text
LogoRemover/
├── server.py                 # ThreadingHTTPServer + AI, Image & PDF endpoints
├── static/
│   ├── index.html            # Tabbed Web UI
│   ├── styles.css            # Modern dark theme
│   └── app.js                # Interactive canvas, batch & PDF controls
├── scripts/
│   └── download_model.py     # One-time LaMa ONNX model downloader
├── requirements.txt
├── RUN_LOGO_REMOVER.bat      # Portable Windows launcher
├── .gitignore
└── LICENSE                   # MIT
```

## Privacy & License
- **100% Local & Private:** No external API calls, no analytics, no uploads.
- Licensed under the [MIT License](LICENSE).
