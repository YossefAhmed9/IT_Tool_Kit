import importlib, json, time

PKGS = ["numpy", "pandas", "scipy", "sklearn", "matplotlib", "seaborn", "statsmodels", "xgboost", "lightgbm", "jupyterlab", "ipykernel", "torch", "torchvision", "torchaudio"]
results = {}
ok = True
for p in PKGS:
    try:
        m = importlib.import_module(p)
        results[p] = getattr(m, "__version__", "ok")
    except Exception as e:
        results[p] = f"FAIL: {e}"
        ok = False

cuda_available = False
device_name = ""
matmul_ms = None
try:
    import torch
    cuda_available = bool(torch.cuda.is_available())
    if cuda_available:
        device_name = torch.cuda.get_device_name(0)
        a = torch.randn((1000, 1000), device="cuda")
        b = torch.randn((1000, 1000), device="cuda")
        torch.cuda.synchronize()
        t0 = time.perf_counter()
        _ = torch.matmul(a, b)
        torch.cuda.synchronize()
        matmul_ms = round((time.perf_counter() - t0) * 1000, 2)
    else:
        ok = False
except Exception as e:
    results["cuda"] = f"FAIL: {e}"
    ok = False

print(json.dumps({"ok": ok, "cuda_available": cuda_available, "device_name": device_name, "matmul_ms": matmul_ms, "packages": results}))
