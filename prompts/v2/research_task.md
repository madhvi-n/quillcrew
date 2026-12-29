Read the web search results below and pull out what a LinkedIn writer needs for this post.

TOPIC: $topic
POST TYPE: $post_type

RESEARCH DATA:
$research_data

RULES:
- Use only information that appears in the research data. Never add numbers, names or dates from memory.
- Write each fact as one self-contained sentence that includes the number or claim, who reported it and, when given, the year. Example: "Global AI spending reached 200 billion dollars in 2025 (IDC)."
- Prefer the most recent and most specific facts. Skip vague statements such as "AI is growing fast".
- If sources disagree, say so in a trending angle; that tension is useful material.
- Pick angles that suit the post type: a hot take needs a debatable claim, a story or lesson learned needs a concrete situation, an announcement needs what changed and why it matters.
- Hooks must be under 15 words and must be supported by the facts you list.
- If the research data is thin, return fewer items rather than inventing any. An empty list is better than a made-up fact.

Return ONLY valid JSON, no extra text:
{
    "key_facts": ["3-5 specific, attributed facts or statistics"],
    "trending_angles": ["2-3 current angles, debates or perspectives"],
    "credible_sources": ["publisher or organisation name, with the URL when available"],
    "hook_opportunities": ["2-3 possible opening lines, each under 15 words"]
}
