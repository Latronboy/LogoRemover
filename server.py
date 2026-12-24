"""
LogoRemover - Open-Source Local AI Logo Remover, Image & PDF Toolkit
Runs 100% locally using OpenCV, Pillow, NumPy, ONNX Runtime (LaMa), pypdf, and PyMuPDF.
"""

from __future__ import annotations

import base64
import concurrent.futures
import io
import json
import mimetypes
import os
import threading
import uuid
import zipfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import cv2
import pymupdf as fitz  # PyMuPDF
import numpy as np
try:
    import onnxruntime as ort
except ImportError:
    ort = None
from PIL import Image, ImageOps
from pypdf import PdfReader, PdfWriter

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
LAMA_MODEL_PATH = BASE_DIR / "models" / "lama_fp32.onnx"
ISNET_MODEL_PATH = BASE_DIR / "models" / "isnet-general-use.onnx"
BIREFNET_MODEL_PATH = BASE_DIR / "models" / "birefnet-lite.onnx"

# Store generated downloads (ZIP / PDF) briefly in memory
TEMP_FILES: dict[str, tuple[bytes, str, str]] = {}  # id -> (bytes, mime, filename)
MAX_STORED_FILES = 12

_LAMA_SESSION: ort.InferenceSession | None = None
_LAMA_LOCK = threading.Lock()
_ISNET_SESSION: ort.InferenceSession | None = None
_ISNET_LOCK = threading.Lock()
_BIREFNET_SESSION: ort.InferenceSession | None = None
_BIREFNET_LOCK = threading.Lock()


def store_download(data: bytes, mime: str, filename: str) -> str:
    file_id = uuid.uuid4().hex
    if len(TEMP_FILES) >= MAX_STORED_FILES:
        oldest_key = next(iter(TEMP_FILES))
        TEMP_FILES.pop(oldest_key, None)
    TEMP_FILES[file_id] = (data, mime, filename)
    return file_id


def decode_data_url_bytes(data_url: str) -> bytes:
    _, b64_data = data_url.split(",", 1) if "," in data_url else ("", data_url)
    return base64.b64decode(b64_data)


def decode_data_url_image(data_url: str) -> tuple[np.ndarray, np.ndarray | None, str]:
    """Decode a base64 data URL into (BGR ndarray, optional alpha channel, format)."""
    raw = decode_data_url_bytes(data_url)
    with Image.open(io.BytesIO(raw)) as pil_img:
        orig_fmt = (pil_img.format or "PNG").upper()
        if pil_img.mode in ("RGBA", "LA") or (
            pil_img.mode == "P" and "transparency" in pil_img.info
        ):
            rgba = pil_img.convert("RGBA")
            arr = np.array(rgba)
            bgr = cv2.cvtColor(arr[:, :, :3], cv2.COLOR_RGB2BGR)
            alpha = arr[:, :, 3]
            return bgr, alpha, orig_fmt
        rgb = pil_img.convert("RGB")
        arr = np.array(rgb)
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
        return bgr, None, orig_fmt


def get_lama_session():
    """Thread-safe lazy loader for the shared LaMa ONNX model."""
    global _LAMA_SESSION
    if ort is None:
        raise RuntimeError(
            "LaMa AI requires 'onnxruntime' (Python 3.10-3.14, recommended: 3.12). "
            "Switch Method to Telea / Navier-Stokes, or run with Python 3.12."
        )
    if _LAMA_SESSION is None:
        with _LAMA_LOCK:
            if _LAMA_SESSION is None:
                if not LAMA_MODEL_PATH.is_file():
                    raise FileNotFoundError(
                        f"LaMa model not found at {LAMA_MODEL_PATH}. Run: python scripts/download_model.py"
                    )
                opts = ort.SessionOptions()
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                _LAMA_SESSION = ort.InferenceSession(
                    str(LAMA_MODEL_PATH),
                    sess_options=opts,
                    providers=["CPUExecutionProvider"],
                )
    return _LAMA_SESSION


def _run_lama_512(crop_bgr: np.ndarray, crop_mask: np.ndarray) -> np.ndarray:
    """Run lama_fp32.onnx on a single BGR crop and return BGR uint8 of same size."""
    ch, cw = crop_bgr.shape[:2]
    target = 512

    if ch <= target and cw <= target:
        pad_b = target - ch
        pad_r = target - cw
        img_pad = cv2.copyMakeBorder(crop_bgr, 0, pad_b, 0, pad_r, cv2.BORDER_REFLECT_101)
        msk_pad = cv2.copyMakeBorder(crop_mask, 0, pad_b, 0, pad_r, cv2.BORDER_CONSTANT, value=0)
        needs_resize = False
    else:
        img_pad = cv2.resize(crop_bgr, (target, target), interpolation=cv2.INTER_AREA)
        msk_pad = cv2.resize(crop_mask, (target, target), interpolation=cv2.INTER_NEAREST)
        needs_resize = True

    img_rgb = cv2.cvtColor(img_pad, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    img_in = np.transpose(img_rgb, (2, 0, 1))[None, ...]
    msk_in = (msk_pad > 0).astype(np.float32)[None, None, ...]

    sess = get_lama_session()
    with _LAMA_LOCK:
        out = sess.run(None, {"image": img_in, "mask": msk_in})[0]

    out_rgb = np.transpose(out[0], (1, 2, 0))
    out_rgb = np.clip(out_rgb, 0, 255).astype(np.uint8)
    out_bgr = cv2.cvtColor(out_rgb, cv2.COLOR_RGB2BGR)

    if needs_resize:
        return cv2.resize(out_bgr, (cw, ch), interpolation=cv2.INTER_CUBIC)
    return out_bgr[:ch, :cw]


def inpaint_with_lama(bgr: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """
    Crop-based full-resolution LaMa inpainting.
    Composites only masked pixels back so unmasked pixels remain 100% identical.
    """
    h, w = bgr.shape[:2]
    remaining = (mask > 0).astype(np.uint8)
    num_labels, labels_map, stats, _ = cv2.connectedComponentsWithStats(remaining, connectivity=8)
    result = bgr.copy()

    for label in range(1, num_labels):
        if not np.any(remaining[labels_map == label]):
            continue
        x, y, bw, bh, _ = stats[label]
        pad = max(64, int(max(bw, bh) * 0.75))
        side = max(bw + pad * 2, bh + pad * 2, 512)
        side_x = min(w, side)
        side_y = min(h, side)

        cx = x + bw // 2
        cy = y + bh // 2
        x1 = max(0, min(w - side_x, cx - side_x // 2))
        y1 = max(0, min(h - side_y, cy - side_y // 2))
        x2 = x1 + side_x
        y2 = y1 + side_y

        crop_bgr = result[y1:y2, x1:x2]
        crop_mask = (remaining[y1:y2, x1:x2] * 255).astype(np.uint8)
        inpainted_crop = _run_lama_512(crop_bgr, crop_mask)

        m_3c = crop_mask[:, :, None] > 0
        result[y1:y2, x1:x2] = np.where(m_3c, inpainted_crop, crop_bgr)
        remaining[y1:y2, x1:x2] = 0

    return result


def build_mask(
    height: int,
    width: int,
    mask_data_url: str | None = None,
    shapes: list[dict[str, Any]] | None = None,
    expand_px: int = 2,
) -> np.ndarray:
    mask = np.zeros((height, width), dtype=np.uint8)

    if shapes:
        for s in shapes:
            kind = s.get("type")
            if kind == "rect":
                x = int(round(s["x"] * width))
                y = int(round(s["y"] * height))
                w = int(round(s["w"] * width))
                h = int(round(s["h"] * height))
                x1, y1 = max(0, min(x, x + w)), max(0, min(y, y + h))
                x2, y2 = min(width, max(x, x + w)), min(height, max(y, y + h))
                if x2 > x1 and y2 > y1:
                    cv2.rectangle(mask, (x1, y1), (x2, y2), 255, thickness=-1)
            elif kind == "stroke":
                pts = s.get("points", [])
                radius = max(1, int(round(s.get("size", 0.02) * max(width, height))))
                if len(pts) == 1:
                    px = int(round(pts[0][0] * width))
                    py = int(round(pts[0][1] * height))
                    cv2.circle(mask, (px, py), radius, 255, thickness=-1)
                elif len(pts) > 1:
                    for i in range(len(pts) - 1):
                        p1 = (int(round(pts[i][0] * width)), int(round(pts[i][1] * height)))
                        p2 = (int(round(pts[i + 1][0] * width)), int(round(pts[i + 1][1] * height)))
                        cv2.line(mask, p1, p2, 255, thickness=radius * 2)
    elif mask_data_url:
        raw = decode_data_url_bytes(mask_data_url)
        with Image.open(io.BytesIO(raw)) as m_img:
            m_arr = np.array(m_img.convert("L"))
            if m_arr.shape != (height, width):
                m_arr = cv2.resize(m_arr, (width, height), interpolation=cv2.INTER_NEAREST)
            mask = np.where(m_arr > 20, 255, 0).astype(np.uint8)

    if expand_px > 0 and np.any(mask):
        k = expand_px * 2 + 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        mask = cv2.dilate(mask, kernel, iterations=1)

    return mask


def encode_pil_image(out_img: Image.Image, target_fmt: str, quality: int = 95) -> tuple[bytes, str, str]:
    """Encode a PIL Image into requested format and return (bytes, mime, ext)."""
    fmt = target_fmt.lower()
    buf = io.BytesIO()
    q = max(1, min(100, int(quality)))

    if fmt in ("jpg", "jpeg"):
        if out_img.mode in ("RGBA", "LA", "P"):
            bg = Image.new("RGB", out_img.size, (255, 255, 255))
            rgba = out_img.convert("RGBA")
            bg.paste(rgba, mask=rgba.split()[3])
            out_img = bg
        else:
            out_img = out_img.convert("RGB")
        subsampling = 0 if q >= 95 else -1
        out_img.save(buf, format="JPEG", quality=q, optimize=True, subsampling=subsampling)
        return buf.getvalue(), "image/jpeg", ".jpg"

    if fmt == "webp":
        lossless = q >= 100
        out_img.save(buf, format="WEBP", quality=q, lossless=lossless, method=4)
        return buf.getvalue(), "image/webp", ".webp"

    if fmt == "bmp":
        if out_img.mode not in ("RGB", "L"):
            out_img = out_img.convert("RGB")
        out_img.save(buf, format="BMP")
        return buf.getvalue(), "image/bmp", ".bmp"

    if fmt in ("tif", "tiff"):
        out_img.save(buf, format="TIFF", compression="tiff_deflate")
        return buf.getvalue(), "image/tiff", ".tiff"

    if fmt == "gif":
        out_img.convert("P", palette=Image.ADAPTIVE).save(buf, format="GIF", optimize=True)
        return buf.getvalue(), "image/gif", ".gif"

    if fmt == "ico":
        ico_img = out_img.convert("RGBA")
        ico_img.save(buf, format="ICO", sizes=[(256, 256), (128, 128), (64, 64), (32, 32), (16, 16)])
        return buf.getvalue(), "image/x-icon", ".ico"

    # Default: lossless PNG (fast compression, 100% lossless)
    out_img.save(buf, format="PNG", compress_level=3, optimize=False)
    return buf.getvalue(), "image/png", ".png"


def get_gemini_watermark_shapes(width: int, height: int, pad_px: int = 8) -> list[dict[str, Any]]:
    """Standard Google Gemini bottom-right sparkle watermark coordinates."""
    if width > 1024 and height > 1024:
        size, margin = 96, 64
    else:
        size, margin = 48, 32

    x1 = max(0, width - margin - size - pad_px)
    y1 = max(0, height - margin - size - pad_px)
    x2 = min(width, width - margin + pad_px)
    y2 = min(height, height - margin + pad_px)
    return [{"type": "rect", "x": x1 / width, "y": y1 / height, "w": (x2 - x1) / width, "h": (y2 - y1) / height}]


def inpaint_preserve_quality(
    bgr: np.ndarray,
    alpha: np.ndarray | None,
    mask: np.ndarray,
    method: str = "lama",
    radius: int = 5,
    orig_fmt: str = "PNG",
    output_format: str = "lossless_png",
) -> tuple[bytes, str, str]:
    if not np.any(mask):
        result_bgr = bgr
    elif method == "lama":
        result_bgr = inpaint_with_lama(bgr, mask)
    else:
        flag = cv2.INPAINT_NS if method == "ns" else cv2.INPAINT_TELEA
        inpainted = cv2.inpaint(bgr, mask, float(max(1, radius)), flag)
        mask_3c = mask[:, :, None] > 0
        result_bgr = np.where(mask_3c, inpainted, bgr)

    rgb = cv2.cvtColor(result_bgr, cv2.COLOR_BGR2RGB)
    if alpha is not None:
        out_img = Image.fromarray(np.dstack([rgb, alpha]), mode="RGBA")
    else:
        out_img = Image.fromarray(rgb, mode="RGB")

    fmt_map = {
        "lossless_png": ("png", 100),
        "original": (orig_fmt.lower(), 98 if orig_fmt.upper() == "JPEG" else 100),
        "jpg": ("jpg", 98),
        "webp": ("webp", 100),
        "bmp": ("bmp", 100),
        "tiff": ("tiff", 100),
    }
    target_fmt, q = fmt_map.get(output_format, ("png", 100))
    return encode_pil_image(out_img, target_fmt, quality=q)


def process_single_item(item: dict[str, Any], settings: dict[str, Any]) -> dict[str, Any]:
    name = item.get("name", "image.png")
    bgr, alpha, orig_fmt = decode_data_url_image(item["imageData"])
    h, w = bgr.shape[:2]

    shapes = item.get("shapes")
    if settings.get("autoGemini") and not shapes:
        shapes = get_gemini_watermark_shapes(w, h)

    mask = build_mask(
        height=h,
        width=w,
        mask_data_url=item.get("maskData"),
        shapes=shapes,
        expand_px=int(settings.get("expandPx", 2)),
    )

    encoded, mime, ext = inpaint_preserve_quality(
        bgr=bgr,
        alpha=alpha,
        mask=mask,
        method=settings.get("method", "lama"),
        radius=int(settings.get("radius", 5)),
        orig_fmt=orig_fmt,
        output_format=settings.get("outputFormat", "lossless_png"),
    )
    return {
        "id": item.get("id"),
        "name": f"{Path(name).stem}_clean{ext}",
        "mime": mime,
        "bytes": encoded,
        "width": w,
        "height": h,
    }


def make_unique_name(name: str, used: set[str]) -> str:
    if name not in used:
        used.add(name)
        return name
    stem = Path(name).stem
    ext = Path(name).suffix
    idx = 2
    while f"{stem}_{idx}{ext}" in used:
        idx += 1
    out = f"{stem}_{idx}{ext}"
    used.add(out)
    return out


def parse_page_ranges(spec: str, total_pages: int) -> list[int]:
    """Parse 1-based page specification like '1-3, 5, 7-9' into sorted 0-based indices."""
    selected: set[int] = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a_str, b_str = part.split("-", 1)
            a = max(1, int(a_str.strip()))
            b = min(total_pages, int(b_str.strip()))
            if a <= b:
                for p in range(a, b + 1):
                    selected.add(p - 1)
        else:
            p = int(part)
            if 1 <= p <= total_pages:
                selected.add(p - 1)
    return sorted(selected)


def get_isnet_session():
    """Thread-safe lazy loader for the shared IS-Net ONNX background removal model."""
    global _ISNET_SESSION
    if ort is None:
        raise RuntimeError(
            "Background Remover requires 'onnxruntime' (Python 3.10-3.14, recommended: 3.12)."
        )
    if _ISNET_SESSION is None:
        with _ISNET_LOCK:
            if _ISNET_SESSION is None:
                if not ISNET_MODEL_PATH.is_file():
                    raise FileNotFoundError(
                        f"IS-Net model not found at {ISNET_MODEL_PATH}. Run: python scripts/download_model.py"
                    )
                opts = ort.SessionOptions()
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                _ISNET_SESSION = ort.InferenceSession(
                    str(ISNET_MODEL_PATH),
                    sess_options=opts,
                    providers=["CPUExecutionProvider"],
                )
    return _ISNET_SESSION


def get_birefnet_session():
    """Thread-safe lazy loader for the shared BiRefNet Lite ONNX model."""
    global _BIREFNET_SESSION
    if ort is None:
        raise RuntimeError(
            "Background Remover requires 'onnxruntime' (Python 3.10-3.14, recommended: 3.12)."
        )
    if _BIREFNET_SESSION is None:
        with _BIREFNET_LOCK:
            if _BIREFNET_SESSION is None:
                if not BIREFNET_MODEL_PATH.is_file():
                    raise FileNotFoundError(
                        f"BiRefNet Lite model not found at {BIREFNET_MODEL_PATH}. Run: python scripts/download_model.py"
                    )
                opts = ort.SessionOptions()
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                _BIREFNET_SESSION = ort.InferenceSession(
                    str(BIREFNET_MODEL_PATH),
                    sess_options=opts,
                    providers=["CPUExecutionProvider"],
                )
    return _BIREFNET_SESSION


def _parse_hex_color(hex_color: str) -> tuple[int, int, int]:
    h = (hex_color or "#ffffff").lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    try:
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))
    except Exception:
        return (255, 255, 255)


def _decontaminate_edges(rgb: np.ndarray, alpha_f: np.ndarray) -> np.ndarray:
    """
    Fast vectorized foreground color decontamination (~15-25 ms vs 2s+ Telea).
    Propagates solid foreground colors into semi-transparent edge bands using
    normalized Gaussian convolution to remove white/studio halos cleanly.
    """
    solid = (alpha_f > 0.92).astype(np.float32)
    edge = (alpha_f > 0.02) & (alpha_f <= 0.92)
    if not np.any(edge) or not np.any(solid > 0):
        return rgb

    rgb_f = rgb.astype(np.float32)
    # Downsample slightly for even faster wide color propagation, then upscale
    w_blur = cv2.GaussianBlur(solid, (0, 0), sigmaX=6.0)
    fg_blur = cv2.GaussianBlur(rgb_f * solid[:, :, None], (0, 0), sigmaX=6.0)
    valid = w_blur > 1e-4
    fg_est = rgb_f.copy()
    fg_est[valid] = fg_blur[valid] / w_blur[valid, None]

    out = rgb_f.copy()
    strength = np.clip((0.92 - alpha_f) / 0.90, 0.0, 1.0)[:, :, None] * 0.78
    out[edge] = rgb_f[edge] * (1.0 - strength[edge]) + fg_est[edge] * strength[edge]
    return np.clip(out, 0, 255).astype(np.uint8)


def remove_background_ai(
    rgb: np.ndarray,
    model_name: str = "birefnet",
    edge_shift: int = 0,
    feather_px: float = 0.8,
    decontaminate: bool = True,
    bg_mode: str = "transparent",
    bg_color: str = "#ffffff",
) -> Image.Image:
    """
    High-resolution lossless background removal using BiRefNet Lite (best quality)
    or IS-Net (ultra-fast ~0.5s), composited onto the full native-resolution RGB image.
    """
    h, w = rgb.shape[:2]
    resized = cv2.resize(rgb, (1024, 1024), interpolation=cv2.INTER_AREA).astype(np.float32)

    if model_name == "birefnet" and BIREFNET_MODEL_PATH.is_file():
        norm = (resized / 255.0 - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array(
            [0.229, 0.224, 0.225], dtype=np.float32
        )
        inp = norm.transpose(2, 0, 1)[None, ...].astype(np.float32)
        sess = get_birefnet_session()
        with _BIREFNET_LOCK:
            logits = sess.run(["output_image"], {"input_image": inp})[0][0, 0]
        mask_1024 = 1.0 / (1.0 + np.exp(-np.clip(logits, -60.0, 60.0)))
    else:
        mx = float(resized.max())
        if mx > 1e-6:
            resized = resized / mx
        norm = (resized - 0.5).transpose(2, 0, 1)[None, ...].astype(np.float32)
        sess = get_isnet_session()
        with _ISNET_LOCK:
            pred = sess.run(["output_image"], {"input_image": norm})[0][0, 0]
        pmin, pmax = float(pred.min()), float(pred.max())
        mask_1024 = (pred - pmin) / (pmax - pmin + 1e-8)

    # Upscale matte back to full native resolution
    alpha_f = cv2.resize(mask_1024, (w, h), interpolation=cv2.INTER_CUBIC)
    alpha_f = np.clip(alpha_f, 0.0, 1.0)

    if edge_shift != 0:
        k = abs(edge_shift) * 2 + 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        alpha_u8 = (alpha_f * 255).astype(np.uint8)
        if edge_shift < 0:
            alpha_u8 = cv2.erode(alpha_u8, kernel, iterations=1)
        else:
            alpha_u8 = cv2.dilate(alpha_u8, kernel, iterations=1)
        alpha_f = alpha_u8.astype(np.float32) / 255.0

    if feather_px > 0:
        alpha_f = cv2.GaussianBlur(alpha_f, (0, 0), sigmaX=float(feather_px))
        alpha_f = np.clip(alpha_f, 0.0, 1.0)

    alpha_u8 = np.clip(alpha_f * 255.0, 0, 255).astype(np.uint8)
    out_rgb = _decontaminate_edges(rgb, alpha_f) if decontaminate else rgb

    if bg_mode == "color":
        r, g, b = _parse_hex_color(bg_color)
        bg = np.empty_like(out_rgb, dtype=np.float32)
        bg[:, :, 0] = r
        bg[:, :, 1] = g
        bg[:, :, 2] = b
        a3 = alpha_f[:, :, None]
        comp = np.clip(out_rgb.astype(np.float32) * a3 + bg * (1.0 - a3), 0, 255).astype(np.uint8)
        return Image.fromarray(comp, mode="RGB")

    rgba = np.dstack([out_rgb, alpha_u8])
    return Image.fromarray(rgba, mode="RGBA")


def handle_remove_bg(body: dict[str, Any]) -> dict[str, Any]:
    items = body.get("items", [])
    opts = body.get("options", {})
    if not items:
        raise ValueError("No images provided.")

    bg_model = opts.get("model", "birefnet")
    edge_shift = int(opts.get("edgeShift", 0))
    feather_px = float(opts.get("featherPx", 0.8))
    decontaminate = bool(opts.get("decontaminate", True))
    bg_mode = opts.get("bgMode", "transparent")
    bg_color = opts.get("bgColor", "#ffffff")
    output_format = opts.get("outputFormat", "png").lower()
    if bg_mode == "transparent" and output_format in ("jpg", "jpeg"):
        output_format = "png"

    quality = 98 if output_format in ("jpg", "jpeg") else 100

    def _process_bg(it: dict[str, Any]) -> dict[str, Any]:
        raw = decode_data_url_bytes(it["imageData"])
        with Image.open(io.BytesIO(raw)) as pil_img:
            pil_img = ImageOps.exif_transpose(pil_img)
            rgb = np.array(pil_img.convert("RGB"))
        cutout = remove_background_ai(
            rgb=rgb,
            model_name=bg_model,
            edge_shift=edge_shift,
            feather_px=feather_px,
            decontaminate=decontaminate,
            bg_mode=bg_mode,
            bg_color=bg_color,
        )
        encoded, mime, ext = encode_pil_image(cutout, output_format, quality=quality)
        return {
            "id": it.get("id"),
            "name": f"{Path(it.get('name', 'image')).stem}_nobg{ext}",
            "mime": mime,
            "bytes": encoded,
            "width": rgb.shape[1],
            "height": rgb.shape[0],
        }

    results = [_process_bg(it) for it in items]

    zip_buf = io.BytesIO()
    used_names: set[str] = set()
    response_items: list[dict[str, Any]] = []
    with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for res in results:
            out_name = make_unique_name(res["name"], used_names)
            zf.writestr(out_name, res["bytes"])
            b64 = base64.b64encode(res["bytes"]).decode("ascii")
            response_items.append(
                {
                    "id": res["id"],
                    "name": out_name,
                    "width": res["width"],
                    "height": res["height"],
                    "size": len(res["bytes"]),
                    "dataUrl": f"data:{res['mime']};base64,{b64}",
                }
            )

    fid = store_download(zip_buf.getvalue(), "application/zip", "bg_removed_images.zip")
    return {
        "count": len(response_items),
        "zipUrl": f"/api/download-file/{fid}",
        "items": response_items,
    }


def handle_image_tools(body: dict[str, Any]) -> dict[str, Any]:
    items = body.get("items", [])
    opts = body.get("options", {})
    if not items:
        raise ValueError("No images provided.")

    target_fmt = opts.get("format", "png").lower()
    quality = int(opts.get("quality", 90))
    resize_mode = opts.get("resizeMode", "none")  # none | percent | exact
    scale_pct = float(opts.get("scalePct", 100))
    req_w = int(opts.get("width", 0) or 0)
    req_h = int(opts.get("height", 0) or 0)
    keep_aspect = bool(opts.get("keepAspect", True))
    rotate_deg = int(opts.get("rotate", 0))
    flip_mode = opts.get("flip", "none")  # none | h | v
    grayscale = bool(opts.get("grayscale", False))

    pil_images: list[Image.Image] = []
    out_items: list[dict[str, Any]] = []
    raw_results: list[tuple[str, bytes, str, int, int, int, int]] = []

    for it in items:
        raw_bytes = decode_data_url_bytes(it["imageData"])
        orig_size = len(raw_bytes)
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "RGBA", "L"):
                img = img.convert("RGBA" if "transparency" in img.info else "RGB")
            else:
                img = img.copy()

        if rotate_deg in (90, 180, 270):
            img = img.rotate(-rotate_deg, expand=True)
        if flip_mode == "h":
            img = ImageOps.mirror(img)
        elif flip_mode == "v":
            img = ImageOps.flip(img)

        w, h = img.size
        if resize_mode == "percent" and scale_pct > 0 and scale_pct != 100:
            nw = max(1, int(round(w * scale_pct / 100.0)))
            nh = max(1, int(round(h * scale_pct / 100.0)))
            img = img.resize((nw, nh), Image.Resampling.LANCZOS)
        elif resize_mode == "exact" and (req_w > 0 or req_h > 0):
            if keep_aspect:
                if req_w > 0 and req_h > 0:
                    ratio = min(req_w / w, req_h / h)
                elif req_w > 0:
                    ratio = req_w / w
                else:
                    ratio = req_h / h
                nw = max(1, int(round(w * ratio)))
                nh = max(1, int(round(h * ratio)))
            else:
                nw = req_w if req_w > 0 else w
                nh = req_h if req_h > 0 else h
            img = img.resize((nw, nh), Image.Resampling.LANCZOS)

        if grayscale:
            img = ImageOps.grayscale(img)

        if target_fmt == "pdf":
            if img.mode in ("RGBA", "LA", "P"):
                bg = Image.new("RGB", img.size, (255, 255, 255))
                rgba = img.convert("RGBA")
                bg.paste(rgba, mask=rgba.split()[3])
                pil_images.append(bg)
            else:
                pil_images.append(img.convert("RGB"))
            out_items.append(
                {
                    "id": it.get("id"),
                    "name": it.get("name", "image.png"),
                    "width": img.size[0],
                    "height": img.size[1],
                    "origSize": orig_size,
                }
            )
        else:
            encoded, mime, ext = encode_pil_image(img, target_fmt, quality=quality)
            stem = Path(it.get("name", "image")).stem
            raw_results.append((f"{stem}{ext}", encoded, mime, img.size[0], img.size[1], orig_size, len(encoded)))

    if target_fmt == "pdf":
        buf = io.BytesIO()
        pil_images[0].save(buf, format="PDF", save_all=True, append_images=pil_images[1:], resolution=150.0)
        pdf_bytes = buf.getvalue()
        fid = store_download(pdf_bytes, "application/pdf", "images_combined.pdf")
        return {
            "count": len(pil_images),
            "mode": "single",
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": "images_combined.pdf",
            "outputSize": len(pdf_bytes),
            "items": out_items,
        }

    zip_buf = io.BytesIO()
    used_names: set[str] = set()
    response_items: list[dict[str, Any]] = []
    with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fname, data, mime, w, h, orig_sz, new_sz in raw_results:
            uniq = make_unique_name(fname, used_names)
            zf.writestr(uniq, data)
            b64 = base64.b64encode(data).decode("ascii")
            response_items.append(
                {
                    "name": uniq,
                    "width": w,
                    "height": h,
                    "origSize": orig_sz,
                    "newSize": new_sz,
                    "dataUrl": f"data:{mime};base64,{b64}",
                }
            )

    zip_bytes = zip_buf.getvalue()
    fid = store_download(zip_bytes, "application/zip", "converted_images.zip")
    return {
        "count": len(response_items),
        "mode": "zip",
        "downloadUrl": f"/api/download-file/{fid}",
        "downloadName": "converted_images.zip",
        "items": response_items,
    }


def handle_pdf_tools(body: dict[str, Any]) -> dict[str, Any]:
    action = body.get("action", "merge")
    files = body.get("files", [])
    opts = body.get("options", {})
    if not files:
        raise ValueError("No PDF files provided.")

    if action == "merge":
        writer = PdfWriter()
        total_pages = 0
        for f in files:
            raw = decode_data_url_bytes(f["data"])
            reader = PdfReader(io.BytesIO(raw))
            for page in reader.pages:
                writer.add_page(page)
                total_pages += 1
        out_buf = io.BytesIO()
        writer.write(out_buf)
        data = out_buf.getvalue()
        fid = store_download(data, "application/pdf", "merged.pdf")
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": "merged.pdf",
            "pages": total_pages,
            "outputSize": len(data),
        }

    # Single-PDF operations use the first file
    first_raw = decode_data_url_bytes(files[0]["data"])
    first_stem = Path(files[0].get("name", "document.pdf")).stem

    if action == "split":
        reader = PdfReader(io.BytesIO(first_raw))
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for idx, page in enumerate(reader.pages, start=1):
                w = PdfWriter()
                w.add_page(page)
                pbuf = io.BytesIO()
                w.write(pbuf)
                zf.writestr(f"{first_stem}_page_{idx}.pdf", pbuf.getvalue())
        data = zip_buf.getvalue()
        fid = store_download(data, "application/zip", f"{first_stem}_split.zip")
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": f"{first_stem}_split.zip",
            "pages": len(reader.pages),
            "outputSize": len(data),
        }

    if action in ("extract", "remove"):
        spec = opts.get("pages", "").strip()
        if not spec:
            raise ValueError("Enter page numbers or ranges (e.g. 1-3, 5).")
        reader = PdfReader(io.BytesIO(first_raw))
        target_indices = set(parse_page_ranges(spec, len(reader.pages)))
        if not target_indices:
            raise ValueError(f"No valid pages matched '{spec}' (PDF has {len(reader.pages)} pages).")
        writer = PdfWriter()
        count = 0
        for idx, page in enumerate(reader.pages):
            keep = (idx in target_indices) if action == "extract" else (idx not in target_indices)
            if keep:
                writer.add_page(page)
                count += 1
        if count == 0:
            raise ValueError("Operation would result in an empty PDF.")
        out_buf = io.BytesIO()
        writer.write(out_buf)
        data = out_buf.getvalue()
        out_name = f"{first_stem}_{action}ed.pdf"
        fid = store_download(data, "application/pdf", out_name)
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": out_name,
            "pages": count,
            "outputSize": len(data),
        }

    if action == "rotate":
        deg = int(opts.get("rotate", 90))
        reader = PdfReader(io.BytesIO(first_raw))
        writer = PdfWriter()
        for page in reader.pages:
            page.rotate(deg)
            writer.add_page(page)
        out_buf = io.BytesIO()
        writer.write(out_buf)
        data = out_buf.getvalue()
        out_name = f"{first_stem}_rotated.pdf"
        fid = store_download(data, "application/pdf", out_name)
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": out_name,
            "pages": len(reader.pages),
            "outputSize": len(data),
        }

    if action == "compress":
        doc = fitz.open(stream=first_raw, filetype="pdf")
        data = doc.tobytes(garbage=4, deflate=True, clean=True)
        pages = len(doc)
        doc.close()
        out_name = f"{first_stem}_compressed.pdf"
        fid = store_download(data, "application/pdf", out_name)
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": out_name,
            "pages": pages,
            "origSize": len(first_raw),
            "outputSize": len(data),
        }

    if action == "pdf_to_images":
        img_fmt = opts.get("format", "png").lower()
        dpi = max(72, min(300, int(opts.get("dpi", 150))))
        zoom = dpi / 72.0
        matrix = fitz.Matrix(zoom, zoom)
        doc = fitz.open(stream=first_raw, filetype="pdf")
        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for idx, page in enumerate(doc, start=1):
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                pil_img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                encoded, _, ext = encode_pil_image(pil_img, img_fmt, quality=92)
                zf.writestr(f"{first_stem}_page_{idx}{ext}", encoded)
        pages = len(doc)
        doc.close()
        data = zip_buf.getvalue()
        out_name = f"{first_stem}_images.zip"
        fid = store_download(data, "application/zip", out_name)
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": out_name,
            "pages": pages,
            "outputSize": len(data),
        }

    if action == "protect":
        password = opts.get("password", "")
        if not password:
            raise ValueError("Please enter a password to lock the PDF.")
        reader = PdfReader(io.BytesIO(first_raw))
        writer = PdfWriter()
        for page in reader.pages:
            writer.add_page(page)
        writer.encrypt(password, algorithm="AES-256")
        out_buf = io.BytesIO()
        writer.write(out_buf)
        data = out_buf.getvalue()
        out_name = f"{first_stem}_protected.pdf"
        fid = store_download(data, "application/pdf", out_name)
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": out_name,
            "pages": len(reader.pages),
            "outputSize": len(data),
        }

    if action == "unlock":
        password = opts.get("password", "")
        reader = PdfReader(io.BytesIO(first_raw))
        if reader.is_encrypted:
            res = reader.decrypt(password)
            if res == 0:
                raise ValueError("Incorrect password for this PDF.")
        writer = PdfWriter()
        for page in reader.pages:
            writer.add_page(page)
        out_buf = io.BytesIO()
        writer.write(out_buf)
        data = out_buf.getvalue()
        out_name = f"{first_stem}_unlocked.pdf"
        fid = store_download(data, "application/pdf", out_name)
        return {
            "downloadUrl": f"/api/download-file/{fid}",
            "downloadName": out_name,
            "pages": len(reader.pages),
            "outputSize": len(data),
        }

    raise ValueError(f"Unsupported PDF action: {action}")


class LogoRemoverHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        pass

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path.startswith("/api/download-file/") or path.startswith("/api/download-zip/"):
            file_id = path.rsplit("/", 1)[-1]
            entry = TEMP_FILES.get(file_id)
            if not entry:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found or expired"})
                return
            data, mime, filename = entry
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        rel = "index.html" if path == "/" else path.lstrip("/")
        target = (STATIC_DIR / rel).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        content = target.read_bytes()
        mime, _ = mimetypes.guess_type(str(target))
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/api/preview":
                body = self._read_json()
                res = process_single_item(body["item"], body.get("settings", {}))
                b64 = base64.b64encode(res["bytes"]).decode("ascii")
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "name": res["name"],
                        "width": res["width"],
                        "height": res["height"],
                        "dataUrl": f"data:{res['mime']};base64,{b64}",
                    },
                )
                return

            if parsed.path == "/api/batch":
                body = self._read_json()
                items = body.get("items", [])
                settings = body.get("settings", {})
                if not items:
                    raise ValueError("No images provided")

                workers = min(os.cpu_count() or 4, max(1, len(items)), 8)
                results: list[dict[str, Any]] = []
                with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                    futures = [pool.submit(process_single_item, item, settings) for item in items]
                    for fut in concurrent.futures.as_completed(futures):
                        results.append(fut.result())

                zip_buf = io.BytesIO()
                used_names: set[str] = set()
                preview_items: list[dict[str, Any]] = []
                with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                    for res in results:
                        out_name = make_unique_name(res["name"], used_names)
                        zf.writestr(out_name, res["bytes"])
                        b64 = base64.b64encode(res["bytes"]).decode("ascii")
                        preview_items.append(
                            {
                                "id": res["id"],
                                "name": out_name,
                                "width": res["width"],
                                "height": res["height"],
                                "dataUrl": f"data:{res['mime']};base64,{b64}",
                            }
                        )

                fid = store_download(zip_buf.getvalue(), "application/zip", "cleaned_images.zip")
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "count": len(preview_items),
                        "zipUrl": f"/api/download-file/{fid}",
                        "items": preview_items,
                    },
                )
                return

            if parsed.path == "/api/remove-bg":
                self._send_json(HTTPStatus.OK, handle_remove_bg(self._read_json()))
                return

            if parsed.path == "/api/image-tools":
                self._send_json(HTTPStatus.OK, handle_image_tools(self._read_json()))
                return

            if parsed.path == "/api/pdf-tools":
                self._send_json(HTTPStatus.OK, handle_pdf_tools(self._read_json()))
                return

            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})


def main() -> None:
    port = int(os.environ.get("LOGO_REMOVER_PORT", "8765"))
    server = ThreadingHTTPServer(("127.0.0.1", port), LogoRemoverHandler)
    print(f"LogoRemover Toolkit running at http://127.0.0.1:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
