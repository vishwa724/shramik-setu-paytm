"""Risk service: HTTP front for the two models. Local only; core is its one caller."""
from __future__ import annotations

from fastapi import FastAPI
from pydantic import BaseModel, Field

from .models import AnomalyModel, LimitModel, POLICY_CEILING
from .synth import ANOMALY_FEATURES, LIMIT_FEATURES

app = FastAPI(title="Shramik Setu risk service (prototype, synthetic-data models)")
limit_model = LimitModel()
anomaly_model = AnomalyModel()


class LimitRequest(BaseModel):
    features: dict[str, float]
    eligible_paise: int = Field(ge=0)


class AnomalyRequest(BaseModel):
    marks: list[dict[str, float]]


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "training_data": "synthetic",
        "limit_features": LIMIT_FEATURES,
        "anomaly_features": ANOMALY_FEATURES,
        "policy_ceiling": POLICY_CEILING,
        "synthetic_on_time_rate": round(limit_model.base_rate, 4),
    }


@app.post("/limit")
def limit(req: LimitRequest) -> dict:
    missing = [f for f in LIMIT_FEATURES if f not in req.features]
    if missing:
        return {"error": "missing_features", "missing": missing}
    d = limit_model.decide(req.features, req.eligible_paise)
    return {
        "p_on_time": round(d.p_on_time, 4),
        "share": round(d.share, 4),
        "limit_paise": d.limit_paise,
        "decision": d.decision,
        "reasons": d.reasons,
    }


@app.post("/anomaly")
def anomaly(req: AnomalyRequest) -> dict:
    for m in req.marks:
        missing = [f for f in ANOMALY_FEATURES if f not in m]
        if missing:
            return {"error": "missing_features", "missing": missing}
    return {"scores": anomaly_model.score(req.marks), "threshold": anomaly_model.threshold}
