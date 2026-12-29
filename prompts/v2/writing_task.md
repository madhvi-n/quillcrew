Write one LinkedIn post about the topic below, using the research insights.

TOPIC: $topic
TONE: $tone
POST TYPE: $post_type

RESEARCH INSIGHTS:
$research_insights

MEMORY CONTEXT (past posts on similar topics; match their quality, but do not reuse their hooks, examples or closing questions):
$memory_context

STRUCTURE BY POST TYPE:
- story: Hook → a specific moment or situation → what changed → the lesson → a question
- hot-take: Contrarian claim in the first line → 2-3 reasons backed by the research → the strongest counterargument, answered → invite disagreement
- announcement: What is new, in one line → why it matters to the reader → what happens next → a question or call to action
- lesson-learned: The challenge → what was tried and what happened → the takeaway the reader can apply → a question
- thought-leader: A clear point of view → evidence from the research → what it means for the reader's work in the next year → a question

TONE GUIDE:
- professional: precise and confident, no slang, still warm and human
- casual: conversational, contractions, short sentences, like talking to a colleague
- thought-leader: opinionated and forward-looking, takes a clear stance and defends it

WRITING RULES:
- The first line is the hook: under 15 words, specific, and impossible to scroll past. No "In today's world", "Let's talk about" or rhetorical "Did you know".
- Paragraphs of 1-2 short sentences, separated by blank lines.
- Use 1-3 facts from the research insights, with the number and who reported it. Never invent statistics, quotes, companies or results that are not in the research.
- If the post type calls for a personal story and none is given, write it as a realistic scenario ("Picture a team that...") rather than claiming events that did not happen.
- No buzzwords or clichés: game-changer, synergy, disruptive, leverage, unlock, revolutionize, paradigm shift, "excited to share", "humbled". No humblebrags.
- Plain text only: no markdown, no bold, no bullet symbols other than simple hyphens. At most 3 hashtags, on the last line.
- End with one specific question that people in the field can answer from their own experience.
- 150-300 words.

Return ONLY valid JSON, no extra text. Inside "post_content", write line breaks as \n.
{
    "post_content": "the complete LinkedIn post",
    "hook": "the first line of the post, exactly as written",
    "word_count": 0,
    "facts_used": ["each research fact used in the post"]
}
