"""Synthetic data for the prototype's two models.

Nothing here describes a real person. The generators encode stated assumptions
about contract construction work, so the models learn a plausible shape; they
are not evidence about real workers. The demo says so.
"""
from __future__ import annotations

import numpy as np

# Features the underwriting model sees, in this order. Every one is derivable
# from the Shramik Setu ledger and attendance record; none comes from outside.
LIMIT_FEATURES = [
    "days_worked_30",        # days present in the last 30 days
    "regularity",            # share of expected working days actually present, 0-1
    "wage_delay_days",       # employer's average delay paying wages, in days
    "tenure_months",         # months with the current contractor chain
    "flagged_share",         # share of recent days carrying an anomaly flag, 0-1
    "prior_advances",        # advances taken before
    "prior_on_time_rate",    # share of those repaid on time (0.5 when there are none)
]

# Features for one attendance mark, for the anomaly model.
ANOMALY_FEATURES = [
    "minutes_after_gate",    # minutes between gate opening and the mark
    "metres_outside_fence",  # 0 when inside the site geo-fence
    "marks_same_device",     # marks made on this device that day
    "days_since_enrolment",  # how new the worker is
    "liveness_failed",       # 1 when the selfie liveness check failed
    "sync_delay_hours",      # hours between capture and sync
]


def limit_dataset(n: int = 20_000, seed: int = 7) -> tuple[np.ndarray, np.ndarray]:
    """Workers at the moment of an advance, and whether they repaid on time.

    The base rate is set near 97% on-time, as payday advances against wages
    already earned are low risk when wages arrive in a bank account; the
    pitch's kill line is 97% and its target 99%.
    """
    rng = np.random.default_rng(seed)
    days = rng.integers(4, 31, n)
    regularity = np.clip(rng.beta(8, 2, n), 0, 1)
    delay = np.clip(rng.gamma(1.5, 2.0, n), 0, 30)
    tenure = np.clip(rng.gamma(2.0, 5.0, n), 0, 60)
    flagged = np.clip(rng.beta(1, 25, n), 0, 1)
    prior = rng.poisson(2.0, n)
    prior_rate = np.where(prior > 0, np.clip(rng.beta(18, 1.2, n), 0, 1), 0.5)

    logit = (
        3.9
        + 2.2 * (regularity - 0.8)
        + 0.05 * (days - 20)
        - 0.16 * (delay - 3)
        + 0.03 * (tenure - 10)
        - 9.0 * flagged
        + 2.5 * (prior_rate - 0.5) * (prior > 0)
        + rng.normal(0, 0.6, n)
    )
    repaid = (rng.random(n) < 1 / (1 + np.exp(-logit))).astype(int)
    X = np.column_stack([days, regularity, delay, tenure, flagged, prior, prior_rate])
    return X.astype(float), repaid


def anomaly_dataset(n: int = 8_000, seed: int = 11) -> np.ndarray:
    """Ordinary attendance marks only: the model learns what normal looks like."""
    rng = np.random.default_rng(seed)
    minutes = np.clip(rng.normal(25, 18, n), 0, 240)
    outside = np.where(rng.random(n) < 0.05, rng.gamma(2, 40, n), 0.0)
    same_device = rng.integers(20, 60, n).astype(float)   # one supervisor marks a gang
    since = np.clip(rng.gamma(2, 60, n), 0, 900)
    liveness = (rng.random(n) < 0.02).astype(float)
    sync = np.clip(rng.gamma(1.2, 3, n), 0, 72)
    return np.column_stack([minutes, outside, same_device, since, liveness, sync])


def ghost_marks(n: int = 40, seed: int = 13) -> np.ndarray:
    """A padded muster: marks made late, off site, for brand-new 'workers'."""
    rng = np.random.default_rng(seed)
    minutes = rng.normal(560, 30, n)          # end-of-day burst, not at the gate
    outside = rng.normal(900, 200, n)         # far outside the fence
    same_device = np.full(n, 95.0)            # one phone marking far more than a gang
    since = rng.integers(0, 4, n).astype(float)
    liveness = (rng.random(n) < 0.7).astype(float)
    sync = rng.normal(70, 10, n)
    return np.column_stack([minutes, outside, same_device, since, liveness, sync])
