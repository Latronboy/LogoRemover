"""Download the required ONNX AI models if they are not already present."""

from pathlib import Path
import urllib.request

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"

MODELS = [
    {
        "filename": "lama_fp32.onnx",
        "label": "LaMa AI Inpainting (~198 MB)",
        "url": "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
        "min_bytes": 100_000_000,
    },
    {
        "filename": "isnet-general-use.onnx",
        "label": "IS-Net General Background Remover (~170 MB, ultra-fast)",
        "url": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx",
        "min_bytes": 100_000_000,
    },
    {
        "filename": "birefnet-lite.onnx",
        "label": "BiRefNet Lite Background Remover (~214 MB, best quality)",
        "url": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
        "min_bytes": 100_000_000,
    },
]


def download_one(entry: dict) -> None:
    dest = MODELS_DIR / entry["filename"]
    if dest.is_file() and dest.stat().st_size >= entry["min_bytes"]:
        print(f"[OK] {entry['filename']} already exists ({dest.stat().st_size / 1e6:.1f} MB)")
        return

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {entry['label']}...")
    print(f"  -> {dest}")

    def _progress(block_num: int, block_size: int, total_size: int) -> None:
        if total_size > 0:
            done = min(100.0, block_num * block_size * 100.0 / total_size)
            print(f"\rProgress: {done:5.1f}%", end="", flush=True)

    urllib.request.urlretrieve(entry["url"], str(dest), reporthook=_progress)
    print(f"\n[OK] Downloaded {entry['filename']}")


def main() -> None:
    for entry in MODELS:
        download_one(entry)


if __name__ == "__main__":
    main()
