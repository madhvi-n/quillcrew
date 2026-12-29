import json

from linkedin_generator import MemoryManager


def _memory(tmp_path, entries):
    path = tmp_path / "memory" / "posts_history.json"
    path.parent.mkdir()
    path.write_text(json.dumps(entries))
    return MemoryManager(memory_file=str(path))


def test_missing_file_means_empty_history(tmp_path):
    memory = MemoryManager(memory_file=str(tmp_path / "memory" / "posts_history.json"))
    assert memory.history == []
    assert memory.get_relevant("anything") == []


def test_ranks_by_word_overlap(tmp_path):
    memory = _memory(
        tmp_path,
        [
            {"topic": "Cooking pasta at home", "timestamp": "2026-01-01T00:00:00"},
            {"topic": "AI agents in healthcare", "timestamp": "2026-01-02T00:00:00"},
            {"topic": "AI in finance", "timestamp": "2026-01-03T00:00:00"},
        ],
    )
    topics = [e["topic"] for e in memory.get_relevant("AI agents for healthcare")]
    assert topics[0] == "AI agents in healthcare"
    assert topics[1] == "AI in finance"


def test_overlap_is_case_insensitive(tmp_path):
    memory = _memory(
        tmp_path,
        [
            {"topic": "remote work", "timestamp": "2026-01-01T00:00:00"},
            {"topic": "Gardening tips", "timestamp": "2026-01-02T00:00:00"},
        ],
    )
    assert memory.get_relevant("REMOTE Work culture", n=1)[0]["topic"] == "remote work"


def test_ties_broken_by_newest_timestamp(tmp_path):
    memory = _memory(
        tmp_path,
        [
            {"topic": "startup lessons", "timestamp": "2026-01-01T00:00:00"},
            {"topic": "startup funding", "timestamp": "2026-03-01T00:00:00"},
            {"topic": "startup hiring", "timestamp": "2026-02-01T00:00:00"},
        ],
    )
    topics = [e["topic"] for e in memory.get_relevant("startup")]
    assert topics == ["startup funding", "startup hiring", "startup lessons"]


def test_limits_to_n_results(tmp_path):
    entries = [{"topic": f"topic {i}", "timestamp": f"2026-01-0{i}"} for i in range(1, 6)]
    memory = _memory(tmp_path, entries)
    assert len(memory.get_relevant("topic", n=2)) == 2


def test_entries_without_topic_are_tolerated(tmp_path):
    memory = _memory(tmp_path, [{"post_content": "no topic field"}])
    assert memory.get_relevant("anything") == [{"post_content": "no topic field"}]


def test_corrupt_file_is_moved_aside(tmp_path):
    path = tmp_path / "posts_history.json"
    path.write_text("{not valid json")
    memory = MemoryManager(memory_file=str(path))
    assert memory.history == []
    assert not path.exists()
    assert len(list(tmp_path.glob("posts_history.json.corrupt-*"))) == 1
