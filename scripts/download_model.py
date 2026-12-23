"""Download the LaMa ONNX model (~198 MB) if it is not already present."""

from pathlib import Path
import urllib.request

MODEL_URL = "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx"
MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "lama_fp32.onnx"


def main() -> None:
    if MODEL_PATH.is_file() and MODEL_PATH.stat().st_size > 100_000_000:
        print(f"Model already exists at {MODEL_PATH} ({MODEL_PATH.stat().st_size / 1e6:.1f} MB)")
        return

    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading LaMa ONNX model (~198 MB) from Hugging Face...")
    print(f"  -> {MODEL_PATH}")

    def _progress(block_num: int, block_size: int, total_size: int) -> None:
        if total_size > 0:
            done = min(100.0, block_num * block_size * 100.0 / total_size)
            print(f"\rProgress: {done:5.1f}%", end="", flush=True)

    urllib.request.urlretrieve(MODEL_URL, str(MODEL_PATH), reporthook=_progress)
    print("\nDownload complete.")


if __name__ == "__main__":
    main()
