"""The two models: an advance limit with reasons, and an attendance anomaly score.

Both train in about a second on synthetic data at start-up, with fixed seeds, so
the demo is reproducible and no model file needs to be shipped.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

from .synth import ANOMALY_FEATURES, LIMIT_FEATURES, anomaly_dataset, limit_dataset

# Policy, not model: the model can only lower the share, never raise it.
POLICY_CEILING = 0.5          # at most 50% of eligible (earned, unpaid, unflagged) wages
DECLINE_BELOW = 0.90          # predicted on-time probability below this: no offer
FULL_SHARE_AT = 0.99          # at or above this: the full 50% ceiling
ROUND_TO_PAISE = 100_00       # offers are whole hundreds of rupees

# Plain-language reasons, shown to the lender and spoken to the worker.
REASONS = {
    "days_worked_30": ("FEW_DAYS", "पिछले 30 दिनों में काम के दिन कम रहे", "few days worked in the last 30 days"),
    "regularity": ("IRREGULAR", "हाज़िरी नियमित नहीं रही", "attendance has been irregular"),
    "wage_delay_days": ("LATE_WAGES", "ठेकेदार से मज़दूरी देर से आती है", "wages from the contractor arrive late"),
    "tenure_months": ("SHORT_TENURE", "इस ठेकेदार के साथ काम कम समय से है", "short time with this contractor"),
    "flagged_share": ("FLAGGED_DAYS", "कुछ दिनों की हाज़िरी जाँच में है", "some attendance days are under review"),
    "prior_advances": ("NO_HISTORY", "पहले कोई एडवांस नहीं लिया", "no earlier advances"),
    "prior_on_time_rate": ("LATE_BEFORE", "पिछला एडवांस समय पर नहीं चुका", "an earlier advance was repaid late"),
}


@dataclass
class LimitDecision:
    p_on_time: float
    share: float
    limit_paise: int
    decision: str              # OFFER | DECLINE
    reasons: list[dict]        # the strongest factors pulling the limit down


class LimitModel:
    def __init__(self) -> None:
        X, y = limit_dataset()
        self.scaler = StandardScaler().fit(X)
        self.model = LogisticRegression(max_iter=1000).fit(self.scaler.transform(X), y)
        self.base_rate = float(y.mean())

    def decide(self, features: dict[str, float], eligible_paise: int) -> LimitDecision:
        x = np.array([[float(features[name]) for name in LIMIT_FEATURES]])
        z = self.scaler.transform(x)
        p = float(self.model.predict_proba(z)[0, 1])

        # Contribution of each feature against an average worker; the most
        # negative ones are the reasons the limit is not higher.
        contrib = self.model.coef_[0] * z[0]
        order = np.argsort(contrib)
        first_advance = float(features["prior_advances"]) == 0
        reasons: list[dict] = []
        for i in order:
            if len(reasons) == 2 or contrib[i] >= -0.15:
                break
            name = LIMIT_FEATURES[i]
            # With no earlier advances the on-time rate is a neutral 0.5, not a
            # late repayment: say "no history", once, rather than blame the worker.
            if first_advance and name in ("prior_on_time_rate", "prior_advances"):
                name = "prior_advances"
            code, hi, en = REASONS[name]
            if any(r["code"] == code for r in reasons):
                continue
            reasons.append({"code": code, "hi": hi, "en": en, "weight": round(float(contrib[i]), 3)})

        if p < DECLINE_BELOW or eligible_paise <= 0:
            return LimitDecision(p, 0.0, 0, "DECLINE", reasons)
        scale = min(1.0, (p - DECLINE_BELOW) / (FULL_SHARE_AT - DECLINE_BELOW))
        share = POLICY_CEILING * scale
        limit = int(eligible_paise * share) // ROUND_TO_PAISE * ROUND_TO_PAISE
        decision = "OFFER" if limit > 0 else "DECLINE"
        return LimitDecision(p, share, limit, decision, reasons)


class AnomalyModel:
    def __init__(self) -> None:
        self.scaler = StandardScaler().fit(anomaly_dataset())
        self.model = IsolationForest(n_estimators=200, contamination=0.01, random_state=5).fit(
            self.scaler.transform(anomaly_dataset())
        )
        # Map raw scores to 0-1, where 1 is most anomalous, using the training spread.
        raw = -self.model.score_samples(self.scaler.transform(anomaly_dataset()))
        self.lo, self.hi = float(np.percentile(raw, 1)), float(np.percentile(raw, 99.9))
        self.threshold = 0.8

    def score(self, marks: list[dict[str, float]]) -> list[dict]:
        if not marks:
            return []
        X = np.array([[float(m[name]) for name in ANOMALY_FEATURES] for m in marks])
        raw = -self.model.score_samples(self.scaler.transform(X))
        scores = np.clip((raw - self.lo) / (self.hi - self.lo), 0, 1)
        return [{"score": round(float(s), 3), "flag": bool(s >= self.threshold)} for s in scores]
