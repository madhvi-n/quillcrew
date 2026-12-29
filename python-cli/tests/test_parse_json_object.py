import json

import pytest

from linkedin_generator import _parse_json_object


def test_plain_json_object():
    assert _parse_json_object('{"score": 8}') == {"score": 8}


def test_fenced_json_with_language_tag():
    raw = 'Here you go:\n```json\n{"post_content": "Hello"}\n```\nThanks!'
    assert _parse_json_object(raw) == {"post_content": "Hello"}


def test_json_wrapped_in_prose():
    raw = 'Sure! The result is {"verdict": "good", "score": 7} — hope that helps.'
    assert _parse_json_object(raw) == {"verdict": "good", "score": 7}


def test_unclosed_fence_falls_back_to_braces():
    raw = '```json\n{"a": 1}'
    assert _parse_json_object(raw) == {"a": 1}


@pytest.mark.parametrize("raw", [None, "", "   \n"])
def test_empty_response_raises(raw):
    with pytest.raises(ValueError, match="empty"):
        _parse_json_object(raw)


def test_non_object_json_raises():
    with pytest.raises(ValueError, match="expected a JSON object"):
        _parse_json_object("[1, 2, 3]")


def test_no_json_at_all_raises():
    with pytest.raises(json.JSONDecodeError):
        _parse_json_object("no json here")
