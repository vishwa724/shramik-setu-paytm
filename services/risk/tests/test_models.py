from fastapi.testclient import TestClient

from risk.app import app
from risk.models import POLICY_CEILING, AnomalyModel, LimitModel
from risk.synth import ANOMALY_FEATURES, anomaly_dataset, ghost_marks

GOOD = dict(days_worked_30=26, regularity=0.95, wage_delay_days=1, tenure_months=14,
            flagged_share=0.0, prior_advances=3, prior_on_time_rate=1.0)
RISKY = dict(days_worked_30=6, regularity=0.4, wage_delay_days=15, tenure_months=0.5,
             flagged_share=0.3, prior_advances=2, prior_on_time_rate=0.2)

limit_model = LimitModel()
anomaly_model = AnomalyModel()


def test_reliable_worker_gets_close_to_the_ceiling():
    d = limit_model.decide(GOOD, eligible_paise=10_000_00)
    assert d.decision == "OFFER"
    assert 0.3 <= d.share <= POLICY_CEILING
    assert d.limit_paise <= 10_000_00 * POLICY_CEILING
    assert d.limit_paise % 100_00 == 0


def test_risky_worker_is_declined_with_reasons():
    d = limit_model.decide(RISKY, eligible_paise=10_000_00)
    assert d.decision == "DECLINE" and d.limit_paise == 0
    assert d.reasons, "a decline must say why"
    assert all(r["hi"] and r["en"] for r in d.reasons)


def test_limit_never_exceeds_the_policy_ceiling():
    for eligible in (0, 1_00, 99_99, 5_000_00, 1_00_000_00):
        d = limit_model.decide(GOOD, eligible_paise=eligible)
        assert d.limit_paise <= eligible * POLICY_CEILING


def test_a_first_time_borrower_is_never_told_they_repaid_late():
    first = {**GOOD, "prior_advances": 0, "prior_on_time_rate": 0.5, "tenure_months": 2}
    codes = [r["code"] for r in limit_model.decide(first, 10_000_00).reasons]
    assert "LATE_BEFORE" not in codes
    assert codes.count("NO_HISTORY") <= 1


def test_more_flagged_days_never_raise_the_limit():
    base = limit_model.decide(GOOD, 10_000_00).limit_paise
    flagged = limit_model.decide({**GOOD, "flagged_share": 0.2}, 10_000_00).limit_paise
    assert flagged <= base


def test_ghost_musters_score_far_above_normal_marks():
    normal = [dict(zip(ANOMALY_FEATURES, row)) for row in anomaly_dataset(n=500, seed=99)]
    ghosts = [dict(zip(ANOMALY_FEATURES, row)) for row in ghost_marks()]
    normal_flags = sum(s["flag"] for s in anomaly_model.score(normal))
    ghost_flags = sum(s["flag"] for s in anomaly_model.score(ghosts))
    assert ghost_flags >= 0.9 * len(ghosts)
    assert normal_flags <= 0.05 * len(normal)


def test_http_endpoints():
    c = TestClient(app)
    assert c.get("/health").json()["training_data"] == "synthetic"
    r = c.post("/limit", json={"features": GOOD, "eligible_paise": 8_000_00}).json()
    assert r["decision"] == "OFFER" and r["limit_paise"] <= 4_000_00
    assert c.post("/limit", json={"features": {}, "eligible_paise": 1}).json()["error"] == "missing_features"
