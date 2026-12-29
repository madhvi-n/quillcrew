from linkedin_generator import LinkedInPostGenerator


class _FlakyTavily:
    """Fails the second query; returns one result for the others."""

    def __init__(self):
        self.queries = []

    def search(self, query, **_kwargs):
        self.queries.append(query)
        if len(self.queries) == 2:
            raise RuntimeError("rate limited")
        return {"results": [{"title": query, "url": f"https://example.com/{len(self.queries)}"}]}


def test_failed_query_keeps_other_results():
    # Skip __init__ so no API keys or network clients are needed.
    generator = object.__new__(LinkedInPostGenerator)
    generator.tavily = _FlakyTavily()

    data = generator._research_topic("remote work")

    assert len(generator.tavily.queries) == 3
    assert [s["url"] for s in data["sources"]] == [
        "https://example.com/1",
        "https://example.com/3",
    ]
    assert data["sources"][0]["content"] == ""
