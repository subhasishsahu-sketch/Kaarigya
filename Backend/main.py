"""
Unified entrypoint forwarding to Backend/ml_api.py.
Keeps `uvicorn main:app` compatible with the single Kalakriti FastAPI ML service.
"""

from ml_api import app

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("ml_api:app", host="127.0.0.1", port=8000, reload=True)
