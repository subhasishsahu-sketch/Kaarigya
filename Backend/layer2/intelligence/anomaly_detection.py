"""
Kalakriti Layer 2 — Isolation Forest Anomaly Detection (TRD §8.2 & Data Base.md §7.2).

Extracts behavioral and physical-deficit features per incident:
  - scan_velocity_1h: number of counterfeit/suspicious detections in the 1h window
  - device_diversity_ratio: distinct query fingerprints/sources ratio in window
  - similarity_deficit: (1.0 - authentication_score) * 100
Runs IsolationForest to flag severe coordinated anomalies vs background noise.
"""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime
from typing import Any, Dict, List, Optional

import numpy as np
from sklearn.ensemble import IsolationForest

from layer2.incident.incident_manager import Incident

logger = logging.getLogger(__name__)


def _parse_ts(ts: str) -> Optional[float]:
    try:
        return datetime.fromisoformat(ts).timestamp()
    except Exception:
        return None


class IsolationForestAnomalyDetector:
    """Computes tabular incident features and Isolation Forest anomaly scores."""

    def __init__(self, storage_path: str, config: dict):
        self.storage_path = storage_path
        cfg = config.get("layer2", {}).get("anomaly_detection", {})
        self.contamination: float = float(cfg.get("contamination", 0.15))
        self.random_state: int = int(cfg.get("random_state", 42))

    def _compute_features(self, incidents: List[Incident]) -> List[Dict[str, Any]]:
        parsed = [(inc, _parse_ts(inc.timestamp)) for inc in incidents]
        rows: List[Dict[str, Any]] = []

        for inc, ts in parsed:
            if ts is not None:
                window = [
                    other for other, ots in parsed
                    if ots is not None and abs(ts - ots) <= 3600.0
                ]
            else:
                window = [inc]

            scan_velocity_1h = max(1, len(window))
            unique_hashes = len({w.image_hash or w.incident_id for w in window})
            device_diversity_ratio = round(min(1.0, unique_hashes / float(scan_velocity_1h)), 3)
            similarity_deficit = round(max(0.0, (1.0 - float(inc.authentication_score)) * 100.0), 2)

            rows.append({
                "incident_id": inc.incident_id,
                "product_id": inc.product_id,
                "scan_velocity_1h": int(scan_velocity_1h),
                "device_diversity_ratio": float(device_diversity_ratio),
                "similarity_deficit": float(similarity_deficit),
            })

        return rows

    def analyze(self, incidents: List[Incident]) -> List[Dict[str, Any]]:
        """Score all incidents and persist anomaly_scores.json."""
        if not incidents:
            return []

        rows = self._compute_features(incidents)
        X = np.array(
            [
                [
                    r["scan_velocity_1h"],
                    r["device_diversity_ratio"],
                    r["similarity_deficit"],
                ]
                for r in rows
            ],
            dtype=np.float32,
        )

        if len(rows) >= 4:
            iso = IsolationForest(
                contamination=min(0.49, max(0.05, self.contamination)),
                random_state=self.random_state,
            )
            preds = iso.fit_predict(X)
            # decision_function > 0 is normal, < 0 is anomaly
            raw_scores = iso.decision_function(X)
            for r, pred, raw in zip(rows, preds, raw_scores):
                r["isolation_forest_anomaly_score"] = round(float(-raw), 5)
                r["is_anomaly"] = bool(pred == -1)
        else:
            # Deterministic fallback when fewer than 4 incidents exist
            for r in rows:
                anomaly = r["scan_velocity_1h"] >= 3 or r["similarity_deficit"] >= 75.0
                score = round(min(1.0, (r["similarity_deficit"] / 100.0) * 0.7 + (r["scan_velocity_1h"] / 10.0) * 0.3), 5)
                r["isolation_forest_anomaly_score"] = score
                r["is_anomaly"] = bool(anomaly)

        self._save(rows)
        return rows

    def _save(self, rows: List[Dict[str, Any]]) -> None:
        try:
            os.makedirs(os.path.dirname(self.storage_path), exist_ok=True)
            with open(self.storage_path, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "updated_at": datetime.now().isoformat(),
                        "total_scored": len(rows),
                        "anomaly_count": sum(1 for r in rows if r.get("is_anomaly")),
                        "records": rows,
                    },
                    f,
                    indent=2,
                )
        except OSError as exc:
            logger.warning(f"Could not save anomaly scores to {self.storage_path}: {exc}")

    def load_records(self) -> List[Dict[str, Any]]:
        if not os.path.exists(self.storage_path):
            return []
        try:
            with open(self.storage_path, "r", encoding="utf-8") as f:
                return json.load(f).get("records", [])
        except Exception:
            return []
