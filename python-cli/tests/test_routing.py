from linkedin_generator import LinkedInPostGenerator


def test_route_ok_when_write_succeeded():
    assert LinkedInPostGenerator._route_after_write({"write_failed": False}) == "ok"


def test_route_failed_when_write_failed():
    assert LinkedInPostGenerator._route_after_write({"write_failed": True}) == "failed"


def test_route_failed_when_flag_missing():
    # A write node that never reported back must not reach the validator.
    assert LinkedInPostGenerator._route_after_write({}) == "failed"
