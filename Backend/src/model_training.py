"""
Kalakriti — Model Training Module.

Trains a calibrated Logistic Regression classifier (TRD §7.3 & §12) — with
Random Forest fallback support — on engineered feature vectors.
Saves the model, scaler, feature names, metadata, and training metrics.
"""

import os
import json
import logging
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import joblib
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

from src.utils import save_json
from src.feature_vector import get_feature_names

logger = logging.getLogger(__name__)


def _extract_feature_weights(clf: Any) -> Optional[np.ndarray]:
    """Extract normalized feature importances / absolute coefficients for reporting."""
    if hasattr(clf, "feature_importances_"):
        return np.asarray(clf.feature_importances_, dtype=float)
    if hasattr(clf, "coef_"):
        weights = np.abs(clf.coef_[0])
        total = float(np.sum(weights))
        return weights / total if total > 0 else weights
    if hasattr(clf, "calibrated_classifiers_") and clf.calibrated_classifiers_:
        coefs = []
        for cc in clf.calibrated_classifiers_:
            est = getattr(cc, "estimator", None)
            if est is not None and hasattr(est, "coef_"):
                coefs.append(np.abs(est.coef_[0]))
        if coefs:
            weights = np.mean(coefs, axis=0)
            total = float(np.sum(weights))
            return weights / total if total > 0 else weights
    return None


def train_logistic_regression(
    X_train: np.ndarray,
    y_train: np.ndarray,
    X_val: Optional[np.ndarray],
    y_val: Optional[np.ndarray],
    feature_names: List[str],
    config: dict,
) -> Tuple[Any, StandardScaler, Dict]:
    """
    Train a calibrated Logistic Regression classifier (TRD §7.3 & §12).

    Uses StandardScaler + LogisticRegression wrapped in CalibratedClassifierCV
    when sufficient samples per class exist, falling back to LogisticRegression
    directly on tiny datasets.
    """
    model_cfg = config.get("model", {})

    class_weight = model_cfg.get("class_weight", "balanced")
    if class_weight in (None, "none"):
        class_weight = None

    c_val = float(model_cfg.get("C", 1.0))
    max_iter = int(model_cfg.get("max_iter", 1000))
    random_state = int(model_cfg.get("random_state", 42))
    cal_method = model_cfg.get("calibration_method", "sigmoid")

    scaler = StandardScaler()
    X_train_scaled = scaler.fit_transform(X_train)

    base_lr = LogisticRegression(
        C=c_val,
        max_iter=max_iter,
        class_weight=class_weight,
        random_state=random_state,
    )

    _, counts = np.unique(y_train, return_counts=True)
    min_class_count = int(np.min(counts)) if len(counts) > 0 else 0

    if len(counts) >= 2 and min_class_count >= 3:
        cv_folds = min(5, min_class_count)
        clf: Any = CalibratedClassifierCV(
            estimator=base_lr,
            cv=cv_folds,
            method=cal_method,
        )
        logger.info(
            f"Training Calibrated Logistic Regression (cv={cv_folds}, method={cal_method}) "
            f"with {X_train.shape[0]} samples, {X_train.shape[1]} features..."
        )
    else:
        clf = base_lr
        logger.info(
            f"Training Logistic Regression (direct; min class count={min_class_count}) "
            f"with {X_train.shape[0]} samples, {X_train.shape[1]} features..."
        )

    clf.fit(X_train_scaled, y_train)

    train_accuracy = clf.score(X_train_scaled, y_train)
    metrics: Dict[str, Any] = {
        "model_type": "logistic_regression",
        "calibrated": isinstance(clf, CalibratedClassifierCV),
        "train_accuracy": float(train_accuracy),
        "n_train_samples": int(X_train.shape[0]),
        "n_features": int(X_train.shape[1]),
        "n_positive_train": int(np.sum(y_train == 1)),
        "n_negative_train": int(np.sum(y_train == 0)),
    }

    if X_val is not None and y_val is not None and len(y_val) > 0:
        X_val_scaled = scaler.transform(X_val)
        val_accuracy = clf.score(X_val_scaled, y_val)
        metrics["val_accuracy"] = float(val_accuracy)
        metrics["n_val_samples"] = int(X_val.shape[0])
        logger.info(f"Validation accuracy: {val_accuracy:.4f}")

    weights = _extract_feature_weights(clf)
    if weights is not None:
        feature_importance = {
            name: float(imp) for name, imp in zip(feature_names, weights)
        }
        metrics["feature_importances"] = feature_importance

    logger.info(f"Training accuracy: {train_accuracy:.4f}")
    return clf, scaler, metrics


def train_random_forest(
    X_train: np.ndarray,
    y_train: np.ndarray,
    X_val: Optional[np.ndarray],
    y_val: Optional[np.ndarray],
    feature_names: List[str],
    config: dict,
) -> Tuple[RandomForestClassifier, Optional[StandardScaler], Dict]:
    """
    Train a Random Forest classifier (legacy / comparative option).
    """
    model_cfg = config.get("model", {})

    class_weight = model_cfg.get("class_weight", "balanced")
    if class_weight in (None, "none"):
        class_weight = None

    clf = RandomForestClassifier(
        n_estimators=model_cfg.get("n_estimators", 200),
        max_depth=model_cfg.get("max_depth", 10),
        min_samples_split=model_cfg.get("min_samples_split", 5),
        min_samples_leaf=model_cfg.get("min_samples_leaf", 2),
        class_weight=class_weight,
        random_state=model_cfg.get("random_state", 42),
        n_jobs=-1,
        oob_score=True,
    )

    scaler = StandardScaler()
    X_train_scaled = scaler.fit_transform(X_train)

    logger.info(
        f"Training Random Forest with {X_train.shape[0]} samples, "
        f"{X_train.shape[1]} features..."
    )

    clf.fit(X_train_scaled, y_train)

    train_accuracy = clf.score(X_train_scaled, y_train)
    metrics = {
        "model_type": "random_forest",
        "train_accuracy": float(train_accuracy),
        "n_train_samples": int(X_train.shape[0]),
        "n_features": int(X_train.shape[1]),
        "n_positive_train": int(np.sum(y_train == 1)),
        "n_negative_train": int(np.sum(y_train == 0)),
        "oob_score": float(clf.oob_score_) if hasattr(clf, "oob_score_") else None,
    }

    if X_val is not None and y_val is not None and len(y_val) > 0:
        X_val_scaled = scaler.transform(X_val)
        val_accuracy = clf.score(X_val_scaled, y_val)
        metrics["val_accuracy"] = float(val_accuracy)
        metrics["n_val_samples"] = int(X_val.shape[0])
        logger.info(f"Validation accuracy: {val_accuracy:.4f}")

    importances = clf.feature_importances_
    feature_importance = {
        name: float(imp) for name, imp in zip(feature_names, importances)
    }
    metrics["feature_importances"] = feature_importance

    logger.info(f"Training accuracy: {train_accuracy:.4f}")
    return clf, scaler, metrics


def save_model(
    model: Any,
    scaler: Optional[StandardScaler],
    feature_names: List[str],
    metrics: Dict,
    config: dict,
    output_dir: str,
) -> Dict[str, str]:
    """Save the trained model, scaler, feature names, metadata, and metrics."""
    os.makedirs(output_dir, exist_ok=True)
    saved_files: Dict[str, str] = {}

    model_type = metrics.get("model_type") or config.get("model", {}).get("type", "logistic_regression")
    filename = "logistic_regression.joblib" if model_type == "logistic_regression" else "random_forest.joblib"

    model_path = os.path.join(output_dir, filename)
    joblib.dump(model, model_path)
    saved_files["model"] = model_path
    logger.info(f"Saved model: {model_path}")

    if scaler is not None:
        scaler_path = os.path.join(output_dir, "scaler.joblib")
        joblib.dump(scaler, scaler_path)
        saved_files["scaler"] = scaler_path

    fn_path = os.path.join(output_dir, "feature_names.json")
    save_json(feature_names, fn_path)
    saved_files["feature_names"] = fn_path

    n_features = getattr(model, "n_features_in_", len(feature_names))
    metadata = {
        "model_type": model_type,
        "model_file": filename,
        "feature_method": config.get("feature_method", "ORB"),
        "calibrated": bool(isinstance(model, CalibratedClassifierCV)),
        "n_features": int(n_features),
        "feature_names": feature_names,
        "created_at": datetime.now().isoformat(),
        "decision_thresholds": config.get("decision", {}),
    }
    meta_path = os.path.join(output_dir, "model_metadata.json")
    save_json(metadata, meta_path)
    saved_files["metadata"] = meta_path

    metrics_path = os.path.join(output_dir, "training_metrics.json")
    save_json(metrics, metrics_path)
    saved_files["metrics"] = metrics_path

    logger.info(f"Saved all model artifacts to {output_dir}")
    return saved_files


def load_model(
    model_dir: str,
) -> Tuple[Any, Optional[StandardScaler], List[str], Dict]:
    """
    Load a saved model and its artifacts.
    Prefers calibrated Logistic Regression (logistic_regression.joblib),
    with fallback to legacy random_forest.joblib if present.
    """
    meta_path = os.path.join(model_dir, "model_metadata.json")
    metadata: Dict[str, Any] = {}
    if os.path.exists(meta_path):
        with open(meta_path, "r") as f:
            metadata = json.load(f)

    lr_path = os.path.join(model_dir, "logistic_regression.joblib")
    rf_path = os.path.join(model_dir, "random_forest.joblib")
    preferred_file = metadata.get("model_file")

    model_path = None
    if preferred_file and os.path.exists(os.path.join(model_dir, preferred_file)):
        model_path = os.path.join(model_dir, preferred_file)
    elif os.path.exists(lr_path):
        model_path = lr_path
    elif os.path.exists(rf_path):
        model_path = rf_path

    if not model_path:
        raise FileNotFoundError(f"Model not found in: {model_dir}")

    model = joblib.load(model_path)
    logger.info(f"Loaded model: {model_path}")

    scaler_path = os.path.join(model_dir, "scaler.joblib")
    scaler = joblib.load(scaler_path) if os.path.exists(scaler_path) else None

    fn_path = os.path.join(model_dir, "feature_names.json")
    if os.path.exists(fn_path):
        with open(fn_path, "r") as f:
            feature_names = json.load(f)
    else:
        feature_names = get_feature_names()

    return model, scaler, feature_names, metadata
