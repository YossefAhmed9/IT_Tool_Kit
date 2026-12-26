import importlib, json

PKGS = ["numpy", "pandas", "scipy", "sklearn", "matplotlib", "seaborn", "statsmodels", "xgboost", "lightgbm", "jupyterlab", "ipykernel", "torch", "transformers", "datasets", "nltk", "spacy", "sentence_transformers"]
results = {}
ok = True
for p in PKGS:
    try:
        m = importlib.import_module(p)
        results[p] = getattr(m, "__version__", "ok")
    except Exception as e:
        results[p] = f"FAIL: {e}"
        ok = False
print(json.dumps({"ok": ok, "packages": results}))
